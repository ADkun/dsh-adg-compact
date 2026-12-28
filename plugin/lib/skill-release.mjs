/**
 * The skills a Session has released from re-injection, each behind a waterline.
 *
 * A release record is one map `{ released: { [lowerName]: cutoffSeq } }` in the
 * archive's `skills` state slot. A skill whose latest real load has seq < its
 * cutoff is released: folds stop re-attaching it. A real load at or after the
 * cutoff (user /name, model skill result, PTC dispatch) revives it. Removing the
 * waterline (re-ticking the row, `released: false`) restores re-attachment.
 *
 * Every change is written through; a click that changes nothing is not a write. A
 * slot that cannot be read or written degrades to "no rules" with a log line - it
 * never refuses a step and never empties the panel.
 *
 * Earlier records used `{ muted: [name], dropped: { [name]: cutoff } }`. `readRecord`
 * migrates them once: a muted name becomes a waterline at the session's current
 * seq, and a dropped name keeps its cutoff.
 */

import { defineRemoteService } from './remote-service.mjs'

export const SKILL_RELEASE_SERVICE_KEY = 'adgcSkillRelease'

const message = (error) => (error && error.message ? error.message : String(error))

const idOf = (session) => {
  if (typeof session === 'string') return session
  return session && typeof session.id === 'string' ? session.id : ''
}

const nameKey = (name) => String(name == null ? '' : name).toLowerCase()

function cleanCutoffs(value) {
  const map = new Map()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return map
  for (const [rawKey, rawSeq] of Object.entries(value)) {
    const key = nameKey(rawKey)
    const seq = Number(rawSeq)
    if (key && Number.isFinite(seq) && seq > 0) map.set(key, seq)
  }
  return map
}

/**
 * The one answer an unknown Session, or a plan that threw, gets: nothing to show.
 * `unknown: true` marks it as "the ledger could not be read", not "the ledger is
 * empty", so the panel can say it cannot reach the list yet instead of claiming the
 * switch is off or that no skill was loaded.
 */
function emptyPlan(session) {
  return { session: idOf(session), enabled: false, standDown: false, rows: [], unknown: true }
}

/**
 * The store behind the panel: one `{ released: Map }` per Session, in front of the
 * archive slot. `load(id)` returns the parsed record or null; `save(id, record)`
 * persists `{ released: {...} }` (the slot owner deletes the slot when empty).
 */
export function createSkillReleases({ load, save, log = () => {} } = {}) {
  const bySession = new Map()
  const pending = new Map()
  // One Promise chain per Session id: two writes racing on the same Session must not
  // both read the old rules and clobber each other, while different Sessions never wait.
  const chains = new Map()

  /**
   * The slot's record in defensive form; a read that cannot answer is an empty one.
   * A legacy `{ muted, dropped }` record is folded into `released` here, with
   * `migrated: true` so the caller writes it back once.
   */
  async function readRecord(id, nowSeq) {
    if (typeof load !== 'function') return { released: new Map(), migrated: false }
    try {
      const record = await load(id)
      if (!record || typeof record !== 'object' || Array.isArray(record)) return { released: new Map(), migrated: false }
      const released = cleanCutoffs(record.released)
      const muted = Array.isArray(record.muted) ? record.muted.map(nameKey).filter(Boolean) : []
      const dropped = cleanCutoffs(record.dropped)
      const legacy = muted.length > 0 || dropped.size > 0 || ('muted' in record) || ('dropped' in record)
      if (legacy) {
        const seq = Number(nowSeq)
        const cutoff = Number.isFinite(seq) && seq > 0 ? seq : 1
        for (const name of muted) if (!released.has(name)) released.set(name, cutoff)
        for (const [name, at] of dropped) if (!released.has(name)) released.set(name, at)
      }
      return { released, migrated: legacy }
    } catch (error) {
      // A failed read is NOT cached and never becomes a base for a write: caching
      // "no rules" would silently drop release waterlines until a write overwrote them.
      log('skill release read skipped: ' + message(error))
      return { released: new Map(), migrated: false, failed: true }
    }
  }

  /**
   * One Session's entry, hydrated from the archive once. The read is awaited rather
   * than started and forgotten: the first step after a reload must already know the
   * rules, or it re-injects exactly the skill someone released.
   */
  async function ensure(id, nowSeq) {
    const known = bySession.get(id)
    if (known) return { entry: known, failed: false }
    let waiting = pending.get(id)
    if (!waiting) {
      waiting = readRecord(id, nowSeq)
        .then(async (rec) => {
          if (rec.failed) return { failed: true }
          if (!bySession.has(id)) {
            const entry = { released: new Map(rec.released) }
            bySession.set(id, entry)
            if (rec.migrated) await persist(id, entry)
          }
          return { failed: false }
        })
        .finally(() => { pending.delete(id) })
      pending.set(id, waiting)
    }
    const outcome = await waiting
    // An uncached failure answers an empty reading for this call only; the next call
    // reads the archive again and a write on top of it is refused.
    if (outcome.failed) return { entry: { released: new Map() }, failed: true }
    return { entry: bySession.get(id), failed: false }
  }

  /** Write one Session's entry through; true only when the slot took it. A failure is
   *  reported so the caller can roll the memory copy back to the archived truth. */
  async function persist(id, entry) {
    if (typeof save !== 'function') return false
    try {
      return (await save(id, { released: Object.fromEntries(entry.released) })) !== false
    } catch (error) {
      log('skill release write skipped: ' + message(error))
      return false
    }
  }

  /**
   * Run one write for a Session after every earlier write for that id has settled. A
   * link that rejected does not poison the queue: the swallowed link in `chains` always
   * resolves, so the next call still runs.
   */
  function serialBySession(key, task) {
    const prev = chains.get(key) || Promise.resolve()
    const run = prev.then(() => task())
    chains.set(key, run.then(() => {}, () => {}))
    return run
  }

  // A mutation copies the map before touching it and swaps the entry, so `before`
  // stays the exact pre-write state to restore if the write fails.
  async function commit(key, current, next) {
    bySession.set(key, next)
    if (!(await persist(key, next))) { bySession.set(key, current); return false }
    return true
  }

  return {
    /** The session's rules as fresh copies: a reader cannot change the store here. */
    async rules(id, nowSeq) {
      const key = idOf(id)
      if (!key) return { released: new Map() }
      const { entry } = await ensure(key, nowSeq)
      return { released: new Map(entry.released) }
    },
    /**
     * Release one name at `cutoffSeq`, or lift its waterline. True when the store
     * holds the requested state and the slot took it (a no-op change is not a write).
     */
    async set(id, name, released, cutoffSeq) {
      const key = idOf(id)
      const target = nameKey(name)
      const want = released === true
      const cutoff = Number(cutoffSeq)
      if (!key || !target) return false
      if (want && (!Number.isFinite(cutoff) || cutoff <= 0)) return false
      return serialBySession(key, async () => {
        const { entry: current, failed } = await ensure(key, cutoffSeq)
        // Never write on top of a read that failed: that would replace the archive.
        if (failed) return false
        const had = current.released.has(target)
        if (want && had && current.released.get(target) === cutoff) return true
        if (!want && !had) return true
        const next = { released: new Map(current.released) }
        if (want) next.released.set(target, cutoff)
        else next.released.delete(target)
        return commit(key, current, next)
      })
    },
  }
}

class SkillReleaseService {
  constructor({ sessions, releases, plan, log = () => {} }) {
    this.sessions = sessions
    this.releases = releases
    this.planOf = plan
    this.log = log
  }

  /** The live Session object: the plan scans its log, and the browser only sends an id. */
  sessionOf(sessionId) {
    const id = idOf(sessionId)
    if (!id || !this.sessions || typeof this.sessions.get !== 'function') return undefined
    return this.sessions.get(id)
  }

  async plan(sessionId) {
    const id = idOf(sessionId)
    const session = this.sessionOf(id)
    if (!session) {
      this.log('skill release plan skipped: no live session ' + id)
      return emptyPlan(id)
    }
    try {
      const rules = await this.releases.rules(id, Number(session.seq))
      return await this.planOf(session, { released: rules.released })
    } catch (error) {
      this.log('skill release plan skipped: ' + message(error))
      return emptyPlan(id)
    }
  }

  // Landed writes answer with the whole fresh plan: one answer, so the panel repaints
  // from the server's truth instead of guessing. A failed write (false or throw, after
  // the store rolled memory back) answers null so the panel keeps its old list and
  // warns, never painting a write that did not land.
  async release(sessionId, name, released) {
    const id = idOf(sessionId)
    if (!id) return emptyPlan(id)
    const session = this.sessionOf(id)
    if (!session) return this.plan(id)
    let ok = false
    try { ok = await this.releases.set(id, name, released === true, Number(session.seq)) } catch (error) { this.log('skill release write skipped: ' + message(error)) }
    return ok === true ? this.plan(id) : null
  }
}

export const registerSkillReleaseService = defineRemoteService({
  key: SKILL_RELEASE_SERVICE_KEY,
  Service: SkillReleaseService,
  methods: ['plan', 'release'],
  build: ({ sessions, releases, plan, log }) => new SkillReleaseService({ sessions, releases, plan, log }),
})
