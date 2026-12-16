import test from 'node:test'
import assert from 'node:assert/strict'

import { createIdleWarnings, normalizeWarning, registerIdleService, IDLE_SERVICE_KEY } from '../lib/idle-warning.mjs'

test('a warning is one durable record per session and only dismiss changes it', async () => {
  const saved = new Map()
  const store = createIdleWarnings({
    save: async (id, record) => { saved.set(id, Object.assign({}, record)) },
    now: () => 5000,
  })
  const record = await store.warn('s1', { actual: 20.04, expected: 87.86, mean5: 90.1 })
  assert.equal(record.actual, 20)
  assert.equal(record.expected, 87.9)
  assert.equal(record.mean5, 90.1)
  assert.equal(record.dismissed, false)
  assert.equal(saved.get('s1').dismissed, false)
  assert.deepEqual(Object.keys((await store.latest()).sessions), ['s1'])
  assert.equal(await store.dismiss('s1'), true)
  assert.equal(saved.get('s1').dismissed, true)
  assert.equal((await store.latest()).sessions.s1.dismissed, true)
  assert.equal(await store.dismiss('never'), false)
  // A failed archive write must not pretend the dismissal landed: the memory
  // copy would otherwise hide it until reload, when it silently comes back.
  const failing = createIdleWarnings({ save: async () => false, now: () => 6000 })
  await failing.warn('s2', { actual: 20, expected: 80, mean5: 90 })
  assert.equal(await failing.dismiss('s2'), false)
  assert.equal((await failing.latest()).sessions.s2.dismissed, false)
})

test('a reload reads the same warning back, dismissed or not', async () => {
  const rows = [{ session: 's1', record: { id: 'a-1', at: 1, actual: 20, expected: null, mean5: 90, dismissed: true } }]
  const store = createIdleWarnings({ loadAll: async () => rows })
  await store.latest()
  const got = (await store.latest()).sessions.s1
  assert.equal(got.dismissed, true)
  assert.equal(got.expected, null)
  assert.equal(store.table().sessions.s1.mean5, 90)
})

test('a malformed record is not shown as a warning', () => {
  assert.equal(normalizeWarning(null), null)
  assert.equal(normalizeWarning('x'), null)
  assert.equal(normalizeWarning({}), null)
  const clean = normalizeWarning({ actual: 20, expected: undefined, mean5: 90 })
  assert.equal(clean.expected, null)
  assert.equal(clean.dismissed, false)
})

test('the adgcIdle service exposes latest and dismiss under the contract name', async () => {
  const store = createIdleWarnings({ now: () => 1 })
  await store.warn('s1', { actual: 20, expected: 80, mean5: 90 })
  const provided = {}
  const ctx = { provide: (key, service) => { provided[key] = service; return () => {} } }
  const dispose = registerIdleService(ctx, { warnings: store, log: () => {} })
  assert.equal(IDLE_SERVICE_KEY, 'adgcIdle')
  assert.ok(provided.adgcIdle)
  assert.equal(provided.adgcIdle.typertRemote.namespace, 'adgcIdle')
  assert.equal((await provided.adgcIdle.latest()).sessions.s1.actual, 20)
  assert.equal(await provided.adgcIdle.dismiss('s1'), true)
  assert.equal((await provided.adgcIdle.latest()).sessions.s1.dismissed, true)
  assert.equal(typeof dispose, 'function')
  // The Host's generated SRC descriptor reads the parameter name off this
  // function; keep it in step with the client's `sessionId` wire field.
  assert.match(Function.prototype.toString.call(provided.adgcIdle.dismiss), /^async dismiss\(sessionId\)/)
})
