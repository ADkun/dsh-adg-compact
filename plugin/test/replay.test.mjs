import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Kernel } from '../lib/kernel.mjs'
import { runFixture } from '../../scripts/replay-core.mjs'

// The standing replay harness: a handful of real, scrubbed sessions replayed through
// the kernel, pinned to a frozen golden. It catches a change in which span a fold
// takes, why it refuses, or what a slim cuts - on real surface shapes, not toys.
// Regenerate goldens after an intended change with REPLAY_UPDATE_GOLDEN=1 (or bake).
const pkg = fileURLToPath(new URL('..', import.meta.url))
const fixDir = join(pkg, 'test', 'fixtures', 'replay')
const binary = join(pkg, '..', 'target', 'release', process.platform === 'win32' ? 'adgc.exe' : 'adgc')
const UPDATE = process.env.REPLAY_UPDATE_GOLDEN === '1'

function fixtures() {
  return readdirSync(fixDir).filter((f) => f.endsWith('.json') && !f.endsWith('.golden.json')).sort()
}
function loadFixture(file) { return JSON.parse(readFileSync(join(fixDir, file), 'utf8')) }
function goldenPath(file) { return join(fixDir, file.replace(/\.json$/, '.golden.json')) }
function loadGolden(file) { return JSON.parse(readFileSync(goldenPath(file), 'utf8')) }

async function withKernel(t) {
  const scratch = join(pkg, '_tmp')
  mkdirSync(scratch, { recursive: true })
  const archive = mkdtempSync(join(scratch, 'replay-'))
  const kernel = new Kernel({ binary, archive })
  t.after(async () => {
    kernel.dispose()
    await new Promise((resolve) => setTimeout(resolve, 50))
    rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return kernel
}

test('every fixture has its golden, none skipped', () => {
  const files = fixtures()
  assert.ok(files.length >= 3, 'expected a starter set of fixtures')
  for (const file of files) {
    assert.ok(existsSync(goldenPath(file)), 'missing golden for ' + file + ' (run node scripts/replay-bake.mjs)')
  }
})

test('plan replay matches the golden verdict', async (t) => {
  const kernel = await withKernel(t)
  for (const file of fixtures()) {
    const fixture = loadFixture(file)
    const actual = await runFixture(fixture, kernel, { plan: true, slim: false })
    if (UPDATE) { mergeGolden(file, actual); continue }
    assert.deepEqual(actual.plan, loadGolden(file).plan, 'plan drifted for ' + file + ' (intended? run node scripts/replay-bake.mjs and say why in the PR)')
  }
})

test('slim replay matches the golden slim', async (t) => {
  const kernel = await withKernel(t)
  for (const file of fixtures()) {
    const fixture = loadFixture(file)
    const actual = await runFixture(fixture, kernel, { plan: false, slim: true })
    if (UPDATE) { mergeGolden(file, actual); continue }
    assert.deepEqual(actual.slim, loadGolden(file).slim, 'slim drifted for ' + file + ' (intended? run node scripts/replay-bake.mjs and say why in the PR)')
  }
})

function mergeGolden(file, partial) {
  const gp = goldenPath(file)
  const golden = existsSync(gp) ? JSON.parse(readFileSync(gp, 'utf8')) : {}
  writeFileSync(gp, JSON.stringify({ ...golden, ...partial }, null, 1) + '\n')
}
