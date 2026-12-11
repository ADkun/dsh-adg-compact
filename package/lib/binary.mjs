/**
 * Which kernel runs.
 *
 * Four questions, one module: where the kernel may be (binaryCandidates), what a
 * file reports about itself (kernelVersion), which candidate wins (chooseKernel),
 * and the one rule that lets a kernel downloaded from the settings page take over.
 *
 * Nothing here downloads, installs or fails on its own: a missing binary costs one
 * clear error at spawn time instead of a surprise network call inside a tool call.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { compareVersions } from './version.mjs'

export function binaryName() {
  return process.platform === 'win32' ? 'adgc.exe' : 'adgc'
}

/**
 * @param pref - the configured path. Anything but a bare binary name means "use
 *   exactly this one first", not "use only this one".
 * @param pkgRoot - the package directory that holds index.js. Cargo's target
 *   directory is its parent, so a cargo build --release is found with no
 *   configuration at all.
 */
export function binaryCandidates(pref, pkgRoot, binDir) {
  const name = binaryName()
  const list = []
  if (pref && pref !== name && pref !== 'adgc') list.push({ path: pref, source: 'config' })
  if (pkgRoot) {
    list.push({ path: join(pkgRoot, '..', 'target', 'release', name), source: 'targetRelease' })
    list.push({ path: join(pkgRoot, '..', 'target', 'debug', name), source: 'targetDebug' })
    list.push({ path: join(pkgRoot, 'bin', name), source: 'bin' })
  }
  // A kernel the settings page downloaded lives beside the staged copies, which
  // is outside the package so a registry install's store is never written to.
  if (binDir) list.push({ path: join(binDir, name), source: 'downloaded' })
  list.push({ path: name, source: 'path' })
  return list
}

/**
 * How long a binary gets to answer `--version` before it is written off.
 *
 * Measured on Windows: the *first* launch of an executable waits on the system's
 * image scan, and a 5 s cap killed a perfectly good kernel that answered in 3.6 s on
 * the next try. Killing early costs more than waiting - the kill itself is slow, and
 * the answer was one retry away - so the first time a path is asked it gets the
 * generous cap, whatever its mtime says (measured: a fresh copy of the real kernel
 * took 0.35 s, 2.0 s and 3.6 s on its first launch, depending on nothing the file's
 * own metadata can tell us).
 *
 * A path that already answered a silence has had that chance. Its files are scanned
 * by now, so it answers in milliseconds or not at all - and every probe is a
 * synchronous spawn inside the Host's event loop, so freezing every Session for ten
 * seconds to hear a silence twice is a cost with nothing bought.
 */
const PROBE_TIMEOUT_MS = 10000
const RETRY_PROBE_TIMEOUT_MS = 2500
/**
 * How long "it would not say" is taken at face value.
 *
 * A silence is remembered - otherwise every look at the card and every spawn pays
 * the wait again - but only for this long: the usual reason for silence is a scan
 * that is still running, and a sticky answer would leave the row without a version
 * until the file itself changed.
 */
const FAILURE_TTL_MS = 60000
/** One entry per candidate a process can resolve; clears if it ever fills. */
const MEMO_LIMIT = 32
const probes = new Map()

/**
 * What this executable reports as its own version: once per revision it is asked,
 * and a silence is taken at face value for a minute (see FAILURE_TTL_MS).
 *
 * This is the only way to know whether the kernel beside a plugin belongs to the
 * same release: a file name says nothing (a staged copy carries a content hash, a
 * cargo build carries no version at all) and the plugin's package.json says what
 * the plugin is, not what the kernel is.
 *
 * `undefined` means "it could not say": absent, not executable, too slow, silent or
 * not an adgc at all. Callers must never read that as "old" - a guess here would
 * swap out a working kernel.
 */
export function kernelVersion(executable) {
  if (typeof executable !== 'string' || executable === '') return undefined
  const revision = revisionOf(executable)
  const known = probes.get(executable)
  if (known !== undefined && known.revision === revision) {
    if (known.version !== undefined) return known.version
    if (Date.now() - known.at < FAILURE_TTL_MS) return undefined
  }
  const timeoutMs = known !== undefined && known.version === undefined ? RETRY_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS
  const version = askVersion(executable, timeoutMs)
  if (probes.size >= MEMO_LIMIT) probes.clear()
  probes.set(executable, { revision, version, at: Date.now() })
  return version
}

/** A cheap identity of the bytes: a rebuilt or re-downloaded kernel gets a new key. */
function revisionOf(executable) {
  try {
    const stat = statSync(executable)
    return stat.size + ':' + stat.mtimeMs
  } catch {
    // A bare name on PATH has no file to stat. The answer is then remembered for
    // the life of the process, which is as long as anything can change under it.
    return 'path'
  }
}

function askVersion(executable, timeoutMs) {
  try {
    const answer = spawnSync(executable, ['--version'], {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    if (answer === null || answer === undefined || answer.error) return undefined
    const said = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(String(answer.stdout || ''))
    return said ? said[1] : undefined
  } catch {
    return undefined
  }
}

/**
 * The kernel this process would run.
 *
 * The first candidate that exists wins, config first - with exactly one exception:
 * a kernel the settings page downloaded takes over once it is strictly newer than
 * the one that would have won. Without that rule the update button is a dead end:
 * the download lands in binDir, an older build in the source tree next door keeps
 * winning, the card keeps saying the kernel is ready, and nothing the user can
 * click changes the kernel that actually runs.
 *
 * It only ever upgrades. Equal, older or unreadable versions leave the order
 * alone, so a development build is never silently shadowed by a download, and a
 * binary that cannot say its version is never swapped out on a guess.
 *
 * @param candidates - binaryCandidates(...), in preference order.
 * @param options.probe - kernelVersion, injectable so a test can name versions
 *   without building four kernels.
 * @returns { path, source, present } - `present` says whether that kernel is there;
 *   when nothing is there, the path is the slot a download would fill.
 */
export function chooseKernel(candidates, { probe = kernelVersion, log = () => {} } = {}) {
  const list = Array.isArray(candidates) ? candidates : []
  const onPath = list.find((candidate) => candidate.source === 'path')
  const slots = list.filter((candidate) => candidate.source !== 'path')
  const download = slots.find((candidate) => candidate.source === 'downloaded')
  const winner = slots.find((candidate) => existsSync(candidate.path))

  if (winner === undefined) {
    // Nothing on disk. A kernel installed on PATH still runs; otherwise the card
    // points at the slot a download fills.
    if (onPath !== undefined && probe(onPath.path) !== undefined) {
      return { path: onPath.path, source: onPath.source, present: true }
    }
    return { path: download !== undefined ? download.path : (onPath ? onPath.path : binaryName()), source: 'none', present: false }
  }
  const chosen = upgraded(winner, download, probe, log)
  return { path: chosen.path, source: chosen.source, present: true }
}

function upgraded(winner, download, probe, log) {
  if (download === undefined || download.path === winner.path || !existsSync(download.path)) return winner
  // An explicitly configured kernel path is the user's decision, not a candidate.
  if (winner.source === 'config') return winner
  const held = probe(winner.path)
  const offered = probe(download.path)
  if (held === undefined || offered === undefined) return winner
  try {
    if (compareVersions(offered, held) <= 0) return winner
  } catch {
    return winner
  }
  log('kernel ' + offered + ' from ' + download.path + ' replaces ' + held + ' at ' + winner.path)
  return download
}
