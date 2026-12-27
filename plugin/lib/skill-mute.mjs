/**
 * The skills one Session has switched re-injection off for, or dropped from its panel.
 *
 * The global blocklist in settings is a policy for every session this plugin
 * serves; a row in the panel is a decision about the conversation in front of you.
 * Keeping them in separate places is what lets a reader mute a skill here without
 * editing a setting that governs every other session too.
 *
 * The rules live in the archive's own `skills` state slot as one record
 * `{ muted: [lowerName], dropped: { [lowerName]: cutoffSeq } }`, so they survive a
 * reload and the fold that would otherwise take them away, and every change is
 * written through: a toggle or a removal is a write, not a piece of UI state. A slot
 * that cannot be read or written degrades to "no rules" with a log line - it never
 * refuses a step and never empties the panel.
 */

import { defineRemoteService } from './remote-service.mjs'

export const SKILL_MUTE_SERVICE_KEY = 'adgcSkillMute'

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
 * switch is off or that no skill was folded away.
 */
function emptyPlan(session) {
  return { session: idOf(session), enabled: false, cap: 0, muted: 0, rows: [], unknown: true }
}

/**
 * The store behind the panel: one `{ muted: Set, dropped: Map }` per Session, in
 * front of the archive slot. `load(id)` returns the parsed record or null;
 * `save(id, record)` persists `{ muted: [...], dropped: {...} }` (the slot owner
 * deletes the slot only when both are empty).
 */
export function createSessionMutes({ load, save, log = () => {} } = {}) {
  const bySession = new Map()
  const pending = new Map()
  // One Promise chain per Session id: two writes racing on the same Session must not
  // both read the old rules and clobber each other, while different Sessions never wait.
  const chains = new Map()

  /** The slot's record in defensive form; a read that cannot answer is an empty one. */
  async function readRecord(id) {
    if (typeof load !== 'function') return { muted: [], dropped: new Map() }
    try {
      const record = await load(id)
      const muted = record && Array.isArray(record.muted) ? record.muted.map(nameKey).filter(Boolean) : []
      return { muted, dropped: cleanCutoffs(record && record.dropped) }
    } catch (error) {
      log('skill mute read skipped: ' + message(error))
      return { muted: [], dropped: new Map() }
    }
  }

  /**
   * One Session's entry, hydrated from the archive once. The read is awaited rather
   * than started and forgotten: the first step after a reload must already know the
   * rules, or it re-injects exactly the skill someone switched off.
   */
  async function ensure(id) {
    const known = bySession.get(id)
    if (known) return known
    let waiting = pending.get(id)
    if (!waiting) {
      waiting = readRecord(id)
        .then((rec) => {
          if (!bySession.has(id)) {
            bySession.set(id, { muted: new Set(rec.muted), dropped: new Map(rec.dropped) })
          }
          return bySession.get(id)
        })
        .finally(() => { pending.delete(id) })
      pending.set(id, waiting)
    }
    return waiting
  }

  /** Write one Session's entry through; true only when the slot took it. A failure is
   *  reported so the caller can roll the memory copy back to the archived truth. */
  async function persist(id, entry) {
    if (typeof save !== 'function') return false
    try {
      return (await save(id, { muted: [...entry.muted], dropped: Object.fromEntries(entry.dropped) })) !== false
    } catch (error) {
      log('skill mute write skipped: ' + message(error))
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

  // Every mutation copies both containers before touching them and swaps the entry,
  // so `before` stays the exact pre-write state to restore if the write fails.
  async function commit(key, current, next) {
    bySession.set(key, next)
    if (!(await persist(key, next))) { bySession.set(key, current); return false }
    return true
  }

  return {
    /** The session's rules as fresh copies: a reader cannot change the store here. */
    async rules(id) {
      const key = idOf(id)
      if (!key) return { muted: new Set(), dropped: new Map() }
      const entry = await ensure(key)
      return { muted: new Set(entry.muted), dropped: new Map(entry.dropped) }
    },
    /** Switch one name on or off. True when the store holds it and the slot took it. */
    async set(id, name, on) {
      const key = idOf(id)
      const target = nameKey(name)
      if (!key || !target) return false
      return serialBySession(key, async () => {
        const current = await ensure(key)
        const had = current.muted.has(target)
        // A click that changes nothing is not a write: the panel rebuilds itself from
        // the answer either way, and an unchanged row must not cost a kernel call.
        if ((on === true) === had) return true
        const next = { muted: new Set(current.muted), dropped: new Map(current.dropped) }
        if (on === true) next.muted.add(target)
        else next.muted.delete(target)
        return commit(key, current, next)
      })
    },
    /** Restore all mutes of one Session (the one reset). Drops are not cleared. */
    async clear(id) {
      const key = idOf(id)
      if (!key) return false
      return serialBySession(key, async () => {
        const current = await ensure(key)
        if (current.muted.size === 0) return true
        const next = { muted: new Set(), dropped: new Map(current.dropped) }
        return commit(key, current, next)
      })
    },
    /** Remove a name from the panel behind a waterline and unmute it in one write. */
    async drop(id, name, cutoffSeq) {
      const key = idOf(id)
      const target = nameKey(name)
      const cutoff = Number(cutoffSeq)
      if (!key || !target || !Number.isFinite(cutoff) || cutoff <= 0) return false
      return serialBySession(key, async () => {
        const current = await ensure(key)
        if (current.dropped.get(target) === cutoff && !current.muted.has(target)) return true
        const next = { muted: new Set(current.muted), dropped: new Map(current.dropped) }
        next.dropped.set(target, cutoff)
        next.muted.delete(target)
        return commit(key, current, next)
      })
    },
    /** Undo a removal: lift its waterline and put back its prior mute state. */
    async undrop(id, name, wasMuted) {
      const key = idOf(id)
      const target = nameKey(name)
      if (!key || !target) return false
      return serialBySession(key, async () => {
        const current = await ensure(key)
        const remute = wasMuted === true
        if (!current.dropped.has(target) && (!remute || current.muted.has(target))) return true
        const next = { muted: new Set(current.muted), dropped: new Map(current.dropped) }
        next.dropped.delete(target)
        if (remute) next.muted.add(target)
        return commit(key, current, next)
      })
    },
  }
}

class SkillMuteService {
  constructor({ sessions, mutes, plan, log = () => {} }) {
    this.sessions = sessions
    this.mutes = mutes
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
      this.log('skill mute plan skipped: no live session ' + id)
      return emptyPlan(id)
    }
    try {
      const rules = await this.mutes.rules(id)
      return await this.planOf(session, { muted: rules.muted, dropped: rules.dropped })
    } catch (error) {
      this.log('skill mute plan skipped: ' + message(error))
      return emptyPlan(id)
    }
  }

  // Landed writes answer with the whole fresh plan: one answer, so the panel repaints
  // from the server's truth instead of guessing. A failed write (false or throw, after
  // the store rolled memory back) answers null so the panel keeps its old list or
  // undo offer and warns, never painting a write that did not land.
  async mute(sessionId, name, muted) {
    const id = idOf(sessionId)
    if (!id) return emptyPlan(id)
    let ok = false
    try { ok = await this.mutes.set(id, name, muted === true) } catch (error) { this.log('skill mute write skipped: ' + message(error)) }
    return ok === true ? this.plan(id) : null
  }

  async clear(sessionId) {
    const id = idOf(sessionId)
    if (!id) return emptyPlan(id)
    let ok = false
    try { ok = await this.mutes.clear(id) } catch (error) { this.log('skill mute clear skipped: ' + message(error)) }
    return ok === true ? this.plan(id) : null
  }

  /** Cutoff is the live session's current seq (the next event's seq): only loads with seq >= cutoff resurrect. */
  async drop(sessionId, name) {
    const id = idOf(sessionId)
    if (!id) return emptyPlan(id)
    const session = this.sessionOf(id)
    const cutoff = session ? Number(session.seq) : NaN
    if (!session || !Number.isFinite(cutoff) || cutoff <= 0) return this.plan(id)
    let ok = false
    try { ok = await this.mutes.drop(id, name, cutoff) } catch (error) { this.log('skill mute drop skipped: ' + message(error)) }
    return ok === true ? this.plan(id) : null
  }

  async undrop(sessionId, name, wasMuted) {
    const id = idOf(sessionId)
    if (!id) return emptyPlan(id)
    if (!this.sessionOf(id)) return this.plan(id)
    let ok = false
    try { ok = await this.mutes.undrop(id, name, wasMuted === true) } catch (error) { this.log('skill mute undrop skipped: ' + message(error)) }
    return ok === true ? this.plan(id) : null
  }
}

export const registerSkillMuteService = defineRemoteService({
  key: SKILL_MUTE_SERVICE_KEY,
  Service: SkillMuteService,
  methods: ['plan', 'mute', 'clear', 'drop', 'undrop'],
  build: ({ sessions, mutes, plan, log }) => new SkillMuteService({ sessions, mutes, plan, log }),
})
