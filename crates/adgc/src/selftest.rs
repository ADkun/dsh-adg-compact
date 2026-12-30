//! Built-in checks. No network, no fixtures on disk, no assumptions about the
//! machine: everything runs in a temporary directory that is removed afterwards.
//!
//! These are the failures that matter, one per line: bytes that must survive a
//! round trip, an error result that must never be shrunk, a range that must be
//! refused, a prompt that must not leak a placeholder.

use std::path::{Path, PathBuf};

use adgc_core::{plan, prompt, slim, text};
use adgc_store::{Mode, Store};

struct Report {
    passed: usize,
    failed: usize,
}

impl Report {
    fn new() -> Self {
        Self { passed: 0, failed: 0 }
    }
    fn check(&mut self, name: &str, outcome: Result<(), String>) {
        match outcome {
            Ok(()) => {
                self.passed += 1;
                println!("PASS  {name}");
            }
            Err(detail) => {
                self.failed += 1;
                println!("FAIL  {name}: {detail}");
            }
        }
    }
}

fn ensure(condition: bool, message: &str) -> Result<(), String> {
    if condition {
        Ok(())
    } else {
        Err(message.to_string())
    }
}

pub fn run(archive: &Path) -> anyhow::Result<()> {
    let mut report = Report::new();
    let root = temp_root(archive);

    report.check("frame round trip keeps raw bytes", frame_round_trip());
    report.check("lossless pass strips ansi and cursor rewrites", lossless_strips());
    report.check("error results are never shrunk", error_is_untouched());
    report.check("non-zero exit is never shrunk", exit_code_is_untouched());
    report.check("huge log keeps its head, tail and stderr", lossy_keeps_edges());
    report.check("recall results are never shrunk", recall_is_untouched());
    report.check("plan never splits a tool pair", plan_keeps_a_tool_pair_together());
    report.check("plan stops before a system node inside the span", plan_stops_before_system());
    report.check("plan never folds the system head", plan_skips_the_system_head());
    report.check("plan folds an old range", plan_folds());
    report.check("prompt leaves no placeholder", prompt_substitutes());
    report.check("archive round trip is byte exact", archive_round_trip(&root));
    report.check("garbage bytes do not panic", garbage_is_measured());
    report.check("search finds a line and pages", archive_search(&root));

    let _ = std::fs::remove_dir_all(&root);

    println!();
    println!("{} passed, {} failed", report.passed, report.failed);
    if report.failed > 0 {
        std::process::exit(1);
    }
    Ok(())
}

/// A writable scratch directory.
///
/// The system temp directory is the first choice and the wrong one to depend
/// on: a confined host, a locked-down `%TEMP%`, or a container can all refuse
/// it. Falling back to the working directory keeps `adgc selftest` runnable
/// wherever the binary itself can run.
fn temp_root(archive: &Path) -> PathBuf {
    let name = format!("adgc-selftest-{}", std::process::id());
    let mut candidates = vec![std::env::temp_dir().join(&name)];
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("_tmp").join(&name));
    }
    candidates.push(archive.join(".selftest").join(&name));
    for candidate in &candidates {
        if std::fs::create_dir_all(candidate).is_ok() {
            return candidate.clone();
        }
    }
    std::env::temp_dir().join(name)
}

fn frame_round_trip() -> Result<(), String> {
    let mut buffer = Vec::new();
    let payload = [0xed, 0xa0, 0x80, 0xff, 0x0a];
    adgc_core::write_frame(&mut buffer, br#"{"id":1}"#, &payload).map_err(|e| e.to_string())?;
    let frame = adgc_core::read_frame(&mut buffer.as_slice())
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "no frame".to_string())?;
    ensure(frame.payload == payload, "payload changed")
}

fn opts() -> slim::Options {
    slim::Options { threshold_tokens: 200, head_lines: 5, tail_lines: 3 }
}

fn lossless_strips() -> Result<(), String> {
    let mut input = String::new();
    for i in 0..40 {
        input.push_str(&format!("\u{1b}[32mline {i} ok\u{1b}[0m\r\n"));
    }
    let outcome = slim::slim(input.as_bytes(), slim::Flags::default(), &opts());
    let out = String::from_utf8_lossy(&outcome.bytes);
    ensure(!out.contains('\u{1b}'), "escape codes survived")
}

fn error_is_untouched() -> Result<(), String> {
    let input = "boom\n".repeat(400);
    let flags = slim::Flags { is_error: true, ..slim::Flags::default() };
    let outcome = slim::slim(input.as_bytes(), flags, &opts());
    ensure(outcome.bytes == input.as_bytes(), "an error result was modified")
}

fn exit_code_is_untouched() -> Result<(), String> {
    let input = "chatter\n".repeat(400);
    let flags = slim::Flags { exit_code: Some(2), ..slim::Flags::default() };
    let outcome = slim::slim(input.as_bytes(), flags, &opts());
    ensure(outcome.bytes == input.as_bytes(), "a failed command was modified")
}

fn recall_is_untouched() -> Result<(), String> {
    let input = "archived\n".repeat(400);
    let flags = slim::Flags { is_recall: true, ..slim::Flags::default() };
    let outcome = slim::slim(input.as_bytes(), flags, &opts());
    ensure(outcome.bytes == input.as_bytes(), "a recall result was modified")
}

fn lossy_keeps_edges() -> Result<(), String> {
    let mut input = String::from("HEAD-MARKER\n");
    for i in 0..4000 {
        input.push_str(&format!("INFO step {i} doing a lot of nothing at all\n"));
    }
    input.push_str("\n[stderr]\nFATAL: disk full\n");
    let outcome = slim::slim(input.as_bytes(), slim::Flags::default(), &opts());
    let out = String::from_utf8_lossy(&outcome.bytes);
    ensure(outcome.result_tokens < outcome.original_tokens, "nothing was saved")?;
    ensure(out.contains("HEAD-MARKER"), "head was lost")?;
    ensure(out.contains("FATAL: disk full"), "stderr was lost")?;
    ensure(out.contains("elided") || out.contains("…"), "no elision marker")?;
    Ok(())
}

/// The selftest fixtures are a handful of 100-token nodes, so the token half of
/// the soft window (5,000 by default) would cover them all and nothing would ever
/// be foldable: these checks pin the window to messages only.
fn limits(protect_messages: u32, min_fold_tokens: u64) -> plan::Limits {
    plan::Limits { protect_messages, min_fold_tokens, ..Default::default() }
}

/// A boundary between a tool call and its result is illegal, so the range stops
/// at the last call that is already answered.
fn plan_keeps_a_tool_pair_together() -> Result<(), String> {
    let mut first = plan::Node {
        id: "a".into(),
        role: "assistant".into(),
        turn: 1,
        bytes: 400,
        ..Default::default()
    };
    first.tool_calls = vec!["t1".into()];
    let mut answered = plan::Node { id: "r".into(), role: "tool".into(), turn: 1, bytes: 400, ..Default::default() };
    answered.tool_result = Some("t1".into());
    let mut open = plan::Node { id: "b".into(), role: "assistant".into(), turn: 1, bytes: 400, ..Default::default() };
    open.tool_calls = vec!["t2".into()];
    let nodes = vec![
        plan::Node { id: "u".into(), role: "user".into(), turn: 1, bytes: 400, ..Default::default() },
        first,
        answered,
        open,
        plan::Node { id: "v".into(), role: "user".into(), turn: 2, bytes: 400, ..Default::default() },
    ];
    let result = plan::compute(&nodes, &limits(1, 10));
    ensure(result.reason.is_none(), "a foldable range was refused")?;
    ensure(result.upper == 3, "the range cut between a call and its result")
}

fn plan_stops_before_system() -> Result<(), String> {
    let nodes = vec![
        plan::Node { id: "u".into(), role: "user".into(), turn: 1, bytes: 400, ..Default::default() },
        plan::Node { id: "s".into(), role: "system".into(), turn: 1, bytes: 400, ..Default::default() },
        plan::Node { id: "v".into(), role: "user".into(), turn: 2, bytes: 400, ..Default::default() },
    ];
    let result = plan::compute(&nodes, &limits(1, 10));
    ensure(result.reason.is_none(), "the span before a system node was refused wholesale")?;
    ensure(result.upper == 1, "the system node was folded into the span")
}

fn plan_skips_the_system_head() -> Result<(), String> {
    let nodes = vec![
        plan::Node { id: "s".into(), role: "system".into(), turn: 0, bytes: 400, ..Default::default() },
        plan::Node { id: "u".into(), role: "user".into(), turn: 1, bytes: 4000, ..Default::default() },
        plan::Node { id: "v".into(), role: "user".into(), turn: 2, bytes: 4000, ..Default::default() },
    ];
    let result = plan::compute(&nodes, &limits(1, 10));
    ensure(result.reason.is_none(), "a foldable range after the system head was refused")?;
    ensure(result.lower == 1, "the system head was included in the fold")?;
    Ok(())
}

fn plan_folds() -> Result<(), String> {
    let nodes = vec![
        plan::Node { id: "u".into(), role: "user".into(), turn: 1, bytes: 4000, ..Default::default() },
        plan::Node { id: "a".into(), role: "assistant".into(), turn: 1, bytes: 4000, ..Default::default() },
        plan::Node { id: "v".into(), role: "user".into(), turn: 2, bytes: 4000, ..Default::default() },
    ];
    let result = plan::compute(&nodes, &limits(1, 100));
    ensure(result.reason.is_none(), "a foldable range was refused")?;
    ensure((result.lower, result.upper) == (0, 2), "range is wrong")?;
    Ok(())
}

fn prompt_substitutes() -> Result<(), String> {
    let guide = prompt::SpanGuide {
        messages: 9,
        from_turn: 2,
        to_turn: 3,
        first_role: "user",
        first_text: "fold the plan",
        last_role: "assistant",
        last_text: "folded",
        notes: 0,
    };
    for cold in [true, false] {
        let (rules, directive) = prompt::render_fold(cold, Some("keep names"), "Chinese", Some(&guide));
        ensure(!rules.contains("{language}"), "language placeholder survived")?;
        ensure(!rules.contains("{target_tokens}"), "token placeholder survived")?;
        ensure(directive.contains("keep names"), "focus was dropped")?;
        ensure(!rules.contains("keep names"), "the focus leaked into the system prompt")?;
        ensure(directive.contains("fold the plan"), "the span guide was dropped")?;
    }
    Ok(())
}

fn archive_round_trip(root: &PathBuf) -> Result<(), String> {
    let store = Store::open(root).map_err(|e| e.to_string())?;
    let body: Vec<u8> = (0u8..=255).cycle().take(4096).collect();
    let put = store.put("selftest", "tool", &body).map_err(|e| e.to_string())?;
    let back = store.fetch(&put.block_id, Mode::All, 0, 0).map_err(|e| e.to_string())?;
    ensure(back.bytes == body, "archived bytes differ from the original")
}

fn garbage_is_measured() -> Result<(), String> {
    let nasty: Vec<u8> = vec![0xed, 0xa0, 0x80, 0xff, 0xfe, 0x00, 0x41, 0x81];
    let tokens = text::estimate_tokens(&nasty);
    ensure(tokens > 0, "invalid utf-8 measured as zero")
}

fn archive_search(root: &PathBuf) -> Result<(), String> {
    let store = Store::open(root).map_err(|e| e.to_string())?;
    let mut body = String::new();
    for i in 0..30 {
        body.push_str(&format!("line {i} needle\n"));
    }
    let current = store.put("selftest", "fold", body.as_bytes()).map_err(|e| e.to_string())?;
    let other = store.put("other-session", "fold", b"other needle\n").map_err(|e| e.to_string())?;
    let page = store.search("needle", 1, None, 5, Some("selftest")).map_err(|e| e.to_string())?;
    ensure(page.hits.len() == 5, "wrong hit count")?;
    ensure(page.has_more, "paging did not report more")?;
    let lines: Vec<usize> = page.hits.iter().map(|hit| hit.line).collect();
    ensure(lines == vec![30, 29, 28, 27, 26], "lines inside a block did not run descending")?;
    ensure(page.hits.iter().all(|hit| hit.block_id == current.block_id), "current session hits must come first")?;
    let cursor = page.cursor.ok_or_else(|| "no cursor".to_string())?;
    ensure(cursor.starts_with(&format!("c:{}:", current.block_id)), "the cursor did not carry the current-session phase")?;
    let next = store.search("needle", 1, Some(&cursor), 5, Some("selftest")).map_err(|e| e.to_string())?;
    let next_lines: Vec<usize> = next.hits.iter().map(|hit| hit.line).collect();
    ensure(next_lines == vec![25, 24, 23, 22, 21], "cursor did not advance downward")?;
    let all = store.search("needle", 0, None, 40, Some("selftest")).map_err(|e| e.to_string())?;
    ensure(all.hits.len() == 31, "wrong total hit count")?;
    ensure(all.hits[..30].iter().all(|hit| hit.block_id == current.block_id), "current session hits must precede other sessions")?;
    ensure(all.hits[30].block_id == other.block_id, "other sessions come after the current session")?;
    Ok(())
}
