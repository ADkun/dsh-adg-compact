/**
 * Carry a model's pre-fold stash across the fold.
 *
 * A fold replaces a span of messages with one note, and the note is a paraphrase:
 * a model that saved a stretch of exact work cannot count on the summary to keep
 * it, and the model reading the note back is not always the one that saved it. The
 * `stash` tool writes text out of the conversation; this module puts it back,
 * verbatim, exactly once, on the first step after the fold that took the span it
 * was saved for. See docs/design.md R34.
 *
 * It is one-shot and durable, the deliberate opposite of skill-reinject:
 *   - durable   the saved text lives in a kernel state slot ('stash'), so it outlives
 *               a restart and a warm fold (skill-reinject re-derives from the log and
 *               keeps nothing).
 *   - one-shot   the row is deleted the moment its copy has landed on the surface -
 *               or a newer fold has swept past it - so nothing accumulates. To carry
 *               the same thought across a second fold, the model stashes again.
 *   - never lost if the emitting step never landed (an abort), the row is still
 *               there and is re-emitted on the next beat, not silently dropped.
 */
import { randomUUID } from 'node:crypto'

/** The source.form that marks a re-injected stash (its own kind, not skill-reinvoke). */
export const STASH_SOURCE_FORM = 'stash-reinvoke'
/** The one line that leads a carried-back stash, so the model knows why it reappeared. */
export const STASH_LEAD = 'Important info you stashed before the fold:'
/** Mirrors NS in index.js: the plugin namespace the injected source carries. */
const SELF_KIND = 'dsh-adg-compact'

function kindOf(source) {
  return source ? String(source.kind || '').split('/')[0] : ''
}

function messageOf(error) {
  return error && error.message ? String(error.message) : String(error)
}

/** The seq of the nearest compaction/summary event, or undefined when none exists. */
export function latestSummarySeq(session) {
  if (!session || typeof session.eventAt !== 'function') return undefined
  const end = Number(session.seq)
  if (!Number.isFinite(end) || end <= 0) return undefined
  for (let seq = end - 1; seq >= 0; seq -= 1) {
    let event
    try { event = session.eventAt(seq) } catch { event = undefined }
    if (event && event.type === 'compaction/summary') return seq
  }
  return undefined
}

/** Whether a surface node already carries this stash's re-injected copy. */
export function stashOnSurface(session, id) {
  const nodes = session && session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : []
  for (const seq of nodes) {
    let message
    try {
      const event = typeof session.eventAt === 'function' ? session.eventAt(seq) : undefined
      message = event ? (typeof session.deriveEventMessage === 'function' ? session.deriveEventMessage(event) : event.data && event.data.message) : undefined
    } catch { message = undefined }
    if (!message) continue
    const src = message.source || {}
    if (kindOf(src) === SELF_KIND && src.form === STASH_SOURCE_FORM && src.id === id) return true
  }
  return false
}

/** The one message shape this service mints: the verbatim text under the lead line. */
export function stashMessage(row) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: STASH_LEAD + '\n\n' + String(row.text == null ? '' : row.text) }],
    source: { kind: SELF_KIND, form: STASH_SOURCE_FORM, id: row.id },
  }
}

/**
 * The service the plugin mounts. `store` is the durable slot: load/save/clear one
 * row per session (a plain object `{ id, text, savedSeq, injectedSeq }`). The row is
 * cached in memory per session so the hot pre-step reads it once, not once a beat.
 */
export function createStashReinject({ store, log = () => {} }) {
  const cache = new WeakMap()

  async function entryFor(session) {
    let entry = cache.get(session)
    if (!entry) {
      let row
      try {
        row = await store.load(session)
      } catch (error) {
        // A load that FAILED (a transient kernel error) is not cached: pinning "no row"
        // for the session would drop a valid stash until the next write. Return a blank
        // view for this beat and read again next time.
        log('stash load skipped: ' + messageOf(error))
        return { row: null }
      }
      entry = { row: row && typeof row === 'object' ? row : null }
      cache.set(session, entry)
    }
    return entry
  }

  async function persist(session, row) {
    try { await store.save(session, row); return true } catch (error) { log('stash save skipped: ' + messageOf(error)); return false }
  }

  async function drop(session) {
    try { await store.clear(session); return true } catch (error) { log('stash clear skipped: ' + messageOf(error)); return false }
  }

  /** The `stash` tool body: '' clears the slot; anything else replaces it. */
  async function set(session, content) {
    const text = typeof content === 'string' ? content : ''
    const entry = await entryFor(session)
    if (text === '') {
      await drop(session)
      entry.row = null
      return { stored: false, cleared: true, chars: 0 }
    }
    const row = { id: randomUUID(), text, savedSeq: Number(session && session.seq) || 0, injectedSeq: null }
    const stored = await persist(session, row)
    entry.row = stored ? row : null
    return { stored, cleared: false, chars: text.length }
  }

  /**
   * The per-step hook: return the stash message to splice in, or [].
   *
   * The state machine, in one place:
   *   not injected yet    -> wait for a fold AFTER the save, then emit once.
   *   injected, landed    -> consumed: delete the row.
   *   injected, new fold  -> consumed: the fold swept past it, delete the row.
   *   injected, neither   -> the emitting step never landed: re-emit, never lose it.
   */
  async function messagesFor(session, _decision) {
    const entry = await entryFor(session)
    const row = entry.row
    if (!row || !row.text) return []
    const summary = latestSummarySeq(session)
    const now = Number(session && session.seq) || 0
    if (row.injectedSeq == null) {
      // Not carried across yet: only a fold that landed AFTER the save wakes it. A
      // summary before the save belongs to an older span and must not fire it.
      if (summary == null || summary < Number(row.savedSeq || 0)) return []
      row.injectedSeq = now
      await persist(session, row)
      return [stashMessage(row)]
    }
    // Already emitted once. Done once that copy is on the surface OR a newer fold has
    // swept past it; otherwise the step that should have carried it did not land, so
    // clear the flag and emit again - a stash is never silently dropped.
    if (stashOnSurface(session, row.id) || (summary != null && summary >= Number(row.injectedSeq))) {
      await drop(session)
      entry.row = null
      return []
    }
    row.injectedSeq = now
    await persist(session, row)
    return [stashMessage(row)]
  }

  return { set, messagesFor }
}
