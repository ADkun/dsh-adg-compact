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

/// What one cleanup pass reclaimed.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupReport {
    /// Sessions whose whole archive was purged because they no longer exist locally.
    pub orphan_sessions: i64,
    /// Fold blocks removed (each belonged to a purged Session).
    pub blocks: i64,
    /// Tool-output spills removed because their Session was deleted.
    pub orphan_spills: i64,
    /// Tool-output spills removed because they were older than the day threshold.
    pub aged_spills: i64,
    /// Stash rows removed because their Session was deleted (no payload, so no bytes).
    pub orphan_stash: i64,
    /// Stash rows removed because they were older than the day threshold.
    pub aged_stash: i64,
    /// Bytes released on disk: the stored payload sizes of everything removed.
    pub freed_bytes: i64,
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

/// The trailing UUID of a Session id, when it carries one. The Host may prefix
/// ids (`session-`, `h:session:`) while a log directory is the bare UUID; the UUID
/// is what both forms share. An id with no UUID cannot be matched to a directory,
/// so callers must leave it alone rather than guess it is gone.
fn find_uuid(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    if bytes.len() < 36 {
        return None;
    }
    for start in 0..=(bytes.len() - 36) {
        let window = &bytes[start..start + 36];
        let dashes = window[8] == b'-' && window[13] == b'-' && window[18] == b'-' && window[23] == b'-';
        if !dashes {
            continue;
        }
        let hex = window.iter().enumerate().all(|(index, byte)| {
            index == 8 || index == 13 || index == 18 || index == 23 || byte.is_ascii_hexdigit()
        });
        if hex {
            return Some(String::from_utf8_lossy(window).to_string());
        }
    }
    None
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
             -- The idle-preheat cache warning: one durable record per session. Only
             -- its × changes it; it shares no blob with growth or counters.
             CREATE TABLE IF NOT EXISTS session_idle(
                session_hash TEXT PRIMARY KEY, idle_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
             -- The pre-fold stash: text a model saves before folding, carried back
             -- verbatim after the fold and consumed once. One row per session; its own
             -- table so it never shares a blob with growth, counters or the idle warning.
             CREATE TABLE IF NOT EXISTS session_stash(
                session_hash TEXT PRIMARY KEY, stash_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
             -- The per-session skill-mute set: which skills the user switched off for
             -- this one session, held as JSON. Its own table for the same reason as the
             -- others: one blob shared with growth would let either write clobber the
             -- other.
             CREATE TABLE IF NOT EXISTS session_skills(
                session_hash TEXT PRIMARY KEY, skills_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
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

    /// Full-text search, current session first.
    ///
    /// The stream is one ordered list of blocks: the current session's blocks
    /// when `session` is given, then every other block. Both runs are newest to
    /// oldest (`created_at DESC, block_id DESC`), and matching lines inside one
    /// block come back in descending order. `max_hits` is the whole page budget,
    /// so a page can finish the current session and spill into the other one;
    /// the cursor carries the phase (`c:` or `o:`) together with the last hit.
    /// An unparseable cursor, an old `block:line` cursor included, is ignored
    /// and the search starts again at the top.
    pub fn search(
        &self,
        query: &str,
        context_lines: usize,
        cursor: Option<&str>,
        max_hits: usize,
        session: Option<&str>,
    ) -> Result<SearchPage> {
        // ASCII-lowered on both sides: a model asking for "Error" should find
        // "error", and ASCII lowering never changes a byte's length (no ASCII
        // byte occurs inside a multi-byte UTF-8 sequence), so line numbers and
        // offsets measured on the lowered copy still address the original.
        let needle = query.as_bytes().to_ascii_lowercase();
        if needle.is_empty() {
            return Err(anyhow!("empty_query"));
        }
        let resume = cursor.and_then(|cursor| parse_cursor(cursor, session));

        // One NULL-safe bind: when `session` is None the parameter is NULL, the
        // CASE yields NULL for every row and every block lands in Other.
        let mut stmt = self.conn.prepare(
            "SELECT block_id, created_at, CASE WHEN session_hash = ?1 THEN 0 ELSE 1 END AS phase
             FROM blocks
             ORDER BY phase ASC, created_at DESC, block_id DESC",
        )?;
        let blocks: Vec<(String, i64, Phase)> = stmt
            .query_map(params![session.map(session_key)], |row| {
                let phase = if row.get::<_, i64>(2)? == 0 { Phase::Current } else { Phase::Other };
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, phase))
            })?
            .filter_map(std::result::Result::ok)
            .collect();
        drop(stmt);

        let mut hits: Vec<Hit> = Vec::new();
        let mut scanned = 0usize;
        let mut last_position: Option<(Phase, String, usize)> = None;
        let mut matched_cursor_block = false;

        'outer: for (block_id, created_at, phase) in blocks {
            // Only the cursor's own block is trimmed from the bottom; later
            // blocks in the same phase are read in full.
            let mut cursor_line: Option<usize> = None;
            if let Some((resume_phase, resume_block, resume_line)) = &resume {
                if phase < *resume_phase {
                    continue;
                }
                if phase == *resume_phase && !matched_cursor_block {
                    if block_id != *resume_block {
                        continue;
                    }
                    matched_cursor_block = true;
                    cursor_line = Some(*resume_line);
                }
            }
            let path = self.payload_path_in("payload", &block_id);
            let Ok(raw) = fs::read(&path) else { continue };
            let Ok(bytes) = zstd::decode_all(raw.as_slice()) else { continue };
            scanned += 1;
            let starts = adgc_core::text::line_starts(&bytes);
            let total = adgc_core::text::line_count(&starts);

            let lowered = bytes.to_ascii_lowercase();
            let mut block_hits: Vec<Hit> = Vec::new();
            let mut offset = 0usize;
            while let Some(found) = memchr::memmem::find(lowered.get(offset..).unwrap_or(&[]), &needle) {
                let at = offset.saturating_add(found);
                let line = line_of(&starts, at);
                // One hit per line: a line repeating the query twice is still one
                // place to look, and stepping to the next line keeps both the
                // descending scan and the cursor meaningful.
                offset = starts.get(line).copied().unwrap_or(bytes.len());
                // Inside the cursor's own block only lines above the cursor line
                // remain: the block is being read from the bottom up.
                if let Some(cursor_line) = cursor_line {
                    if line >= cursor_line {
                        continue;
                    }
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
                block_hits.push(Hit {
                    block_id: block_id.clone(),
                    line,
                    text: String::from_utf8_lossy(adgc_core::text::line_body(adgc_core::text::line_at(&bytes, &starts, line - 1))).to_string(),
                    before,
                    after,
                    created_at,
                });
            }
            for hit in block_hits.into_iter().rev() {
                let line = hit.line;
                hits.push(hit);
                last_position = Some((phase, block_id.clone(), line));
                if hits.len() >= max_hits {
                    break 'outer;
                }
            }
        }

        let has_more = hits.len() >= max_hits;
        let cursor = if has_more {
            last_position.map(|(phase, block, line)| format!("{}:{block}:{line}", phase.tag()))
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

    /// Read the persisted idle-preheat warning for a session.
    pub fn get_idle(&self, session: &str) -> Result<Option<String>> {
        let mut stmt = self.conn.prepare("SELECT idle_json FROM session_idle WHERE session_hash = ?1")?;
        let value = stmt
            .query_row(params![session_key(session)], |row| row.get::<_, String>(0))
            .optional()?;
        Ok(value)
    }

    /// Write (or replace) the idle-preheat warning for a session.
    pub fn put_idle(&self, session: &str, json: &str) -> Result<()> {
        self.touch_session(session)?;
        self.conn
            .execute(
                "INSERT INTO session_idle(session_hash, idle_json, updated_at) VALUES(?1, ?2, ?3)
                 ON CONFLICT(session_hash) DO UPDATE SET idle_json = ?2, updated_at = ?3",
                params![session_key(session), json, now()],
            )
            .context("put session idle")?;
        Ok(())
    }

    /// Read the persisted pre-fold stash for a session, if one is saved.
    pub fn get_stash(&self, session: &str) -> Result<Option<String>> {
        let mut stmt = self.conn.prepare("SELECT stash_json FROM session_stash WHERE session_hash = ?1")?;
        let value = stmt
            .query_row(params![session_key(session)], |row| row.get::<_, String>(0))
            .optional()?;
        Ok(value)
    }

    /// Write (or replace) the pre-fold stash for a session.
    pub fn put_stash(&self, session: &str, json: &str) -> Result<()> {
        self.touch_session(session)?;
        self.conn
            .execute(
                "INSERT INTO session_stash(session_hash, stash_json, updated_at) VALUES(?1, ?2, ?3)
                 ON CONFLICT(session_hash) DO UPDATE SET stash_json = ?2, updated_at = ?3",
                params![session_key(session), json, now()],
            )
            .context("put session stash")?;
        Ok(())
    }

    /// Drop the stash row for a session. True when a row was removed, so a consumer
    /// can tell a real delete from one already gone instead of a silent no-op.
    pub fn delete_stash(&self, session: &str) -> Result<bool> {
        let removed = self
            .conn
            .execute("DELETE FROM session_stash WHERE session_hash = ?1", params![session_key(session)])
            .context("delete session stash")?;
        Ok(removed > 0)
    }

    /// Read the persisted skill-mute set for a session, if one is saved.
    pub fn get_skills(&self, session: &str) -> Result<Option<String>> {
        let mut stmt = self.conn.prepare("SELECT skills_json FROM session_skills WHERE session_hash = ?1")?;
        let value = stmt
            .query_row(params![session_key(session)], |row| row.get::<_, String>(0))
            .optional()?;
        Ok(value)
    }

    /// Write (or replace) the skill-mute set for a session.
    pub fn put_skills(&self, session: &str, json: &str) -> Result<()> {
        self.touch_session(session)?;
        self.conn
            .execute(
                "INSERT INTO session_skills(session_hash, skills_json, updated_at) VALUES(?1, ?2, ?3)
                 ON CONFLICT(session_hash) DO UPDATE SET skills_json = ?2, updated_at = ?3",
                params![session_key(session), json, now()],
            )
            .context("put session skills")?;
        Ok(())
    }

    /// Drop the skill-mute row for a session. True when a row was removed, so a
    /// consumer can tell a real delete from one already gone instead of a silent no-op.
    pub fn delete_skills(&self, session: &str) -> Result<bool> {
        let removed = self
            .conn
            .execute("DELETE FROM session_skills WHERE session_hash = ?1", params![session_key(session)])
            .context("delete session skills")?;
        Ok(removed > 0)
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
            "idle" => ("session_idle", "idle_json"),
            "stash" => ("session_stash", "stash_json"),
            "skills" => ("session_skills", "skills_json"),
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

    /// Reclaim space: drop every archive row of Sessions that no longer exist
    /// locally, then drop tool-output spill older than `days` for the rest.
    ///
    /// `orphans` is false when the caller could not read the live Session set at
    /// all. Then only the age-based trim runs: guessing that every Session is gone
    /// would delete the whole archive. Rows are deleted before their payload files,
    /// so a crash leaves an unreferenced file, never a row that points at nothing.
    pub fn cleanup(&self, days: u64, orphans: bool, live: &[String]) -> Result<CleanupReport> {
        use std::collections::HashSet;

        let mut report = CleanupReport { orphan_sessions: 0, blocks: 0, orphan_spills: 0, aged_spills: 0, orphan_stash: 0, aged_stash: 0, freed_bytes: 0 };
        let live_set: HashSet<String> = live
            .iter()
            .filter_map(|id| find_uuid(&id.trim().to_ascii_lowercase()))
            .collect();

        // 1. Which Sessions are in the archive but absent from the live set.
        let mut orphan_hashes: HashSet<String> = HashSet::new();
        if orphans {
            let mut stmt = self.conn.prepare("SELECT hash, raw_id FROM sessions")?;
            let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
            for row in rows {
                let (hash, raw_id) = row?;
                // Only a raw id carrying a UUID can be matched to a log directory.
                // Anything else is left alone: purging a Session we cannot map is far
                // worse than keeping a dead archive a little longer.
                if let Some(uuid) = find_uuid(&raw_id.to_ascii_lowercase()) {
                    if !live_set.contains(&uuid) {
                        orphan_hashes.insert(hash);
                    }
                }
            }
        }

        let mut files: Vec<(&'static str, String)> = Vec::new();

        // 2. The rows of those Sessions: blocks and spills (plus their files), then
        // the state/ledger/session rows.
        for hash in &orphan_hashes {
            {
                let mut stmt = self.conn.prepare("SELECT block_id, stored_bytes FROM blocks WHERE session_hash = ?1")?;
                let rows = stmt.query_map(params![hash], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?;
                for row in rows {
                    let (block_id, stored) = row?;
                    report.blocks += 1;
                    report.freed_bytes += stored;
                    files.push(("payload", block_id));
                }
            }
            {
                let mut stmt = self.conn.prepare("SELECT block_id, stored_bytes FROM tool_spill WHERE session_hash = ?1")?;
                let rows = stmt.query_map(params![hash], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?;
                for row in rows {
                    let (block_id, stored) = row?;
                    report.orphan_spills += 1;
                    report.freed_bytes += stored;
                    files.push(("payload-spill", block_id));
                }
            }
        }
        for hash in &orphan_hashes {
            self.conn.execute("DELETE FROM blocks WHERE session_hash = ?1", params![hash])?;
            self.conn.execute("DELETE FROM tool_spill WHERE session_hash = ?1", params![hash])?;
            self.conn.execute("DELETE FROM session_state WHERE session_hash = ?1", params![hash])?;
            self.conn.execute("DELETE FROM session_stats WHERE session_hash = ?1", params![hash])?;
            self.conn.execute("DELETE FROM session_idle WHERE session_hash = ?1", params![hash])?;
            self.conn.execute("DELETE FROM session_skills WHERE session_hash = ?1", params![hash])?;
            report.orphan_stash += self.conn.execute("DELETE FROM session_stash WHERE session_hash = ?1", params![hash])? as i64;
            self.conn.execute("DELETE FROM sessions WHERE hash = ?1", params![hash])?;
        }
        report.orphan_sessions = orphan_hashes.len() as i64;

        // 3. Spill older than the threshold, among the Sessions that remain. days ==
        // 0 means "all of it", so the cutoff sits past every created_at.
        let cutoff = if days == 0 { i64::MAX } else { now() - (days as i64).saturating_mul(86_400) };
        {
            let mut stmt = self.conn.prepare("SELECT block_id, stored_bytes FROM tool_spill WHERE created_at < ?1")?;
            let rows = stmt.query_map(params![cutoff], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?;
            let mut aged: Vec<(String, i64)> = Vec::new();
            for row in rows {
                aged.push(row?);
            }
            drop(stmt);
            for (block_id, stored) in aged {
                self.conn.execute("DELETE FROM tool_spill WHERE block_id = ?1", params![block_id])?;
                report.aged_spills += 1;
                report.freed_bytes += stored;
                files.push(("payload-spill", block_id));
            }
        }

        // 3b. Stash rows older than the threshold, among the Sessions that remain.
        // Same day knob and same days==0 rule as the spill trim: an old stash is dead
        // weight once its fold has long passed, and a model that still needs it can stash again.
        {
            let removed = self
                .conn
                .execute("DELETE FROM session_stash WHERE updated_at < ?1", params![cutoff])
                .context("delete aged stash")?;
            report.aged_stash += removed as i64;
        }

        // 4. Files last. A missing file after a committed delete is harmless; a row
        // whose file is gone would break unfold, which is why rows go first.
        for (subroot, block_id) in files {
            let path = self.payload_path_in(subroot, &block_id);
            let _ = fs::remove_file(&path);
        }

        Ok(report)
    }
}

fn line_of(starts: &[usize], offset: usize) -> usize {
    match starts.binary_search(&offset) {
        Ok(index) => index + 1,
        Err(index) => index,
    }
}

/// Which run of the search stream a block belongs to: the current session's
/// blocks come before every other session's block.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Phase {
    Current,
    Other,
}

impl Phase {
    fn tag(self) -> char {
        match self {
            Phase::Current => 'c',
            Phase::Other => 'o',
        }
    }
}

/// A cursor is `c:<block_id>:<line>` or `o:<block_id>:<line>`. Anything else,
/// including the old `block_id:line` form, is ignored so the search starts over
/// at the top. A `c:` cursor means nothing without a session to compare to.
fn parse_cursor(cursor: &str, session: Option<&str>) -> Option<(Phase, String, usize)> {
    let (tag, rest) = cursor.split_once(':')?;
    let phase = match tag {
        "c" if session.is_some() => Phase::Current,
        "o" => Phase::Other,
        _ => return None,
    };
    let (block, line) = rest.split_once(':')?;
    if block.is_empty() || line.is_empty() || !line.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let line = line.parse::<usize>().ok()?;
    if line == 0 {
        return None;
    }
    Some((phase, block.to_string(), line))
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
        let page = store.search("needle", 1, None, 3, None).unwrap();
        assert_eq!(page.hits.len(), 3);
        assert!(page.has_more);
        assert_eq!(page.hits.iter().map(|h| h.line).collect::<Vec<_>>(), vec![50, 49, 48], "lines inside a block run from the bottom up");
        assert!(page.hits.first().map(|h| h.created_at).unwrap_or(0) > 0, "a hit carries when its block was archived");
        let cursor = page.cursor.unwrap();
        let next = store.search("needle", 1, Some(&cursor), 3, None).unwrap();
        assert_eq!(next.hits.iter().map(|h| h.line).collect::<Vec<_>>(), vec![47, 46, 45], "the next page continues downward");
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
        let page = store.search("error", 1, None, 5, None).unwrap();
        assert_eq!(page.hits.len(), 1);
        assert_eq!(page.hits.first().map(|h| h.line), Some(2));
        let before = page.hits.first().map(|hit| hit.before.clone()).unwrap_or_default();
        assert_eq!(before, vec!["第一行 中文".to_string()]);
        let _ = fs::remove_dir_all(&root);
    }

    fn set_created_at(store: &Store, block_id: &str, at: i64) {
        store
            .conn
            .execute(
                "UPDATE blocks SET created_at = ?1 WHERE block_id = ?2",
                rusqlite::params![at, block_id],
            )
            .unwrap();
    }

    #[test]
    fn search_puts_the_current_session_first_then_newest_first() {
        let root = temp_root("search-session-priority");
        let store = Store::open(&root).unwrap();
        let cur_old = store.put("me", "fold", b"cur-old needle\n").unwrap().block_id;
        let cur_new = store.put("me", "fold", b"cur-new needle one\ncur-new needle two\n").unwrap().block_id;
        let other_old = store.put("other", "fold", b"other-old needle\n").unwrap().block_id;
        let other_new = store.put("other", "fold", b"other-new needle\n").unwrap().block_id;
        let other_tie_a = store.put("other", "fold", b"other-tie-a needle\n").unwrap().block_id;
        let other_tie_b = store.put("other", "fold", b"other-tie-b needle\n").unwrap().block_id;
        set_created_at(&store, &cur_old, 100);
        set_created_at(&store, &cur_new, 300);
        set_created_at(&store, &other_old, 200);
        set_created_at(&store, &other_new, 400);
        set_created_at(&store, &other_tie_a, 250);
        set_created_at(&store, &other_tie_b, 250);

        let page = store.search("needle", 0, None, 20, Some("me")).unwrap();
        // Equal timestamps fall back to block_id DESC.
        let mut ties = [other_tie_a.clone(), other_tie_b.clone()];
        ties.sort();
        ties.reverse();
        let expected: Vec<(String, usize)> = vec![
            (cur_new.clone(), 2),
            (cur_new.clone(), 1),
            (cur_old.clone(), 1),
            (other_new.clone(), 1),
            (ties[0].clone(), 1),
            (ties[1].clone(), 1),
            (other_old.clone(), 1),
        ];
        let actual: Vec<(String, usize)> = page.hits.iter().map(|hit| (hit.block_id.clone(), hit.line)).collect();
        assert_eq!(actual, expected);
        assert_eq!(page.hits[0].created_at, 300, "a hit keeps its block's archived time");
        assert!(!page.has_more);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn search_budget_and_cursors_finish_the_current_session_first() {
        let root = temp_root("search-session-pages");
        let store = Store::open(&root).unwrap();
        let cur_old = store.put("me", "fold", b"cur-old needle\n").unwrap().block_id;
        let cur_new = store.put("me", "fold", b"cur-new needle one\ncur-new needle two\n").unwrap().block_id;
        let other = store.put("other", "fold", b"other needle one\nother needle two\n").unwrap().block_id;
        set_created_at(&store, &cur_old, 100);
        set_created_at(&store, &cur_new, 300);
        set_created_at(&store, &other, 500);

        let page1 = store.search("needle", 0, None, 2, Some("me")).unwrap();
        assert_eq!(
            page1.hits.iter().map(|hit| (hit.block_id.as_str(), hit.line)).collect::<Vec<_>>(),
            vec![(cur_new.as_str(), 2), (cur_new.as_str(), 1)]
        );
        assert!(page1.has_more);
        let cursor1 = page1.cursor.clone().unwrap();
        assert_eq!(cursor1, format!("c:{cur_new}:1"));

        // max_hits is the whole page budget: this page finishes the current
        // session and spills into the other session's newest block.
        let page2 = store.search("needle", 0, Some(&cursor1), 2, Some("me")).unwrap();
        assert_eq!(
            page2.hits.iter().map(|hit| (hit.block_id.as_str(), hit.line)).collect::<Vec<_>>(),
            vec![(cur_old.as_str(), 1), (other.as_str(), 2)]
        );
        let cursor2 = page2.cursor.clone().unwrap();
        assert_eq!(cursor2, format!("o:{other}:2"), "the cursor switches to the other-session phase");

        let page3 = store.search("needle", 0, Some(&cursor2), 2, Some("me")).unwrap();
        assert_eq!(
            page3.hits.iter().map(|hit| (hit.block_id.as_str(), hit.line)).collect::<Vec<_>>(),
            vec![(other.as_str(), 1)]
        );
        assert!(!page3.has_more);
        assert_eq!(page3.cursor, None);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn search_ignores_unknown_cursors_and_restarts_at_the_top() {
        let root = temp_root("search-cursor-restart");
        let store = Store::open(&root).unwrap();
        let old_cur = store.put("me", "fold", b"cur-old needle\n").unwrap().block_id;
        let cur = store.put("me", "fold", b"cur needle one\ncur needle two\n").unwrap().block_id;
        let other = store.put("other", "fold", b"other needle one\nother needle two\n").unwrap().block_id;
        set_created_at(&store, &old_cur, 100);
        set_created_at(&store, &cur, 300);
        set_created_at(&store, &other, 500);

        let top = store.search("needle", 0, None, 3, Some("me")).unwrap();
        let top_positions: Vec<(String, usize)> = top.hits.iter().map(|hit| (hit.block_id.clone(), hit.line)).collect();
        assert_eq!(top_positions, vec![(cur.clone(), 2), (cur.clone(), 1), (old_cur.clone(), 1)]);
        assert_eq!(top.cursor.as_deref(), Some(format!("c:{old_cur}:1").as_str()));

        // Old `block:line` cursors and garbage are not recognised: the search
        // starts again from the top in the new order.
        for stale in [
            format!("{other}:2"),
            format!("{cur}:2"),
            "nonsense".to_string(),
            format!("c:{cur}:not-a-line"),
            format!("c:{cur}:0"),
            format!("o:{other}:0"),
            format!("c:{cur}:2:extra"),
        ] {
            let page = store.search("needle", 0, Some(&stale), 3, Some("me")).unwrap();
            assert_eq!(
                page.hits.iter().map(|hit| (hit.block_id.clone(), hit.line)).collect::<Vec<_>>(),
                top_positions,
                "cursor {stale} must be ignored"
            );
        }

        // Without a session the order is global, newest to oldest, and a
        // current-phase cursor is not recognised.
        let global_positions = vec![(other.clone(), 2), (other.clone(), 1), (cur.clone(), 2)];
        let global_top = store.search("needle", 0, None, 3, None).unwrap();
        assert_eq!(global_top.hits.iter().map(|hit| (hit.block_id.clone(), hit.line)).collect::<Vec<_>>(), global_positions);
        assert!(global_top.cursor.as_deref().unwrap_or("").starts_with("o:"));
        let restarted = store.search("needle", 0, Some(&format!("c:{cur}:1")), 3, None).unwrap();
        assert_eq!(restarted.hits.iter().map(|hit| (hit.block_id.clone(), hit.line)).collect::<Vec<_>>(), global_positions);

        // A cursor block missing from its phase skips the rest of that phase and
        // continues with the next phase from its top.
        let skipped = store.search("needle", 0, Some("c:bmissing0000:99"), 5, Some("me")).unwrap();
        assert_eq!(skipped.hits.iter().map(|hit| (hit.block_id.clone(), hit.line)).collect::<Vec<_>>(), vec![(other.clone(), 2), (other.clone(), 1)]);
        let skipped_other = store.search("needle", 0, Some("o:bmissing0000:99"), 5, Some("me")).unwrap();
        assert!(skipped_other.hits.is_empty());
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
        store.put_idle("s1", "warning-one").unwrap();
        store.put_stash("s1", "stash-one").unwrap();
        // Four slots, one session: writing one never replaces the others.
        assert_eq!(store.get_state("s1").unwrap().as_deref(), Some("growth-one"));
        assert_eq!(store.get_stats("s1").unwrap().as_deref(), Some("counters-one"));
        assert_eq!(store.get_idle("s1").unwrap().as_deref(), Some("warning-one"));
        assert_eq!(store.get_stash("s1").unwrap().as_deref(), Some("stash-one"));
        store.put_stats("s1", "counters-two").unwrap();
        assert_eq!(store.get_stats("s1").unwrap().as_deref(), Some("counters-two"));
        assert_eq!(store.get_state("s1").unwrap().as_deref(), Some("growth-one"));
        // A list maps the opaque hash back to the raw id the Host keys Sessions by.
        let listed = store.list_state("stats", 10).unwrap();
        assert_eq!(listed, vec![("s1".to_string(), "counters-two".to_string())]);
        assert_eq!(store.list_state("idle", 10).unwrap(), vec![("s1".to_string(), "warning-one".to_string())]);
        assert_eq!(store.list_state("stash", 10).unwrap(), vec![("s1".to_string(), "stash-one".to_string())]);
        assert_eq!(store.get_idle("s1").unwrap().as_deref(), Some("warning-one"));
        assert!(store.list_state("nonsense", 10).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn skills_slot_round_trips_lists_newest_first_and_deletes() {
        let root = temp_root("skills-state");
        let store = Store::open(&root).unwrap();
        assert_eq!(store.get_skills("s1").unwrap(), None);
        store.put_skills("s1", "{\"muted\":[\"a\"]}").unwrap();
        store.put_skills("s2", "{\"muted\":[\"b\",\"c\"]}").unwrap();
        // Make s1 the older row so "newest first" is a real order, not a same-second tie.
        store
            .conn
            .execute(
                "UPDATE session_skills SET updated_at = updated_at - 60 WHERE session_hash = ?1",
                rusqlite::params![session_key("s1")],
            )
            .unwrap();
        assert_eq!(
            store.get_skills("s1").unwrap().as_deref(),
            Some("{\"muted\":[\"a\"]}"),
            "the row reads back exactly as written"
        );
        // Newest first: s2 was written last, and s1 was pushed back sixty seconds.
        assert_eq!(
            store.list_state("skills", 10).unwrap(),
            vec![
                ("s2".to_string(), "{\"muted\":[\"b\",\"c\"]}".to_string()),
                ("s1".to_string(), "{\"muted\":[\"a\"]}".to_string()),
            ]
        );
        // Deleting reports that a row went away; a second delete reports none.
        assert!(store.delete_skills("s1").unwrap());
        assert!(!store.delete_skills("s1").unwrap(), "deleting an already-gone skills row reports false, not a silent success");
        assert_eq!(store.get_skills("s1").unwrap(), None);
        // An unknown slot is still refused.
        assert!(store.list_state("nonsense", 10).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn deletes_consume_the_stash_slot() {
        let root = temp_root("stash-delete");
        let store = Store::open(&root).unwrap();
        assert_eq!(store.get_stash("s1").unwrap(), None);
        store.put_stash("s1", "{\"id\":\"x\",\"text\":\"keep me\"}").unwrap();
        assert_eq!(store.get_stash("s1").unwrap().as_deref(), Some("{\"id\":\"x\",\"text\":\"keep me\"}"));
        // Consuming it deletes the row, so a later save starts clean.
        assert!(store.delete_stash("s1").unwrap());
        assert_eq!(store.get_stash("s1").unwrap(), None);
        assert!(!store.delete_stash("s1").unwrap(), "deleting an already-gone stash reports false, not a silent success");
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

#[cfg(test)]
mod cleanup_tests {
    use super::*;

    const LIVE: &str = "session-11111111-1111-4111-8111-111111111111";
    const DEAD: &str = "session-22222222-2222-4222-8222-222222222222";

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("adgc-store-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    // Build a store with one live Session and one deleted Session, plus an aged spill.
    fn seeded(tag: &str) -> (PathBuf, Store, Put, Put, Put, Put, Put) {
        let root = temp_root(tag);
        let store = Store::open(&root).unwrap();
        let live_block = store.put(LIVE, "fold", b"live block\n").unwrap();
        let live_spill = store.put_spill(LIVE, b"live spill\n").unwrap();
        let old_spill = store.put_spill(LIVE, b"old spill\n").unwrap();
        store.put_state(LIVE, "{}").unwrap();
        store.put_stats(LIVE, "{}").unwrap();
        store.put_idle(LIVE, "{}").unwrap();
        store.put_stash(LIVE, "{}").unwrap();
        let dead_block = store.put(DEAD, "fold", b"dead block\n").unwrap();
        let dead_spill = store.put_spill(DEAD, b"dead spill\n").unwrap();
        store.put_state(DEAD, "{}").unwrap();
        store.put_stats(DEAD, "{}").unwrap();
        store.put_idle(DEAD, "{}").unwrap();
        store.put_stash(DEAD, "{}").unwrap();
        store
            .conn
            .execute(
                "UPDATE tool_spill SET created_at = created_at - 40*86400 WHERE block_id = ?1",
                rusqlite::params![old_spill.block_id],
            )
            .unwrap();
        (root, store, live_block, live_spill, old_spill, dead_block, dead_spill)
    }

    #[test]
    fn purges_deleted_sessions_and_aged_spills_but_keeps_live() {
        let (root, store, live_block, live_spill, old_spill, dead_block, dead_spill) = seeded("cleanup");
        store.put_skills(LIVE, "{\"muted\":[\"live\"]}").unwrap();
        store.put_skills(DEAD, "{\"muted\":[\"dead\"]}").unwrap();
        let report = store.cleanup(30, true, &[LIVE.to_string()]).unwrap();
        assert_eq!(report.orphan_sessions, 1, "one Session no longer on disk");
        assert_eq!(report.blocks, 1, "the dead Session's fold block");
        assert_eq!(report.orphan_spills, 1, "the dead Session's spill");
        assert_eq!(report.aged_spills, 1, "the 40-day-old spill of the live Session");
        assert!(report.freed_bytes > 0);
        // Live data survives; the old spill is gone; the dead block is gone.
        assert!(store.fetch(&live_block.block_id, Mode::All, 0, 0).is_ok());
        assert!(store.has_spill(&live_spill.block_id));
        assert!(!store.has_spill(&old_spill.block_id));
        assert!(!store.has(&dead_block.block_id));
        assert!(!store.has_spill(&dead_spill.block_id));
        assert_eq!(report.orphan_stash, 1, "the dead Session's stash row");
        assert_eq!(store.get_state(DEAD).unwrap(), None);
        assert_eq!(store.get_stats(DEAD).unwrap(), None);
        assert_eq!(store.get_idle(DEAD).unwrap(), None);
        assert_eq!(store.get_stash(DEAD).unwrap(), None);
        assert!(store.get_state(LIVE).unwrap().is_some());
        assert!(store.get_idle(LIVE).unwrap().is_some());
        assert!(store.get_stash(LIVE).unwrap().is_some());
        assert_eq!(store.stats().unwrap().sessions, 1);
        // Skills is purged for the dead Session and kept for the live one. Query the
        // table directly: cleanup adds no report field for this slot.
        let dead_skills: i64 = store
            .conn
            .query_row(
                "SELECT COUNT(*) FROM session_skills WHERE session_hash = ?1",
                rusqlite::params![session_key(DEAD)],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(dead_skills, 0, "the dead Session's skills row is purged");
        let live_skills: i64 = store
            .conn
            .query_row(
                "SELECT COUNT(*) FROM session_skills WHERE session_hash = ?1",
                rusqlite::params![session_key(LIVE)],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(live_skills, 1, "the live Session's skills row survives");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn unknown_live_set_only_trims_by_age() {
        let root = temp_root("cleanup-skip");
        let store = Store::open(&root).unwrap();
        let keep = store.put(LIVE, "fold", b"keep block\n").unwrap();
        let old = store.put_spill(LIVE, b"old\n").unwrap();
        store
            .conn
            .execute(
                "UPDATE tool_spill SET created_at = created_at - 40*86400 WHERE block_id = ?1",
                rusqlite::params![old.block_id],
            )
            .unwrap();
        let report = store.cleanup(30, false, &[]).unwrap();
        assert_eq!(report.orphan_sessions, 0, "orphan purge disabled when live set unknown");
        assert_eq!(report.aged_spills, 1);
        assert!(store.fetch(&keep.block_id, Mode::All, 0, 0).is_ok(), "live block untouched");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn aged_stash_is_trimmed_by_the_same_day_knob() {
        let root = temp_root("cleanup-stash-age");
        let store = Store::open(&root).unwrap();
        store.put_stash(LIVE, "{\"text\":\"old\"}").unwrap();
        store.conn.execute("UPDATE session_stash SET updated_at = updated_at - 40*86400", []).unwrap();
        let report = store.cleanup(30, false, &[]).unwrap();
        assert_eq!(report.aged_stash, 1, "a 40-day-old stash of a live session is reclaimed");
        assert_eq!(store.get_stash(LIVE).unwrap(), None);
        let _ = fs::remove_dir_all(&root);
    }
}
