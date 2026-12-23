/**
 * The session log seam.
 *
 * The Host exposes a Session as a surface plus a log: `seq` is the number of
 * events, `eventAt(seq)` reads one, and `deriveEventMessage(event)` turns one
 * into the message the model saw. Every reader used to carry its own answer to
 * the same four questions - what happens when an eventAt throws, how a `compaction/summary`
 * describes the same span, how the shadowed seqs form a hull, and what a
 * message's source kind is - and they drifted. This leaf owns those answers.
 *
 * Nothing here decides what a reader means by an event: the callers still choose
 * whether they want the latest summary, a surface walk, or a cache sample. They
 * only stop re-implementing the wire.
 */

/** The plugin namespace; mirrors NS in index.js (the injected source kind). */
export const SELF_KIND = 'dsh-adg-compact'

/** A source kind without its sub-kind: 'tool/result' -> 'tool'. */
export function kindOf(source) {
  return source ? String(source.kind || '').split('/')[0] : ''
}

/**
 * Read one event without letting one bad seq stop a scan.
 *
 * `error` is kept apart from `event`: an empty gap and a throw are different
 * facts to a forward scanner (the latter must not advance past the seq it could
 * not read), while a tolerant backwards scan can ignore both.
 */
export function readEvent(session, seq) {
  if (!session || typeof session.eventAt !== 'function') return { event: undefined, error: null }
  try {
    return { event: session.eventAt(seq) || undefined, error: null }
  } catch (error) {
    return { event: undefined, error }
  }
}

/** The tolerant form most callers want: a missing or unreadable event is simply absent. */
export function eventAt(session, seq) {
  return readEvent(session, seq).event
}

/** The message an event produced, or undefined when the event or derivation is absent. */
export function messageOfEvent(session, event) {
  if (!event) return undefined
  try {
    if (typeof session.deriveEventMessage === 'function') return session.deriveEventMessage(event)
    return event.data && event.data.message
  } catch {
    return undefined
  }
}

/** Every surface node as `{ seq, event, message }`, skipping the unreadable ones. */
export function surfaceMessages(session) {
  const nodes = session && session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : []
  const out = []
  for (const seq of nodes) {
    const event = eventAt(session, seq)
    const message = messageOfEvent(session, event)
    if (message) out.push({ seq, event, message })
  }
  return out
}

/** The nearest `compaction/summary` event and its seq, without interpreting its range. */
export function latestSummaryEvent(session) {
  if (!session || typeof session.eventAt !== 'function') return undefined
  const end = Number(session.seq)
  if (!Number.isFinite(end) || end <= 0) return undefined
  for (let seq = end - 1; seq >= 0; seq -= 1) {
    const event = eventAt(session, seq)
    if (event && event.type === 'compaction/summary') return { event, seq }
  }
  return undefined
}

/** The seq of the nearest `compaction/summary`, or undefined when none exists. */
export function latestSummarySeq(session) {
  const found = latestSummaryEvent(session)
  return found ? found.seq : undefined
}

/**
 * The explicit shadowed seq list a summary carries, or null when it has none.
 *
 * shadowedRange is ordered by surface POSITION, not numeric seq: a landed
 * replacement leaves a fresh high-seq note at an older position, so start can
 * exceed end and the two endpoints do not bound every shadowed seq.
 */
export function shadowedSeqsOf(data) {
  const seqs = data && data.shadowedSeqs
  if (!Array.isArray(seqs)) return null
  const out = []
  for (const s of seqs) {
    const n = Number(s)
    if (Number.isFinite(n)) out.push(n)
  }
  return out.length ? out : null
}

/**
 * The nearest summary with a well-formed range, as
 * `{ event, seq, start, end, seqs, compactionId }`. A summary whose range is
 * missing or malformed is not a usable summary: the caller must not guess.
 */
export function latestSummary(session) {
  const found = latestSummaryEvent(session)
  if (!found) return undefined
  const range = found.event.data && found.event.data.shadowedRange
  if (!range || !Number.isFinite(Number(range.start)) || !Number.isFinite(Number(range.end))) return undefined
  return {
    event: found.event,
    seq: found.seq,
    start: Number(range.start),
    end: Number(range.end),
    seqs: shadowedSeqsOf(found.event.data),
    compactionId: found.event.data.compactionId,
  }
}

/** Gather the events in [start, end] by seq (each tagged with its seq for ordering). */
export function eventsInRange(session, start, end) {
  const out = []
  for (let seq = start; seq <= end; seq += 1) {
    const event = eventAt(session, seq)
    if (event) out.push(event.seq === undefined ? { ...event, seq } : event)
  }
  return out
}

/**
 * The raw events a summary shadowed, by NUMERIC seq hull.
 *
 * shadowedSeqs lists the surface nodes the fold removed, but their seqs are not
 * a numeric interval. Take the hull of the listed seqs and scan every event in
 * it, so nested, non-surface events (tool/ptc-dispatch, a classic skill
 * tool/result) are caught too. Fall back to the range hull when the log carries
 * no shadowedSeqs.
 */
export function shadowedEvents(session, entry) {
  const seqs = Array.isArray(entry && entry.seqs) && entry.seqs.length ? entry.seqs : null
  const lo = seqs ? Math.min(...seqs) : Math.min(Number(entry && entry.start), Number(entry && entry.end))
  const hi = seqs ? Math.max(...seqs) : Math.max(Number(entry && entry.start), Number(entry && entry.end))
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) return []
  return eventsInRange(session, lo, hi)
}
