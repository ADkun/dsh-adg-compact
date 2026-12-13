import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalizeSessionId, scanLiveSessionIds, createCleanupService } from '../lib/cleanup-service.mjs'

function makeBase() {
  return mkdtempSync(join(tmpdir(), 'adgc-clean-'))
}

test('normalizeSessionId extracts the uuid across prefixes and case', () => {
  const u = '8901de84-cd30-410c-a820-c3a36a5142ed'
  assert.equal(normalizeSessionId('session-' + u), u)
  assert.equal(normalizeSessionId('h:session:' + u), u)
  assert.equal(normalizeSessionId(u.toUpperCase()), u)
  assert.equal(normalizeSessionId('session-'), '')
  assert.equal(normalizeSessionId(''), '')
})

test('scanLiveSessionIds reads the sessions tree and the trash index', (t) => {
  const base = makeBase()
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const live = '11111111-1111-4111-8111-111111111111'
  const trashed = '22222222-2222-4222-8222-222222222222'
  mkdirSync(join(base, 'sessions', '--ws--', 'session-' + live), { recursive: true })
  writeFileSync(join(base, 'sessions', '--ws--', 'session-' + live, 'session.v4.jsonl.zstd'), 'x')
  mkdirSync(join(base, 'sessions-manager-trash'), { recursive: true })
  writeFileSync(join(base, 'sessions-manager-trash', 'index.json'), JSON.stringify({ items: [{ sessionId: 'session-' + trashed }] }))
  const found = scanLiveSessionIds(base)
  assert.equal(found.scanned, true)
  assert.equal(found.ids.has(live), true)
  assert.equal(found.ids.has(trashed), true, 'a trashed-but-recoverable session counts as still existing')
})

test('scanLiveSessionIds treats an empty sessions tree as unknown too', (t) => {
  const base = makeBase()
  t.after(() => rmSync(base, { recursive: true, force: true }))
  mkdirSync(join(base, 'sessions'), { recursive: true })
  const found = scanLiveSessionIds(base)
  assert.equal(found.scanned, false, 'an empty live set must not authorize a full purge')
  assert.equal(found.ids.size, 0)
})

test('scanLiveSessionIds reports unknown when the sessions root is absent', (t) => {
  const base = makeBase()
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const found = scanLiveSessionIds(base)
  assert.equal(found.scanned, false)
  assert.equal(found.ids.size, 0)
})

test('createCleanupService floors a valid day count and guards junk', async () => {
  const seen = []
  const service = createCleanupService({ run: async (days) => { seen.push(days); return { days } } })
  assert.deepEqual(await service.run(30), { days: 30 })
  assert.deepEqual(await service.run('7.9'), { days: 7 })
  assert.deepEqual(await service.run(-3), { days: 0 })
  assert.deepEqual(await service.run('abc'), { days: 0 })
})
