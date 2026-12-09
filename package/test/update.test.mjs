import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

import { fileURLToPath } from 'node:url'
import { extractTarGz, extractZipEntry } from '../lib/net.mjs'
import { binaryName, checkUpdate, compareVersions, downloadCore, downloadVerified, installUpdate, localStatus, parseVersion, replacePackageFiles, targetTriple, unpackPackage } from '../lib/update.mjs'
import { registerUpdateService, UPDATE_SERVICE_KEY } from '../lib/update-service.mjs'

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

test('the card can say which version and platform it is looking at', () => {
  const status = localStatus({ packageDir: fileURLToPath(new URL('..', import.meta.url)), binDir: join(tmpdir(), 'adgc-missing-' + process.pid) })
  assert.equal(status.version, pkgVersion)
  assert.equal(status.platform, process.platform)
  assert.equal(typeof status.binary.present, 'boolean')
  assert.equal(status.binary.present, false)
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
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(service), '@deepseek-ai/dsh-typert-protocol/remote-methods').value
  assert.deepEqual(descriptor.methods.map((method) => method.method), ['status', 'checkUpdate', 'downloadCore', 'installUpdate'])
  for (const method of descriptor.methods) assert.equal(method.invocation.kind, 'direct')
  assert.equal(typeof dispose, 'function')
})
