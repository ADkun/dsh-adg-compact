
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { stageBinary } from '../lib/stage.mjs'

const scratch = join(fileURLToPath(new URL('.', import.meta.url)), '_tmp')

function scratchDir(t, name) {
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, name + '-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  return dir
}

test('the kernel is copied out of the workspace and run from the copy', (t) => {
  const dir = scratchDir(t, 'stage')
  const source = join(dir, 'adgc.exe')
  writeFileSync(source, 'kernel-bytes')
  const binDir = join(dir, 'bin')
  const staged = stageBinary(source, { binDir })
  assert.notEqual(staged, source)
  assert.equal(readFileSync(staged, 'utf8'), 'kernel-bytes')
  assert.match(staged, /adgc-[0-9a-f]{12}\.exe$/)
  // Idempotent: the same bytes land on the same name.
  assert.equal(stageBinary(source, { binDir }), staged)
})

test('a rebuilt kernel gets its own copy and the old ones are pruned', (t) => {
  const dir = scratchDir(t, 'stage-prune')
  const source = join(dir, 'adgc.exe')
  const binDir = join(dir, 'bin')
  const staged = []
  for (let build = 0; build < 5; build += 1) {
    writeFileSync(source, 'kernel-' + build)
    staged.push(stageBinary(source, { binDir }))
  }
  assert.equal(new Set(staged).size, 5)
  assert.equal(readdirSync(binDir).length, 3)
  assert.ok(readdirSync(binDir).includes(staged[4].slice(binDir.length + 1)))
})

test('a missing or bare name is left alone', (t) => {
  const dir = scratchDir(t, 'stage-missing')
  assert.equal(stageBinary(join(dir, 'nope.exe'), { binDir: join(dir, 'bin') }), join(dir, 'nope.exe'))
  assert.equal(stageBinary('adgc', { binDir: join(dir, 'bin') }), 'adgc')
})

test('an unwritable cache keeps the original path and says so', (t) => {
  const dir = scratchDir(t, 'stage-readonly')
  const source = join(dir, 'adgc.exe')
  writeFileSync(source, 'kernel-bytes')
  const blocked = join(source, 'bin')
  const said = []
  assert.equal(stageBinary(source, { binDir: blocked, log: (line) => said.push(line) }), source)
  assert.match(said.join(' '), /could not stage the kernel/)
})
