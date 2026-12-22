/**
 * The skills one Session has switched re-injection off for.
 *
 * The global blocklist in settings is a policy for every session this plugin
 * serves; a row in the panel is a decision about the conversation in front of you.
 * Keeping them in separate places is what lets a reader mute a skill here without
 * editing a setting that governs every other session too.
 *
 * The set lives in the archive's own `skills` state slot, so it survives a reload
 * and the fold that would otherwise take it away, and every change is written
 * through: a toggle is a write, not a piece of UI state. A slot that cannot be read
 * or written degrades to "no mutes" with a log line - it never refuses a step and
 * never empties the panel.
 */

export const SKILL_MUTE_SERVICE_KEY = 'adgcSkillMute'

const message = (error) => (error && error.message ? error.message : String(error))

const idOf = (session) => {
  if (typeof session === 'string') return session
  return session && typeof session.id === 'string' ? session.id : ''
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
 * The store behind the panel: one Set of lowercased names per Session, in front of
 * the archive slot. `load(id)` returns the parsed record or null; `save(id, names)`
 * persists { muted: [...] }, or deletes the slot when the set is empty.
 */
export function createSessionMutes({ load, save, log = () => {} } = {}) {
  const bySession = new Map()
  const pending = new Map()
  // One Promise chain per Session id: two switches racing on the same Session must not
  // both read the old set and clobber each other, while different Sessions never wait.
  const chains = new Map()

  /** The slot's record as a name list; a read that cannot answer is an empty one. */
  async function readRecord(id) {
    if (typeof load !== 'function') return []
    try {
      const record = await load(id)
      return record && Array.isArray(record.muted) ? record.muted : []
    } catch (error) {
      log('skill mute read skipped: ' + message(error))
      return []
    }
  }

  /**
   * One Session's set, hydrated from the archive once. The read is awaited rather
   * than started and forgotten: the first step after a reload must already know the
   * mutes, or it re-injects exactly the skill someone switched off.
   */
  async function ensure(id) {
    const known = bySession.get(id)
    if (known) return known
    let waiting = pending.get(id)
    if (!waiting) {
      waiting = readRecord(id)
        .then((names) => {
          if (!bySession.has(id)) {
            const set = new Set()
            for (const name of names) {
              const key = String(name == null ? '' : name).toLowerCase()
              if (key) set.add(key)
            }
            bySession.set(id, set)
          }
          return bySession.get(id)
        })
        .finally(() => { pending.delete(id) })
      pending.set(id, waiting)
    }
    return waiting
  }

  /** Write one Session's set through; true only when the slot took it. A failure is
   *  reported so the caller can roll the memory copy back to the archived truth. */
  async function persist(id, set) {
    if (typeof save !== 'function') return false
    try {
      return (await save(id, [...set])) !== false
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

  return {
    /** The muted names for one Session. A copy: a reader cannot change the store here. */
    async muted(id) {
      const key = idOf(id)
      if (!key) return new Set()
      return new Set(await ensure(key))
    },
    /** Switch one name on or off. True when the store holds it and the slot took it. */
    async set(id, name, on) {
      const key = idOf(id)
      const target = String(name == null ? '' : name).toLowerCase()
      if (!key || !target) return false
      return serialBySession(key, async () => {
        const current = await ensure(key)
        const had = current.has(target)
        // A click that changes nothing is not a write: the panel rebuilds itself from
        // the answer either way, and an unchanged row must not cost a kernel call.
        if ((on === true) === had) return true
        const before = current
        const next = new Set(current)
        if (on === true) next.add(target)
        else next.delete(target)
        bySession.set(key, next)
        // A write that did not land must not survive in memory: roll back to the set as
        // it was, so the panel draws the archive's truth, never a phantom mute.
        if (!(await persist(key, next))) { bySession.set(key, before); return false }
        return true
      })
    },
    /** Undo every mute of one Session: the panel's one reset. */
    async clear(id) {
      const key = idOf(id)
      if (!key) return false
      return serialBySession(key, async () => {
        const current = await ensure(key)
        if (current.size === 0) return true
        const before = current
        const empty = new Set()
        bySession.set(key, empty)
        if (!(await persist(key, empty))) { bySession.set(key, before); return false }
        return true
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
    this.typertRemote = Object.freeze({ service: this, serviceKey: SKILL_MUTE_SERVICE_KEY, namespace: SKILL_MUTE_SERVICE_KEY })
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
      return await this.planOf(session, { muted: await this.mutes.muted(id) })
    } catch (error) {
      this.log('skill mute plan skipped: ' + message(error))
      return emptyPlan(id)
    }
  }

  // A switch and a reset both write, then answer with the whole fresh plan: one
  // answer, so the panel repaints from the server's truth instead of guessing.
  async mute(sessionId, name, muted) {
    const id = idOf(sessionId)
    if (!id) return emptyPlan(id)
    try {
      await this.mutes.set(id, name, muted === true)
    } catch (error) {
      this.log('skill mute write skipped: ' + message(error))
    }
    return this.plan(id)
  }

  async clear(sessionId) {
    const id = idOf(sessionId)
    if (!id) return emptyPlan(id)
    try {
      await this.mutes.clear(id)
    } catch (error) {
      this.log('skill mute clear skipped: ' + message(error))
    }
    return this.plan(id)
  }
}

// The Gateway derives a method's arguments from its own declaration, so the names
// here are the wire: the browser sends sessionId / name / muted.
Object.defineProperty(SkillMuteService.prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([
      Object.freeze({ method: 'plan', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'mute', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'clear', invocation: Object.freeze({ kind: 'direct' }) }),
    ]),
  }),
})

export function registerSkillMuteService(ctx, { sessions, mutes, plan, log, onResult }) {
  const report = typeof onResult === 'function' ? onResult : () => {}
  if (typeof ctx.provide !== 'function') { report(false, 'ctx.provide: absent'); return () => {} }
  const service = new SkillMuteService({ sessions, mutes, plan, log })
  try {
    const dispose = ctx.provide(SKILL_MUTE_SERVICE_KEY, service)
    report(true)
    return dispose
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    log('skill mute service not registered: ' + text)
    report(false, text)
    return () => {}
  }
}
