/**
 * What "check for update" and "download the kernel" mean.
 *
 * The plugin is also on npm (the market card reads its version from there), but
 * GitHub Releases remains this updater's channel: it carries a kernel zip per
 * platform plus SHA256SUMS.txt; from 0.2.0 it
 * also carries the plugin itself as the .tgz 'npm pack' produces. Everything
 * downloaded is checked against that checksum before it is used.
 *
 * The kernel has a version of its own. It is released from the same tag as the
 * plugin, so "the kernel is older than this plugin" is a fact worth reporting on
 * its own: an install that follows the plugin with git gets new plugin files and
 * keeps whatever kernel it had, and a card that only asked "is a binary there"
 * went on saying "ready" for a kernel built several releases ago. Downloading a
 * kernel is therefore its own action, not a side effect of updating the plugin.
 *
 * This module is policy and filesystem work only; the Remote wrapper lives in
 * update-service.mjs and the UI never sees Node APIs.
 */

import { createHash } from 'node:crypto'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

import { binaryName, kernelVersion } from './binary.mjs'
import { assetCandidates, downloadAny, extractTarGz, extractZipEntry } from './net.mjs'
import { compareVersions } from './version.mjs'

export const REPO = 'ADkun/dsh-adg-compact'
export const PLUGIN_NAME = 'dsh-adg-compact'
export const BINARY_ASSET_PREFIX = 'adgc-'

/**
 * Mirrors are a fallback, never the default: each adds a third party between the
 * user and GitHub. Both listed here were verified to relay both the API and the
 * release assets (gh-proxy.com also relays api.github.com).
 */
export const DEFAULT_MIRRORS = ['https://gh-proxy.com/', 'https://gh-proxy.net/']

export function mirrorsFromEnv(env = process.env) {
  const listed = env.ADGC_GITHUB_MIRRORS || env.ADGC_GITHUB_MIRROR
  if (typeof listed === 'string') {
    return listed.split(',').map((item) => item.trim()).filter((item) => item !== '')
  }
  return DEFAULT_MIRRORS.slice()
}

/** The release asset triple this process can run. undefined means unsupported. */
export function targetTriple(platform = process.platform, arch = process.arch) {
  if (platform === 'win32' && arch === 'x64') return 'x86_64-pc-windows-msvc'
  if (platform === 'linux' && arch === 'x64') return 'x86_64-unknown-linux-gnu'
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-apple-darwin'
  if (platform === 'darwin' && arch === 'arm64') return 'aarch64-apple-darwin'
  return undefined
}

export function currentVersion(packageDir) {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
  if (typeof manifest.version !== 'string') throw new Error('package.json names no version')
  return manifest.version
}

async function githubJson(path, { mirrors, proxy, timeoutMs }) {
  const url = 'https://api.github.com/repos/' + REPO + path
  const answer = await downloadAny(assetCandidates(url, mirrors), {
    proxy,
    timeoutMs,
    headers: { accept: 'application/vnd.github+json' },
  })
  try {
    return JSON.parse(answer.buffer.toString('utf8'))
  } catch (error) {
    throw new Error('GitHub answered something that is not JSON')
  }
}

/** The newest stable release, or the release of one exact version. */
export async function fetchRelease({ version, mirrors = mirrorsFromEnv(), proxy, timeoutMs } = {}) {
  let release
  try {
    release = await githubJson(version === undefined ? '/releases/latest' : '/releases/tags/v' + version, { mirrors, proxy, timeoutMs })
  } catch (error) {
    throw failedRelease(error, version)
  }
  if (release === null || typeof release !== 'object' || typeof release.tag_name !== 'string') {
    const failed = new Error('this repository has no published release')
    failed.reason = 'no-release'
    throw failed
  }
  // A mirror that answers with *a* release is not the release we asked for: checking
  // the tag keeps a stale or wrong mirror from handing downloadCore an asset name
  // that does not exist (the old silent failure was a confusing "no such asset").
  if (version !== undefined && release.tag_name !== 'v' + version && release.tag_name !== version) {
    const failed = new Error('the release found for v' + version + ' is tagged ' + release.tag_name + ', not the version asked for')
    failed.reason = 'no-release'
    throw failed
  }
  return release
}

/**
 * "That tag is not published" is one sentence and "we could not reach GitHub" is
 * another; printing the first for the second sends the user to look for a release
 * that exists.
 *
 * The status only means something if the route that gave it asked GitHub about this
 * exact release. A mirror is a third party: its 404 may be an unsynced cache, its
 * 429 its own upstream limit - neither is a word from GitHub about this tag. So only
 * a **direct** 404 means "not published" and only a direct 403/429 means "GitHub is
 * rate-limiting"; anything else (no answer, or only a mirror spoke) is "could not
 * reach GitHub", never "not published". Exported so the rule is testable without a
 * network.
 */
export function failedRelease(error, version) {
  const status = error && typeof error.status === 'number' ? error.status : undefined
  const fromDirect = !!(error && error.fromDirect)
  if (fromDirect && status === 404) {
    const failed = new Error('release v' + version + ' is not published yet: ' + error.message)
    failed.reason = 'no-release'
    return failed
  }
  if (fromDirect && (status === 403 || status === 429)) {
    const failed = new Error('GitHub is rate-limiting this machine, so v' + version + ' could not be checked: ' + error.message)
    failed.reason = 'rate-limited'
    return failed
  }
  const failed = new Error('could not reach the release for v' + version + ': ' + error.message)
  failed.reason = 'no-network'
  return failed
}

export function findAsset(release, name) {
  const assets = Array.isArray(release.assets) ? release.assets : []
  return assets.find((asset) => asset && asset.name === name)
}

async function fetchChecksums(release, options) {
  const asset = findAsset(release, 'SHA256SUMS.txt')
  if (asset === undefined) throw new Error('release ' + release.tag_name + ' has no SHA256SUMS.txt')
  const answer = await downloadAny(assetCandidates(asset.browser_download_url, options.mirrors), options)
  const sums = new Map()
  for (const line of answer.buffer.toString('utf8').split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim())
    if (match) sums.set(match[2].trim(), match[1].toLowerCase())
  }
  return sums
}

export async function downloadVerified(release, assetName, options) {
  const asset = findAsset(release, assetName)
  if (asset === undefined) {
    const names = (release.assets || []).map((item) => item && item.name).filter(Boolean)
    throw new Error('release ' + release.tag_name + ' has no ' + assetName + ' (it carries ' + (names.join(', ') || 'nothing') + ')')
  }
  const digest = typeof asset.digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(asset.digest) : undefined
  let expected = digest ? digest[1].toLowerCase() : undefined
  if (expected === undefined) {
    const sums = await fetchChecksums(release, options)
    expected = sums.get(assetName)
    if (expected === undefined) throw new Error('SHA256SUMS.txt does not list ' + assetName)
  }
  const answer = await downloadAny(assetCandidates(asset.browser_download_url, options.mirrors), options)
  const actual = createHash('sha256').update(answer.buffer).digest('hex')
  if (actual !== expected) throw new Error('checksum mismatch for ' + assetName)
  return { buffer: answer.buffer, sha256: actual, via: answer.via, url: answer.url }
}

function writeAtomically(destination, bytes, mode) {
  mkdirSync(dirname(destination), { recursive: true })
  const partial = destination + '.adgc-new-' + process.pid
  try {
    const handle = openSync(partial, 'w', mode === undefined ? 0o644 : mode)
    try {
      writeSync(handle, bytes)
    } finally {
      closeSync(handle)
    }
    // Unlink before the rename - a pnpm install hardlinks files into the store,
    // and renaming over the path would otherwise keep the store's inode - but only
    // now that the bytes are on disk. The window with no file at all then lasts a
    // rename instead of the whole write: an interrupted write must not leave an
    // install whose kernel is simply gone.
    rmSync(destination, { force: true })
    renameSync(partial, destination)
    if (mode !== undefined) chmodSync(destination, mode)
  } catch (error) {
    rmSync(partial, { force: true })
    throw error
  }
}

/**
 * Put the new bytes where the kernel runs from, stopping the kernel first.
 *
 * Stopping is what the write needs (Windows holds the running executable open)
 * and it happens as late as possible, after the bytes are verified, so a bad
 * download never costs a working kernel.
 *
 * The retry is not paranoia: the stop is awaited, and during that wait a call from
 * any other session can start a fresh child from exactly this path - the write
 * then fails with EBUSY on a file this process is running. Each attempt stops the
 * kernel again, which is the only thing that clears that. Bounded, because three
 * failures mean the file is not ours to replace.
 */
const WRITE_ATTEMPTS = 3
const WRITE_RETRY_MS = 150
/** What a file held by a running process looks like, on Windows and on POSIX. */
const HELD_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])

async function replaceKernelFile(destination, bytes, stopKernel, log) {
  const mode = process.platform === 'win32' ? undefined : 0o755
  for (let attempt = 1; ; attempt += 1) {
    if (typeof stopKernel === 'function') await stopKernel()
    try {
      writeAtomically(destination, bytes, mode)
      return
    } catch (error) {
      // Only a held file is worth stopping the kernel again for, and only that is
      // worth telling the user about: a full disk or an unwritable profile is a
      // different sentence, and killing the kernel two more times would not help.
      if (!HELD_CODES.has(error && error.code)) throw error
      if (attempt >= WRITE_ATTEMPTS) throw busy(error)
      log('kernel file not free yet (' + (error && error.message) + '); stopping it again')
      await new Promise((resolve) => setTimeout(resolve, WRITE_RETRY_MS))
    }
  }
}

/**
 * The file is someone else's to hold.
 *
 * This process has already stopped its own kernel, so a file still busy after
 * three stops belongs to another one - a second DSH on the same machine runs the
 * same kernel from the same path. That is a sentence the card can act on; the raw
 * EPERM it would otherwise print is not.
 */
function busy(error) {
  const held = new Error('the kernel file is still in use after ' + WRITE_ATTEMPTS + ' tries: ' + (error && error.message) + ' (close any other DSH running the same kernel)')
  held.reason = 'kernel-busy'
  return held
}

/** Copy a package tree over the installed one, replacing what the old version shipped. */
export function replacePackageFiles(packageDir, newRoot, log = () => {}) {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
  for (const entry of Array.isArray(manifest.files) ? manifest.files : []) {
    const target = resolve(packageDir, entry)
    if (target === resolve(packageDir) || !target.startsWith(resolve(packageDir) + sep)) continue
    rmSync(target, { recursive: true, force: true })
  }
  copyTree(newRoot, packageDir, log)
  const written = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
  log('plugin files replaced at ' + packageDir + ' (version ' + written.version + ')')
  return written.version
}

function copyTree(source, destination) {
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (entry.isDirectory()) {
      copyTree(from, to)
      continue
    }
    if (!entry.isFile()) continue
    writeAtomically(to, readFileSync(from))
  }
}

/** Check the latest release against the installed version. */
export async function checkUpdate({ packageDir, mirrors = mirrorsFromEnv(), proxy, timeoutMs, release } = {}) {
  const current = currentVersion(packageDir)
  const latestRelease = release || await fetchRelease({ mirrors, proxy, timeoutMs })
  const latest = latestRelease.tag_name.replace(/^v/i, '')
  const hasUpdate = compareVersions(latest, current) > 0
  const notes = typeof latestRelease.body === 'string' ? latestRelease.body.slice(0, 1200) : ''
  return {
    current,
    latest,
    hasUpdate,
    releaseUrl: typeof latestRelease.html_url === 'string' ? latestRelease.html_url : '',
    publishedAt: typeof latestRelease.published_at === 'string' ? latestRelease.published_at : '',
    notes,
    tag: latestRelease.tag_name,
  }
}

/**
 * Download the kernel zip for this install's plugin version and put it where
 * binaryCandidates finds it.
 *
 * `stopKernel` runs only once the bytes are in hand and verified, immediately
 * before the file is replaced: the kernel may be running from exactly that path,
 * and Windows does not let a running executable be overwritten. Stopping as late
 * as possible also means a failed download never costs a working kernel.
 *
 * @param binary - the resolver from index.js, asked once more after the write so
 *   the answer can say whether the file it just wrote is the one that will run.
 */
export async function downloadCore({ packageDir, binDir, mirrors = mirrorsFromEnv(), proxy, timeoutMs, log = () => {}, release, stopKernel, binary } = {}) {
  const version = currentVersion(packageDir)
  const target = targetTriple()
  if (target === undefined) return { ok: false, reason: 'unsupported-platform', message: 'no prebuilt kernel for ' + process.platform + '/' + process.arch }
  let latestRelease
  try {
    latestRelease = release || await fetchRelease({ version, mirrors, proxy, timeoutMs })
  } catch (error) {
    return {
      ok: false,
      reason: error && typeof error.reason === 'string' ? error.reason : 'no-network',
      version,
      message: error instanceof Error ? error.message : String(error),
    }
  }
  const assetName = BINARY_ASSET_PREFIX + version + '-' + target + '.zip'
  const downloaded = await downloadVerified(latestRelease, assetName, { mirrors, proxy, timeoutMs })
  const kernelBytes = extractZipEntry(downloaded.buffer, [binaryName(), 'adgc.exe', 'adgc'])
  const destination = join(binDir, binaryName())
  await replaceKernelFile(destination, kernelBytes, stopKernel, log)
  log('kernel ' + version + ' downloaded to ' + destination + ' via ' + downloaded.via.kind)
  // Did the file just written become the one that runs? A download lands in binDir
  // and never displaces a strictly newer kernel (I45), so "downloaded" and "in use"
  // are two different sentences and the card must not say the second.
  const chosen = typeof binary === 'function' ? binary() : undefined
  const takeover = chosen === undefined || chosen.path === destination
  return {
    ok: true,
    version,
    target,
    path: destination,
    bytes: kernelBytes.length,
    sha256: downloaded.sha256,
    via: downloaded.via,
    takeover,
    chosen: takeover ? destination : chosen.path,
  }
}

/**
 * Expand an npm-pack tarball into <staging>/package.
 *
 * The tarball is untrusted bytes, so every entry must sit under package/ and
 * resolve inside that root; anything else is refused before it touches disk.
 */
export function unpackPackage(buffer, staging) {
  rmSync(staging, { recursive: true, force: true })
  const root = join(staging, 'package')
  mkdirSync(root, { recursive: true })
  for (const entry of extractTarGz(buffer)) {
    if (entry.name.endsWith('/')) continue
    const name = entry.name.replace(/^\.\//, '')
    if (!name.startsWith('package/')) throw new Error('refusing a tar entry outside package/: ' + entry.name)
    const clean = name.slice('package/'.length)
    if (clean === '') continue
    const destination = resolve(root, clean)
    if (destination !== resolve(root) && !destination.startsWith(resolve(root) + sep)) {
      throw new Error('refusing a path outside the package: ' + entry.name)
    }
    writeAtomically(destination, entry.data)
  }
  return root
}

/**
 * Whether this copy belongs to the maintainer: a profile that links to a local
 * working copy (source says link:) or a checkout with ../.git. One rule for two
 * readers - the update refusal below and the health report's repair path - so
 * they can never disagree about who is looking at the report.
 */
export function isMaintainerInstall({ packageDir, source } = {}) {
  if (typeof source === 'string' && /^link:/i.test(source)) return true
  return existsSync(join(packageDir, '..', '.git'))
}

/** Download the latest plugin tarball and replace this install's files in place. */
export async function installUpdate({ packageDir, stateDir, source, log = () => {}, mirrors = mirrorsFromEnv(), proxy, timeoutMs } = {}) {
  if (typeof source === 'string' && /^link:/i.test(source)) {
    return {
      ok: false,
      reason: 'dev-link',
      message: 'this profile links to a local working copy; update it with git instead of overwriting the tree',
    }
  }
  // The dependency says link: only when the Host can read the bundle list. A
  // development clone has ../.git and is refused too, so a missing bundle list can never
  // turn the button into a command that overwrites the author's working tree.
  if (isMaintainerInstall({ packageDir, source })) {
    return {
      ok: false,
      reason: 'dev-link',
      message: 'this copy sits in a git development clone; update it with git instead of overwriting the tree',
    }
  }
  const checked = await checkUpdate({ packageDir, mirrors, proxy, timeoutMs })
  if (!checked.hasUpdate) return { ok: true, hasUpdate: false, current: checked.current, latest: checked.latest }
  const release = await fetchRelease({ version: checked.latest, mirrors, proxy, timeoutMs })
  const assetName = PLUGIN_NAME + '-' + checked.latest + '.tgz'
  const downloaded = await downloadVerified(release, assetName, { mirrors, proxy, timeoutMs })
  const staging = join(stateDir, 'plugin', checked.latest)
  const root = unpackPackage(downloaded.buffer, staging)
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  if (manifest.name !== PLUGIN_NAME) throw new Error('the tarball contains ' + manifest.name + ', not ' + PLUGIN_NAME)
  if (compareVersions(manifest.version, checked.latest) !== 0) throw new Error('the tarball carries ' + manifest.version + ', not ' + checked.latest)
  const version = replacePackageFiles(packageDir, root, log)
  return { ok: true, hasUpdate: true, from: checked.current, to: version, restart: true }
}

/**
 * The card's first read: the plugin version, the platform, and what the kernel is.
 *
 * The kernel half used to be a boolean ("is a binary there") and that boolean was
 * the bug: an install that follows the plugin with git has a binary, so the card
 * said "ready" for a kernel built for a release several versions back and offered
 * no way to change it. It is a version question now, and `state` / `fix` are what
 * the card renders - the browser never compares versions.
 *
 * @param binary - the resolver from index.js: which kernel would run, and whether
 *   it is there. The card and the spawn path must share it, or the card talks
 *   about a file nobody runs.
 * @param probe - kernelVersion, injectable so tests can name versions.
 */
export function localStatus({ packageDir, binDir, binary, probe = kernelVersion } = {}) {
  let version = ''
  try {
    version = currentVersion(packageDir)
  } catch {
    version = ''
  }
  const target = targetTriple()
  const found = typeof binary === 'function'
    ? binary()
    : { present: false, path: binDir ? join(binDir, binaryName()) : binaryName(), source: 'none' }
  return {
    version,
    platform: process.platform,
    arch: process.arch,
    target: target || null,
    kernel: kernelStatus(found, { expected: version, target, probe }),
  }
}

/**
 * What the kernel row says: its own version, and whether that puts it behind this
 * plugin.
 *
 * - `ready`    the kernel reports this plugin's version (or a newer one)
 * - `stale`    it reports an older one: the download has something to fix
 * - `missing`  nothing on disk and nothing on PATH
 * - `unknown`  a file is there but will not say what it is
 * - `unsupported` nothing there, and no prebuilt kernel is published for this platform
 *
 * `fix` names the one action that would change the answer (`download`), `pinned`
 * when the configured kernel path is what runs, `none` when nothing this page can
 * do would change it. See fixFor for where that line is drawn.
 */
export function kernelStatus(found, { expected = '', target, probe = kernelVersion } = {}) {
  const present = Boolean(found && found.present)
  const path = found && typeof found.path === 'string' ? found.path : ''
  const source = found && typeof found.source === 'string' ? found.source : 'none'
  const version = present && path !== '' ? (probe(path) || '') : ''
  let state
  if (!present) state = target ? 'missing' : 'unsupported'
  else if (version === '') state = 'unknown'
  else state = isOlder(version, expected) ? 'stale' : 'ready'
  return { present, path, source, version, expected, state, fix: fixFor(state, source) }
}

/**
 * The one action that would change the answer.
 *
 * A pinned path is the user's decision: a download lands in binDir and would lose
 * to it, so the card says so instead of offering a button that does nothing.
 *
 * A kernel that is there but will not say what it is can only be replaced in place
 * when it *is* the download slot: a download never displaces a source-tree build or
 * a PATH binary behind the user's back (I45), so the silent one being theirs means
 * the row has nothing to offer - and says so rather than offering a dead button.
 */
function fixFor(state, source) {
  if (state === 'ready' || state === 'unsupported') return 'none'
  if (source === 'config') return 'pinned'
  if (state === 'missing' || source === 'downloaded') return 'download'
  return state === 'stale' ? 'download' : 'none'
}

/** A kernel nobody can parse a version for cannot be judged stale. */
function isOlder(version, expected) {
  try {
    return compareVersions(version, expected) < 0
  } catch {
    return false
  }
}
