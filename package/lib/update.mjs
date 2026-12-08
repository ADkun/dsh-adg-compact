/**
 * What "check for update" and "download the kernel" mean.
 *
 * The plugin is not published to npm, so GitHub Releases is its only channel.
 * A release carries a kernel zip per platform plus SHA256SUMS.txt; from 0.2.0 it
 * also carries the plugin itself as the .tgz 'npm pack' produces. Everything
 * downloaded is checked against that checksum before it is used.
 *
 * This module is policy and filesystem work only; the Remote wrapper lives in
 * update-service.mjs and the UI never sees Node APIs.
 */

import { createHash } from 'node:crypto'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

import { assetCandidates, downloadAny, extractTarGz, extractZipEntry } from './net.mjs'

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

export function binaryName(platform = process.platform) {
  return platform === 'win32' ? 'adgc.exe' : 'adgc'
}

/** A semver triple with an optional prerelease, enough for comparing releases. */
export function parseVersion(value) {
  const text = String(value || '').trim().replace(/^v/i, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(text)
  if (!match) return undefined
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] }
}

/** -1, 0 or 1. Build metadata is ignored; a release is above its prereleases. */
export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (a === undefined || b === undefined) throw new Error('cannot compare versions ' + left + ' and ' + right)
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1
  }
  if (a.prerelease === undefined && b.prerelease === undefined) return 0
  if (a.prerelease === undefined) return 1
  if (b.prerelease === undefined) return -1
  const leftParts = a.prerelease.split('.')
  const rightParts = b.prerelease.split('.')
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const one = leftParts[index]
    const two = rightParts[index]
    if (one === undefined) return -1
    if (two === undefined) return 1
    const oneNumber = /^\d+$/.test(one)
    const twoNumber = /^\d+$/.test(two)
    if (oneNumber && twoNumber) {
      if (Number(one) !== Number(two)) return Number(one) < Number(two) ? -1 : 1
    } else if (oneNumber !== twoNumber) {
      return oneNumber ? -1 : 1
    } else if (one !== two) {
      return one < two ? -1 : 1
    }
  }
  return 0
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
  const release = await githubJson(version === undefined ? '/releases/latest' : '/releases/tags/v' + version, { mirrors, proxy, timeoutMs })
  if (release === null || typeof release !== 'object' || typeof release.tag_name !== 'string') {
    throw new Error('this repository has no published release')
  }
  return release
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
  // Unlink first: a pnpm install hardlinks files into the store, and renaming
  // over the path would otherwise keep the store's inode and change it.
  rmSync(destination, { force: true })
  const handle = openSync(partial, 'w', mode === undefined ? 0o644 : mode)
  try {
    writeSync(handle, bytes)
  } finally {
    closeSync(handle)
  }
  renameSync(partial, destination)
  if (mode !== undefined) chmodSync(destination, mode)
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

/** Download the kernel zip for this machine and put it where binaryCandidates finds it. */
export async function downloadCore({ packageDir, binDir, mirrors = mirrorsFromEnv(), proxy, timeoutMs, log = () => {}, release } = {}) {
  const version = currentVersion(packageDir)
  const target = targetTriple()
  if (target === undefined) return { ok: false, reason: 'unsupported-platform', message: 'no prebuilt kernel for ' + process.platform + '/' + process.arch }
  let latestRelease
  try {
    latestRelease = release || await fetchRelease({ version, mirrors, proxy, timeoutMs })
  } catch (error) {
    return { ok: false, reason: 'no-release', message: 'release v' + version + ' is not published yet: ' + error.message }
  }
  const assetName = BINARY_ASSET_PREFIX + version + '-' + target + '.zip'
  const downloaded = await downloadVerified(latestRelease, assetName, { mirrors, proxy, timeoutMs })
  const binary = extractZipEntry(downloaded.buffer, [binaryName(), 'adgc.exe', 'adgc'])
  const destination = join(binDir, binaryName())
  writeAtomically(destination, binary, process.platform === 'win32' ? undefined : 0o755)
  log('kernel ' + version + ' downloaded to ' + destination + ' via ' + downloaded.via.kind)
  return { ok: true, version, target, path: destination, bytes: binary.length, sha256: downloaded.sha256, via: downloaded.via }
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
  if (existsSync(join(packageDir, '..', '.git'))) {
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

/** The card's first read: versions, platform and whether a kernel is already there. */
export function localStatus({ packageDir, binDir }) {
  let version = ''
  try {
    version = currentVersion(packageDir)
  } catch {
    version = ''
  }
  const target = targetTriple()
  return {
    version,
    platform: process.platform,
    arch: process.arch,
    target: target || null,
    binary: binaryPresence(binDir),
  }
}

function binaryPresence(binDir) {
  const direct = join(binDir, binaryName())
  if (existsSync(direct)) return { present: true, path: direct }
  try {
    const staged = readdirSync(binDir).filter((entry) => entry.startsWith('adgc-')).sort()
    if (staged.length > 0) return { present: true, path: join(binDir, staged[staged.length - 1]) }
  } catch {
    // no state directory yet
  }
  return { present: false, path: direct }
}
