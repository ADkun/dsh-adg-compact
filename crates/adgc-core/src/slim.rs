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
        Self { threshold_tokens: 8192, head_lines: 30, tail_lines: 15 }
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
/// Rough token cost of one "… N lines elided …" marker, charged against the savings
/// of the run it replaces so a run that does not beat its own marker is left alone.
const GAP_MARKER_TOKENS: usize = 16;
/// More dropped-run markers than this read as shredding: fall back to one head/tail cut.
const FRAGMENT_LIMIT: usize = 32;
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

    let (lossless, origin) = lossless(input);
    let lossless_tokens = text::estimate_tokens(&lossless);
    if lossless_tokens <= opts.threshold_tokens {
        if lossless == input {
            return untouched(Mode::None);
        }
        return Outcome { mode: Mode::Lossless, bytes: lossless, original_tokens, result_tokens: lossless_tokens, char_cut: false };
    }

    let (head, tail) = split_stderr(&lossless);
    // The head lines are a prefix of the lossless output; carry their original-line map so
    // any gap cut here can name the stored original's line numbers, not the normalized ones.
    let head_origin: Vec<(usize, usize)> = origin.iter().copied().take(lines_of(&head).len()).collect();
    // A "[stderr]" block is normally kept whole, but a huge one must not blow the
    // budget by itself: cap it (errors first, then head/tail) to half the threshold.
    let tail = tail.map(|bytes| {
        if text::estimate_tokens(&bytes) > opts.threshold_tokens / 2 {
            let tail_lines = lines_of(&bytes);
            let mut locked = vec![false; tail_lines.len()];
            for (index, line) in tail_lines.iter().enumerate() {
                if is_error_line(line) {
                    mark_with_context(&mut locked, index);
                }
            }
            let out = trim(&tail_lines, &locked, 0, 0, opts.threshold_tokens / 2, None);
            // A stderr tail that is nearly all error lines cannot be trimmed by keeping
            // them; fall back to a coarse head/tail so the tail still fits its budget.
            if text::estimate_tokens(&out) <= opts.threshold_tokens / 2 && count_markers(&out) <= FRAGMENT_LIMIT {
                out
            } else {
                generic_cut(&bytes, opts.threshold_tokens / 2, opts, None)
            }
        } else {
            bytes
        }
    });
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
        _ => match long_line_cut(&head, Some(head_origin.as_slice())) {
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

    let mut out = cut(&head, budget, shape, opts, Some(&head_origin));
    if let Some(tail) = tail.as_ref() {
        out.extend_from_slice(STDERR_MARKER);
        out.extend_from_slice(tail);
    }

    let result_tokens = text::estimate_tokens(&out);
    if result_tokens > opts.threshold_tokens || result_tokens >= original_tokens {
        // Over the threshold (e.g. a wide JSON dump or a single packed record the line
        // cutters cannot shape) or no real shrink: fall back to a character cut so the
        // model is never handed more than the threshold.
        // line to drop, so the line cutters above cannot shrink it. Fall back to
        // a character-level head/tail slice so it is never passed through whole.
        if let Some(truncated) = long_line_cut(&head, Some(head_origin.as_slice())) {
            let mut rebuilt = truncated;
            if let Some(tail) = tail.as_ref() {
                rebuilt.extend_from_slice(STDERR_MARKER);
                rebuilt.extend_from_slice(tail);
            }
            let tokens = text::estimate_tokens(&rebuilt);
            if tokens < result_tokens {
                return Outcome { mode: Mode::Lossy, bytes: rebuilt, original_tokens, result_tokens: tokens, char_cut: true };
            }
        }
        // Last resort: a coarse head/tail cut of what we built guarantees the model is
        // not handed more than the threshold (e.g. an error-dense block the fine stage
        // could not drop). The archived original still holds every line.
        let forced = generic_cut(&out, opts.threshold_tokens, opts, None);
        let forced_tokens = text::estimate_tokens(&forced);
        if forced_tokens < result_tokens {
            return Outcome { mode: Mode::Lossy, bytes: forced, original_tokens, result_tokens: forced_tokens, char_cut: false };
        }
        return untouched(Mode::None);
    }
    // Only claim a char-level cut when the output really carries the char marker:
    // a cut line later swallowed whole by a line gap no longer needs archiving.
    let char_cut = (char_cut && has_marker(&out, b"chars elided")) || single_line_json;
    Outcome { mode: Mode::Lossy, bytes: out, original_tokens, result_tokens, char_cut }
}

// ---------------------------------------------------------------- lossless --

fn lossless(input: &[u8]) -> (Vec<u8>, Vec<(usize, usize)>) {
    let starts = text::line_starts(input);
    let total = text::line_count(&starts);
    let mut lines: Vec<Vec<u8>> = Vec::with_capacity(total);
    for index in 0..total {
        let body = text::line_body(text::line_at(input, &starts, index));
        lines.push(strip_controls(body));
    }

    let mut out: Vec<u8> = Vec::with_capacity(input.len());
    // One entry per OUTPUT (lossless) line: the range of ORIGINAL 1-based lines it stands
    // for. A plain line is (i,i); a folded repeat or a merged blank run covers a span. This
    // is what lets a gap name the STORED original's line numbers, not the normalized
    // buffer's, so `unfold from_line/to_line` cuts the right slice of the archived block.
    let mut origin: Vec<(usize, usize)> = Vec::new();
    let mut blank_run = 0usize;
    let mut index = 0usize;
    while index < lines.len() {
        let line = lines.get(index).cloned().unwrap_or_default();
        if line.is_empty() {
            blank_run += 1;
            if blank_run == 1 {
                out.push(b'\n');
                origin.push((index + 1, index + 1));
            } else if let Some(last) = origin.last_mut() {
                last.1 = index + 1;
            }
            index += 1;
            continue;
        }
        blank_run = 0;
        let mut run = 1usize;
        while lines.get(index + run) == Some(&line) {
            run += 1;
        }
        if run >= 3 {
            out.extend_from_slice(&line);
            let mut note = String::new();
            let _ = write!(note, "  (repeated {run} times)");
            out.extend_from_slice(note.as_bytes());
            out.push(b'\n');
            origin.push((index + 1, index + run));
        } else {
            for offset in 0..run {
                out.extend_from_slice(&line);
                out.push(b'\n');
                origin.push((index + 1 + offset, index + 1 + offset));
            }
        }
        index += run;
    }

    if serde_json::from_slice::<serde_json::Value>(&out).is_ok() {
        if let Ok(compact) = serde_json::to_vec(&serde_json::from_slice::<serde_json::Value>(&out).unwrap_or(serde_json::Value::Null)) {
            if compact.len() < out.len() {
                return (compact, vec![(1, total.max(1))]);
            }
        }
    }
    // Keep the origin map exactly aligned with the output line count the cutters will see.
    let n = lines_of(&out).len();
    while origin.len() < n {
        let last = origin.last().copied().unwrap_or((1, 1));
        origin.push(last);
    }
    origin.truncate(n);
    (out, origin)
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

fn cut(head: &[u8], budget: usize, shape: Shape, opts: &Options, origin: Option<&[(usize, usize)]>) -> Vec<u8> {
    match shape {
        Shape::Json => json_cut(head, budget, opts).unwrap_or_else(|| generic_cut(head, budget, opts, origin)),
        Shape::JsonLines => jsonl_cut(head, budget, opts, origin),
        Shape::Code => code_cut(head, budget, opts, origin),
        Shape::Log => log_cut(head, budget, opts, origin),
        Shape::Diff => diff_cut(head, budget, opts, origin),
        Shape::Table => table_cut(head, budget, opts, origin),
        _ => generic_cut(head, budget, opts, origin),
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
fn push_gap(out: &mut Vec<u8>, elided: usize, tokens: usize, origin: Option<(usize, usize)>) {
    if elided == 0 {
        return;
    }
    // The count shown is the ORIGINAL line count the range covers when the origin map is
    // present (folded repeats / merged blanks make it larger than the dropped output-line
    // count), so "N lines elided" matches from_line..to_line; else the raw dropped count.
    let shown = match origin {
        Some((first, last)) => last.saturating_sub(first) + 1,
        None => elided,
    };
    let mut note = String::new();
    if shown == 1 {
        let _ = write!(note, "… 1 line elided");
    } else {
        let _ = write!(note, "… {shown} lines elided");
    }
    // Two descriptor forms: "L:<origFirst>:<origLast>:<tokens>" when the dropped output
    // lines map to real lines of the STORED original (a from_line/to_line handle is then
    // exact), else "B:<tokens>" (block-only - the buffer was derived, so line numbers
    // would drift). Private-use delimiters survive the byte payload and JSON strings.
    match origin {
        Some((first, last)) => {
            let _ = write!(note, " \u{E000}L:{first}:{last}:{tokens}\u{E001} …\n");
        }
        None => {
            let _ = write!(note, " \u{E000}B:{tokens}\u{E001} …\n");
        }
    }
    out.extend_from_slice(note.as_bytes());
}

/// The stored-original line range covered by the dropped output lines [start, end), or
/// None when the source map is absent or does not cover that span (fall back to block-only).
fn origin_range(origin: Option<&[(usize, usize)]>, start: usize, end: usize) -> Option<(usize, usize)> {
    let o = origin?;
    if end <= start {
        return None;
    }
    let first = o.get(start)?.0;
    let last = o.get(end - 1)?.1;
    Some((first, last))
}

fn gap_tokens(lines: &[&[u8]], from: usize, to: usize) -> usize {
    (from..to).filter_map(|i| lines.get(i)).map(|line| text::estimate_tokens(line)).sum()
}

fn seal(lines: &[&[u8]], keep_head: usize, keep_tail: usize, origin: Option<&[(usize, usize)]>) -> Vec<u8> {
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
        push_gap(&mut out, elided, gap_tokens(lines, head, total - tail), origin_range(origin, head, total - tail));
    }
    for index in (total - tail)..total {
        if let Some(line) = lines.get(index) {
            push_line(&mut out, line);
        }
    }
    out
}

fn generic_cut(input: &[u8], budget: usize, opts: &Options, origin: Option<&[(usize, usize)]>) -> Vec<u8> {
    let lines = lines_of(input);
    let total = lines.len();
    if total == 0 {
        return Vec::new();
    }
    // Keep a head and a tail in the configured ratio (default 30:15 = 2:1), grown
    // together as large as the budget allows: the fallback exists to keep the most
    // lines it can, not the fewest.
    let (unit_head, unit_tail) = reduced_ratio(opts.head_lines, opts.tail_lines);
    let per = unit_head + unit_tail;
    let cap = if per == 0 { 1 } else { (total / per).max(1) };
    // Never start at zero: a single over-budget line must survive whole (the outer
    // pass falls back to a character cut) rather than be elided into a bare gap.
    let mut lo = 1usize;
    let mut hi = cap.max(1);
    while lo < hi {
        let mid = (lo + hi + 1) / 2;
        let out = seal(&lines, mid * unit_head, mid * unit_tail, origin);
        if text::estimate_tokens(&out) <= budget {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    seal(&lines, lo * unit_head, lo * unit_tail, origin)
}

/// The configured head/tail counts reduced to their smallest whole ratio (30:15 ->
/// 2:1), so a head and a tail grow as scales of one unit.
fn reduced_ratio(head: usize, tail: usize) -> (usize, usize) {
    let a = head.max(1);
    let b = tail.max(1);
    let (mut x, mut y) = (a, b);
    while y != 0 {
        let t = x % y;
        x = y;
        y = t;
    }
    let g = x.max(1);
    (a / g, b / g)
}

/// Keep as many lines as possible while the sealed output stays within `budget`.
///
/// `locked` marks lines never dropped (an error line with its context, a code
/// skeleton, a diff's headers). The first `head` and last `tail` lines are anchors.
/// Everything else drops in contiguous runs, largest first, so the output loses the
/// fewest fragments; the one run that alone covers the deficit is only partly cut, so
/// its head survives and the note stays as full as the budget permits.
fn trim(lines: &[&[u8]], locked: &[bool], head: usize, tail: usize, budget: usize, origin: Option<&[(usize, usize)]>) -> Vec<u8> {
    let total = lines.len();
    if total == 0 {
        return Vec::new();
    }
    let tok: Vec<usize> = lines.iter().map(|line| text::estimate_tokens(*line)).collect();
    let mut prefix = vec![0usize; total + 1];
    for i in 0..total {
        prefix[i + 1] = prefix[i] + tok[i];
    }
    let total_tok = prefix[total];
    if total_tok <= budget {
        return select_and_seal(lines, &vec![true; total], origin);
    }
    let h = head.min(total);
    let t = tail.min(total - h);
    let is_locked = |i: usize| locked.get(i).copied().unwrap_or(false);
    let anchored = |i: usize| i < h || i + t >= total;

    let mut keep = vec![true; total];
    // Interior droppable runs (not locked, not an anchor), largest first. Dropping one
    // run costs one gap marker, so a run whose own tokens do not beat the marker is not
    // worth cutting and is left alone - that keeps a code file from exploding into
    // hundreds of "… elided …" lines that cost more than they save.
    let mut runs: Vec<(usize, usize, usize)> = Vec::new();
    let mut i = 0usize;
    while i < total {
        if !is_locked(i) && !anchored(i) {
            let s = i;
            while i < total && !is_locked(i) && !anchored(i) {
                i += 1;
            }
            runs.push((s, i, prefix[i] - prefix[s]));
        } else {
            i += 1;
        }
    }
    runs.sort_by(|a, b| b.2.cmp(&a.2));
    let mut out_tok = total_tok;
    for &(s, e, rt) in &runs {
        if out_tok <= budget {
            break;
        }
        let net = rt.saturating_sub(GAP_MARKER_TOKENS);
        if net == 0 {
            break;
        }
        if out_tok - budget >= net {
            for slot in keep.iter_mut().take(e).skip(s) {
                *slot = false;
            }
            out_tok -= net;
        } else {
            // This run alone covers the deficit: drop only a suffix, keep the head -
            // to a little under the budget so the gap marker's own tokens still fit.
            let target = budget.saturating_sub(GAP_MARKER_TOKENS + 32);
            let want = out_tok.saturating_sub(target) + GAP_MARKER_TOKENS;
            let mut shed = 0usize;
            let mut k = e;
            while k > s && shed < want {
                k -= 1;
                shed += tok[k];
                keep[k] = false;
            }
            break;
        }
    }
    let mut out = select_and_seal(lines, &keep, origin);
    // Marker bytes are only estimated above; verify and, if it is still over, drop the
    // next-largest kept run (then an anchor line) until it truly fits.
    let mut guard = total + 8;
    while text::estimate_tokens(&out) > budget && guard > 0 {
        guard -= 1;
        let mut best: Option<(usize, usize)> = None;
        let mut best_tok = 0usize;
        let mut j = 0usize;
        while j < total {
            if keep[j] && !is_locked(j) && !anchored(j) {
                let s = j;
                while j < total && keep[j] && !is_locked(j) && !anchored(j) {
                    j += 1;
                }
                let rt = prefix[j] - prefix[s];
                if rt.saturating_sub(GAP_MARKER_TOKENS) > best_tok {
                    best_tok = rt.saturating_sub(GAP_MARKER_TOKENS);
                    best = Some((s, j));
                }
            } else {
                j += 1;
            }
        }
        if let Some((s, e)) = best {
            let need = text::estimate_tokens(&out).saturating_sub(budget) + GAP_MARKER_TOKENS;
            let mut shed = 0usize;
            let mut k = e;
            while k > s && shed < need {
                k -= 1;
                shed += tok[k];
                keep[k] = false;
            }
        } else {
            let mut picked = None;
            let mut k = total.saturating_sub(t);
            while k < total {
                if keep[k] && !is_locked(k) {
                    picked = Some(k);
                    break;
                }
                k += 1;
            }
            if picked.is_none() {
                let mut k = h;
                while k > 0 {
                    k -= 1;
                    if keep[k] && !is_locked(k) {
                        picked = Some(k);
                        break;
                    }
                }
            }
            match picked {
                Some(k) => keep[k] = false,
                None => break,
            }
        }
        out = select_and_seal(lines, &keep, origin);
    }
    out
}

/// `trim`, but if the locked skeleton alone is already over `budget` the fine cut
/// cannot reach the threshold; fall back to a head/tail ratio cut so the result still
/// fits (a code file whose every brace line is skeleton cannot keep all of them).
fn trim_or_generic(input: &[u8], lines: &[&[u8]], locked: &[bool], budget: usize, opts: &Options, origin: Option<&[(usize, usize)]>) -> Vec<u8> {
    let out = trim(lines, locked, opts.head_lines, opts.tail_lines, budget, origin);
    // A shredded result (more than FRAGMENT_LIMIT "… elided …" islands) reads worse
    // than one continuous head/tail and wastes the budget on markers; fall back.
    if text::estimate_tokens(&out) <= budget && count_markers(&out) <= FRAGMENT_LIMIT {
        out
    } else {
        generic_cut(input, budget, opts, origin)
    }
}

/// How many "… elided …" markers an output carries (roughly one per dropped run).
fn count_markers(bytes: &[u8]) -> usize {
    let needle = b"elided";
    bytes.windows(needle.len()).filter(|window| *window == needle).count()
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

fn select_and_seal(lines: &[&[u8]], keep: &[bool], origin: Option<&[(usize, usize)]>) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut gap = 0usize;
    let mut gap_start = 0usize;
    let mut tokens = 0usize;
    for (index, line) in lines.iter().enumerate() {
        if keep.get(index).copied().unwrap_or(false) {
            if gap > 0 {
                push_gap(&mut out, gap, tokens, origin_range(origin, gap_start, index));
                gap = 0;
                tokens = 0;
            }
            push_line(&mut out, line);
        } else {
            if gap == 0 {
                gap_start = index;
            }
            gap += 1;
            tokens += text::estimate_tokens(line);
        }
    }
    if gap > 0 {
        push_gap(&mut out, gap, tokens, origin_range(origin, gap_start, lines.len()));
    }
    out
}

fn code_cut(input: &[u8], budget: usize, opts: &Options, origin: Option<&[(usize, usize)]>) -> Vec<u8> {
    let lines = lines_of(input);
    let mut locked = vec![false; lines.len()];
    for (index, line) in lines.iter().enumerate() {
        let indent = line.iter().take_while(|b| **b == b' ' || **b == b'\t').count();
        let shallow = indent <= 2;
        // Only true block boundaries are skeleton: treating every line that merely
        // contains "(" as structural shreds a file into hundreds of one-line runs,
        // which then cost more in gap markers than they save.
        let structural = shallow
            && !line.is_empty()
            && (line.ends_with(b"{") || line.starts_with(b"}") || line.starts_with(b"#"));
        if structural {
            locked[index] = true;
        }
        if is_error_line(line) {
            mark_with_context(&mut locked, index);
        }
    }
    trim_or_generic(input, &lines, &locked, budget, opts, origin)
}

fn log_cut(input: &[u8], budget: usize, opts: &Options, origin: Option<&[(usize, usize)]>) -> Vec<u8> {
    let lines = lines_of(input);
    let mut locked = vec![false; lines.len()];
    for (index, line) in lines.iter().enumerate() {
        // Error/warning lines are pinned with one line of context either side; the big
        // INFO gaps drop first. When pinning the errors would shred the output past
        // FRAGMENT_LIMIT the caller falls back to a continuous head/tail - the archived
        // original still holds every line, so unfold reaches any error that falls out.
        if is_error_line(line) {
            mark_with_context(&mut locked, index);
        }
    }
    let out = trim(&lines, &locked, 20, 20, budget, origin);
    if text::estimate_tokens(&out) <= budget && count_markers(&out) <= FRAGMENT_LIMIT {
        out
    } else {
        generic_cut(input, budget, opts, origin)
    }
}

fn jsonl_cut(input: &[u8], budget: usize, opts: &Options, origin: Option<&[(usize, usize)]>) -> Vec<u8> {
    let lines = lines_of(input);
    let mut locked = vec![false; lines.len()];
    for (index, line) in lines.iter().enumerate() {
        if is_error_line(line) {
            mark_with_context(&mut locked, index);
        }
    }
    trim_or_generic(input, &lines, &locked, budget, opts, origin)
}

/// Truncate each over-long line by characters, keeping a head and a tail and
/// marking the gap. Works on any input: a lone packed line, a packed line that
/// carries trailing status/blank lines, or several long lines in a batch.
///
/// The `C` marker carries the ORIGINAL 1-based line (from `origin`, the same map the
/// line cutters use) and the elided char range `[260, total-100)` inside that line,
/// measured on the line AS SHOWN (the lossless-normalized text). The archive keeps the
/// raw bytes, so the reader (unfold, char mode) re-normalizes the fetched line the same
/// way before slicing - then a page is exactly the characters head+page+tail reassemble.
fn has_marker(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|window| window == needle)
}

fn long_line_cut(input: &[u8], origin: Option<&[(usize, usize)]>) -> Option<Vec<u8>> {
    let text = std::str::from_utf8(input).ok()?;
    let mut changed = false;
    let mut out = String::with_capacity(text.len());
    for (index, line) in text.split('\n').enumerate() {
        if index > 0 {
            out.push('\n');
        }
        let total = line.chars().count();
        if total > 420 {
            let line_no = origin
                .and_then(|map| map.get(index))
                .map(|range| range.0)
                .unwrap_or(index + 1);
            let head: String = line.chars().take(260).collect();
            let tail: String = line.chars().skip(total - 100).collect();
            let elided = total - 260 - 100;
            let to = total - 100;
            out.push_str(&head);
            out.push_str(&format!("… {elided} chars elided \u{E000}C:{line_no}:260:{to}:{total}\u{E001} …"));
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

/// Rows of a uniform table: keep the header, then cut the body down to the budget
/// with the same keep-to-threshold pass everything else uses. A big table must truly
/// shrink, so it falls back to a head/tail cut when the header alone will not fit.
fn table_cut(input: &[u8], budget: usize, opts: &Options, origin: Option<&[(usize, usize)]>) -> Vec<u8> {
    let lines = lines_of(input);
    let total = lines.len();
    if total < 8 {
        return generic_cut(input, budget, opts, origin);
    }
    let mut locked = vec![false; total];
    let header = 2usize.min(total);
    for slot in locked.iter_mut().take(header) {
        *slot = true;
    }
    for (index, line) in lines.iter().enumerate() {
        if is_error_line(line) {
            mark_with_context(&mut locked, index);
        }
    }
    trim_or_generic(input, &lines, &locked, budget, opts, origin)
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
fn diff_cut(input: &[u8], budget: usize, opts: &Options, origin: Option<&[(usize, usize)]>) -> Vec<u8> {
    let lines = lines_of(input);
    let mut locked = vec![false; lines.len()];
    for (index, line) in lines.iter().enumerate() {
        // The map of every file and hunk header survives; the +/- bodies are what drop.
        if is_diff_header(line) {
            locked[index] = true;
        }
    }
    trim_or_generic(input, &lines, &locked, budget, opts, origin)
}

fn json_cut(input: &[u8], budget: usize, opts: &Options) -> Option<Vec<u8>> {
    let value: serde_json::Value = serde_json::from_slice(input).ok()?;
    let body = serde_json::to_vec(&shrink(&value, 0)).ok()?;
    if text::estimate_tokens(&body) <= budget {
        return Some(body);
    }
    // Structure alone could not reach the budget: fall back to a line-level cut
    // so the caller's threshold still holds.
    Some(generic_cut(&body, budget, opts, None))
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
                Value::String(format!("{head}… ({chars} chars)\u{E000}S:{chars}\u{E001}"))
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
                let more = items.len() - 15;
                out.push(Value::String(format!("… {more} more items \u{E000}I:{more}\u{E001} …")));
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
        assert!(text.contains("lines elided \u{E000}L:"), "marker must carry a line descriptor: {text}");
        assert!(text.contains("\u{E001} …"), "the descriptor is closed and followed by the marker tail: {text}");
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
    fn char_cut_marker_names_the_recoverable_char_range() {
        // One over-long line, 6000 chars on line 1: the marker must carry the
        // original line number and the elided char range [260, 5900), so unfold can
        // address a slice inside that single line and page it back under PTC.
        let src = "x".repeat(6000);
        let out = slim(src.as_bytes(), Flags::default(), &opts());
        assert_eq!(out.mode, Mode::Lossy);
        let text = String::from_utf8_lossy(&out.bytes);
        assert!(
            text.contains("\u{E000}C:1:260:5900:6000\u{E001}"),
            "char marker must carry the line and the elided char range: {text}"
        );
    }

    #[test]
    fn char_cut_marker_names_the_original_line() {
        // The huge line is the fifth: the char marker must name line 5, not its
        // position in any normalized buffer, so unfold fetches the right original line.
        let mut lines: Vec<String> = (1..=10).map(|i| format!("line {i} ok")).collect();
        lines[4] = "Z".repeat(900);
        let src = lines.join("\n") + "\n";
        let out = slim(
            src.as_bytes(),
            Flags::default(),
            &Options { threshold_tokens: 200, head_lines: 6, tail_lines: 3, ..opts() },
        );
        assert_eq!(out.mode, Mode::Lossy);
        let text = String::from_utf8_lossy(&out.bytes);
        assert!(
            text.contains("\u{E000}C:5:260:800:900\u{E001}"),
            "char marker must name the original line 5 with its elided range: {text}"
        );
    }

    #[test]
    fn char_cut_offsets_are_measured_on_the_normalized_line() {
        // The C range is measured on the line AS SHOWN (lossless-normalized); the reader
        // re-normalizes the raw archived line before slicing, so a page matches what the
        // model saw. This line's ANSI prefix is stripped, so it is 8000 chars, not 8009.
        let mut raw = String::new();
        raw.push('\u{1b}');
        raw.push_str("[31m");
        raw.push_str(&"0123456789".repeat(800));
        raw.push('\u{1b}');
        raw.push_str("[0m");
        let out = slim(raw.as_bytes(), Flags::default(), &Options { threshold_tokens: 200, head_lines: 2, tail_lines: 1, ..opts() });
        assert_eq!(out.mode, Mode::Lossy);
        assert!(out.char_cut);
        let text = String::from_utf8_lossy(&out.bytes);
        assert!(
            text.contains("\u{E000}C:1:260:7900:8000\u{E001}"),
            "char range is measured on the normalized line (8000 chars, ANSI stripped): {text}"
        );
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
        let open = "\u{E000}L:";
        let at = text.find(open).unwrap_or_else(|| panic!("no line descriptor in: {text}"));
        let rest = &text[at + open.len()..];
        let desc = rest.split('\u{E001}').next().unwrap_or(rest);
        let nums: Vec<usize> = desc.split(':').take(2).filter_map(|s| s.parse::<usize>().ok()).collect();
        assert_eq!(nums.len(), 2, "the line descriptor must name first and last: {text}");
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

    #[test]
    fn a_big_log_keeps_its_middle_error_and_lands_near_the_budget() {
        // 3,000 log lines with a single ERROR buried in the middle: the error must
        // survive, and the result must sit at or just under the threshold (keep as
        // much as the budget allows, not a tiny stub).
        let mut src = String::new();
        for i in 0..3000 {
            if i == 1500 {
                src.push_str("2024-05-01 12:00:00 ERROR disk full\n");
            } else {
                src.push_str(&format!("2024-05-01 12:00:{:02} INFO step {i} plain chatter text\n", i % 60));
            }
        }
        let options = Options { threshold_tokens: 400, head_lines: 20, tail_lines: 20 };
        let out = slim(src.as_bytes(), Flags::default(), &options);
        assert_eq!(out.mode, Mode::Lossy);
        let text = String::from_utf8_lossy(&out.bytes);
        assert!(text.contains("ERROR disk full"), "the buried error must survive: {text}");
        assert!(out.result_tokens <= 400, "must land at or under the threshold, got {}", out.result_tokens);
        assert!(out.result_tokens >= 200, "must keep to the threshold, not a stub, got {}", out.result_tokens);
    }

    #[test]
    fn repeated_short_lines_collapse_without_a_length_floor() {
        // The old rule skipped runs shorter than 8 bytes; a run of "---" must now fold.
        let mut src = String::new();
        for _ in 0..200 {
            src.push_str("---\n");
        }
        src.push_str("done\n");
        let out = slim(src.as_bytes(), Flags::default(), &Options { threshold_tokens: 5000, ..opts() });
        let text = String::from_utf8_lossy(&out.bytes);
        assert!(text.contains("repeated 200 times"), "short repeated lines must fold: {text}");
    }

    #[test]
    fn code_shape_lands_under_the_threshold() {
        let mut src = String::new();
        for i in 0..800 {
            src.push_str(&format!("fn f{i}() {{\n"));
            for j in 0..10 {
                src.push_str(&format!("    let v{j} = compute({j});\n"));
            }
            src.push_str("}\n");
        }
        let options = Options { threshold_tokens: 8192, head_lines: 30, tail_lines: 15 };
        let out = slim(src.as_bytes(), Flags::default(), &options);
        assert_eq!(out.mode, Mode::Lossy);
        assert!(out.result_tokens <= 8192, "a code file must fit the threshold, got {}", out.result_tokens);
    }

    #[test]
    fn table_shape_lands_under_the_threshold() {
        let mut src = String::from("id\tname\tvalue\n");
        for i in 0..2000 {
            src.push_str(&format!("{i}\trow{i}\tvalue-{i}-padding-text\n"));
        }
        let options = Options { threshold_tokens: 8192, head_lines: 30, tail_lines: 15 };
        let out = slim(src.as_bytes(), Flags::default(), &options);
        assert_eq!(out.mode, Mode::Lossy);
        assert!(out.result_tokens <= 8192, "a table must fit the threshold, got {}", out.result_tokens);
        assert!(out.result_tokens >= 4000, "a table must keep to the threshold, not collapse, got {}", out.result_tokens);
    }

    #[test]
    fn a_many_function_code_file_is_not_shredded() {
        let mut src = String::new();
        for i in 0..300 {
            src.push_str(&format!("fn f{i}() {{\n"));
            for j in 0..10 {
                src.push_str(&format!("    let v{j} = compute({j});\n"));
            }
            src.push_str("}\n");
        }
        let options = Options { threshold_tokens: 8192, head_lines: 30, tail_lines: 15 };
        let out = slim(src.as_bytes(), Flags::default(), &options);
        assert_eq!(out.mode, Mode::Lossy);
        assert!(out.result_tokens <= 8192, "must fit the threshold, got {}", out.result_tokens);
        let markers = String::from_utf8_lossy(&out.bytes).matches("elided").count();
        assert!(markers <= 40, "must not shred into hundreds of elided markers, got {}", markers);
    }

    #[test]
    fn a_wide_pretty_json_dump_lands_under_the_threshold() {
        let mut map = serde_json::Map::new();
        for i in 0..4000 {
            map.insert(format!("key_number_{i}"), serde_json::Value::String("v".repeat(40)));
        }
        let src = serde_json::to_vec_pretty(&serde_json::Value::Object(map)).unwrap();
        let options = Options { threshold_tokens: 8192, head_lines: 30, tail_lines: 15 };
        let out = slim(&src, Flags::default(), &options);
        assert!(out.result_tokens <= 8192, "a wide JSON dump must fit the threshold, got {}", out.result_tokens);
    }

    #[test]
    fn a_huge_stderr_tail_is_bounded() {
        let mut src = String::new();
        for i in 0..3000 {
            src.push_str(&format!("stdout line {i} visiting the parser\n"));
        }
        src.push_str("\n[stderr]\n");
        for i in 0..2000 {
            src.push_str(&format!("stderr line {i} some diagnostic chatter\n"));
        }
        let options = Options { threshold_tokens: 8192, head_lines: 30, tail_lines: 15 };
        let out = slim(src.as_bytes(), Flags::default(), &options);
        assert!(out.result_tokens <= 8192, "a huge stderr tail must be bounded, got {}", out.result_tokens);
    }

    #[test]
    fn an_error_dense_stderr_tail_is_bounded() {
        // A successful command whose stderr is almost entirely warning/error lines: the
        // locked errors cannot be trimmed row by row, so the tail must fall back to a
        // coarse cut - never handed back whole over the threshold.
        let mut src = String::new();
        for i in 0..100 {
            src.push_str(&format!("stdout line {i}\n"));
        }
        src.push_str("\n[stderr]\n");
        for i in 0..3000 {
            src.push_str(&format!("error diagnostic warning {i} failed\n"));
        }
        let options = Options { threshold_tokens: 8192, head_lines: 30, tail_lines: 15 };
        let out = slim(src.as_bytes(), Flags::default(), &options);
        assert!(out.result_tokens <= 8192, "dense stderr must be bounded, got {}", out.result_tokens);
    }

    #[test]
    fn a_table_over_the_threshold_is_trimmed_not_returned_whole() {
        let mut src = String::from("id\tname\tvalue\n");
        for i in 0..1000 {
            src.push_str(&format!("{i}\trow{i}\tvalue-{i}-padding-bits\n"));
        }
        let options = Options { threshold_tokens: 8192, head_lines: 30, tail_lines: 15 };
        let out = slim(src.as_bytes(), Flags::default(), &options);
        assert!(out.mode == Mode::Lossy, "an over-threshold table must be trimmed, not left whole");
        assert!(out.result_tokens <= 8192, "a table over the threshold must fit, got {}", out.result_tokens);
    }

}
