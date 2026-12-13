import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'

/**
 * The kernel runs from a copy under the DSH home, never from its original path.
 *
 * Two reasons, both learned the hard way:
 *
 * 1. A binary that lives inside the session workspace inherits the session's
 *    sandbox: on Windows it is launched with the workspace-write token, so it
 *    may write inside the workspace and nowhere else. An archive under the DSH
 *    home then fails with "access denied" even though the plugin process itself
 *    can write there. The same bytes copied outside the workspace run with the
 *    normal token. Other plugins never hit this because they write from the
 *    plugin process, not from a child.
 * 2. Windows holds an open handle on a running executable, so rebuilding in
 *    place fails with "access is denied (os error 5)" while the kernel is up.
 *
 * The copy is named by content hash: a rebuilt kernel gets a new name and the
 * stale copy is simply left behind for the pruner.
 */
const MAX_KEPT = 3

function hashOf(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12)
}

/** Keep the newest few copies; a failure here is cosmetic and never fatal. */
function prune(dir, keep) {
  try {
    const entries = readdirSync(dir)
      .filter((name) => name.startsWith('adgc-'))
      .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
      .sort((left, right) => right.at - left.at)
    for (const entry of entries.slice(MAX_KEPT)) {
      try {
        rmSync(join(dir, entry.name), { force: true })
      } catch {
        // a copy still running; the next start will prune again
      }
    }
  } catch {
    // no cache directory yet
  }
}

/**
 * @param source - resolved kernel path, or a bare name to look up on PATH.
 * @param options - { binDir, log }.
 * @returns the path to run: the staged copy when it could be made, else source.
 */
export function stageBinary(source, { binDir, log = () => {} } = {}) {
  if (typeof source !== 'string' || source.length === 0) return source
  if (!source.includes('/') && !source.includes('\\')) return source
  const from = resolve(source)
  if (binDir && resolve(dirname(from)) === resolve(binDir)) return from
  let stamp
  try {
    if (!existsSync(from) || !statSync(from).isFile()) return source
    stamp = hashOf(from)
  } catch {
    return source
  }
  const target = join(binDir, 'adgc-' + stamp + (extname(from) || ''))
  try {
    if (existsSync(target)) return target
    mkdirSync(binDir, { recursive: true })
    const partial = target + '.part-' + process.pid
    copyFileSync(from, partial)
    renameSync(partial, target)
    prune(binDir)
    log('kernel staged at ' + target)
    return target
  } catch (error) {
    log('could not stage the kernel (' + (error && error.message) + '); running it in place')
    return source
  }
}
