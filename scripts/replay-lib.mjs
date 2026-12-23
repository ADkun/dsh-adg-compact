/**
 * Shared plumbing for the replay harness. Runs once, by hand, against a developer's
 * own captured DSH session and turns it into the two things a fixture pins: the
 * planner's surface, and the pre-slim tool texts the kernel once shortened. None of
 * this ships; the committed fixture is plain JSON the test replays without any of it.
 */
import { readFileSync, existsSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { join, dirname } from 'node:path'

import { readSurface, planTail } from '../plugin/lib/fold.mjs'

const SURFACE_TYPES = new Set(['system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result'])

export function inflateEvents(file) {
  const raw = zstdDecompressSync(readFileSync(file)).toString('utf8')
  const events = []
  for (const line of raw.split('\n')) {
    const t = line.trim()
    if (!t) continue
    try { events.push(JSON.parse(t)) } catch { /* a torn tail line is not a fact */ }
  }
  return events
}

/**
 * The final surface seqs, by replaying the platform's own surface plan.
 *
 * Every surface event carries a top-level `surfaceOp`: 'append', or
 * { op: 'replace', startSeq, endSeq }. That op IS the platform's record of what the
 * surface became (a fold's note replaces the span it shadowed, a system re-send
 * replaces the head system, a rewind rewrites a range), so replaying it positionally
 * reproduces the exact surface the platform serves - no guessing from shadowedSeqs.
 * A replace seats its event at the first index of the range it removes.
 */
export function reconstructSurface(events) {
  const surface = []
  for (const e of events) {
    if (typeof e.seq !== 'number') continue
    const op = e.surfaceOp
    if (op === undefined || op === null) continue
    if (op === 'append' || (op && op.op === 'append')) { surface.push(e.seq); continue }
    if (op && op.op === 'replace') {
      const iS = surface.indexOf(Number(op.startSeq))
      const iE = surface.indexOf(Number(op.endSeq))
      if (iS < 0 || iE < 0) throw new Error('surfaceOp replace endpoints not on the surface (startSeq=' + op.startSeq + ', endSeq=' + op.endSeq + '); the log is corrupt or the replay diverged')
      const from = Math.min(iS, iE)
      const to = Math.max(iS, iE)
      surface.splice(from, to - from + 1, e.seq)
    }
  }
  return surface
}

/** A session-shaped view of the log, enough for readSurface and planTail. */
export function makeSession(events, surfaceSeqs) {
  const bySeq = []
  let max = -1
  for (const e of events) {
    if (typeof e.seq !== 'number') continue
    bySeq[e.seq] = e
    if (e.seq > max) max = e.seq
  }
  return {
    id: 'replay',
    get seq() { return max + 1 },
    surface: { nodes: surfaceSeqs },
    eventAt(seq) { return bySeq[seq] },
    deriveEventMessage(event) {
      if (!event || !event.data) return undefined
      const message = event.data.message || event.data
      if (!message) return undefined
      const role = message.role
      if (role === 'system' || role === 'developer' || role === 'assistant') {
        const c = message.content
        if (c === undefined || c === null || c.length === 0) return undefined
      }
      return message
    },
  }
}

/** The planner's surface and the open turn, from the same events the plugin reads: the surface rebuilt from each event's surfaceOp, token counts via the estimator fallback (no host meter runs offline). */
export function capturePlan(events) {
  const surfaceSeqs = reconstructSurface(events)
  const session = makeSession(events, surfaceSeqs)
  const nodes = readSurface(session, undefined).map(({ message, ...rest }) => rest)
  const tail = planTail(session)
  return { openTurn: 'open_turn' in tail ? tail.open_turn : undefined, nodes }
}

/** The pre-slim tool texts this session spilled, biggest first. */
export async function readSpills(sqlitePath, candidateIds) {
  if (!existsSync(sqlitePath)) return { units: [], note: 'no archive at ' + sqlitePath }
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try { db = new DatabaseSync(sqlitePath, { readOnly: true }) } catch (e) { return { units: [], note: 'cannot open archive: ' + e.message } }
  try {
    const wanted = new Set(candidateIds.filter(Boolean))
    const hashes = new Set()
    for (const row of db.prepare('SELECT hash, raw_id FROM sessions').all()) {
      if (wanted.has(row.raw_id)) hashes.add(row.hash)
    }
    if (hashes.size === 0) return { units: [], note: 'no session hash for ' + [...wanted].join(',') }
    const archiveDir = dirname(sqlitePath)
    const units = []
    const seen = new Set()
    for (const h of hashes) {
      const rows = db.prepare('SELECT block_id, raw_bytes, line_count FROM tool_spill WHERE session_hash = ? ORDER BY raw_bytes DESC').all(h)
      for (const r of rows) {
        if (seen.has(r.block_id)) continue
        seen.add(r.block_id)
        const text = readSpillText(archiveDir, r.block_id)
        if (text == null) continue
        units.push({ block: r.block_id, rawBytes: Number(r.raw_bytes), lineCount: Number(r.line_count), chars: text.length, text })
      }
    }
    return { units, note: null }
  } finally {
    try { db.close() } catch {}
  }
}

function readSpillText(archiveDir, blockId) {
  const f = join(archiveDir, 'payload-spill', blockId.slice(1, 3), blockId + '.zst')
  if (!existsSync(f)) return null
  try { return zstdDecompressSync(readFileSync(f)).toString('utf8') } catch { return null }
}
