/**
 * The composer's cumulative folding account.
 *
 * Unlike the fold news (a broadcast that lives one fold and forgets it), this is a
 * ledger: per Session, how many folds landed, how many tool results were trimmed,
 * and how many tokens those two acts have taken out of this conversation. It
 * survives a plugin reload because the archive holds it (session_stats), and it is
 * served over the same zero-argument Remote shape as the news.
 *
 * Two rules decide the numbers:
 * - a fold counts only when it landed (a refusal changes nothing, so it is not a
 *   saving and not a fold);
 * - slots are counted by the text blocks a trim actually shortened, and a trim is
 *   lossy when at least one of those blocks was cut inside a line (a character
 *   cut cannot be recovered by re-reading a narrower range).
 */

export const STATS_SERVICE_KEY = 'adgcStats'

/** The counters, in the order a persisted record carries them. */
const FIELDS = ['folds', 'foldSaved', 'slims', 'slimSaved', 'segments', 'lossy']

/** A counter as a whole, non-negative number; anything unusable is 0. */
function countOf(value) {
  const number = Math.round(Number(value))
  if (!Number.isFinite(number) || number <= 0) return 0
  return Math.min(number, Number.MAX_SAFE_INTEGER)
}

function keyOf(session) {
  if (typeof session === 'string') return session
  const id = session && session.id
  return typeof id === 'string' ? id : ''
}

/** The zero record: a Session nobody has folded or trimmed yet. */
export function blankStats() {
  const blank = {}
  for (const field of FIELDS) blank[field] = 0
  return blank
}

/** A stored (or hand-built) record, with every field made safe. */
export function normalizeStats(raw) {
  const record = blankStats()
  if (!raw || typeof raw !== 'object') return record
  for (const field of FIELDS) record[field] = countOf(raw[field])
  return record
}

/**
 * The store behind adgcStats.latest().
 *
 * loadAll is the one archive read: every persisted record, newest first. It runs
 * at most once per plugin load, on the first read, so an idle Composer never
 * pays for it - and a Session that has not seen a turn yet still shows its old
 * counters instead of an empty strip.
 */
export function createSessionStats({ loadAll } = {}) {
  const bySession = new Map()
  let hydrated = typeof loadAll !== 'function'
  let hydrating = null

  async function hydrate() {
    if (hydrated) return
    if (hydrating === null) {
      hydrating = Promise.resolve()
        .then(() => loadAll())
        .then((items) => {
          if (!Array.isArray(items)) return
          for (const item of items) {
            if (!item || typeof item.session !== 'string' || !item.session) continue
            bySession.set(item.session, normalizeStats(item.record))
          }
        })
        .catch(() => {
          // A ledger that cannot be read starts empty; a later fold or trim still
          // records in memory, and its write re-creates the archive row.
        })
        .finally(() => {
          hydrated = true
          hydrating = null
        })
    }
    await hydrating
  }

  async function ensure(session) {
    await hydrate()
    const key = keyOf(session)
    if (!key) return null
    if (!bySession.has(key)) bySession.set(key, blankStats())
    return bySession.get(key)
  }

  return {
    /** One landed fold and the tokens it took out of the spanned text. */
    async addFold(session, saved) {
      const record = await ensure(session)
      if (record === null) return null
      record.folds += 1
      record.foldSaved += countOf(saved)
      return Object.assign({}, record)
    },
    /** One tool result that really got smaller, and what it cost in pieces. */
    async addSlim(session, { saved, segments, lossy } = {}) {
      const record = await ensure(session)
      if (record === null) return null
      record.slims += 1
      record.slimSaved += countOf(saved)
      record.segments += countOf(segments)
      record.lossy += countOf(lossy)
      return Object.assign({}, record)
    },
    /** One Session's counters (a copy); a Session with none reads as zero. */
    read(session) {
      const key = keyOf(session)
      const record = key ? bySession.get(key) : undefined
      return record ? Object.assign({}, record) : blankStats()
    },
    /** Every live record, keyed by Session id: what the Remote method serves. */
    table() {
      const sessions = {}
      for (const [key, record] of bySession) sessions[key] = Object.assign({}, record)
      return { sessions }
    },
    /** Hydrate (once) and serve: the async face the Remote method awaits. */
    async latest() {
      await hydrate()
      return this.table()
    },
    /** Drop everything (tests; the archive keeps the truth). */
    clear() {
      bySession.clear()
      hydrated = typeof loadAll !== 'function'
      hydrating = null
    },
  }
}

/**
 * The Remote face of the ledger: one zero-argument call serving every Session at
 * once. Same shape as the news service, for the same reason - an argument list
 * that does not exist cannot drift.
 */
class StatsService {
  constructor(stats) {
    this.stats = stats
    this.typertRemote = Object.freeze({ service: this, serviceKey: STATS_SERVICE_KEY, namespace: STATS_SERVICE_KEY })
  }

  async latest() {
    try {
      return await this.stats.latest()
    } catch {
      // A counter that cannot be read is still not an error the composer must show.
      return { sessions: {} }
    }
  }
}

Object.defineProperty(StatsService.prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([Object.freeze({ method: 'latest', invocation: Object.freeze({ kind: 'direct' }) })]),
  }),
})

/**
 * Whether the kernel on the other end knows the ledger's slot.
 *
 * A plugin can be updated on its own while an older core binary is still staged,
 * and an older kernel is worse than useless here: it has no `state.list`, and its
 * `state.put` ignores `slot` and writes straight into the growth baseline. So the
 * one honest question is a read - a `state.list` that either answers (the slot is
 * understood) or fails (this kernel predates it). Until a kernel proves it knows
 * the slot, the ledger stays silent rather than risk the baseline.
 */
export async function statsSlotAvailable(call) {
  try {
    await call('state.list', { slot: 'stats', limit: 1 })
    return true
  } catch {
    return false
  }
}

/**
 * The probe, answered once per kernel process and remembered even when the answer
 * is no: a ledger that started writing later would be trusting a kernel it already
 * watched refuse the question, and the price of being wrong is a corrupted growth
 * baseline. Fail-closed beats a retry.
 */
export function createSlotGate(call) {
  let answer = null
  return async () => {
    if (answer === null) answer = await statsSlotAvailable(call)
    return answer
  }
}

/**
 * Register the service on this plugin's context. A Host without a Gateway keeps
 * folding and trimming and simply never shows the counters.
 */
export function registerStatsService(ctx, { stats, log, onResult }) {
  const report = typeof onResult === 'function' ? onResult : () => {}
  if (typeof ctx.provide !== 'function') { report(false, 'ctx.provide: absent'); return () => {} }
  const service = new StatsService(stats)
  try {
    const dispose = ctx.provide(STATS_SERVICE_KEY, service)
    report(true)
    return dispose
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    log('stats service not registered: ' + text)
    report(false, text)
    return () => {}
  }
}
