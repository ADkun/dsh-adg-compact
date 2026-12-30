//! The stdio protocol.
//!
//! One request frame in, one response frame out, strictly in order. Content
//! travels in the payload; the header carries only method, arguments and small
//! results, so a header never has to be escaped or truncated.
//!
//! Every method is a pure function of its arguments plus the archive. No method
//! reads the conversation, calls a model, or decides policy: the client owns
//! those, and this process owns bytes.

use std::io;
use std::path::PathBuf;

use adgc_core::frame::{read_frame, write_frame};
use adgc_core::{plan, prompt, slim};
use adgc_store::{Mode, Store};
use serde_json::{json, Map, Value};

const PROTO: u32 = 1;

/// A search page bigger than this will not fit the 16-bit response header, so it
/// travels in the payload instead. Sized well under 65 535 to leave room for the
/// envelope; a small page keeps its old home in the header, which keeps callers
/// and tests simple.
const SEARCH_INLINE_LIMIT: usize = 32 * 1024;

struct Fail {
    code: &'static str,
    message: String,
}

impl Fail {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
    fn bad(message: impl Into<String>) -> Self {
        Self::new("bad_request", message)
    }
}

type Reply = Result<(Value, Vec<u8>), Fail>;

fn fault(error: impl std::fmt::Display) -> Fail {
    Fail::new("internal", error.to_string())
}

pub fn serve(root: PathBuf) -> anyhow::Result<()> {
    let store = Store::open(&root)?;
    let mut input = io::BufReader::new(io::stdin().lock());
    let mut output = io::BufWriter::new(io::stdout().lock());
    loop {
        let frame = match read_frame(&mut input) {
            Ok(Some(frame)) => frame,
            // A closed pipe is the normal way this process ends.
            Ok(None) => break,
            Err(error) => {
                eprintln!("adgc: framing error: {error}");
                break;
            }
        };
        let (header, payload) = match serde_json::from_slice::<Value>(&frame.header) {
            Ok(Value::Object(map)) => {
                let id = map.get("id").cloned().unwrap_or(Value::Null);
                match dispatch(&store, &map, &frame.payload) {
                    Ok((body, out)) => (envelope(id, true, body), out),
                    Err(fail) => (refusal(id, &fail), Vec::new()),
                }
            }
            _ => (
                refusal(Value::Null, &Fail::bad("frame header is not a JSON object")),
                Vec::new(),
            ),
        };
        let encoded = serde_json::to_vec(&header).unwrap_or_else(|_| b"{\"ok\":false}".to_vec());
        if encoded.len() > u16::MAX as usize {
            // One response too big for the 16-bit header must not take the whole
            // kernel down: answer with a refusal and keep serving. Bulk data
            // belongs in the payload (see `search_call`); this is the backstop
            // that turns a future mistake into one failed call, not an outage.
            let id = serde_json::from_slice::<Value>(&encoded)
                .ok()
                .and_then(|value| value.get("id").cloned())
                .unwrap_or(Value::Null);
            let fail = Fail::new(
                "response_too_large",
                format!(
                    "the response header is {} bytes, above the 65535-byte frame limit",
                    encoded.len()
                ),
            );
            let small =
                serde_json::to_vec(&refusal(id, &fail)).unwrap_or_else(|_| b"{\"ok\":false}".to_vec());
            eprintln!("adgc: response_too_large: header of {} bytes", encoded.len());
            write_frame(&mut output, &small, &[])?;
        } else {
            write_frame(&mut output, &encoded, &payload)?;
        }
    }
    Ok(())
}

fn envelope(id: Value, ok: bool, body: Value) -> Value {
    let mut map = Map::new();
    map.insert("id".to_string(), id);
    map.insert("ok".to_string(), Value::Bool(ok));
    match body {
        Value::Object(fields) => {
            for (key, value) in fields {
                if key != "id" && key != "ok" {
                    map.insert(key, value);
                }
            }
            Value::Object(map)
        }
        other => {
            map.insert("result".to_string(), other);
            Value::Object(map)
        }
    }
}

fn refusal(id: Value, fail: &Fail) -> Value {
    let mut body = Map::new();
    body.insert("code".to_string(), Value::String(fail.code.to_string()));
    body.insert("message".to_string(), Value::String(fail.message.clone()));
    envelope(id, false, Value::Object(body))
}

// ------------------------------------------------------------------ dispatch --

fn dispatch(store: &Store, map: &Map<String, Value>, payload: &[u8]) -> Reply {
    let method = match map.get("method").and_then(Value::as_str) {
        Some(method) => method,
        None => return Err(Fail::bad("method is required")),
    };
    match method {
        "hello" => Ok((
            json!({
                "version": env!("CARGO_PKG_VERSION"),
                "proto": PROTO,
                "schema": adgc_store::SCHEMA_VERSION,
                "archive": store.root().to_string_lossy(),
            }),
            Vec::new(),
        )),
        "ping" => Ok((json!({ "pong": true }), Vec::new())),
        "plan" => plan_call(map, payload),
        "slim" => slim_call(map, payload),
        "archive.put" => put_call(store, map, payload),
        "archive.get" => get_call(store, map),
        "archive.has" => has_call(store, map),
        "spill.put" => spill_put_call(store, map, payload),
        "state.get" => state_get_call(store, map),
        "state.put" => state_put_call(store, map, payload),
        "state.list" => state_list_call(store, map),
        "state.delete" => state_delete_call(store, map),
        "search" => search_call(store, map),
        "prompt.fold" => fold_call(map),
        "stats" => stats_call(store),
        "cleanup" => cleanup_call(store, map, payload),
        other => Err(Fail::new("unknown_method", format!("no method named {other}"))),
    }
}

fn number(map: &Map<String, Value>, key: &str, default: u64) -> u64 {
    map.get(key).and_then(Value::as_u64).unwrap_or(default)
}

fn text_field<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    map.get(key).and_then(Value::as_str)
}

/// The surface, one node per line.
///
/// The header is 16-bit long, so a surface of a few hundred tool calls would not
/// fit in it - and a session too long to plan is a session that can never be
/// folded. The payload is 32-bit, so the nodes travel there. The array form in the
/// header still works, which keeps small callers (and the tests) simple.
fn parse_nodes(map: &Map<String, Value>, payload: &[u8]) -> Result<Vec<plan::Node>, Fail> {
    if !payload.is_empty() {
        let mut out = Vec::new();
        for line in payload.split(|byte| *byte == b'\n').filter(|line| !line.is_empty()) {
            let node = serde_json::from_slice::<plan::Node>(line)
                .map_err(|error| Fail::bad(format!("bad node: {error}")))?;
            out.push(node);
        }
        return Ok(out);
    }
    match map.get("nodes") {
        Some(Value::Array(items)) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let node = serde_json::from_value::<plan::Node>(item.clone())
                    .map_err(|error| Fail::bad(format!("bad node: {error}")))?;
                out.push(node);
            }
            Ok(out)
        }
        _ => Err(Fail::bad("nodes must be an array or a payload of one node per line")),
    }
}

fn plan_call(map: &Map<String, Value>, payload: &[u8]) -> Reply {
    let nodes = parse_nodes(map, payload)?;
    let limits = plan::Limits {
        protect_messages: number(map, "protect_messages", 3) as u32,
        min_fold_tokens: number(map, "min_fold_tokens", 8000),
        relax: map.get("relax").and_then(Value::as_bool).unwrap_or(false),
        merge_notes: map.get("merge_notes").and_then(Value::as_bool).unwrap_or(false),
        // open_turn absent => the caller cannot say (unknown, keep the safe default);
        // null => no turn is open (settled); a number => that turn's goal is kept.
        tail: match map.get("open_turn") {
            Some(Value::Null) => plan::Tail::Settled,
            Some(value) => match value.as_u64() {
                Some(turn) => plan::Tail::Open(turn as u32),
                None => plan::Tail::Unknown,
            },
            None => plan::Tail::Unknown,
        },
    };
    let result = plan::compute(&nodes, &limits);
    Ok((
        json!({
            "lower": result.lower,
            "upper": result.upper,
            "bytes": result.bytes,
            "tokens": result.tokens,
            "reason": result.reason,
        }),
        Vec::new(),
    ))
}

fn slim_call(map: &Map<String, Value>, payload: &[u8]) -> Reply {
    let items = match map.get("items") {
        Some(Value::Array(items)) => items,
        _ => return Err(Fail::bad("items must be an array")),
    };
    let options = slim::Options {
        threshold_tokens: number(map, "threshold_tokens", 8192) as usize,
        head_lines: number(map, "head_lines", 30) as usize,
        tail_lines: number(map, "tail_lines", 15) as usize,
    };

    let mut cursor = 0usize;
    let mut reported = Vec::with_capacity(items.len());
    let mut out: Vec<u8> = Vec::new();
    let (mut before_total, mut after_total) = (0u64, 0u64);

    for item in items {
        let object = item.as_object().ok_or_else(|| Fail::bad("item must be an object"))?;
        let id = text_field(object, "id").unwrap_or("").to_string();
        let len = number(object, "len", 0) as usize;
        let end = cursor.saturating_add(len);
        let chunk = payload
            .get(cursor..end)
            .ok_or_else(|| Fail::bad("item lengths exceed the payload"))?;
        cursor = end;

        let flags = slim::Flags {
            is_error: object.get("is_error").and_then(Value::as_bool).unwrap_or(false),
            exit_code: object.get("exit_code").and_then(Value::as_i64).map(|code| code as i32),
            is_recall: object.get("is_recall").and_then(Value::as_bool).unwrap_or(false),
        };
        let outcome = slim::slim(chunk, flags, &options);
        before_total = before_total.saturating_add(outcome.original_tokens as u64);
        after_total = after_total.saturating_add(outcome.result_tokens as u64);

        let mode = match outcome.mode {
            slim::Mode::None => "none",
            slim::Mode::Lossless => "lossless",
            slim::Mode::Lossy => "lossy",
        };
        let mut entry = json!({
            "id": id,
            "mode": mode,
            "before": outcome.original_tokens,
            "after": outcome.result_tokens,
            "char_cut": outcome.char_cut,
        });
        if !matches!(outcome.mode, slim::Mode::None) {
            if let Value::Object(fields) = &mut entry {
                fields.insert("len".to_string(), Value::from(outcome.bytes.len()));
            }
            out.extend_from_slice(&outcome.bytes);
        }
        reported.push(entry);
    }
    if cursor != payload.len() {
        return Err(Fail::bad("payload length does not match the item lengths"));
    }
    Ok((
        json!({ "items": reported, "before": before_total, "after": after_total }),
        out,
    ))
}

fn put_call(store: &Store, map: &Map<String, Value>, payload: &[u8]) -> Reply {
    let session = text_field(map, "session").ok_or_else(|| Fail::bad("session is required"))?;
    let kind = text_field(map, "kind").unwrap_or("tool");
    let put = store.put(session, kind, payload).map_err(fault)?;
    Ok((
        json!({
            "block_id": put.block_id,
            "sha256": put.sha256,
            "lines": put.line_count,
            "raw_bytes": put.raw_bytes,
            "stored_bytes": put.stored_bytes,
        }),
        Vec::new(),
    ))
}

fn spill_put_call(store: &Store, map: &Map<String, Value>, payload: &[u8]) -> Reply {
    let session = text_field(map, "session").ok_or_else(|| Fail::bad("session is required"))?;
    let put = store.put_spill(session, payload).map_err(fault)?;
    Ok((
        json!({
            "block_id": put.block_id,
            "lines": put.line_count,
            "raw_bytes": put.raw_bytes,
            "stored_bytes": put.stored_bytes,
        }),
        Vec::new(),
    ))
}

fn get_call(store: &Store, map: &Map<String, Value>) -> Reply {
    let block_id = text_field(map, "block_id").ok_or_else(|| Fail::bad("block_id is required"))?;
    let from = number(map, "from", 1) as usize;
    let lines = number(map, "lines", 0) as usize;
    let mode = text_field(map, "mode").unwrap_or("lines");
    let mode = match mode {
        "all" => Mode::All,
        "bytes" => Mode::Range,
        _ => Mode::Lines,
    };
    let fetched = match store.fetch(block_id, mode, from, lines) {
        Ok(fetched) => fetched,
        // A spill block lives in its own table; unfold resolves either kind by
        // block id, so a tool-output handle reads back exactly like a fold block.
        Err(error) if error.to_string().contains("block_missing") => store.fetch_spill(block_id, mode, from, lines).map_err(|error| {
            if error.to_string().contains("block_missing") {
                Fail::new("unknown_block", format!("no archived block {block_id}"))
            } else {
                fault(error)
            }
        })?,
        Err(error) => return Err(fault(error)),
    };
    Ok((
        json!({
            "first_line": fetched.first_line,
            "total_lines": fetched.total_lines,
            "truncated": fetched.truncated,
        }),
        fetched.bytes,
    ))
}

fn has_call(store: &Store, map: &Map<String, Value>) -> Reply {
    let block_id = text_field(map, "block_id").ok_or_else(|| Fail::bad("block_id is required"))?;
    Ok((json!({ "present": store.has(block_id) || store.has_spill(block_id) }), Vec::new()))
}

/// The session-state slot a call names; growth when it names none.
///
/// Two slots share the methods instead of adding a parallel family: one keyed
/// store, one shape of call. The growth baseline is the default because that is
/// what every existing caller (and every stored archive) already means.
fn state_slot<'a>(map: &'a Map<String, Value>) -> Result<&'a str, Fail> {
    let slot = text_field(map, "slot").unwrap_or("growth");
    match slot {
        "growth" | "stats" | "idle" | "stash" | "skills" => Ok(slot),
        _ => Err(Fail::bad("slot must be growth, stats, idle, stash or skills")),
    }
}

fn state_get_call(store: &Store, map: &Map<String, Value>) -> Reply {
    let session = text_field(map, "session").ok_or_else(|| Fail::bad("session is required"))?;
    let slot = state_slot(map)?;
    let found = match slot {
        "stats" => store.get_stats(session),
        "idle" => store.get_idle(session),
        "stash" => store.get_stash(session),
        "skills" => store.get_skills(session),
        _ => store.get_state(session),
    }
    .map_err(fault)?;
    match found {
        Some(value) => {
            // A value bigger than the 16-bit header can carry (a long stash) rides the
            // payload, exactly as a wide search page does; the header only says where.
            // Without this, state.get would answer response_too_large and the caller would
            // read a saved-but-unreadable row as absent - a silent loss across a reload.
            if value.len() > SEARCH_INLINE_LIMIT {
                Ok((json!({ "found": true, "value_in_payload": true }), value.into_bytes()))
            } else {
                Ok((json!({ "found": true, "value": value }), Vec::new()))
            }
        }
        None => Ok((json!({ "found": false }), Vec::new())),
    }
}

fn state_put_call(store: &Store, map: &Map<String, Value>, payload: &[u8]) -> Reply {
    let session = text_field(map, "session").ok_or_else(|| Fail::bad("session is required"))?;
    let slot = state_slot(map)?;
    let json = std::str::from_utf8(payload).map_err(|_| Fail::bad("state payload must be UTF-8"))?;
    match slot {
        "stats" => store.put_stats(session, json),
        "idle" => store.put_idle(session, json),
        "stash" => store.put_stash(session, json),
        "skills" => store.put_skills(session, json),
        _ => store.put_state(session, json),
    }
    .map_err(fault)?;
    Ok((json!({ "saved": true }), Vec::new()))
}

/// Consume a stash or a skills set: delete its row so nothing is left behind. Those
/// two are the only deletable slots. Growth, stats and idle are mutated in place and
/// never consumed, so a stray delete must not let a caller wipe the baseline, the
/// ledger or the idle warning. The skills row is the second deletable one because a
/// mute set that empties must leave no row behind - the plugin deletes it when the
/// last mute is switched back on - while growth, stats and idle must never be wiped.
fn state_delete_call(store: &Store, map: &Map<String, Value>) -> Reply {
    let session = text_field(map, "session").ok_or_else(|| Fail::bad("session is required"))?;
    match state_slot(map)? {
        "stash" => {
            let deleted = store.delete_stash(session).map_err(fault)?;
            Ok((json!({ "deleted": deleted }), Vec::new()))
        }
        "skills" => {
            let deleted = store.delete_skills(session).map_err(fault)?;
            Ok((json!({ "deleted": deleted }), Vec::new()))
        }
        _ => Err(Fail::bad("only the stash and skills slots can be deleted")),
    }
}

/// Every stored value of one slot, newest first: the one call that lets a fresh
/// plugin show old Sessions' counters before any of them has seen a turn.
fn state_list_call(store: &Store, map: &Map<String, Value>) -> Reply {
    let slot = state_slot(map)?;
    let limit = number(map, "limit", 200).clamp(1, 2000) as usize;
    let items = store.list_state(slot, limit).map_err(fault)?;
    let rows: Vec<Value> = items
        .into_iter()
        .map(|(session, value)| json!({ "session": session, "value": value }))
        .collect();
    Ok((json!({ "items": rows }), Vec::new()))
}

fn search_call(store: &Store, map: &Map<String, Value>) -> Reply {
    let query = text_field(map, "query").ok_or_else(|| Fail::bad("query is required"))?;
    if query.trim().is_empty() {
        return Err(Fail::new("empty_query", "query is empty"));
    }
    let context_lines = number(map, "context_lines", 5) as usize;
    let max_hits = number(map, "max_hits", 20).max(1) as usize;
    let page = store
        .search(query, context_lines, text_field(map, "cursor"), max_hits, text_field(map, "session"))
        .map_err(fault)?;
    let value = serde_json::to_value(page).map_err(fault)?;
    let bytes = serde_json::to_vec(&value).map_err(fault)?;
    if bytes.len() <= SEARCH_INLINE_LIMIT {
        Ok((value, Vec::new()))
    } else {
        // A page too big for the 16-bit header rides the payload; the marker says
        // where. This is the one path that keeps a wide recall from overflowing a
        // frame and taking the whole kernel down with it.
        Ok((json!({ "hits_in_payload": true }), bytes))
    }
}

/// The stretch being folded, as the client knows it.
///
/// Owned so the borrowed guide outlives the call: the kernel never sees the span
/// itself, only the words that let a reader point at it in a full conversation.
struct GuideParts {
    messages: usize,
    from_turn: u32,
    to_turn: u32,
    first_role: String,
    first_text: String,
    last_role: String,
    last_text: String,
    notes: usize,
}

impl GuideParts {
    fn borrowed(&self) -> prompt::SpanGuide<'_> {
        prompt::SpanGuide {
            messages: self.messages,
            from_turn: self.from_turn,
            to_turn: self.to_turn,
            first_role: &self.first_role,
            first_text: &self.first_text,
            last_role: &self.last_role,
            last_text: &self.last_text,
            notes: self.notes,
        }
    }
}

fn guide_of(map: &Map<String, Value>) -> Option<GuideParts> {
    let span = map.get("span")?.as_object()?;
    let text = |key: &str, default: &str| {
        span.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(default)
            .to_string()
    };
    Some(GuideParts {
        messages: span.get("messages").and_then(Value::as_u64).unwrap_or(0) as usize,
        from_turn: span.get("from_turn").and_then(Value::as_u64).unwrap_or(0) as u32,
        to_turn: span.get("to_turn").and_then(Value::as_u64).unwrap_or(0) as u32,
        first_role: text("first_role", "first"),
        first_text: text("first_text", "…"),
        last_role: text("last_role", "last"),
        last_text: text("last_text", "…"),
        notes: span.get("notes").and_then(Value::as_u64).unwrap_or(0) as usize,
    })
}

fn fold_call(map: &Map<String, Value>) -> Reply {
    let language = text_field(map, "language").unwrap_or("English");
    // A warm fold rides the session's own prefix, so its rules cannot be the
    // system prompt: the session's own is already there, and replacing it would
    // miss the cache the whole fold is paying to stay inside.
    let cold = map.get("cold").and_then(Value::as_bool).unwrap_or(true);
    let guide = guide_of(map);
    let (rules, directive) = prompt::render_fold(
        cold,
        text_field(map, "focus"),
        language,
        guide.as_ref().map(GuideParts::borrowed).as_ref(),
    );
    Ok((json!({ "rules": rules, "directive": directive }), Vec::new()))
}

/// Reclaim space. `days` and `orphans` ride the header; the live Session ids ride
/// the payload (newline-joined), because a thousand UUIDs would overflow the
/// 16-bit header. The kernel owns no policy: it trims exactly what it is told.
fn cleanup_call(store: &Store, map: &Map<String, Value>, payload: &[u8]) -> Reply {
    let days = number(map, "days", 0);
    let orphans = map.get("orphans").and_then(Value::as_bool).unwrap_or(false);
    let live: Vec<String> = payload
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| String::from_utf8_lossy(line).to_string())
        .collect();
    let report = store.cleanup(days, orphans, &live).map_err(fault)?;
    Ok((serde_json::to_value(report).map_err(fault)?, Vec::new()))
}

fn stats_call(store: &Store) -> Reply {
    let stats = store.stats().map_err(fault)?;
    Ok((
        json!({
            "blocks": stats.blocks,
            "sessions": stats.sessions,
            "raw_bytes": stats.raw_bytes,
            "stored_bytes": stats.stored_bytes,
            "archive": store.root().to_string_lossy(),
        }),
        Vec::new(),
    ))
}
