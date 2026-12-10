//! The archive: original bytes, their line offsets, and enough metadata to
//! answer "where did that come from".
//!
//! One directory holds everything:
//!
//! ```text
//! <root>/sessions.sqlite      metadata, sessions, line offsets
//! <root>/payload/ab/<block>.zst   compressed originals
//! ```
//!
//! Blocks are written payload-first, then the row. A crash in between leaves an
//! unreferenced file, never a row that points at nothing — [the fold
//! contract](../adgc-core/src/lib.rs) requires that an archive is durable before
//! the conversation is changed to depend on it.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};

pub const SCHEMA_VERSION: &str = "2";
const ZSTD_LEVEL: i32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    All,
    Lines,
    Range,
}

#[derive(Debug, Clone)]
pub struct Put {
    pub block_id: String,
    pub sha256: String,
    pub line_count: usize,
    pub raw_bytes: usize,
    pub stored_bytes: usize,
}

#[derive(Debug, Clone)]
pub struct Fetched {
    pub bytes: Vec<u8>,
    pub first_line: usize,
    pub total_lines: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Hit {
    pub block_id: String,
    pub line: usize,
    pub text: String,
    pub before: Vec<String>,
    pub after: Vec<String>,
    /// When the block was archived (Unix seconds). The caller orders and stamps hits
    /// with it so an outdated span is visibly older than a newer one.
    pub created_at: i64,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SearchPage {
    pub hits: Vec<Hit>,
    pub cursor: Option<String>,
    pub has_more: bool,
    pub scanned_blocks: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Stats {
    pub blocks: i64,
    pub sessions: i64,
    pub raw_bytes: i64,
    pub stored_bytes: i64,
}

pub struct Store {
    conn: Connection,
    root: PathBuf,
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Opaque, filesystem-safe identity for a session.
///
/// The host's session id is an arbitrary string (some builds rewrite it to
/// `h:session:<digest>`, and Windows forbids `:` in a path), so it is only ever
/// hashed — never parsed, never used as a name, never assumed to be a UUID.
pub fn session_key(raw_id: &str) -> String {
    let hash = blake3::hash(raw_id.as_bytes());
    hash.to_hex().chars().take(32).collect()
}

fn block_id_for(bytes: &[u8]) -> String {
    let hash = blake3::hash(bytes);
    let hex = hash.to_hex();
    format!("b{}", hex.chars().take(10).collect::<String>())
}

impl Store {
    pub fn open(root: impl AsRef<Path>) -> Result<Self> {
        let root = root.as_ref().to_path_buf();
        fs::create_dir_all(root.join("payload")).with_context(|| format!("create {}", root.display()))?;
        fs::create_dir_all(root.join("payload-spill")).with_context(|| format!("create spill {}", root.display()))?;
        let conn = Connection::open(root.join("sessions.sqlite")).context("open archive database")?;
        conn.pragma_update(None, "journal_mode", "WAL").ok();
        conn.pragma_update(None, "synchronous", "NORMAL").ok();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS sessions(
                hash TEXT PRIMARY KEY, raw_id TEXT NOT NULL,
                created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, alias_of TEXT);
             CREATE TABLE IF NOT EXISTS blocks(
                block_id TEXT PRIMARY KEY, session_hash TEXT NOT NULL, kind TEXT NOT NULL,
                created_at INTEGER NOT NULL, raw_bytes INTEGER NOT NULL, stored_bytes INTEGER NOT NULL,
                sha256 TEXT NOT NULL, first_line INTEGER NOT NULL, line_count INTEGER NOT NULL);
             CREATE INDEX IF NOT EXISTS blocks_session ON blocks(session_hash, created_at);
             CREATE INDEX IF NOT EXISTS blocks_created ON blocks(created_at, block_id);
             CREATE TABLE IF NOT EXISTS session_state(
                session_hash TEXT PRIMARY KEY, growth_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
             -- The composer's cumulative fold/trim counters. A separate table from
             -- session_state on purpose: growth is re-anchored and rewritten during a
             -- session, counters only ever go up. Sharing one blob would let either
             -- write clobber the other.
             CREATE TABLE IF NOT EXISTS session_stats(
                session_hash TEXT PRIMARY KEY, stats_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS tool_spill(
                block_id TEXT PRIMARY KEY, session_hash TEXT NOT NULL, kind TEXT NOT NULL,
                created_at INTEGER NOT NULL, raw_bytes INTEGER NOT NULL, stored_bytes INTEGER NOT NULL,
                sha256 TEXT NOT NULL, first_line INTEGER NOT NULL, line_count INTEGER NOT NULL);
             CREATE INDEX IF NOT EXISTS spill_created ON tool_spill(created_at, block_id);",
        )
        .context("create archive schema")?;
        conn.execute(
            "INSERT INTO meta(key, value) VALUES('schema', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![SCHEMA_VERSION],
        )
        .ok();
        Ok(Self { conn, root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Record the session so an orphan can be recognised later, and keep
    /// `last_seen` fresh for the archive listing.
    pub fn touch_session(&self, raw_id: &str) -> Result<()> {
        let key = session_key(raw_id);
        let stamp = now();
        self.conn
            .execute(
                "INSERT INTO sessions(hash, raw_id, created_at, last_seen) VALUES(?1, ?2, ?3, ?3)
                 ON CONFLICT(hash) DO UPDATE SET last_seen = ?3",
                params![key, raw_id, stamp],
            )
            .context("touch session")?;
        Ok(())
    }

    pub fn put(&self, session: &str, kind: &str, bytes: &[u8]) -> Result<Put> {
        self.insert_block("blocks", "payload", session, kind, bytes)
    }

    /// Store a tool-output original in the spill store: its own table and its own
    /// payload root, so it can be expired later without ever touching \`blocks\`.
    pub fn put_spill(&self, session: &str, bytes: &[u8]) -> Result<Put> {
        self.insert_block("tool_spill", "payload-spill", session, "tool", bytes)
    }

    fn insert_block(
        &self,
        table: &str,
        subroot: &str,
        session: &str,
        kind: &str,
        bytes: &[u8],
    ) -> Result<Put> {
        self.touch_session(session)?;
        let block_id = block_id_for(bytes);
        let sha256 = blake3::hash(bytes).to_hex().to_string();
        let starts = adgc_core::text::line_starts(bytes);
        let line_count = adgc_core::text::line_count(&starts);

        let compressed = zstd::encode_all(bytes, ZSTD_LEVEL).context("compress block")?;
        let dir = self.payload_dir_in(subroot, &block_id);
        fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
        let path = dir.join(format!("{block_id}.zst"));
        let tmp = dir.join(format!("{block_id}.tmp"));
        {
            let mut file = fs::File::create(&tmp).with_context(|| format!("create {}", tmp.display()))?;
            file.write_all(&compressed).context("write payload")?;
            file.sync_all().context("fsync payload")?;
        }
        fs::rename(&tmp, &path).with_context(|| format!("rename into {}", path.display()))?;

        let sql = format!(
            "INSERT OR REPLACE INTO {table}(block_id, session_hash, kind, created_at, raw_bytes, stored_bytes, sha256, first_line, line_count)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8)"
        );
        self.conn
            .execute(
                &sql,
                params![
                    block_id,
                    session_key(session),
                    kind,
                    now(),
                    bytes.len() as i64,
                    compressed.len() as i64,
                    sha256,
                    line_count as i64
                ],
            )
            .context("insert block")?;

        // No per-line index is written: fetch() recomputes offsets from the
        // decompressed bytes, and those rows cost seconds per put while making
        // the index 70x larger than the payload it described.

        Ok(Put {
            block_id,
            sha256,
            line_count,
            raw_bytes: bytes.len(),
            stored_bytes: compressed.len(),
        })
    }

    fn payload_dir_in(&self, subroot: &str, block_id: &str) -> PathBuf {
        let prefix: String = block_id.chars().skip(1).take(2).collect();
        self.root.join(subroot).join(prefix)
    }

    fn payload_path_in(&self, subroot: &str, block_id: &str) -> PathBuf {
        self.payload_dir_in(subroot, block_id).join(format!("{block_id}.zst"))
    }

    pub fn has(&self, block_id: &str) -> bool {
        self.payload_path_in("payload", block_id).is_file()
    }

    pub fn has_spill(&self, block_id: &str) -> bool {
        self.payload_path_in("payload-spill", block_id).is_file()
    }

    pub fn fetch(&self, block_id: &str, mode: Mode, from: usize, count: usize) -> Result<Fetched> {
        self.fetch_in("payload", block_id, mode, from, count)
    }

    pub fn fetch_spill(&self, block_id: &str, mode: Mode, from: usize, count: usize) -> Result<Fetched> {
        self.fetch_in("payload-spill", block_id, mode, from, count)
    }

    fn fetch_in(&self, subroot: &str, block_id: &str, mode: Mode, from: usize, count: usize) -> Result<Fetched> {
        let path = self.payload_path_in(subroot, block_id);
        if !path.is_file() {
            return Err(anyhow!("block_missing"));
        }
        let raw = fs::read(&path).with_context(|| format!("read {}", path.display()))?;
        let bytes = zstd::decode_all(raw.as_slice()).context("decompress block")?;
        let starts = adgc_core::text::line_starts(&bytes);
        let total = adgc_core::text::line_count(&starts);

        match mode {
            Mode::All => Ok(Fetched { bytes, first_line: 1, total_lines: total, truncated: false }),
            Mode::Lines => {
                let first = from.max(1);
                if first > total {
                    return Ok(Fetched { bytes: Vec::new(), first_line: first, total_lines: total, truncated: false });
                }
                let last = if count == 0 { total } else { (first + count - 1).min(total) };
                let begin = starts.get(first - 1).copied().unwrap_or(0);
                let end = starts.get(last).copied().unwrap_or(bytes.len());
                Ok(Fetched {
                    bytes: bytes.get(begin..end).unwrap_or(&[]).to_vec(),
                    first_line: first,
                    total_lines: total,
                    truncated: last < total,
                })
            }
            Mode::Range => {
                let begin = from.min(bytes.len());
                let end = if count == 0 { bytes.len() } else { (begin + count).min(bytes.len()) };
                Ok(Fetched {
                    bytes: bytes.get(begin..end).unwrap_or(&[]).to_vec(),
                    first_line: 1,
                    total_lines: total,
                    truncated: end < bytes.len(),
                })
            }
        }
    }

    pub fn search(&self, query: &str, context_lines: usize, cursor: Option<&str>, max_hits: usize) -> Result<SearchPage> {
        // ASCII-lowered on both sides: a model asking for "Error" should find
        // "error", and ASCII lowering never changes a byte's length (no ASCII
        // byte occurs inside a multi-byte UTF-8 sequence), so line numbers and
        // offsets measured on the lowered copy still address the original.
        let needle = query.as_bytes().to_ascii_lowercase();
        if needle.is_empty() {
            return Err(anyhow!("empty_query"));
        }
        let (after_block, after_line) = match cursor {
            Some(cursor) => match cursor.split_once(':') {
                Some((block, line)) => (Some(block.to_string()), line.parse::<usize>().unwrap_or(0)),
                None => (Some(cursor.to_string()), 0),
            },
            None => (None, 0),
        };

        let mut stmt = self
            .conn
            .prepare("SELECT block_id, created_at FROM blocks ORDER BY created_at ASC, block_id ASC")?;
        let blocks: Vec<(String, i64)> = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?
            .filter_map(std::result::Result::ok)
            .collect();
        drop(stmt);

        let mut hits: Vec<Hit> = Vec::new();
        let mut scanned = 0usize;
        let mut saw_after_cursor = after_block.is_none();
        let mut last_position: Option<(String, usize)> = None;

        'outer: for (block_id, created_at) in blocks {
            if !saw_after_cursor {
                match after_block.as_deref() {
                    Some(mark) if mark == block_id => saw_after_cursor = true,
                    _ => continue,
                }
            }
            let path = self.payload_path_in("payload", &block_id);
            let Ok(raw) = fs::read(&path) else { continue };
            let Ok(bytes) = zstd::decode_all(raw.as_slice()) else { continue };
            scanned += 1;
            let starts = adgc_core::text::line_starts(&bytes);
            let total = adgc_core::text::line_count(&starts);

            let lowered = bytes.to_ascii_lowercase();
            let mut offset = 0usize;
            while let Some(found) = memchr::memmem::find(lowered.get(offset..).unwrap_or(&[]), &needle) {
                let at = offset.saturating_add(found);
                let line = line_of(&starts, at);
                if !saw_after_cursor || (line <= after_line && after_block.as_deref() == Some(block_id.as_str())) {
                    offset = at.saturating_add(needle.len().max(1));
                    continue;
                }
                let before_from = line.saturating_sub(context_lines).max(1);
                let after_to = (line + context_lines).min(total);
                let mut before = Vec::new();
                for index in before_from..line {
                    before.push(String::from_utf8_lossy(adgc_core::text::line_body(adgc_core::text::line_at(&bytes, &starts, index - 1))).to_string());
                }
                let mut after = Vec::new();
                for index in (line + 1)..=after_to {
                    after.push(String::from_utf8_lossy(adgc_core::text::line_body(adgc_core::text::line_at(&bytes, &starts, index - 1))).to_string());
                }
                hits.push(Hit {
                    block_id: block_id.clone(),
                    line,
                    text: String::from_utf8_lossy(adgc_core::text::line_body(adgc_core::text::line_at(&bytes, &starts, line - 1))).to_string(),
                    before,
                    after,
                    created_at,
                });
                last_position = Some((block_id.clone(), line));
                if hits.len() >= max_hits {
                    break 'outer;
                }
                // One hit per line: a line repeating the query twice is still one
                // place to look, and resuming from the next line keeps the cursor
                // meaningful.
                offset = starts.get(line).copied().unwrap_or(bytes.len());
            }
        }

        let has_more = hits.len() >= max_hits;
        let cursor = if has_more {
            last_position.map(|(block, line)| format!("{block}:{line}"))
        } else {
            None
        };
        Ok(SearchPage { hits, cursor, has_more, scanned_blocks: scanned })
    }

    pub fn stats(&self) -> Result<Stats> {
        let blocks: i64 = self.conn.query_row("SELECT COUNT(*) FROM blocks", [], |row| row.get(0)).unwrap_or(0);
        let sessions: i64 = self.conn.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get(0)).unwrap_or(0);
        let raw_bytes: i64 = self.conn.query_row("SELECT COALESCE(SUM(raw_bytes),0) FROM blocks", [], |row| row.get(0)).unwrap_or(0);
        let stored_bytes: i64 = self.conn.query_row("SELECT COALESCE(SUM(stored_bytes),0) FROM blocks", [], |row| row.get(0)).unwrap_or(0);
        Ok(Stats { blocks, sessions, raw_bytes, stored_bytes })
    }

    pub fn block_session(&self, block_id: &str) -> Result<Option<String>> {
        let mut stmt = self.conn.prepare("SELECT session_hash FROM blocks WHERE block_id = ?1")?;
        let value = stmt.query_row(params![block_id], |row| row.get::<_, String>(0)).optional()?;
        Ok(value)
    }

    /// Read the persisted growth baseline for a session, if one was written.
    ///
    /// Keyed by the same opaque [`session_key`] the blocks use, so a session is
    /// one identity across its archive and its growth state.
    pub fn get_state(&self, session: &str) -> Result<Option<String>> {
        let mut stmt = self.conn.prepare("SELECT growth_json FROM session_state WHERE session_hash = ?1")?;
        let value = stmt
            .query_row(params![session_key(session)], |row| row.get::<_, String>(0))
            .optional()?;
        Ok(value)
    }

    /// Write (or replace) the growth baseline for a session.
    pub fn put_state(&self, session: &str, json: &str) -> Result<()> {
        self.touch_session(session)?;
        self.conn
            .execute(
                "INSERT INTO session_state(session_hash, growth_json, updated_at) VALUES(?1, ?2, ?3)
                 ON CONFLICT(session_hash) DO UPDATE SET growth_json = ?2, updated_at = ?3",
                params![session_key(session), json, now()],
            )
            .context("put session state")?;
        Ok(())
    }

    /// Read the persisted cumulative fold/trim counters for a session.
    pub fn get_stats(&self, session: &str) -> Result<Option<String>> {
        let mut stmt = self.conn.prepare("SELECT stats_json FROM session_stats WHERE session_hash = ?1")?;
        let value = stmt
            .query_row(params![session_key(session)], |row| row.get::<_, String>(0))
            .optional()?;
        Ok(value)
    }

    /// Write (or replace) the cumulative fold/trim counters for a session.
    pub fn put_stats(&self, session: &str, json: &str) -> Result<()> {
        self.touch_session(session)?;
        self.conn
            .execute(
                "INSERT INTO session_stats(session_hash, stats_json, updated_at) VALUES(?1, ?2, ?3)
                 ON CONFLICT(session_hash) DO UPDATE SET stats_json = ?2, updated_at = ?3",
                params![session_key(session), json, now()],
            )
            .context("put session stats")?;
        Ok(())
    }

    /// Every stored value of one session-state slot, newest first.
    ///
    /// The caller hydrates an in-memory view from this once per plugin load, so the
    /// composer can show an old Session's counters before that Session has seen a
    /// turn. The slot is a closed set, never caller-formatted SQL.
    pub fn list_state(&self, slot: &str, limit: usize) -> Result<Vec<(String, String)>> {
        let (table, column) = match slot {
            "growth" => ("session_state", "growth_json"),
            "stats" => ("session_stats", "stats_json"),
            other => return Err(anyhow!("unknown state slot {other}")),
        };
        let sql = format!(
            "SELECT s.raw_id, t.{column} FROM {table} t JOIN sessions s ON s.hash = t.session_hash
             ORDER BY t.updated_at DESC LIMIT ?1"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }
}

fn line_of(starts: &[usize], offset: usize) -> usize {
    match starts.binary_search(&offset) {
        Ok(index) => index + 1,
        Err(index) => index,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("adgc-store-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn put_and_fetch_round_trips() {
        let root = temp_root("roundtrip");
        let store = Store::open(&root).unwrap();
        let payload = b"alpha\nbeta\ngamma\n";
        let put = store.put("session-1", "tool", payload).unwrap();
        assert_eq!(put.line_count, 3);
        let all = store.fetch(&put.block_id, Mode::All, 0, 0).unwrap();
        assert_eq!(all.bytes, payload);
        let slice = store.fetch(&put.block_id, Mode::Lines, 2, 1).unwrap();
        assert_eq!(slice.bytes, b"beta\n");
        // The documented layout: payload/<two hex digits after the "b">/<id>.zst.
        // It is not the first two characters of the id: those start with the "b".
        let shard: String = put.block_id.chars().skip(1).take(2).collect();
        let file = root.join("payload").join(&shard).join(format!("{}.zst", put.block_id));
        assert!(file.is_file(), "a block lives at payload/<id after its b>/<id>.zst");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn session_keys_are_filesystem_safe() {
        let key = session_key("h:session:deadbeef");
        assert_eq!(key.len(), 32);
        assert!(key.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn search_returns_context_and_cursor() {
        let root = temp_root("search");
        let store = Store::open(&root).unwrap();
        let mut body = String::new();
        for i in 0..50 {
            body.push_str(&format!("row {i} needle here\n"));
        }
        store.put("s", "tool", body.as_bytes()).unwrap();
        let page = store.search("needle", 1, None, 3).unwrap();
        assert_eq!(page.hits.len(), 3);
        assert!(page.has_more);
        assert_eq!(page.hits.first().map(|h| h.line), Some(1));
        assert!(page.hits.first().map(|h| h.created_at).unwrap_or(0) > 0, "a hit carries when its block was archived");
        let cursor = page.cursor.unwrap();
        let next = store.search("needle", 1, Some(&cursor), 3).unwrap();
        assert_eq!(next.hits.first().map(|h| h.line), Some(4));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn search_ignores_ascii_case_and_keeps_line_numbers() {
        let root = temp_root("case");
        let store = Store::open(&root).unwrap();
        // Non-ASCII bytes sit above the needle so a length-changing lowercase
        // would move every line after them; the assertion pins that it does not.
        let body = "第一行 中文\nError: disk full\n第三行 中文\n";
        store.put("s", "tool", body.as_bytes()).unwrap();
        let page = store.search("error", 1, None, 5).unwrap();
        assert_eq!(page.hits.len(), 1);
        assert_eq!(page.hits.first().map(|h| h.line), Some(2));
        let before = page.hits.first().map(|hit| hit.before.clone()).unwrap_or_default();
        assert_eq!(before, vec!["第一行 中文".to_string()]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_block_reports_cleanly() {
        let root = temp_root("missing");
        let store = Store::open(&root).unwrap();
        assert!(store.fetch("bdeadbeef00", Mode::All, 0, 0).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn state_round_trips_and_replaces() {
        let root = temp_root("state");
        let store = Store::open(&root).unwrap();
        assert_eq!(store.get_state("s1").unwrap(), None);
        store.put_state("s1", "alpha").unwrap();
        assert_eq!(store.get_state("s1").unwrap().as_deref(), Some("alpha"));
        store.put_state("s1", "beta").unwrap();
        assert_eq!(store.get_state("s1").unwrap().as_deref(), Some("beta"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn stats_state_is_separate_from_growth_and_lists_newest_first() {
        let root = temp_root("stats-state");
        let store = Store::open(&root).unwrap();
        assert_eq!(store.get_stats("s1").unwrap(), None);
        store.put_state("s1", "growth-one").unwrap();
        store.put_stats("s1", "counters-one").unwrap();
        // Two slots, one session: writing one never replaces the other.
        assert_eq!(store.get_state("s1").unwrap().as_deref(), Some("growth-one"));
        assert_eq!(store.get_stats("s1").unwrap().as_deref(), Some("counters-one"));
        store.put_stats("s1", "counters-two").unwrap();
        assert_eq!(store.get_stats("s1").unwrap().as_deref(), Some("counters-two"));
        assert_eq!(store.get_state("s1").unwrap().as_deref(), Some("growth-one"));
        // A list maps the opaque hash back to the raw id the Host keys Sessions by.
        let listed = store.list_state("stats", 10).unwrap();
        assert_eq!(listed, vec![("s1".to_string(), "counters-two".to_string())]);
        assert!(store.list_state("nonsense", 10).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn stats_accumulate() {
        let root = temp_root("stats");
        let store = Store::open(&root).unwrap();
        store.put("s", "tool", b"one\n").unwrap();
        store.put("s", "fold", b"two\n").unwrap();
        let stats = store.stats().unwrap();
        assert_eq!(stats.blocks, 2);
        assert_eq!(stats.sessions, 1);
        assert!(stats.raw_bytes >= 8);
        let _ = fs::remove_dir_all(&root);
    }
}
