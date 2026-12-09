//! Two-stage tool-output slimming.
//!
//! Stage one is lossless: it removes bytes no reader needs (escape codes, cursor
//! rewrites, trailing blanks, blank runs, literal repeats) and never adds a
//! placeholder. Stage two is lossy: every elision carries a marker naming the
//! original line range it dropped; archiving the original is the caller's job -
//! this module only reports what it cut.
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
    /// A character-level cut happened inside one or more lines. Unlike a whole-line
    /// elision, this cannot be undone by reading a narrower range - the same read
    /// returns the same cut - so the caller must archive the original.
    pub char_cut: bool,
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
        char_cut: false,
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
        return Outcome { mode: Mode::Lossless, bytes: lossless, original_tokens, result_tokens: lossless_tokens, char_cut: false };
    }

    let (head, tail) = split_stderr(&lossless);
    let shape = shape::detect(&head);
    // Truncate any over-long line by characters before the line cutters run, so
    // a packed record is never passed through whole just because other lines
    // happen to accompany it (one huge line + a status line + a blank line).
    // The marker stays inside the line (no newline), so the line count - and the
    // line ranges every later cut reports - stay true to the original.
    // Structured single-document JSON is left whole here: its own structural
    // cut shrinks it without corrupting the document.
    let mut char_cut = false;
    // A JSON document is compacted to a single line by the lossless pass, so its
    // structural cut has no line range to re-read. Mark it as a char-level cut so
    // the plugin archives the original even for a tool otherwise cheap to re-read.
    let single_line_json = matches!(shape, Shape::Json) && !head.iter().any(|&b| b == b'\n');
    let head = match shape {
        Shape::Json => head,
        _ => match long_line_cut(&head) {
            Some(cut) => {
                char_cut = true;
                cut
            }
            None => head,
        },
    };
    let tail_tokens = tail.as_ref().map(|bytes| text::estimate_tokens(bytes)).unwrap_or(0);
    let budget = opts
        .threshold_tokens
        .saturating_sub(tail_tokens)
        .max(opts.threshold_tokens / 4);

    let mut out = cut(&head, budget, shape, opts);
    if let Some(tail) = tail.as_ref() {
        out.extend_from_slice(STDERR_MARKER);
        out.extend_from_slice(tail);
    }

    let result_tokens = text::estimate_tokens(&out);
    if result_tokens + 32 >= original_tokens {
        // A single huge line (minified JSON, one packed record) has no inner
        // line to drop, so the line cutters above cannot shrink it. Fall back to
        // a character-level head/tail slice so it is never passed through whole.
        if let Some(truncated) = long_line_cut(&head) {
            let mut rebuilt = truncated;
            if let Some(tail) = tail.as_ref() {
                rebuilt.extend_from_slice(STDERR_MARKER);
                rebuilt.extend_from_slice(tail);
            }
            let tokens = text::estimate_tokens(&rebuilt);
            if tokens + 32 < original_tokens {
                return Outcome { mode: Mode::Lossy, bytes: rebuilt, original_tokens, result_tokens: tokens, char_cut: true };
            }
        }
        return untouched(Mode::None);
    }
    // Only claim a char-level cut when the output really carries the char marker:
    // a cut line later swallowed whole by a line gap no longer needs archiving.
    let char_cut = (char_cut && has_marker(&out, b"chars elided")) || single_line_json;
    Outcome { mode: Mode::Lossy, bytes: out, original_tokens, result_tokens, char_cut }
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
        Shape::Diff => diff_cut(head, budget, opts),
        Shape::Table => table_cut(head, budget, opts),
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

/// The one elision marker every cutter emits: it names the original line range
/// it dropped and a rough token cost, so a reader knows exactly what is gone and
/// where to look again. English, because the model reads tool output in English.
fn push_gap(out: &mut Vec<u8>, elided: usize, first: usize, tokens: usize) {
    if elided == 0 {
        return;
    }
    let mut note = String::new();
    if elided == 1 {
        let _ = write!(note, "… 1 line elided (line {first}, ~{tokens} tokens) …\n");
    } else {
        let last = first + elided - 1;
        let _ = write!(note, "… {elided} lines elided (lines {first}–{last}, ~{tokens} tokens) …\n");
    }
    out.extend_from_slice(note.as_bytes());
}

fn gap_tokens(lines: &[&[u8]], from: usize, to: usize) -> usize {
    (from..to).filter_map(|i| lines.get(i)).map(|line| text::estimate_tokens(line)).sum()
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
    let elided = total - head - tail;
    if elided > 0 {
        push_gap(&mut out, elided, head + 1, gap_tokens(lines, head, total - tail));
    }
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
    const NEEDLES: [&[u8]; 13] = [
        b"error", b"Error", b"ERROR", b"panic", b"FAIL", b"fail", b"Traceback", b"exception",
        b"warn", b"WARN", b"fatal", b"timeout", b"assert",
    ];
    NEEDLES.iter().any(|needle| memchr::memmem::find(line, needle).is_some())
}

/// Keep an interesting line together with one line of context on each side: a
/// bare error line is often meaningless without the line above (the test name)
/// or below (the stack frame that names the culprit).
fn mark_with_context(keep: &mut [bool], index: usize) {
    let start = index.saturating_sub(1);
    let end = index + 1;
    for slot in start..=end {
        if let Some(cell) = keep.get_mut(slot) {
            *cell = true;
        }
    }
}

fn select_and_seal(lines: &[&[u8]], keep: &[bool]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut gap = 0usize;
    let mut tokens = 0usize;
    for (index, line) in lines.iter().enumerate() {
        if keep.get(index).copied().unwrap_or(false) {
            if gap > 0 {
                push_gap(&mut out, gap, index - gap + 1, tokens);
                gap = 0;
                tokens = 0;
            }
            push_line(&mut out, line);
        } else {
            gap += 1;
            tokens += text::estimate_tokens(line);
        }
    }
    if gap > 0 {
        push_gap(&mut out, gap, lines.len() - gap + 1, tokens);
    }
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
        let error = is_error_line(line);
        if error {
            mark_with_context(&mut keep, index);
        }
        if structural || error || edge {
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
        if interesting {
            errors += 1;
            mark_with_context(&mut keep, index);
        }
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
        if interesting {
            mark_with_context(&mut keep, index);
        }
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

/// Truncate each over-long line by characters, keeping a head and a tail and
/// marking the gap. Works on any input: a lone packed line, a packed line that
/// carries trailing status/blank lines, or several long lines in a batch.
fn has_marker(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|window| window == needle)
}

fn long_line_cut(input: &[u8]) -> Option<Vec<u8>> {
    let text = std::str::from_utf8(input).ok()?;
    let mut changed = false;
    let mut out = String::with_capacity(text.len());
    for (index, line) in text.split('\n').enumerate() {
        if index > 0 {
            out.push('\n');
        }
        let total = line.chars().count();
        if total > 420 {
            let head: String = line.chars().take(260).collect();
            let tail: String = line.chars().skip(total - 100).collect();
            let elided = total - 260 - 100;
            out.push_str(&head);
            out.push_str(&format!("… {elided} chars elided (of {total}) …"));
            out.push_str(&tail);
            changed = true;
        } else {
            out.push_str(line);
        }
    }
    if changed {
        Some(out.into_bytes())
    } else {
        None
    }
}

fn push_numbered_line(out: &mut Vec<u8>, orig: usize, line: &[u8]) {
    let prefix = format!("L{orig}: ");
    out.extend_from_slice(prefix.as_bytes());
    out.extend_from_slice(line);
    out.push(b'\n');
}

fn render_numbered(lines: &[&[u8]], keep: &[bool], header: usize) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut gap = 0usize;
    let mut tokens = 0usize;
    for (index, line) in lines.iter().enumerate() {
        if keep.get(index).copied().unwrap_or(false) {
            if gap > 0 {
                push_gap(&mut out, gap, index - gap + 1, tokens);
                gap = 0;
                tokens = 0;
            }
            if index < header {
                push_line(&mut out, line);
            } else {
                push_numbered_line(&mut out, index + 1, line);
            }
        } else {
            gap += 1;
            tokens += text::estimate_tokens(line);
        }
    }
    if gap > 0 {
        push_gap(&mut out, gap, lines.len() - gap + 1, tokens);
    }
    out
}

/// Rows of a uniform table: keep the header, the first rows, the last rows, and
/// an even stride through the middle - each sampled row stamped with its
/// original line number so a reader can ask for the exact row it needs.
fn table_cut(input: &[u8], budget: usize, opts: &Options) -> Vec<u8> {
    let lines = lines_of(input);
    let total = lines.len();
    if total < 8 {
        return generic_cut(input, budget, opts);
    }
    let total_tokens = text::estimate_tokens(input).max(1);
    let avg = (total_tokens / total).max(1);
    let target = (budget / avg).max(8).min(total);
    let header = 2usize.min(total);
    let head_body = 60usize.min(total.saturating_sub(header));
    let tail_body = 40usize.min(total.saturating_sub(header + head_body));
    let middle = total.saturating_sub(header + head_body + tail_body);
    let spare = target.saturating_sub(header + head_body + tail_body).max(1);
    let step = (middle / spare).max(1);
    let mut keep = vec![false; total];
    for index in 0..total {
        if index < header {
            keep[index] = true;
            continue;
        }
        let rel = index - header;
        let near_head = rel < head_body;
        let near_tail = (total - index) <= tail_body;
        let sampled = rel % step == 0;
        if near_head || near_tail || sampled {
            keep[index] = true;
        }
    }
    render_numbered(&lines, &keep, header)
}

fn is_diff_header(line: &[u8]) -> bool {
    line.starts_with(b"diff --git")
        || line.starts_with(b"@@")
        || line.starts_with(b"index ")
        || line.starts_with(b"--- ")
        || line.starts_with(b"+++ ")
        || line.starts_with(b"new file")
        || line.starts_with(b"deleted file")
        || line.starts_with(b"rename ")
        || line.starts_with(b"similarity")
        || line.starts_with(b"old mode")
        || line.starts_with(b"new mode")
}

/// A unified diff: keep every file and hunk header so the reader gets a complete
/// map of what changed and where; drop the bulk of the +/- lines first.
fn diff_cut(input: &[u8], budget: usize, opts: &Options) -> Vec<u8> {
    let lines = lines_of(input);
    let mut keep = vec![false; lines.len()];
    for (index, line) in lines.iter().enumerate() {
        if is_diff_header(line) {
            keep[index] = true;
        }
    }
    let mut out = select_and_seal(&lines, &keep);
    if text::estimate_tokens(&out) <= budget {
        return out;
    }
    // Too big: keep only the file and hunk headers - the map, without detail.
    let mut keep = vec![false; lines.len()];
    for (index, line) in lines.iter().enumerate() {
        if line.starts_with(b"diff --git") || line.starts_with(b"@@") {
            keep[index] = true;
        }
    }
    out = select_and_seal(&lines, &keep);
    if text::estimate_tokens(&out) <= budget {
        return out;
    }
    generic_cut(input, budget, opts)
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
    fn marker_names_the_line_range() {
        let mut src = String::new();
        for i in 0..600 {
            src.push_str(&format!("line {i} lorem ipsum dolor sit amet consectetur\n"));
        }
        let out = slim(src.as_bytes(), Flags::default(), &opts());
        assert_eq!(out.mode, Mode::Lossy);
        let text = String::from_utf8_lossy(&out.bytes);
        assert!(text.contains("lines elided (lines "), "marker must name the range: {text}");
        assert!(text.contains("tokens)"));
    }

    #[test]
    fn one_huge_line_is_char_truncated() {
        let src = "x".repeat(6000);
        let out = slim(src.as_bytes(), Flags::default(), &opts());
        assert_eq!(out.mode, Mode::Lossy);
        let text = String::from_utf8_lossy(&out.bytes);
        assert!(text.contains("chars elided"), "single long line must be truncated: {text}");
        assert!(text.starts_with("x"));
        assert!(text.trim_end().ends_with('x'));
    }

    #[test]
    fn a_huge_line_is_truncated_alongside_other_lines() {
        // A packed record followed by a blank line, a status line, or both is a
        // common shell output; the over-long line must still be cut, not passed
        // through whole just because other lines accompany it.
        for suffix in ["\n", "\n\n", "\nDone.\n", "\nshort second\n"] {
            let src = format!("{}{suffix}", "x".repeat(6000));
            let out = slim(src.as_bytes(), Flags::default(), &opts());
            assert_eq!(out.mode, Mode::Lossy, "suffix {suffix:?} must still shrink");
            let text = String::from_utf8_lossy(&out.bytes);
            assert!(text.contains("chars elided"), "suffix {suffix:?} must truncate: {text}");
            assert!(
                out.bytes.len() < src.len() / 2,
                "suffix {suffix:?} must be far smaller than input ({} vs {})",
                out.bytes.len(),
                src.len()
            );
        }
    }

    #[test]
    fn a_huge_line_with_many_short_tails_is_truncated() {
        let mut src = "y".repeat(6000);
        for i in 0..50 {
            src.push_str(&format!("\ntail line {i}"));
        }
        let out = slim(src.as_bytes(), Flags::default(), &opts());
        assert_eq!(out.mode, Mode::Lossy);
        let text = String::from_utf8_lossy(&out.bytes);
        assert!(text.contains("chars elided"), "the long line must be truncated: {text}");
        assert!(out.bytes.len() < 1500, "result must be far smaller, got {}", out.bytes.len());
    }

    #[test]
    fn a_char_cut_is_marked_for_archiving() {
        let src = "x".repeat(6000);
        let out = slim(src.as_bytes(), Flags::default(), &opts());
        assert_eq!(out.mode, Mode::Lossy);
        assert!(out.char_cut, "a character-level cut must be marked so the caller archives it");
    }

    #[test]
    fn a_line_only_fold_is_not_marked_as_char_cut() {
        let mut src = String::new();
        for i in 0..600 {
            src.push_str(&format!("line {i} lorem ipsum dolor sit amet consectetur\n"));
        }
        let out = slim(src.as_bytes(), Flags::default(), &opts());
        assert_eq!(out.mode, Mode::Lossy);
        assert!(!out.char_cut, "whole-line elision stays recoverable by a narrower re-read");
    }

    #[test]
    fn a_huge_line_swallowed_by_a_gap_is_not_a_char_cut() {
        // The huge line sits far outside the protected head/tail, so the line gap
        // drops it whole: no "chars elided" reaches the model, and nothing needs
        // archiving - a narrower re-read can fetch that line.
        let mut lines: Vec<String> = (1..=600).map(|i| format!("line {i} ok")).collect();
        lines[299] = format!("HUGE {}", "Z".repeat(900));
        let src = lines.join("\n") + "\n";
        let out = slim(
            src.as_bytes(),
            Flags::default(),
            &Options { threshold_tokens: 200, head_lines: 2, tail_lines: 1, ..opts() },
        );
        assert_eq!(out.mode, Mode::Lossy);
        assert!(!out.char_cut, "a line the gap swallowed needs no archive");
        assert!(!String::from_utf8_lossy(&out.bytes).contains("chars elided"));
    }

    #[test]
    fn char_cut_keeps_line_numbers_true() {
        // 40 lines, the fifth a 900-char record. The cut marker must not add
        // newlines: the gap must name only lines that exist in the input.
        let mut lines: Vec<String> = (1..=40).map(|i| format!("line {i} aaaaaaaaaaaaaaaaaaaa")).collect();
        lines[4] = format!("HUGE {}", "Z".repeat(900));
        let src = lines.join("\n") + "\n";
        let out = slim(
            src.as_bytes(),
            Flags::default(),
            &Options { threshold_tokens: 200, head_lines: 6, tail_lines: 1, ..opts() },
        );
        assert_eq!(out.mode, Mode::Lossy);
        assert!(out.char_cut);
        let text = String::from_utf8_lossy(&out.bytes);
        let at = text.find("lines ").unwrap_or_else(|| panic!("no gap marker in: {text}"));
        let rest = &text[at + 6..];
        let range = rest.split(')').next().unwrap_or(rest).split(',').next().unwrap_or(rest);
        let nums: Vec<usize> = range
            .split(|c: char| !c.is_ascii_digit())
            .filter(|s| !s.is_empty())
            .filter_map(|s| s.parse::<usize>().ok())
            .collect();
        assert!(!nums.is_empty(), "gap marker must name a range: {text}");
        assert!(nums.iter().all(|n| *n <= 40 && *n >= 1), "line numbers must stay real: {text}");
    }

    #[test]
    fn diff_keeps_every_hunk_header() {
        let mut src = String::new();
        for file in 0..20 {
            src.push_str(&format!("diff --git a/f{file}.rs b/f{file}.rs\nindex 000..111\n--- a/f{file}.rs\n+++ b/f{file}.rs\n"));
            src.push_str(&format!("@@ -1,3 +1,3 @@\n context {file}\n-old {file}\n+new {file}\n"));
            for k in 0..30 {
                src.push_str(&format!("+padding line {k} for file {file} with some filler text\n"));
            }
        }
        let out = slim(src.as_bytes(), Flags::default(), &Options { threshold_tokens: 6000, ..opts() });
        assert_eq!(out.mode, Mode::Lossy);
        let text = String::from_utf8_lossy(&out.bytes);
        assert_eq!(text.matches("diff --git").count(), 20, "every file header survives");
        assert_eq!(text.matches("@@ -1,3").count(), 20, "every hunk header survives");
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
        assert!(out.char_cut, "a single-line JSON structural cut must be archived");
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
