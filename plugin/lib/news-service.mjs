/**
 * The composer's fold news.
 *
 * A fold spends half a minute on one model call and leaves one small marker in a
 * long transcript behind. This holds one short-lived record per Session - what
 * the fold is doing, then what it did - so the dock above the input box can say
 * it while it matters and forget it afterwards.
 *
 * It is a notice, not a ledger: process memory only, one entry per Session,
 * dropped on restart. The durable account of a fold is the note in the
 * conversation and the archive block behind it, never this. Nothing here writes
 * to the log, and nothing waits on it.
 */

export const NEWS_SERVICE_KEY = 'adgcNews'

/**
 * How many Sessions keep an entry. One more is not cheaper than eight, and a
 * restart forgets them all anyway - this only bounds a long-lived process.
 */
const MAX_SESSIONS = 8

/** What the client renders as "no banner": a Session that never folded here. */
const IDLE = Object.freeze({ phase: 'idle' })

function keyOf(session) {
  if (typeof session === 'string') return session
  const id = session && session.id
  return typeof id === 'string' ? id : ''
}

/**
 * The store behind the adgcNews Remote method.
 *
 * A fold calls begin() before it asks the model, prepared() once the note and
 * the block exist, and then exactly one of landed() / refused(). The client only
 * ever reads.
 */
export function createFoldNews({ now = () => Date.now() } = {}) {
  const bySession = new Map()

  function write(session, patch) {
    const key = keyOf(session)
    if (!key) return
    const previous = bySession.get(key)
    // Re-insert so Map order stays "least recently written first" for pruning.
    if (previous !== undefined) bySession.delete(key)
    bySession.set(key, Object.assign({}, previous, patch, { session: key }))
    while (bySession.size > MAX_SESSIONS) {
      const oldest = bySession.keys().next().value
      bySession.delete(oldest)
    }
  }

  return {
    /** The summarising request is about to go out: this is the wait a user sees. */
    begin(session, { id, messages, before }) {
      write(session, {
        id, phase: 'working', outcome: null,
        startedAt: now(), endedAt: null,
        messages, before, after: null,
        block: null, model: null, warm: null, usage: null, turns: null, reason: null,
      })
    },
    /** The note and the block exist; the numbers are known before the append. */
    prepared(session, { after, block, model, warm, usage, turns }) {
      write(session, {
        after, block, model, warm,
        usage: usage && typeof usage === 'object' ? usage : null,
        turns: Array.isArray(turns) ? turns : null,
      })
    },
    /** The replacement landed: the note is on the surface and the block is real. */
    landed(session) {
      write(session, { phase: 'done', outcome: 'folded', endedAt: now() })
    },
    /** It waited and then did not land; the conversation is exactly as it was. */
    refused(session, reason) {
      write(session, { phase: 'done', outcome: 'unchanged', reason: String(reason || ''), endedAt: now() })
    },
    /** One Session's current entry, or the idle shape. */
    read(session) {
      const record = bySession.get(keyOf(session))
      return record ? Object.assign({}, record) : Object.assign({}, IDLE)
    },
    /** Every live entry, keyed by Session id: what the Remote method serves. */
    table() {
      const sessions = {}
      for (const [key, record] of bySession) sessions[key] = Object.assign({}, record)
      return { sessions }
    },
    /** Drop everything (tests, and a Session the Host says is gone). */
    clear() {
      bySession.clear()
    },
  }
}

/**
 * The Remote face of the fold news.
 *
 * Deliberately a zero-argument call that serves every Session at once: the
 * Gateway derives a source-mode method's arguments from its own signature, and
 * one method with no parameters is one shape that cannot drift. The client picks
 * its Session out of the table.
 */
class NewsService {
  constructor(news) {
    this.news = news
    this.typertRemote = Object.freeze({ service: this, serviceKey: NEWS_SERVICE_KEY, namespace: NEWS_SERVICE_KEY })
  }

  latest() {
    try {
      return this.news.table()
    } catch {
      // A notice that cannot be read is still not an error the composer must show.
      return { sessions: {} }
    }
  }
}

// The Gateway reads this descriptor off the prototype's own property; writing it
// by hand keeps the service usable from plain JavaScript, with no decorator
// compiler and no Cordis import (see lib/update-service.mjs for the same trick).
Object.defineProperty(NewsService.prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([Object.freeze({ method: 'latest', invocation: Object.freeze({ kind: 'direct' }) })]),
  }),
})

/**
 * Register the service on this plugin's context.
 *
 * @returns a disposer; the service leaves with the plugin fiber. A Host without
 * a Gateway keeps the fold and simply never shows the banner.
 */
export function registerNewsService(ctx, { news, log, onResult }) {
  const report = typeof onResult === 'function' ? onResult : () => {}
  if (typeof ctx.provide !== 'function') { report(false, 'ctx.provide: absent'); return () => {} }
  const service = new NewsService(news)
  try {
    const dispose = ctx.provide(NEWS_SERVICE_KEY, service)
    report(true)
    return dispose
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    log('news service not registered: ' + text)
    report(false, text)
    return () => {}
  }
}
