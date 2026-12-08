//! Pure transformations for dsh-adg-compact.
//!
//! Nothing here performs IO, allocates a thread, or reads the clock: every entry
//! point is a function of its arguments alone. That property is what lets the
//! same code serve a DSH plugin, a future wire adapter, and a test harness.
//!
//! Byte-first: text arrives as `&[u8]`, is never re-encoded, and is never
//! assumed to be UTF-8. Where a character boundary is required we decode with
//! `str::from_utf8` and fall back to byte arithmetic when it fails, so a lone
//! surrogate or a truncated multi-byte sequence degrades the *result*, never the
//! process.

#![deny(clippy::unwrap_used, clippy::expect_used, clippy::indexing_slicing, clippy::panic)]

pub mod frame;
pub mod plan;
pub mod prompt;
pub mod shape;
pub mod slim;
pub mod text;

pub use frame::{read_frame, write_frame, Frame, MAX_FRAME};
pub use plan::{compute, Node, Plan};
pub use slim::{slim, Flags as SlimFlags, Mode as SlimMode, Options as SlimOptions, Outcome as SlimOutcome};
