import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from '../../scripts/lib/run-cmd.mjs'
import { mustRun, parseVersionArg, expectedAssetNames, tagsMatch, parseSha256Sums, verifySha256Sums, compactionBasicDisabled } from '../../scripts/verify-release.mjs'

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'adgc-script-test-'))
  try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('runCommand runs a plain command without shell and returns non-zero exits as status', () => {
  const ok = runCommand(process.execPath, ['-e', 'process.stdout.write("PLAIN_OK")'])
  assert.equal(ok.status, 0)
  assert.equal(ok.stdout, 'PLAIN_OK')
  const fail = runCommand(process.execPath, ['-e', 'process.exit(7)'])
  assert.equal(fail.status, 7)
})

test('runCommand forwards shell: true so a .cmd script executes instead of failing to spawn', (t) => {
  withTempDir((dir) => {
    const script = join(dir, 'fake-npm.cmd')
    writeFileSync(script, '@echo off\r\necho SHELL_FORWARDED %1\r\n')
    if (process.platform !== 'win32') return t.skip('cmd batch test is Windows-specific')
    // Prove the carrier: without a shell this .cmd cannot spawn directly; with shell:true it runs.
    assert.throws(() => runCommand(script, ['arg1'], { shell: false }), /EINVAL|ENOENT|spawn/)
    const res = runCommand(script, ['arg1'], { shell: true })
    assert.equal(res.status, 0)
    assert.ok(res.stdout.includes('SHELL_FORWARDED arg1'), res.stdout)
  })
})

test('mustRun throws with stderr on non-zero exit instead of letting a failed step pass silently', () => {
  assert.throws(() => mustRun(process.execPath, ['-e', 'process.stderr.write("BOOM");process.exit(9)']), /exit 9[\s\S]*BOOM/)
  assert.equal(mustRun(process.execPath, ['-e', 'process.exit(0)']).status, 0)
})

test('parseVersionArg accepts versions or tags and flags prereleases, rejecting bad input', () => {
  assert.deepEqual(parseVersionArg('0.45.0'), { version: '0.45.0', tag: 'v0.45.0', prerelease: false })
  assert.deepEqual(parseVersionArg('v0.45.0-rc.1'), { version: '0.45.0-rc.1', tag: 'v0.45.0-rc.1', prerelease: true })
  assert.throws(() => parseVersionArg('latest'), /expected version/)
  assert.throws(() => parseVersionArg(''), /expected version/)
})

test('expectedAssetNames lists the four platform zips, two plugin tarballs and SHA256SUMS', () => {
  const n = expectedAssetNames('1.2.3')
  assert.deepEqual(n.zips, ['adgc-1.2.3-x86_64-pc-windows-msvc.zip', 'adgc-1.2.3-x86_64-unknown-linux-gnu.zip', 'adgc-1.2.3-x86_64-apple-darwin.zip', 'adgc-1.2.3-aarch64-apple-darwin.zip'])
  assert.equal(n.versionTgz, 'dsh-adg-compact-1.2.3.tgz')
  assert.equal(n.stableTgz, 'dsh-adg-compact.tgz')
  assert.equal(n.sums, 'SHA256SUMS.txt')
})

test('verifySha256Sums accepts exact expected entries and rejects tampered or extra files', () => {
  withTempDir((dir) => {
    const files = ['a.zip', 'b.zip', 'dsh-adg-compact-1.2.3.tgz']
    const sums = new Map()
    for (const f of files) {
      writeFileSync(join(dir, f), 'body of ' + f)
      sums.set(f, createHash('sha256').update('body of ' + f).digest('hex'))
    }
    const text = [...sums].map(([f, h]) => h + '  ' + f).join('\n') + '\n'
    assert.equal(verifySha256Sums(dir, text, files).size, 3)
    // Stable-name copy is intentionally NOT in SHA256SUMS; adding it must fail.
    assert.throws(() => verifySha256Sums(dir, text + sums.get(files[0]) + '  dsh-adg-compact.tgz\n', files), /mismatch/)
    // A missing entry must fail too.
    assert.throws(() => verifySha256Sums(dir, sums.get(files[0]) + '  ' + files[0] + '\n', files), /mismatch/)
    // Tampered content is caught by hash comparison.
    writeFileSync(join(dir, 'a.zip'), 'tampered')
    assert.throws(() => verifySha256Sums(dir, text, files), /sha256 mismatch/)
    assert.throws(() => parseSha256Sums('not a sum line'), /unparseable/)
  })
})

test('tagsMatch distinguishes formal latest from prerelease next', () => {
  assert.equal(tagsMatch({ latest: '0.45.0' }, '0.45.0', false), true)
  assert.equal(tagsMatch({ latest: '0.44.1' }, '0.45.0-rc.1', false), false)
  assert.equal(tagsMatch({ latest: '0.44.1', next: '0.45.0-rc.1' }, '0.45.0-rc.1', true), true)
  assert.equal(tagsMatch({ latest: '0.45.0' }, '0.45.0-rc.1', true), false)
})

test('compactionBasicDisabled only trusts disabled: true inside compaction-basic entry block', () => {
  const good = 'packages:\n- id: compaction-basic\n  name: "@deepseek-ai/dsh-compaction-basic"\n  disabled: true\n- id: other\n  disabled: false\n'
  assert.equal(compactionBasicDisabled(good), true)
  assert.equal(compactionBasicDisabled('- id: other\n  disabled: true\n'), false, 'disabled on another entry must not count')
  assert.equal(compactionBasicDisabled('- id: compaction-basic\n  name: x\n  disabled: false\n'), false)
  assert.equal(compactionBasicDisabled('- id: compaction-basic\n  name: x\n'), false)
})
