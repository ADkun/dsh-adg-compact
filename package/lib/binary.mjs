/**
 * Where the adgc binary might be.
 *
 * This only lists candidates in the order that makes sense for a development tree
 * next to a built plugin - it never tests, downloads or installs anything. The
 * caller decides, so a missing binary costs one clear error instead of a surprise
 * network call inside a tool invocation.
 */

import { join } from 'node:path'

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
