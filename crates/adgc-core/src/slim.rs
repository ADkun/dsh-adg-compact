//! Two-stage tool-output slimming.
//!
//! Stage one is lossless: it removes bytes no reader needs (escape codes, cursor
//! rewrites, trailing blanks, blank runs, literal repeats) and never adds a
//! placeholder. Stage two is lossy and always leaves a marker plus an archived
//! original.
//!
//! Failure immunity is structural, not textual: a tool result that the host
//! marked as an error, or that carries a non-zero exit code, is returned
//! untouched before any transformation runs.

use crate::shape::{self, Shape};
use crate::text;
use std::fmt::Write as _;

#[derive(Debug, Clone, Copy, Default)]
pub struct Flags {
    pub is_error: bool,
    pub exit_code: Option<i32>,
    /// A recall result: never shrink what the model just asked to see.
    pub is_recall: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    None,
    Lossless,
    Lossy,
}

#[derive(Debug, Clone)]
pub struct Options {
    pub threshold_tokens: usize,
    pub head_lines: usize,
    pub tail_lines: usize,
}

impl Default for Options {
    fn default() -> Self {
        Self { threshold_tokens: 8000, head_lines: 30, tail_lines: 15 }
    }
}

#[derive(Debug, Clone)]
pub struct Outcome {
    pub mode: Mode,
    pub bytes: Vec<u8>,
    pub original_tokens: usize,
    pub result_tokens: usize,
}

const MIN_INPUT_BYTES: usize = 512;
const STDERR_MARKER: &[u8] = b"\n[stderr]\n";

pub fn slim(input: &[u8], flags: Flags, opts: &Options) -> Outcome {
    let original_tokens = text::estimate_tokens(input);
    let untouched = |mode: Mode| Outcome {
        mode,
        bytes: input.to_vec(),
        original_tokens,
        result_tokens: original_tokens,
    };

    if flags.is_error || flags.is_recall {
        return untouched(Mode::None);
    }
    if matches!(flags.exit_code, Some(code) if code != 0) {
        return untouched(Mode::None);
    }
    if input.len() < MIN_INPUT_BYTES {
        return untouched(Mode::None);
    }

    let lossless = lossless(input);
    let lossless_tokens = text::estimate_tokens(&lossless);
    if lossless_tokens <= opts.threshold_tokens {
        if lossless == input {
            return untouched(Mode::None);
        }
        return Outcome { mode: Mode::Lossless, bytes: lossless, original_tokens, result_tokens: lossless_tokens };
    }

    let (head, tail) = split_stderr(&lossless);
    let tail_tokens = tail.as_ref().map(|bytes| text::estimate_tokens(bytes)).unwrap_or(0);
    let budget = opts
        .threshold_tokens
        .saturating_sub(tail_tokens)
        .max(opts.threshold_tokens / 4);

    let mut out = cut(&head, budget, shape::detect(&head), opts);
    if let Some(tail) = tail.as_ref() {
        out.extend_from_slice(STDERR_MARKER);
        out.extend_from_slice(tail);
    }

    let result_tokens = text::estimate_tokens(&out);
    if result_tokens + 32 >= original_tokens {
        return untouched(Mode::None);
    }
    Outcome { mode: Mode::Lossy, bytes: out, original_tokens, result_tokens }
}

// ---------------------------------------------------------------- lossless --

fn lossless(input: &[u8]) -> Vec<u8> {
    let starts = text::line_starts(input);
    let total = text::line_count(&starts);
    let mut lines: Vec<Vec<u8>> = Vec::with_capacity(total);
    for index in 0..total {
        let body = text::line_body(text::line_at(input, &starts, index));
        lines.push(strip_controls(body));
    }

    let mut out: Vec<u8> = Vec::with_capacity(input.len());
    let mut blank_run = 0usize;
    let mut index = 0usize;
    while index < lines.len() {
        let line = lines.get(index).cloned().unwrap_or_default();
        if line.is_empty() {
            blank_run += 1;
            if blank_run <= 1 {
                out.push(b'\n');
            }
            index += 1;
            continue;
        }
        blank_run = 0;
        let mut run = 1usize;
        while lines.get(index + run) == Some(&line) {
            run += 1;
        }
        if run >= 3 && line.len() >= 8 {
            out.extend_from_slice(&line);
            let mut note = String::new();
            let _ = write!(note, "  (repeated {run} times)");
            out.extend_from_slice(note.as_bytes());
            out.push(b'\n');
        } else {
            for _ in 0..run {
                out.extend_from_slice(&line);
                out.push(b'\n');
            }
        }
        index += run;
    }

    if serde_json::from_slice::<serde_json::Value>(&out).is_ok() {
        if let Ok(compact) = serde_json::to_vec(&serde_json::from_slice::<serde_json::Value>(&out).unwrap_or(serde_json::Value::Null)) {
            if compact.len() < out.len() {
                return compact;
            }
        }
    }
    out
}

/// Drop escape sequences, cursor rewrites, and trailing blanks from one line.
fn strip_controls(body: &[u8]) -> Vec<u8> {
    let body = match memchr::memrchr(b'\r', body) {
        Some(pos) => body.get(pos + 1..).unwrap_or(&[]),
        None => body,
    };

    let mut out: Vec<u8> = Vec::with_capacity(body.len());
    let mut index = 0usize;
    while index < body.len() {
        let byte = body.get(index).copied().unwrap_or(b' ');
        if byte != 0x1b {
            out.push(byte);
            index += 1;
            continue;
        }
        match body.get(index + 1).copied() {
            Some(b'[') => {
                let mut probe = index + 2;
                while probe < body.len() {
                    let ch = body.get(probe).copied().unwrap_or(b' ');
                    if (0x40..=0x7e).contains(&ch) {
                        probe += 1;
                        break;
                    }
                    probe += 1;
                }
                index = probe;
            }
            Some(b']') => {
                let mut probe = index + 2;
                while probe < body.len() {
                    let ch = body.get(probe).copied().unwrap_or(b' ');
                    let next = body.get(probe + 1).copied().unwrap_or(b' ');
                    if ch == 0x07 {
                        probe += 1;
                        break;
                    }
                    if ch == 0x1b && next == b'\\' {
                        probe += 2;
                        break;
                    }
                    probe += 1;
                }
                index = probe;
            }
            Some(_) => index += 2,
            None => index += 1,
        }
    }

    while out.last().copied() == Some(b' ') || out.last().copied() == Some(b'\t') {
        out.pop();
    }
    out
}

fn split_stderr(input: &[u8]) -> (Vec<u8>, Option<Vec<u8>>) {
    let first = memchr::memmem::find(input, STDERR_MARKER);
    if let Some(at) = first {
        let rest = input.get(at + STDERR_MARKER.len()..).unwrap_or(&[]);
        if memchr::memmem::find(rest, STDERR_MARKER).is_none() {
            let head = input.get(..at).unwrap_or(&[]).to_vec();
            return (head, Some(rest.to_vec()));
        }
    }
    (input.to_vec(), None)
}

// ------------------------------------------------------------------- lossy --

fn cut(head: &[u8], budget: usize, shape: Shape, opts: &Options) -> Vec<u8> {
    match shape {
        Shape::Json => json_cut(head, budget, opts).unwrap_or_else(|| generic_cut(head, budget, opts)),
        Shape::JsonLines => jsonl_cut(head, budget),
        Shape::Code => code_cut(head, budget, opts),
        Shape::Log => log_cut(head, budget),
        _ => generic_cut(head, budget, opts),
    }
}

fn lines_of(input: &[u8]) -> Vec<&[u8]> {
    let starts = text::line_starts(input);
    let total = text::line_count(&starts);
    (0..total).map(|i| text::line_body(text::line_at(input, &starts, i))).collect()
}

fn push_line(out: &mut Vec<u8>, line: &[u8]) {
    out.extend_from_slice(line);
    out.push(b'\n');
}

fn push_gap(out: &mut Vec<u8>, elided: usize) {
    if elided == 0 {
        return;
    }
    let mut note = String::new();
    let _ = write!(note, "… {elided} lines elided …\n");
    out.extend_from_slice(note.as_bytes());
}

fn seal(lines: &[&[u8]], keep_head: usize, keep_tail: usize) -> Vec<u8> {
    let total = lines.len();
    let head = keep_head.min(total);
    let tail = keep_tail.min(total.saturating_sub(head));
    let mut out: Vec<u8> = Vec::new();
    for index in 0..head {
        if let Some(line) = lines.get(index) {
            push_line(&mut out, line);
        }
    }
    push_gap(&mut out, total - head - tail);
    for index in (total - tail)..total {
        if let Some(line) = lines.get(index) {
            push_line(&mut out, line);
        }
    }
    out
}

fn generic_cut(input: &[u8], budget: usize, opts: &Options) -> Vec<u8> {
    let lines = lines_of(input);
    let mut head = opts.head_lines.min(lines.len());
    let mut tail = opts.tail_lines.min(lines.len().saturating_sub(head));
    let mut out = seal(&lines, head, tail);
    for _ in 0..10 {
        if text::estimate_tokens(&out) <= budget {
            break;
        }
        head = (head * 2 / 3).max(2);
        tail = (tail * 2 / 3).max(1);
        out = seal(&lines, head, tail);
    }
    out
}

fn is_error_line(line: &[u8]) -> bool {
    const NEEDLES: [&[u8]; 8] = [b"error", b"Error", b"ERROR", b"panic", b"FAIL", b"fail", b"Traceback", b"exception"];
    NEEDLES.iter().any(|needle| memchr::memmem::find(line, needle).is_some())
}

fn select_and_seal(lines: &[&[u8]], keep: &[bool]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut gap = 0usize;
    for (index, line) in lines.iter().enumerate() {
        if keep.get(index).copied().unwrap_or(false) {
            push_gap(&mut out, gap);
            gap = 0;
            push_line(&mut out, line);
        } else {
            gap += 1;
        }
    }
    push_gap(&mut out, gap);
    out
}

fn code_cut(input: &[u8], budget: usize, opts: &Options) -> Vec<u8> {
    let lines = lines_of(input);
    let total = lines.len();
    let mut keep = vec![false; total];
    for (index, line) in lines.iter().enumerate() {
        let indent = line.iter().take_while(|b| **b == b' ' || **b == b'\t').count();
        let shallow = indent <= 2;
        let structural = shallow
            && !line.is_empty()
            && (line.ends_with(b"{") || line.starts_with(b"}")
                || line.starts_with(b"#")
                || memchr::memmem::find(line, b"(").is_some());
        let edge = index < 3 || index + 3 >= total;
        if structural || is_error_line(line) || edge {
            if let Some(slot) = keep.get_mut(index) {
                *slot = true;
            }
        }
    }
    let mut selected = keep.iter().filter(|flag| **flag).count();
    let mut max_lines = opts.head_lines * 4;
    let mut out = select_and_seal(&lines, &keep);
    for _ in 0..10 {
        if text::estimate_tokens(&out) <= budget {
            break;
        }
        max_lines = (max_lines * 2 / 3).max(8);
        // Thin the selection evenly, always keeping the first and last line.
        let step = (selected / max_lines.max(1)).max(2);
        let mut thinned = vec![false; total];
        for index in 0..total {
            if index % step == 0 || index + 1 == total {
                if let (Some(slot), Some(src)) = (thinned.get_mut(index), keep.get(index)) {
                    *slot = *src;
                }
            }
        }
        selected = thinned.iter().filter(|flag| **flag).count();
        out = select_and_seal(&lines, &thinned);
    }
    out
}

fn log_cut(input: &[u8], budget: usize) -> Vec<u8> {
    let lines = lines_of(input);
    let total = lines.len();
    let mut keep = vec![false; total];
    let mut errors = 0usize;
    for (index, line) in lines.iter().enumerate() {
        let edge = index < 20 || index + 20 >= total;
        let interesting = is_error_line(line) && errors < 40;
        if edge || interesting {
            if interesting {
                errors += 1;
            }
            if let Some(slot) = keep.get_mut(index) {
                *slot = true;
            }
        }
    }
    let mut out = select_and_seal(&lines, &keep);
    if text::estimate_tokens(&out) <= budget {
        return out;
    }
    for factor in [4usize, 8, 16, 32] {
        let mut keep = vec![false; total];
        for index in 0..total {
            let edge = index < (20 / factor).max(2) || index + (20 / factor).max(2) >= total;
            if edge || is_error_line(lines.get(index).copied().unwrap_or(&[])) {
                if let Some(slot) = keep.get_mut(index) {
                    *slot = true;
                }
            }
        }
        out = select_and_seal(&lines, &keep);
        if text::estimate_tokens(&out) <= budget {
            return out;
        }
    }
    out
}

fn jsonl_cut(input: &[u8], budget: usize) -> Vec<u8> {
    let lines = lines_of(input);
    let total = lines.len();
    let mut keep = vec![false; total];
    for index in 0..total {
        let edge = index < 3 || index + 3 >= total;
        let interesting = lines.get(index).map(|line| is_error_line(line)).unwrap_or(false);
        if edge || interesting {
            if let Some(slot) = keep.get_mut(index) {
                *slot = true;
            }
        }
    }
    let mut out = select_and_seal(&lines, &keep);
    if text::estimate_tokens(&out) <= budget {
        return out;
    }
    let mut keep = vec![false; total];
    for index in 0..total {
        if index < 2 || index + 2 >= total {
            if let Some(slot) = keep.get_mut(index) {
                *slot = true;
            }
        }
    }
    out = select_and_seal(&lines, &keep);
    out
}

fn json_cut(input: &[u8], budget: usize, opts: &Options) -> Option<Vec<u8>> {
    let value: serde_json::Value = serde_json::from_slice(input).ok()?;
    let body = serde_json::to_vec(&shrink(&value, 0)).ok()?;
    if text::estimate_tokens(&body) <= budget {
        return Some(body);
    }
    // Structure alone could not reach the budget: fall back to a line-level cut
    // so the caller's threshold still holds.
    Some(generic_cut(&body, budget, opts))
}

fn shrink(value: &serde_json::Value, depth: usize) -> serde_json::Value {
    use serde_json::Value;
    if depth >= 8 {
        return Value::String("…".to_string());
    }
    match value {
        Value::String(text) => {
            let chars = text.chars().count();
            if chars > 240 {
                let head: String = text.chars().take(200).collect();
                Value::String(format!("{head}… ({chars} chars)"))
            } else {
                Value::String(text.clone())
            }
        }
        Value::Array(items) => {
            if items.len() <= 20 {
                Value::Array(items.iter().map(|item| shrink(item, depth + 1)).collect())
            } else {
                let mut out: Vec<Value> = Vec::new();
                for item in items.iter().take(10) {
                    out.push(shrink(item, depth + 1));
                }
                out.push(Value::String(format!("… {} more items …", items.len() - 15)));
                for item in items.iter().skip(items.len().saturating_sub(5)) {
                    out.push(shrink(item, depth + 1));
                }
                Value::Array(out)
            }
        }
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, item) in map.iter() {
                out.insert(key.clone(), shrink(item, depth + 1));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts() -> Options {
        Options { threshold_tokens: 200, head_lines: 8, tail_lines: 4 }
    }

    #[test]
    fn errors_are_untouched() {
        let big = "x".repeat(4000);
        let out = slim(big.as_bytes(), Flags { is_error: true, ..Default::default() }, &opts());
        assert_eq!(out.mode, Mode::None);
        assert_eq!(out.bytes, big.as_bytes());
    }

    #[test]
    fn non_zero_exit_is_untouched() {
        let big = "x".repeat(4000);
        let out = slim(big.as_bytes(), Flags { exit_code: Some(1), ..Default::default() }, &opts());
        assert_eq!(out.mode, Mode::None);
    }

    #[test]
    fn recall_is_untouched() {
        let big = "x".repeat(4000);
        let out = slim(big.as_bytes(), Flags { is_recall: true, ..Default::default() }, &opts());
        assert_eq!(out.mode, Mode::None);
    }

    #[test]
    fn small_payloads_pass_through() {
        let out = slim(b"hello", Flags::default(), &opts());
        assert_eq!(out.mode, Mode::None);
    }

    #[test]
    fn ansi_and_progress_are_lossless() {
        let mut src = String::new();
        for i in 0..80 {
            src.push_str(&format!("\u{1b}[32mstep {i}\u{1b}[0m  \r"));
        }
        src.push_str("done\n");
        let out = slim(src.as_bytes(), Flags::default(), &Options { threshold_tokens: 5000, ..opts() });
        assert_eq!(out.mode, Mode::Lossless);
        let text = String::from_utf8_lossy(&out.bytes);
        assert!(text.contains("done"));
        assert!(!text.contains("\u{1b}"));
    }

    #[test]
    fn lossy_keeps_head_tail_and_stderr() {
        let mut src = String::new();
        for i in 0..600 {
            src.push_str(&format!("line {i} lorem ipsum dolor sit amet consectetur\n"));
        }
        src.push_str("\n[stderr]\nwarning: keep me whole\n");
        let out = slim(src.as_bytes(), Flags::default(), &opts());
        assert_eq!(out.mode, Mode::Lossy);
        let text = String::from_utf8_lossy(&out.bytes);
        assert!(text.contains("line 0 "));
        assert!(text.contains("line 599"));
        assert!(text.contains("elided"));
        assert!(text.contains("[stderr]\nwarning: keep me whole"));
    }

    #[test]
    fn json_is_shrunk_structurally() {
        let mut items = Vec::new();
        for i in 0..200 {
            items.push(serde_json::json!({"id": i, "message": "y".repeat(300)}));
        }
        let src = serde_json::to_vec(&serde_json::json!({"items": items})).unwrap();
        let out = slim(&src, Flags::default(), &opts());
        assert_eq!(out.mode, Mode::Lossy);
        let parsed: serde_json::Value = serde_json::from_slice(&out.bytes).unwrap();
        assert!(parsed.get("items").is_some());
    }

    #[test]
    fn invalid_utf8_does_not_panic() {
        let mut src = vec![0xed, 0xa0, 0x80, 0xff, 0xfe];
        src.extend(std::iter::repeat(b'z').take(4000));
        let out = slim(&src, Flags::default(), &opts());
        assert!(out.mode == Mode::Lossy || out.mode == Mode::Lossless || out.mode == Mode::None);
    }
}
