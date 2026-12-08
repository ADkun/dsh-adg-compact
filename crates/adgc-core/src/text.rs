//! Byte-level text utilities. No encoding assumptions, no panics.
//!
//! Rust's `String` must be valid UTF-8, but nothing that reaches this crate is
//! guaranteed to be: a tool may emit a truncated multi-byte sequence, a Windows
//! console may hand over CP936 bytes, and a JavaScript producer can smuggle a
//! lone surrogate through a lossy encode. Every function here therefore takes
//! `&[u8]` and treats UTF-8 as an optimisation, not a precondition.

/// Roughly how many model tokens this byte string costs.
///
/// The estimate is used for budgets only; the host's meter stays authoritative
/// wherever it is available. CJK counts near one token per character, Latin text
/// near one per 3.6 bytes, newlines are cheap.
pub fn estimate_tokens(bytes: &[u8]) -> usize {
    match std::str::from_utf8(bytes) {
        Ok(text) => {
            let mut acc = 0.0f64;
            for ch in text.chars() {
                acc += match ch {
                    '\n' => 0.30,
                    _ if is_cjk(ch) => 1.0,
                    _ if ch.is_ascii() => 0.27,
                    _ => 0.55,
                };
            }
            acc.ceil() as usize
        }
        // Undecodable bytes: charge per byte and stay conservative.
        Err(_) => bytes.len().saturating_mul(3) / 8,
    }
}

pub fn is_cjk(ch: char) -> bool {
    matches!(ch as u32,
        0x1100..=0x115F
        | 0x2E80..=0x303E
        | 0x3041..=0x33FF
        | 0x3400..=0x4DBF
        | 0x4E00..=0x9FFF
        | 0xA000..=0xA4CF
        | 0xAC00..=0xD7A3
        | 0xF900..=0xFAFF
        | 0xFE30..=0xFE4F
        | 0xFF00..=0xFF60
        | 0xFFE0..=0xFFE6
        | 0x20000..=0x3FFFD)
}

/// Byte offset of the first character of every line. Always begins with 0 and
/// ends with `len` as a sentinel so `starts[i + 1]` is the line's end.
pub fn line_starts(bytes: &[u8]) -> Vec<usize> {
    let mut starts = Vec::with_capacity(64);
    starts.push(0);
    for pos in memchr::memchr_iter(b'\n', bytes) {
        starts.push(pos + 1);
    }
    if *starts.last().unwrap_or(&0) != bytes.len() {
        starts.push(bytes.len());
    }
    starts
}

/// Slice one line including its terminator. Indices come from [`line_starts`].
pub fn line_at<'a>(bytes: &'a [u8], starts: &[usize], index: usize) -> &'a [u8] {
    let begin = starts.get(index).copied().unwrap_or(bytes.len());
    let end = starts.get(index + 1).copied().unwrap_or(bytes.len());
    bytes.get(begin..end).unwrap_or(&[])
}

/// Line without its trailing `\r\n`.
pub fn line_body(line: &[u8]) -> &[u8] {
    let mut end = line.len();
    while end > 0 {
        let last = line.get(end - 1).copied().unwrap_or(b' ');
        if last == b'\n' || last == b'\r' {
            end -= 1;
        } else {
            break;
        }
    }
    line.get(..end).unwrap_or(&[])
}

/// Decode when possible. Callers that need character boundaries use this and
/// fall back to byte arithmetic on `None`.
pub fn as_str(bytes: &[u8]) -> Option<&str> {
    std::str::from_utf8(bytes).ok()
}

/// Number of lines described by [`line_starts`] (sentinel excluded).
pub fn line_count(starts: &[usize]) -> usize {
    starts.len().saturating_sub(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_language_aware() {
        let latin = estimate_tokens(b"the quick brown fox jumps over the lazy dog");
        let cjk = estimate_tokens("缓存失效之后才允许改写前缀".as_bytes());
        assert!(latin > 10 && latin < 20, "latin={latin}");
        assert!(cjk >= 12 && cjk <= 16, "cjk={cjk}");
    }

    #[test]
    fn invalid_utf8_still_measures() {
        let n = estimate_tokens(&[0xed, 0xa0, 0x80, 0xff, 0xfe]);
        assert!(n > 0);
    }

    #[test]
    fn lines_are_bounded() {
        let src = b"a\nb\r\nc";
        let starts = line_starts(src);
        assert_eq!(line_count(&starts), 3);
        assert_eq!(line_at(src, &starts, 1), b"b\r\n");
        assert_eq!(line_body(line_at(src, &starts, 1)), b"b");
        assert_eq!(line_body(line_at(src, &starts, 2)), b"c");
    }

    #[test]
    fn empty_input_has_one_line() {
        let starts = line_starts(b"");
        assert_eq!(line_count(&starts), 0);
    }
}
