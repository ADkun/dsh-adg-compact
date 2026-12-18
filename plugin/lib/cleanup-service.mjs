/**
 * The cleanup panel's host side.
 *
 * Two things become dead weight and can be reclaimed: tool-output spill older
 * than the user's day threshold, and the whole archive of a Session that no
 * longer exists on this machine. The DSH core does not delete Sessions; other
 * plugins do, by removing a Session's local log. Once the log is gone the notes
 * it folded into can never be unfolded again, so their blocks, ledger, state and
 * spills are only taking space.
 *
 * The live set is read from disk here, where the Host's layout is known, and a
 * newline-joined list travels to the kernel in the payload. The kernel owns the
 * bytes; this file owns the policy of what counts as "still here".
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const CLEANUP_SERVICE_KEY = 'adgcCleanup'

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/**
 * One Session's stable token: the trailing UUID when one is present, otherwise
 * the id without its known prefixes. The Host rewrites some ids to
 * `h:session:<digest>`; a directory is named by the bare UUID. Comparing tokens
 * lets the two forms meet.
 */
export function normalizeSessionId(id) {
  const text = String(id == null ? '' : id).trim().toLowerCase()
  if (!text) return ''
  const match = UUID.exec(text)
  if (match) return match[0]
  return text.replace(/^h:session:/, '').replace(/^session:/, '').replace(/^session-/, '')
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Walk directories under root, collecting every Session token, bounded by depth.
 * Returns false if any directory on the way could not be listed: a partial live
 * set is more dangerous than none, so the caller then treats the scan as unknown.
 */
function collectTokens(root, depth, out) {
  if (depth < 0) return true
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return false
  }
  let complete = true
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const token = normalizeSessionId(entry.name)
    if (token && UUID.test(token)) out.add(token)
    if (!collectTokens(join(root, entry.name), depth - 1, out)) complete = false
  }
  return complete
}

/**
 * The set of Session tokens that still exist locally, and whether it could be
 * determined at all.
 *
 * `scanned: false` means the sessions root is absent, so nothing can be said
 * about deleted Sessions and the caller must skip orphan cleanup (age-based
 * spill trimming is still safe). Trashed Sessions are counted as existing: the
 * sessions-manager keeps them recoverable for a while, and purging an archive
 * out from under a restore would leave a folded note pointing at nothing.
 */
export function scanLiveSessionIds(home) {
  const base = home && String(home).trim()
  const ids = new Set()
  if (!base) return { ids, scanned: false }
  const sessionsRoot = join(base, 'sessions')
  if (!isDirectory(sessionsRoot)) return { ids, scanned: false }
  // A directory we can stat but not list is not an empty tree: refuse to walk on,
  // or an unreadable root would look like "no sessions" and authorize a full purge.
  try {
    readdirSync(sessionsRoot)
  } catch {
    return { ids, scanned: false }
  }
  // sessions/<workspace>/<session>/session.v4.jsonl.zstd is the usual layout; a
  // depth of three covers it and any one-level nesting without scanning forever.
  // An unreadable subtree degrades the whole scan to "unknown", never to "gone".
  if (!collectTokens(sessionsRoot, 3, ids)) return { ids, scanned: false }
  try {
    const index = JSON.parse(readFileSync(join(base, 'sessions-manager-trash', 'index.json'), 'utf8'))
    const items = index && Array.isArray(index.items) ? index.items : []
    for (const item of items) {
      const token = normalizeSessionId(item && item.sessionId)
      if (token && UUID.test(token)) ids.add(token)
    }
  } catch {
    // No trash index: nothing to keep back.
  }
  ids.delete('')
  // An empty live set is almost always a mis-read root, not "every Session is
  // gone". Treat it as unknown so a bad read can never wipe the whole archive;
  // genuine age-based spill trimming still runs on its own.
  return { ids, scanned: ids.size > 0 }
}

/** The store behind the adgcCleanup Remote method: validate the day count, then run. */
export function createCleanupService({ run }) {
  return {
    async run(days) {
      const value = Number(days)
      const whole = Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
      return run(whole)
    },
  }
}

class CleanupService {
  constructor(cleanup) {
    this.cleanup = cleanup
    this.typertRemote = Object.freeze({ service: this, serviceKey: CLEANUP_SERVICE_KEY, namespace: CLEANUP_SERVICE_KEY })
  }

  /** One parameter (days) on the wire; the method signature names it for the Gateway. */
  run(days) {
    return this.cleanup.run(days)
  }
}

// Same hand-written marker the news service uses: the Gateway reads it off the
// prototype to build the src-json receiver without a decorator compiler.
Object.defineProperty(CleanupService.prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([Object.freeze({ method: 'run', invocation: Object.freeze({ kind: 'direct' }) })]),
  }),
})

/**
 * Register the service on this plugin's context.
 *
 * @returns a disposer; the service leaves with the plugin fiber. A Host without a
 * Gateway keeps the kernel and simply never shows the cleanup panel.
 */
export function registerCleanupService(ctx, { cleanup, log, onResult }) {
  const report = typeof onResult === 'function' ? onResult : () => {}
  if (typeof ctx.provide !== 'function') { report(false, 'ctx.provide: absent'); return () => {} }
  const service = new CleanupService(cleanup)
  try {
    const dispose = ctx.provide(CLEANUP_SERVICE_KEY, service)
    report(true)
    return dispose
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    log('cleanup service not registered: ' + text)
    report(false, text)
    return () => {}
  }
}
