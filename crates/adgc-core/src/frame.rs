//! Length-prefixed binary frames.
//!
//! `total:u32be | header_len:u16be | header(json) | payload(bytes)`
//!
//! The payload never enters JSON. That is deliberate: a JavaScript string may
//! carry a lone surrogate, `JSON.stringify` writes it as `\ud800`, and
//! `serde_json` refuses to parse an unpaired surrogate — the whole request would
//! die on a character the user cannot see. Keeping content in a byte field also
//! avoids the ~6x expansion of escaping non-ASCII text.

use std::io::{self, Read, Write};

/// Hard ceiling for one frame. Larger than any single archive block we allow.
pub const MAX_FRAME: usize = 512 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub header: Vec<u8>,
    pub payload: Vec<u8>,
}

impl Frame {
    pub fn new(header: Vec<u8>, payload: Vec<u8>) -> Self {
        Self { header, payload }
    }

    /// Parse the header as JSON. The caller owns the error type; this only
    /// reports that the bytes were not a JSON value.
    pub fn header_json(&self) -> Option<serde_json::Value> {
        serde_json::from_slice(&self.header).ok()
    }
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_string())
}

pub fn write_frame<W: Write>(w: &mut W, header: &[u8], payload: &[u8]) -> io::Result<()> {
    let hlen = header.len();
    if hlen > u16::MAX as usize {
        return Err(invalid("frame header exceeds 65535 bytes"));
    }
    let total = 2usize
        .checked_add(hlen)
        .and_then(|v| v.checked_add(payload.len()))
        .ok_or_else(|| invalid("frame size overflow"))?;
    if total > MAX_FRAME {
        return Err(invalid("frame exceeds the size ceiling"));
    }
    let mut out = Vec::with_capacity(4 + total);
    out.extend_from_slice(&(total as u32).to_be_bytes());
    out.extend_from_slice(&(hlen as u16).to_be_bytes());
    out.extend_from_slice(header);
    out.extend_from_slice(payload);
    w.write_all(&out)?;
    w.flush()
}

/// Read one frame. `Ok(None)` means the peer closed the pipe cleanly.
pub fn read_frame<R: Read>(r: &mut R) -> io::Result<Option<Frame>> {
    let mut len = [0u8; 4];
    let mut filled = 0usize;
    while filled < 4 {
        match r.read(&mut len[filled..]) {
            Ok(0) => {
                return if filled == 0 {
                    Ok(None)
                } else {
                    Err(invalid("truncated frame length"))
                }
            }
            Ok(n) => filled += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    let total = u32::from_be_bytes(len) as usize;
    if total < 2 || total > MAX_FRAME {
        return Err(invalid("frame length out of range"));
    }
    let mut body = vec![0u8; total];
    r.read_exact(&mut body)?;
    let hlen = u16::from_be_bytes([body[0], body[1]]) as usize;
    if hlen > total - 2 {
        return Err(invalid("frame header length exceeds frame body"));
    }
    let header = body[2..2 + hlen].to_vec();
    let payload = body[2 + hlen..].to_vec();
    Ok(Some(Frame { header, payload }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let mut buf = Vec::new();
        write_frame(&mut buf, br#"{"id":1}"#, &[0xff, 0x00, 0x41]).unwrap();
        let frame = read_frame(&mut buf.as_slice()).unwrap().unwrap();
        assert_eq!(frame.header, br#"{"id":1}"#);
        assert_eq!(frame.payload, vec![0xff, 0x00, 0x41]);
        assert!(read_frame(&mut buf.as_slice()).unwrap().is_some());
        let mut empty: &[u8] = &[];
        assert!(read_frame(&mut empty).unwrap().is_none());
    }

    #[test]
    fn rejects_oversized_header_field() {
        let mut buf = Vec::new();
        buf.extend_from_slice(&8u32.to_be_bytes());
        buf.extend_from_slice(&9u16.to_be_bytes());
        buf.extend_from_slice(&[1, 2, 3, 4, 5, 6]);
        assert!(read_frame(&mut buf.as_slice()).is_err());
    }

    #[test]
    fn payload_survives_lone_surrogate_bytes() {
        // A UTF-16 lone surrogate encoded as CESU-8 is not valid UTF-8; the frame
        // layer must not care.
        let mut buf = Vec::new();
        write_frame(&mut buf, b"{}", &[0xed, 0xa0, 0x80]).unwrap();
        let frame = read_frame(&mut buf.as_slice()).unwrap().unwrap();
        assert_eq!(frame.payload, vec![0xed, 0xa0, 0x80]);
    }
}
