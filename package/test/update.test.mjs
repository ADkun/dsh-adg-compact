import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

import { fileURLToPath } from 'node:url'
import { binaryCandidates, binaryName, chooseKernel, kernelVersion } from '../lib/binary.mjs'
import { downloadAny, extractTarGz, extractZipEntry } from '../lib/net.mjs'
import { checkUpdate, downloadCore, downloadVerified, failedRelease, installUpdate, kernelStatus, localStatus, replacePackageFiles, targetTriple, unpackPackage } from '../lib/update.mjs'
import { registerUpdateService, UPDATE_SERVICE_KEY } from '../lib/update-service.mjs'
import { compareVersions, parseVersion } from '../lib/version.mjs'

const pkgDir = fileURLToPath(new URL('..', import.meta.url))
const pkgVersion = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).version

const crcTable = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** One stored (uncompressed) zip entry, enough to exercise the reader. */
function zipOf(name, data) {
  const body = Buffer.from(data)
  const nameBytes = Buffer.from(name, 'utf8')
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0, 6)
  local.writeUInt16LE(0, 8)
  local.writeUInt32LE(crc32(body), 14)
  local.writeUInt32LE(body.length, 18)
  local.writeUInt32LE(body.length, 22)
  local.writeUInt16LE(nameBytes.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(0, 10)
  central.writeUInt32LE(crc32(body), 16)
  central.writeUInt32LE(body.length, 20)
  central.writeUInt32LE(body.length, 24)
  central.writeUInt16LE(nameBytes.length, 28)
  central.writeUInt32LE(0, 42)
  const centralOffset = local.length + nameBytes.length + body.length
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + nameBytes.length, 12)
  end.writeUInt32LE(centralOffset, 16)
  return Buffer.concat([local, nameBytes, body, central, nameBytes, end])
}

function tarHeader(name, size) {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.fill(0x20, 148, 156)
  header.write('0', 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  let sum = 0
  for (const byte of header) sum += byte
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return header
}

function tgzOf(files) {
  const chunks = []
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text)
    chunks.push(tarHeader(name, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

test('versions compare numerically and a release beats its prerelease', () => {
  assert.equal(compareVersions('0.2.0', '0.1.9'), 1)
  assert.equal(compareVersions('v0.2.0', '0.2.0'), 0)
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1)
  assert.equal(compareVersions('1.0.0-alpha.2', '1.0.0-alpha.10'), -1)
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0-alpha.1'), -1)
  assert.deepEqual(parseVersion('v0.2.0-rc.1'), { major: 0, minor: 2, patch: 0, prerelease: 'rc.1' })
  assert.equal(parseVersion('0.2'), undefined)
  assert.throws(() => compareVersions('nope', '0.1.0'))
})

test('every release target this project builds has a mapping', () => {
  assert.equal(targetTriple('win32', 'x64'), 'x86_64-pc-windows-msvc')
  assert.equal(targetTriple('linux', 'x64'), 'x86_64-unknown-linux-gnu')
  assert.equal(targetTriple('darwin', 'x64'), 'x86_64-apple-darwin')
  assert.equal(targetTriple('darwin', 'arm64'), 'aarch64-apple-darwin')
  assert.equal(targetTriple('win32', 'arm64'), undefined)
})

test('a kernel is read out of the release zip', () => {
  const zip = zipOf('adgc.exe', 'not really a binary')
  assert.equal(extractZipEntry(zip, ['adgc.exe', 'adgc']).toString('utf8'), 'not really a binary')
  assert.throws(() => extractZipEntry(zip, ['other']), /no other in the zip/)
})

test('a plugin tarball is read back, package prefix and all', () => {
  const entries = extractTarGz(tgzOf({ 'package/package.json': '{}', 'package/lib/index.js': 'export {}' }))
  const byName = new Map(entries.map((entry) => [entry.name, entry.data.toString('utf8')]))
  assert.equal(byName.get('package/package.json'), '{}')
  assert.equal(byName.get('package/lib/index.js'), 'export {}')
})

test('a plugin tarball unpacks under package/ and refuses to escape it', () => {
  const base = mkdtempSync(join(tmpdir(), 'adgc-unpack-'))
  const root = unpackPackage(tgzOf({ 'package/package.json': '{"name":"dsh-adg-compact"}', 'package/lib/index.js': 'new lib' }), join(base, 'staging'))
  assert.equal(root, join(base, 'staging', 'package'))
  assert.equal(readFileSync(join(root, 'package.json'), 'utf8'), '{"name":"dsh-adg-compact"}')
  assert.equal(readFileSync(join(root, 'lib', 'index.js'), 'utf8'), 'new lib')
  assert.throws(() => unpackPackage(tgzOf({ 'package/../escape.txt': 'x' }), join(base, 'escape')), /outside the package/)
  assert.throws(() => unpackPackage(tgzOf({ 'evil.txt': 'x' }), join(base, 'evil')), /outside package/)
})

test('installing over an old package replaces shipped files and keeps what it never shipped', () => {
  const base = mkdtempSync(join(tmpdir(), 'adgc-update-'))
  const packageDir = join(base, 'installed')
  const newRoot = join(base, 'new')
  mkdirSync(join(packageDir, 'lib'), { recursive: true })
  mkdirSync(join(packageDir, 'bin'), { recursive: true })
  mkdirSync(join(newRoot, 'lib'), { recursive: true })
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: 'dsh-adg-compact', version: '0.1.0', files: ['index.js', 'lib'] }))
  writeFileSync(join(packageDir, 'index.js'), 'old index')
  writeFileSync(join(packageDir, 'lib', 'old.js'), 'old lib')
  writeFileSync(join(packageDir, 'bin', 'adgc.exe'), 'downloaded kernel')
  writeFileSync(join(newRoot, 'package.json'), JSON.stringify({ name: 'dsh-adg-compact', version: '0.2.0', files: ['index.js', 'lib'] }))
  writeFileSync(join(newRoot, 'index.js'), 'new index')
  writeFileSync(join(newRoot, 'lib', 'new.js'), 'new lib')
  const version = replacePackageFiles(packageDir, newRoot)
  assert.equal(version, '0.2.0')
  assert.equal(readFileSync(join(packageDir, 'index.js'), 'utf8'), 'new index')
  assert.equal(readFileSync(join(packageDir, 'lib', 'new.js'), 'utf8'), 'new lib')
  assert.throws(() => readFileSync(join(packageDir, 'lib', 'old.js')), /ENOENT/)
  // A downloaded kernel is not in package.json files, so the update keeps it.
  assert.equal(readFileSync(join(packageDir, 'bin', 'adgc.exe'), 'utf8'), 'downloaded kernel')
})

test('a linked working copy is never overwritten by the update button', async () => {
  const result = await installUpdate({ packageDir: 'ignored', stateDir: 'ignored', source: 'link:D:/src/dsh-adg-compact/package' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'dev-link')
})

test('checkUpdate compares a supplied release to this package version', async () => {
  const checked = await checkUpdate({ packageDir: fileURLToPath(new URL('..', import.meta.url)), release: { tag_name: 'v9.9.9', html_url: 'https://example.test/r' } })
  assert.equal(checked.current, pkgVersion)
  assert.equal(checked.latest, '9.9.9')
  assert.equal(checked.hasUpdate, true)
})

test('a kernel is asked its own version, and a file that will not answer is not guessed at', () => {
  // process.execPath answers --version with a semver-looking string, so the probe
  // is exercised against a real child instead of a stub of itself.
  const reported = kernelVersion(process.execPath)
  assert.match(reported, /^\d+\.\d+\.\d+/)
  // Asked twice: the second answer comes from the memo and has to agree.
  assert.equal(kernelVersion(process.execPath), reported)
  assert.equal(kernelVersion(join(tmpdir(), 'no-such-adgc-' + process.pid)), undefined)
  assert.equal(kernelVersion(''), undefined)
})

test('a downloaded kernel takes over only once it is strictly newer than the winner', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'adgc-choose-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const build = join(base, 'build.exe')
  const download = join(base, 'download.exe')
  writeFileSync(build, 'build')
  const candidates = [
    { path: build, source: 'targetRelease' },
    { path: download, source: 'downloaded' },
    { path: 'adgc', source: 'path' },
  ]
  const versions = new Map()
  const probe = (path) => versions.get(path)
  // Nothing downloaded yet: the source build wins, exactly as it always has.
  assert.deepEqual(chooseKernel(candidates, { probe }), { path: build, source: 'targetRelease', present: true })
  writeFileSync(download, 'download')
  versions.set(build, '0.10.0')
  // Older than the build: ignored. The order does not move for a downgrade.
  versions.set(download, '0.2.0')
  assert.equal(chooseKernel(candidates, { probe }).path, build)
  // The same version: the earlier candidate keeps it, so a development build of
  // the release is never shadowed by a download of that same release.
  versions.set(download, '0.10.0')
  assert.equal(chooseKernel(candidates, { probe }).path, build)
  // Strictly newer: it wins. This is the whole point - the button has to change
  // the kernel that runs even when a stale build sits next to it.
  versions.set(download, '0.11.0')
  assert.equal(chooseKernel(candidates, { probe }).path, download)
  // A build that cannot say its version is never swapped out on a guess.
  versions.delete(build)
  assert.equal(chooseKernel(candidates, { probe }).path, build)
})

test('a configured kernel path is never displaced by a download', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'adgc-pinned-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const pinned = join(base, 'mine.exe')
  const download = join(base, 'download.exe')
  writeFileSync(pinned, 'pinned')
  writeFileSync(download, 'download')
  const versions = new Map([[pinned, '0.1.0'], [download, '0.11.0']])
  const chosen = chooseKernel([
    { path: pinned, source: 'config' },
    { path: download, source: 'downloaded' },
    { path: 'adgc', source: 'path' },
  ], { probe: (path) => versions.get(path) })
  assert.equal(chosen.source, 'config')
  assert.equal(chosen.path, pinned)
})

test('with nothing on disk the answer is the slot a download would fill', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'adgc-empty-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const candidates = binaryCandidates('', join(base, 'package'), join(base, 'bin'))
  const absent = chooseKernel(candidates, { probe: () => undefined })
  assert.deepEqual(absent, { path: join(base, 'bin', binaryName()), source: 'none', present: false })
  // A kernel installed on PATH is still a kernel that runs.
  const onPath = chooseKernel(candidates, { probe: (path) => (path === binaryName() ? '0.10.0' : undefined) })
  assert.deepEqual(onPath, { path: binaryName(), source: 'path', present: true })
})

test('the kernel row answers with its own version, not just whether a file exists', () => {
  const report = ({ version, source = 'downloaded', present = true, expected = '0.10.0', target = 'x86_64-pc-windows-msvc' } = {}) => kernelStatus(
    { present, path: '/state/bin/adgc', source },
    { expected, target, probe: () => version },
  )
  const ready = report({ version: '0.10.0' })
  assert.equal(ready.state, 'ready')
  assert.equal(ready.fix, 'none')
  // Newer than the plugin is not a problem worth a button.
  assert.equal(report({ version: '0.11.0' }).state, 'ready')
  const stale = report({ version: '0.2.0' })
  assert.equal(stale.state, 'stale')
  assert.equal(stale.fix, 'download')
  assert.equal(stale.version, '0.2.0')
  assert.equal(stale.expected, '0.10.0')
  // A stale source build is stale too, and the download outranks it.
  assert.equal(report({ version: '0.2.0', source: 'targetRelease' }).fix, 'download')
  // A pinned path is the user's decision: report the fact, offer nothing.
  assert.equal(report({ version: '0.2.0', source: 'config' }).fix, 'pinned')
  // A file that will not say what it is is not called old.
  const silent = report({ version: undefined })
  assert.equal(silent.state, 'unknown')
  // ...but it is still a hole the page may be able to fill: the download slot can
  // be rewritten in place, and that is the only silent kernel a download may touch.
  assert.equal(silent.fix, 'download')
  assert.equal(report({ version: undefined, source: 'targetRelease' }).fix, 'none')
  assert.equal(report({ version: undefined, source: 'config' }).fix, 'pinned')
  const missing = report({ version: undefined, present: false, source: 'none' })
  assert.equal(missing.state, 'missing')
  assert.equal(missing.fix, 'download')
  assert.equal(missing.version, '')
  // No prebuilt kernel for this platform is a different answer from "missing".
  assert.equal(report({ version: undefined, present: false, source: 'none', target: null }).state, 'unsupported')
  // A package.json version nobody can parse cannot make a kernel look stale.
  assert.equal(report({ version: '0.2.0', expected: '' }).state, 'ready')
})

/**
 * The failure a release lookup reports must name what actually happened, and the
 * status only counts when the route that gave it asked GitHub about this exact
 * release. A mirror is a third party: its 404 may be an unsynced cache, its 429 its
 * own upstream limit - neither is a word from GitHub. So this is a pure rule, tested
 * without a server or a network (the old end-to-end mirror test was at the mercy of
 * how fast the real api.github.com answered, which is not a property of the code).
 */
test('a release failure is named by what it was, and only a direct status is evidence', () => {
  // A direct 404 is GitHub saying "no such tag" - the one case that means "not published".
  const missing = failedRelease({ status: 404, fromDirect: true }, '9.9.9')
  assert.equal(missing.reason, 'no-release')
  assert.match(missing.message, /9\.9\.9 is not published yet/)
  // A direct 403/429 is GitHub rate-limiting: wait, do not go looking for a release.
  assert.equal(failedRelease({ status: 429, fromDirect: true }, '9.9.9').reason, 'rate-limited')
  assert.equal(failedRelease({ status: 403, fromDirect: true }, '9.9.9').reason, 'rate-limited')
  // A mirror's status is about the mirror, never "not published" and never "GitHub
  // is rate-limiting" - we never heard it from GitHub. This is the hole the old
  // code left open: GitHub unreachable + mirror 404 used to print "not published".
  assert.equal(failedRelease({ status: 404, fromDirect: false }, '9.9.9').reason, 'no-network')
  assert.equal(failedRelease({ status: 429, fromDirect: false }, '9.9.9').reason, 'no-network')
  // No status at all (timeout, refused proxy, DNS): could not reach GitHub.
  assert.equal(failedRelease({}, '9.9.9').reason, 'no-network')
  assert.equal(failedRelease({ status: 500, fromDirect: true }, '9.9.9').reason, 'no-network')
  // None of the network sentences may claim a release is missing.
  for (const error of [{ status: 404, fromDirect: false }, {}, { status: 500, fromDirect: true }]) {
    assert.doesNotMatch(failedRelease(error, '9.9.9').message, /is not published yet/)
  }
})

test('downloadAny keeps the direct route\'s status as ground truth over a mirror\'s', async () => {
  // Two local routes standing in for GitHub (direct) and a mirror: whichever speaks,
  // the summary must carry the direct answer and say it came from the direct route.
  const serve = (status) => createServer((request, response) => { response.statusCode = status; response.end() })
  const direct = serve(404)
  const mirror = serve(429)
  await new Promise((resolve) => direct.listen(0, '127.0.0.1', resolve))
  await new Promise((resolve) => mirror.listen(0, '127.0.0.1', resolve))
  const url = (server) => 'http://127.0.0.1:' + server.address().port + '/x'
  try {
    const error = await downloadAny([
      { url: url(direct), via: { kind: 'direct' } },
      { url: url(mirror), via: { kind: 'mirror', mirror: '' } },
    ], { timeoutMs: 1500 }).then(() => null, (caught) => caught)
    // The mirror's 429 must not outrank GitHub's 404: direct is the ground truth.
    assert.equal(error.status, 404)
    assert.equal(error.fromDirect, true)
  } finally {
    await new Promise((resolve) => direct.close(resolve))
    await new Promise((resolve) => mirror.close(resolve))
  }
})

test('a kernel download is unzipped into binDir after its checksum agrees', async () => {
  const target = targetTriple()
  if (target === undefined) return
  const zip = zipOf(binaryName(), 'kernel bytes')
  const sum = createHash('sha256').update(zip).digest('hex')
  const server = createServer((request, response) => {
    if (request.url === '/zip') response.end(zip)
    else if (request.url === '/sums') response.end(sum + '  adgc-' + pkgVersion + '-' + target + '.zip\n')
    else { response.statusCode = 404; response.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const binDir = mkdtempSync(join(tmpdir(), 'adgc-bin-'))
  const release = { tag_name: 'v' + pkgVersion, assets: [
    { name: 'adgc-' + pkgVersion + '-' + target + '.zip', browser_download_url: base + '/zip' },
    { name: 'SHA256SUMS.txt', browser_download_url: base + '/sums' },
  ] }
  try {
    const got = await downloadCore({ packageDir: fileURLToPath(new URL('..', import.meta.url)), binDir, mirrors: [], timeoutMs: 5000, release })
    assert.equal(got.ok, true)
    assert.equal(got.sha256, sum)
    assert.equal(readFileSync(join(binDir, binaryName()), 'utf8'), 'kernel bytes')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('a download that does not become the kernel that runs says so instead of claiming success', async () => {
  const target = targetTriple()
  if (target === undefined) return
  const zip = zipOf(binaryName(), 'kernel bytes')
  const sum = createHash('sha256').update(zip).digest('hex')
  const server = createServer((request, response) => {
    if (request.url === '/zip') response.end(zip)
    else if (request.url === '/sums') response.end(sum + '  adgc-' + pkgVersion + '-' + target + '.zip\n')
    else { response.statusCode = 404; response.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const binDir = mkdtempSync(join(tmpdir(), 'adgc-takeover-'))
  const release = { tag_name: 'v' + pkgVersion, assets: [
    { name: 'adgc-' + pkgVersion + '-' + target + '.zip', browser_download_url: base + '/zip' },
    { name: 'SHA256SUMS.txt', browser_download_url: base + '/sums' },
  ] }
  const run = (binary) => downloadCore({ packageDir: fileURLToPath(new URL('..', import.meta.url)), binDir, mirrors: [], timeoutMs: 5000, release, binary })
  try {
    // The download slot is what runs: the file just written is the one in use.
    const mine = await run(() => ({ present: true, path: join(binDir, binaryName()), source: 'downloaded' }))
    assert.equal(mine.ok, true)
    assert.equal(mine.takeover, true)
    assert.equal(mine.chosen, mine.path)
    // A source build that is not older keeps the slot: the bytes are written, the
    // running kernel does not change, and "updated" would be a lie.
    const shadowed = await run(() => ({ present: true, path: '/build/target/release/adgc', source: 'targetRelease' }))
    assert.equal(shadowed.ok, true)
    assert.equal(shadowed.takeover, false)
    assert.equal(shadowed.chosen, '/build/target/release/adgc')
    // No resolver (nothing to compare against) is not a reason to doubt the write.
    const alone = await run(undefined)
    assert.equal(alone.takeover, true)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    rmSync(binDir, { recursive: true, force: true })
  }
})

test('the kernel is stopped before its file is replaced, and only once the bytes are in hand', async () => {
  const target = targetTriple()
  if (target === undefined) return
  const zip = zipOf(binaryName(), 'kernel bytes')
  const sum = createHash('sha256').update(zip).digest('hex')
  const server = createServer((request, response) => {
    if (request.url === '/zip') response.end(zip)
    else if (request.url === '/sums') response.end(sum + '  adgc-' + pkgVersion + '-' + target + '.zip\n')
    else if (request.url === '/bad-sums') response.end('0'.repeat(64) + '  adgc-' + pkgVersion + '-' + target + '.zip\n')
    else { response.statusCode = 404; response.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const binDir = mkdtempSync(join(tmpdir(), 'adgc-stop-'))
  const kernelFile = join(binDir, binaryName())
  writeFileSync(kernelFile, 'old kernel')
  const release = (sumsPath) => ({ tag_name: 'v' + pkgVersion, assets: [
    { name: 'adgc-' + pkgVersion + '-' + target + '.zip', browser_download_url: base + '/zip' },
    { name: 'SHA256SUMS.txt', browser_download_url: base + '/sums' },
  ] })
  try {
    // Windows will not let a running executable be overwritten, so the stop has to
    // happen while the file is still the old one - and the download is the only
    // thing that knows when that is.
    const seen = []
    const got = await downloadCore({
      packageDir: fileURLToPath(new URL('..', import.meta.url)),
      binDir,
      mirrors: [],
      timeoutMs: 5000,
      release: release('/sums'),
      stopKernel: () => { seen.push(readFileSync(kernelFile, 'utf8')); return Promise.resolve() },
    })
    assert.equal(got.ok, true)
    assert.deepEqual(seen, ['old kernel'])
    assert.equal(readFileSync(kernelFile, 'utf8'), 'kernel bytes')
    // A download that fails its checksum never costs a working kernel.
    let stopped = 0
    await assert.rejects(
      () => downloadCore({
        packageDir: fileURLToPath(new URL('..', import.meta.url)),
        binDir,
        mirrors: [],
        timeoutMs: 5000,
        release: { tag_name: 'v' + pkgVersion, assets: [
          { name: 'adgc-' + pkgVersion + '-' + target + '.zip', browser_download_url: base + '/zip' },
          { name: 'SHA256SUMS.txt', browser_download_url: base + '/bad-sums' },
        ] },
        stopKernel: () => { stopped += 1 },
      }),
      /checksum mismatch/,
    )
    assert.equal(stopped, 0)
    assert.equal(readFileSync(kernelFile, 'utf8'), 'kernel bytes')
  } finally {
    await new Promise((resolve) => server.close(resolve))
    rmSync(binDir, { recursive: true, force: true })
  }
})

test('a kernel another process runs is retried, then reported as busy - a plain write error keeps its own reason', async () => {
  const target = targetTriple()
  if (target === undefined) return
  const zip = zipOf(binaryName(), 'kernel bytes')
  const sum = createHash('sha256').update(zip).digest('hex')
  const server = createServer((request, response) => {
    if (request.url === '/zip') response.end(zip)
    else if (request.url === '/sums') response.end(sum + '  adgc-' + pkgVersion + '-' + target + '.zip\n')
    else { response.statusCode = 404; response.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const release = { tag_name: 'v' + pkgVersion, assets: [
    { name: 'adgc-' + pkgVersion + '-' + target + '.zip', browser_download_url: base + '/zip' },
    { name: 'SHA256SUMS.txt', browser_download_url: base + '/sums' },
  ] }
  const run = (binDir, stopKernel) => downloadCore({
    packageDir: fileURLToPath(new URL('..', import.meta.url)),
    binDir,
    mirrors: [],
    timeoutMs: 5000,
    release,
    stopKernel,
  })
  const binDir = mkdtempSync(join(tmpdir(), 'adgc-held-'))
  const held = join(binDir, binaryName())
  const built = join(pkgDir, '..', 'target', 'release', binaryName())
  // A running executable's file cannot be replaced on Windows; elsewhere the write
  // simply lands, which the rest of the suite already covers.
  const locked = process.platform === 'win32' && existsSync(built)
  let child
  if (locked) {
    copyFileSync(built, held)
    mkdirSync(join(binDir, 'archive'), { recursive: true })
    // stdin stays open: with it closed the kernel reads EOF and exits, and then
    // there is no lock to be busy about.
    child = spawn(held, ['serve', '--archive', join(binDir, 'archive')], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
    await once(child, 'spawn')
    // Give the child time to load its image: the lock exists only while it runs.
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  const gone = () => (child === undefined || child.exitCode !== null ? Promise.resolve() : once(child, 'exit'))
  try {
    if (locked) {
      // The second DSH on this machine holds the file. Three stops of *our* kernel
      // cannot free it, so the card gets a reason it can act on, not an EPERM line.
      let stops = 0
      await assert.rejects(
        () => run(binDir, () => { stops += 1; return Promise.resolve() }),
        (error) => {
          assert.equal(error.reason, 'kernel-busy')
          return true
        },
      )
      assert.equal(stops, 3)
      // The same download, with the holder gone at the second stop: the retry lands.
      let tries = 0
      const got = await run(binDir, () => {
        tries += 1
        if (tries !== 2) return Promise.resolve()
        child.kill()
        return gone()
      })
      assert.equal(got.ok, true)
      assert.equal(tries, 2)
      assert.equal(readFileSync(held, 'utf8'), 'kernel bytes')
    }
    // A write that failed for another reason (here: binDir is a file, not a
    // directory) must not be dressed up as "close your other DSH".
    const blocked = join(binDir, 'blocked')
    writeFileSync(blocked, 'not a directory')
    await assert.rejects(
      () => run(blocked, () => Promise.resolve()),
      (error) => {
        assert.equal(error.reason, undefined)
        assert.ok(['EEXIST', 'ENOTDIR'].includes(error.code), String(error.code))
        return true
      },
    )
  } finally {
    if (child !== undefined) child.kill()
    await new Promise((resolve) => server.close(resolve))
    try {
      rmSync(binDir, { recursive: true, force: true })
    } catch {
      // the kernel copy may still be locked for a moment; the OS clears it
    }
  }
})

test('the card can say which version and platform it is looking at', () => {
  const binDir = join(tmpdir(), 'adgc-missing-' + process.pid)
  const status = localStatus({
    packageDir: fileURLToPath(new URL('..', import.meta.url)),
    binDir,
    binary: () => ({ present: false, path: join(binDir, binaryName()), source: 'none' }),
  })
  assert.equal(status.version, pkgVersion)
  assert.equal(status.platform, process.platform)
  assert.equal(status.target, targetTriple() || null)
  assert.equal(status.kernel.expected, pkgVersion)
  assert.equal(status.kernel.state, targetTriple() === undefined ? 'unsupported' : 'missing')
  // The kernel it reports is probed, never assumed: the same resolver feeds the
  // card and the spawn path, and the version comes out of the file itself.
  const stale = localStatus({
    packageDir: fileURLToPath(new URL('..', import.meta.url)),
    binDir,
    binary: () => ({ present: true, path: join(binDir, 'adgc-old'), source: 'downloaded' }),
    probe: () => '0.0.1',
  })
  assert.equal(stale.kernel.state, 'stale')
  assert.equal(stale.kernel.fix, 'download')
  assert.equal(stale.kernel.version, '0.0.1')
})

test('a download is used only after its checksum agrees', async () => {
  const body = Buffer.from('kernel bytes')
  const good = createHash('sha256').update(body).digest('hex')
  const server = createServer((request, response) => {
    if (request.url === '/asset') response.end(body)
    else if (request.url === '/sums') response.end(good + '  adgc-test.zip\n')
    else if (request.url === '/bad-sums') response.end('0'.repeat(64) + '  adgc-test.zip\n')
    else { response.statusCode = 404; response.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const release = (sumsPath) => ({ tag_name: 'v0.2.0', assets: [
    { name: 'adgc-test.zip', browser_download_url: base + '/asset' },
    { name: 'SHA256SUMS.txt', browser_download_url: base + sumsPath },
  ] })
  try {
    const got = await downloadVerified(release('/sums'), 'adgc-test.zip', { mirrors: [], timeoutMs: 5000 })
    assert.equal(got.sha256, good)
    assert.equal(got.buffer.toString('utf8'), 'kernel bytes')
    await assert.rejects(() => downloadVerified(release('/bad-sums'), 'adgc-test.zip', { mirrors: [], timeoutMs: 5000 }), /checksum mismatch/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('an asset digest from GitHub is enough without a separate checksum file', async () => {
  const body = Buffer.from('kernel bytes')
  const digest = createHash('sha256').update(body).digest('hex')
  const server = createServer((request, response) => {
    if (request.url === '/asset') response.end(body)
    else { response.statusCode = 404; response.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const release = { tag_name: 'v0.2.0', assets: [{ name: 'adgc-test.zip', browser_download_url: base + '/asset', digest: 'sha256:' + digest }] }
  try {
    const got = await downloadVerified(release, 'adgc-test.zip', { mirrors: [], timeoutMs: 5000 })
    assert.equal(got.sha256, digest)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('the update service stays quiet where the host publishes none', () => {
  const dispose = registerUpdateService({ get: () => undefined }, {
    packageDir: fileURLToPath(new URL('..', import.meta.url)),
    binDir: join(tmpdir(), 'adgc-none-' + process.pid),
    log: () => {},
    binary: () => ({ present: false, path: 'none' }),
  })
  assert.equal(typeof dispose, 'function')
  assert.doesNotThrow(() => dispose())
})

test('the Host service publishes the four methods the card mounts', () => {
  const provided = []
  const ctx = { provide: (name, value) => { provided.push({ name, value }); return () => {} }, get: () => undefined }
  const dispose = registerUpdateService(ctx, {
    packageDir: fileURLToPath(new URL('..', import.meta.url)),
    binDir: join(tmpdir(), 'adgc-service-' + process.pid),
    log: () => {},
    binary: () => ({ present: false, path: 'none' }),
  })
  assert.equal(provided.length, 1)
  assert.equal(provided[0].name, UPDATE_SERVICE_KEY)
  const service = provided[0].value
  assert.equal(service.typertRemote.serviceKey, UPDATE_SERVICE_KEY)
  assert.equal(service.typertRemote.namespace, 'adgcUpdate')
  assert.equal(service.status().version, pkgVersion)
  assert.equal(service.status().kernel.state, targetTriple() === undefined ? 'unsupported' : 'missing')
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(service), '@deepseek-ai/dsh-typert-protocol/remote-methods').value
  assert.deepEqual(descriptor.methods.map((method) => method.method), ['status', 'checkUpdate', 'downloadCore', 'installUpdate'])
  for (const method of descriptor.methods) assert.equal(method.invocation.kind, 'direct')
  assert.equal(typeof dispose, 'function')
})
