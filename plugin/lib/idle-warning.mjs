/**
 * The idle-preheat cache warning: one per Session, persisted, dismissed only by a click.
 *
 * A warm preheat fold that suddenly reads far less cache than its own baseline
 * means the upstream TTL expired before our timer fired. The warning tells the
 * reader to lower the idle time. It has no timeout: only a click writes the
 * dismissed bit, and it survives a reload because it lives in the session-state
 * archive slot (not in process memory like the fold news).
 *
 * The single warning shape the client reads: { id, at, actual, expected, mean5,
 * dismissed }. Numbers are percentage points; expected may be null when it
 * could not be computed.
 */

export const IDLE_SERVICE_KEY = 'adgcIdle'

const keyOf = (session) => {
  if (typeof session === 'string') return session
  return session && typeof session.id === 'string' ? session.id : ''
}

const numberOrNull = (value) => {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null
}

export function normalizeWarning(raw) {
  if (!raw || typeof raw !== 'object') return null
  const actual = numberOrNull(raw.actual)
  if (actual === null) return null
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    at: Number(raw.at) || 0,
    actual,
    expected: raw.expected === null || raw.expected === undefined ? null : numberOrNull(raw.expected),
    mean5: numberOrNull(raw.mean5) ?? 0,
    dismissed: raw.dismissed === true,
  }
}

/**
 * The store behind adgcIdle: an in-memory copy in front of the archive's `idle`
 * state slot. loadAll is called once on first read; save is awaited for every
 * change (a dismissal is a write, not an event).
 */
export function createIdleWarnings({ loadAll, save, now = () => Date.now() } = {}) {
  const bySession = new Map()
  let hydrated = typeof loadAll !== 'function'
  let hydrating = null
  let serial = 0

  async function hydrate() {
    if (hydrated) return
    if (hydrating === null) {
      hydrating = Promise.resolve()
        .then(() => loadAll())
        .then((items) => {
          if (!Array.isArray(items)) return
          for (const item of items) {
            if (!item || typeof item.session !== 'string' || !item.session) continue
            const warning = normalizeWarning(item.record)
            if (warning) bySession.set(item.session, warning)
          }
        })
        .catch(() => {})
        .finally(() => { hydrated = true; hydrating = null })
    }
    await hydrating
  }

  return {
    async latest() { await hydrate(); return this.table() },
    table() {
      const sessions = {}
      for (const [key, record] of bySession) sessions[key] = Object.assign({}, record)
      return { sessions }
    },
    /** A judged cache drop for one Session: shows now, no timeout. */
    async warn(session, verdict) {
      const key = keyOf(session)
      if (!key) return null
      const record = normalizeWarning({
        id: String(now()) + '-' + String(++serial), at: now(),
        actual: verdict.actual, expected: verdict.expected, mean5: verdict.mean5, dismissed: false,
      })
      bySession.set(key, record)
      try { if (typeof save === 'function') await save(key, record) } catch { /* memory still has it */ }
      return Object.assign({}, record)
    },
    /** The click (the row's body, or its ×): only this writes the dismissed bit, durably. */
    async dismiss(sessionId) {
      const key = keyOf(sessionId) || (typeof sessionId === 'string' ? sessionId : '')
      const record = bySession.get(key)
      if (!record) return false
      const next = Object.assign({}, record, { dismissed: true })
      // A dismissal is a write, not an event: hide only after the archive says
      // it landed, otherwise a reload would bring the warning back.
      let saved = true
      try { if (typeof save === 'function') saved = await save(key, next) } catch { saved = false }
      if (saved === false) return false
      bySession.set(key, next)
      return true
    },
    clear() { bySession.clear(); hydrated = typeof loadAll !== 'function'; hydrating = null },
  }
}

class IdleService {
  constructor(warnings) {
    this.warnings = warnings
    this.typertRemote = Object.freeze({ service: this, serviceKey: IDLE_SERVICE_KEY, namespace: IDLE_SERVICE_KEY })
  }
  async latest() { try { return await this.warnings.latest() } catch { return { sessions: {} } } }
  async dismiss(sessionId) { try { return await this.warnings.dismiss(sessionId) } catch { return false } }
}

Object.defineProperty(IdleService.prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([
      Object.freeze({ method: 'latest', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'dismiss', invocation: Object.freeze({ kind: 'direct' }) }),
    ]),
  }),
})

export function registerIdleService(ctx, { warnings, log, onResult }) {
  const report = typeof onResult === 'function' ? onResult : () => {}
  if (typeof ctx.provide !== 'function') { report(false, 'ctx.provide: absent'); return () => {} }
  const service = new IdleService(warnings)
  try {
    const dispose = ctx.provide(IDLE_SERVICE_KEY, service)
    report(true)
    return dispose
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    log('idle service not registered: ' + text)
    report(false, text)
    return () => {}
  }
}
