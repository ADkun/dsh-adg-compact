import test from 'node:test'
import assert from 'node:assert/strict'

import {
  blankStats,
  createSessionStats,
  createSlotGate,
  normalizeStats,
  registerStatsService,
  statsSlotAvailable,
  STATS_SERVICE_KEY,
} from '../lib/stats-service.mjs'

test('a fold and a trim land in one record per session, and a copy comes back', async () => {
  const stats = createSessionStats()
  assert.deepEqual(stats.read('sess-a'), blankStats(), 'a session nobody touched reads as zero, not as null')

  const afterFold = await stats.addFold('sess-a', 12000)
  assert.deepEqual(afterFold, { folds: 1, foldSaved: 12000, slims: 0, slimSaved: 0, segments: 0, lossy: 0 })
  // What comes back is a copy: a caller that edits it cannot corrupt the ledger.
  afterFold.folds = 99
  assert.equal(stats.read('sess-a').folds, 1)

  await stats.addSlim('sess-a', { saved: 3000, segments: 2, lossy: 1 })
  const record = stats.read('sess-a')
  assert.deepEqual(record, { folds: 1, foldSaved: 12000, slims: 1, slimSaved: 3000, segments: 2, lossy: 1 })
  // A session object and its id are the same key, so the dock's two readings agree.
  assert.deepEqual(stats.read({ id: 'sess-a' }), record)
  assert.deepEqual(Object.keys(stats.table().sessions), ['sess-a'])
})

test('the archive is read once, on the first read, and memory is the truth after that', async () => {
  let reads = 0
  const stats = createSessionStats({
    loadAll: async () => {
      reads += 1
      return [{ session: 'old', record: { folds: 3, foldSaved: 9000 } }]
    },
  })

  const first = await stats.latest()
  assert.equal(first.sessions.old.folds, 3, 'a reloaded plugin serves the counters it wrote last time')
  assert.equal(reads, 1)

  await stats.latest()
  const record = await stats.addFold('old', 100)
  assert.equal(reads, 1, 'polling and counting never re-read the archive')
  // The loaded record is the one that grows; the archive's copy is the floor.
  assert.equal(record.folds, 4)
  assert.equal(record.foldSaved, 9100)
})

test('a broken or junk archive starts the ledger empty instead of refusing', async () => {
  const broken = createSessionStats({
    loadAll: async () => {
      throw new Error('no such table: session_stats')
    },
  })
  assert.deepEqual(await broken.latest(), { sessions: {} })
  // Writing still works: the next write re-creates the row.
  assert.equal((await broken.addFold('sess-a', 10)).folds, 1)

  const junk = createSessionStats({
    loadAll: async () => [null, { session: '' }, { session: 7 }, { record: {} }, { session: 'ok', record: { folds: 2 } }],
  })
  const table = await junk.latest()
  assert.deepEqual(Object.keys(table.sessions), ['ok'])
  assert.equal(junk.read('ok').folds, 2)
})

test('numbers that are not counts read as zero, never as negative or fractional', () => {
  assert.deepEqual(normalizeStats({ folds: -2, foldSaved: 'x', slims: 1.6, slimSaved: 1500.7, segments: null, lossy: NaN }), {
    folds: 0,
    foldSaved: 0,
    slims: 2,
    slimSaved: 1501,
    segments: 0,
    lossy: 0,
  })
  assert.deepEqual(normalizeStats(null), blankStats())
})

test('a session that cannot be named is not counted at all', async () => {
  const stats = createSessionStats()
  assert.equal(await stats.addFold('', 10), null)
  assert.equal(await stats.addFold(undefined, 10), null)
  assert.equal(await stats.addFold({}, 10), null)
  assert.equal(await stats.addSlim({ id: '' }, { saved: 10 }), null)
  assert.deepEqual(stats.table().sessions, {}, 'no stray record under an empty key')
})

test('a trim says how much it saved and what it cost in pieces', async () => {
  const stats = createSessionStats()
  await stats.addSlim('sess-a', { saved: 4200, segments: 3, lossy: 2 })
  await stats.addSlim('sess-a', {})
  const record = stats.read('sess-a')
  assert.equal(record.slims, 2)
  assert.equal(record.slimSaved, 4200, 'a trim that could not report a saving adds zero, not NaN')
  assert.equal(record.segments, 3)
  assert.equal(record.lossy, 2)
})

test('the service publishes one zero-argument method, and a broken store is not an error', async () => {
  const stats = createSessionStats()
  const captured = {}
  const ctx = { provide: (key, service) => { captured.key = key; captured.service = service; return () => {} } }
  registerStatsService(ctx, { stats, log: () => {} })
  assert.equal(captured.key, STATS_SERVICE_KEY)
  await stats.addFold('sess-a', 500)
  assert.equal((await captured.service.latest()).sessions['sess-a'].folds, 1)

  // The descriptor the Gateway reads: one zero-argument direct method.
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(captured.service), '@deepseek-ai/dsh-typert-protocol/remote-methods').value
  assert.equal(descriptor.version, 1)
  assert.deepEqual(descriptor.methods.map((method) => method.method), ['latest'])
  assert.equal(descriptor.methods[0].invocation.kind, 'direct')

  // A store that throws answers an empty table: a strip is never worth a 500.
  const broken = new (captured.service.constructor)({ latest() { throw new Error('boom') } })
  assert.deepEqual(await broken.latest(), { sessions: {} })
})

test('an older kernel that does not know the slot turns the ledger off, not on', async () => {
  const asked = []
  const ok = await statsSlotAvailable(async (method, fields) => {
    asked.push([method, fields])
    return { body: { items: [] } }
  })
  assert.equal(ok, true)
  // One read is the whole probe: a kernel that answers it understands the slot.
  assert.deepEqual(asked, [['state.list', { slot: 'stats', limit: 1 }]])
  // A kernel that predates state.list fails it. That must mean "no ledger" - never
  // "write the counters into growth instead", which an old state.put would do.
  assert.equal(await statsSlotAvailable(async () => { throw new Error('unknown method: state.list') }), false)
})

test('the slot gate asks once and keeps its answer, even a refusal', async () => {
  let refusals = 0
  const refusing = createSlotGate(async () => { refusals += 1; throw new Error('unknown method: state.list') })
  assert.equal(await refusing(), false)
  assert.equal(await refusing(), false)
  assert.equal(refusals, 1, 'a kernel seen refusing the question is not asked again')

  let answers = 0
  const answering = createSlotGate(async () => { answers += 1; return { body: { items: [] } } })
  assert.equal(await answering(), true)
  assert.equal(await answering(), true)
  assert.equal(answers, 1, 'the answer is remembered for this kernel process')
})

test('a host without a Gateway keeps the ledger and registers nothing', () => {
  const stats = createSessionStats()
  assert.equal(typeof registerStatsService({}, { stats, log: () => {} }), 'function')
})
