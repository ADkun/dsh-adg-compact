//! Cheap, deterministic shape detection.
//!
//! The point is not to be clever: a wrong guess costs compression ratio, never
//! correctness, because every lossy pass keeps the head, the tail, and anything
//! that looks like a failure.

use crate::text;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shape {
    Json,
    JsonLines,
    Diff,
    Log,
    Code,
    Generic,
}

const LOG_MARKERS: [&[u8]; 10] = [
    b"ERROR", b"WARN", b"INFO", b"DEBUG", b"TRACE", b"error:", b"warning:", b"panic", b"stderr", b"traceback",
];

const CODE_MARKERS: [&[u8]; 9] = [
    b"fn ", b"function ", b"def ", b"class ", b"impl ", b"import ", b"const ", b"#include", b"=>",
];

fn contains_any(haystack: &[u8], needles: &[&[u8]]) -> bool {
    needles.iter().any(|needle| memchr::memmem::find(haystack, needle).is_some())
}

fn count_any(haystack: &[&[u8]], needles: &[&[u8]]) -> usize {
    haystack.iter().filter(|line| contains_any(line, needles)).count()
}

pub fn detect(input: &[u8]) -> Shape {
    let trimmed_start = input
        .iter()
        .position(|b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
        .and_then(|i| input.get(i..))
        .unwrap_or(&[]);

    if matches!(trimmed_start.first().copied(), Some(b'{') | Some(b'[')) {
        if serde_json::from_slice::<serde_json::Value>(trimmed_start).is_ok() {
            return Shape::Json;
        }
    }

    let starts = text::line_starts(input);
    let total = text::line_count(&starts);
    if total == 0 {
        return Shape::Generic;
    }
    let mut lines: Vec<&[u8]> = Vec::with_capacity(total);
    for index in 0..total {
        let body = text::line_body(text::line_at(input, &starts, index));
        if !body.is_empty() {
            lines.push(body);
        }
    }
    if lines.is_empty() {
        return Shape::Generic;
    }

    // JSON Lines: every sampled line parses on its own.
    if lines.len() >= 2 && lines.len() >= total / 2 {
        let sample = lines.len().min(8);
        let parsed = lines
            .iter()
            .take(sample)
            .filter(|line| serde_json::from_slice::<serde_json::Value>(line).is_ok())
            .count();
        if parsed == sample && contains_any(lines.first().copied().unwrap_or(&[]), &[b"{"]) {
            return Shape::JsonLines;
        }
    }

    if lines
        .iter()
        .any(|line| line.starts_with(b"diff --git") || line.starts_with(b"@@ "))
    {
        return Shape::Diff;
    }

    if lines.len() >= 6 {
        let loggy = count_any(&lines, &LOG_MARKERS);
        let stamped = lines
            .iter()
            .filter(|line| {
                // 2024-05-01T12:00:00  |  12:00:00  |  [12:00:00]
                line.iter().take(4).all(|b| b.is_ascii_digit())
                    || line.starts_with(b"[") && line.get(1).map(|b| b.is_ascii_digit()).unwrap_or(false)
            })
            .count();
        if (loggy + stamped) * 4 >= lines.len() {
            return Shape::Log;
        }
    }

    if contains_any(trimmed_start, &CODE_MARKERS) || count_any(&lines, &CODE_MARKERS) * 5 >= lines.len() {
        return Shape::Code;
    }

    Shape::Generic
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_json() {
        assert_eq!(detect(br#"{"a":1,"b":[1,2]}"#), Shape::Json);
    }

    #[test]
    fn detects_jsonl() {
        let src = b"{\"a\":1}\n{\"a\":2}\n{\"a\":3}\n";
        assert_eq!(detect(src), Shape::JsonLines);
    }

    #[test]
    fn detects_log() {
        let mut src = String::new();
        for i in 0..20 {
            src.push_str(&format!("2024-05-01T12:00:{:02} INFO worker {} ready\n", i, i));
        }
        assert_eq!(detect(src.as_bytes()), Shape::Log);
    }

    #[test]
    fn detects_code() {
        let src = b"import fs from 'node:fs'\nfunction main() {\n  return 1\n}\n";
        assert_eq!(detect(src), Shape::Code);
    }

    #[test]
    fn falls_back_to_generic() {
        assert_eq!(detect(b"hello there\ngeneral kenobi\n"), Shape::Generic);
    }

    #[test]
    fn empty_is_generic() {
        assert_eq!(detect(b""), Shape::Generic);
    }
}
