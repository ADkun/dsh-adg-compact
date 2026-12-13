import test from 'node:test'
import assert from 'node:assert/strict'

import { createFoldNews, registerNewsService, NEWS_SERVICE_KEY } from '../lib/news-service.mjs'

/** A store with a clock we own, so every timestamp in a case is checkable. */
function store() {
  let clock = 1000
  const news = createFoldNews({ now: () => clock })
  return { news, tick: (ms) => { clock += ms } }
}

test('a fold is one record that walks from working to folded', () => {
  const { news, tick } = store()
  const session = { id: 'sess-a' }

  assert.deepEqual(news.read(session), { phase: 'idle' })
  news.begin(session, { id: 'c-1', messages: 12, before: 34000 })
  let record = news.read(session)
  assert.equal(record.id, 'c-1')
  assert.equal(record.phase, 'working')
  assert.equal(record.outcome, null)
  assert.equal(record.messages, 12)
  assert.equal(record.before, 34000)
  assert.equal(record.startedAt, 1000)
  // Unknown until the note exists: null, never a guessed zero.
  assert.equal(record.after, null)
  assert.equal(record.block, null)
  assert.equal(record.usage, null)

  tick(400)
  news.prepared(session, { after: 3100, block: 'b0123456789', model: 'deepseek/deepseek-chat', warm: true, usage: { inputTokens: 10, cacheReadTokens: 90 }, turns: [3, 11] })
  news.landed(session)
  record = news.read(session)
  assert.equal(record.phase, 'done')
  assert.equal(record.outcome, 'folded')
  assert.equal(record.after, 3100)
  assert.equal(record.block, 'b0123456789')
  assert.equal(record.model, 'deepseek/deepseek-chat')
  assert.equal(record.warm, true)
  assert.deepEqual(record.usage, { inputTokens: 10, cacheReadTokens: 90 })
  assert.deepEqual(record.turns, [3, 11])
  assert.equal(record.startedAt, 1000)
  assert.equal(record.endedAt, 1400)
})

test('a fold that did not land keeps the reason and loses nothing else', () => {
  const { news } = store()
  const session = 'sess-b'
  news.begin(session, { id: 'c-2', messages: 4, before: 9000 })
  news.refused(session, 'the summariser returned nothing; the conversation was not changed')
  const record = news.read(session)
  assert.equal(record.phase, 'done')
  assert.equal(record.outcome, 'unchanged')
  assert.match(record.reason, /returned nothing/)
  // Numbers that were never established stay null rather than becoming 0.
  assert.equal(record.after, null)
  assert.equal(record.endedAt, record.startedAt)
})

test('a session without news reads as idle, and the table only holds real ones', () => {
  const { news } = store()
  assert.deepEqual(news.read('nobody'), { phase: 'idle' })
  news.begin('sess-c', { id: 'c-3', messages: 1, before: 100 })
  assert.deepEqual(Object.keys(news.table().sessions), ['sess-c'])
  // A session object and its id are the same key.
  assert.equal(news.read({ id: 'sess-c' }).id, 'c-3')
  assert.deepEqual(news.read({}), { phase: 'idle' })
})

test('only the newest eight sessions are kept', () => {
  const { news } = store()
  for (let index = 0; index < 9; index += 1) {
    news.begin('sess-' + index, { id: 'c-' + index, messages: 1, before: 10 })
  }
  const ids = Object.keys(news.table().sessions)
  assert.equal(ids.length, 8)
  assert.equal(ids.includes('sess-0'), false, 'the oldest entry was dropped')
  assert.equal(ids.includes('sess-8'), true)
})

test('the service serves the table, and a broken store is still not an error', () => {
  const { news } = store()
  const captured = {}
  const ctx = { provide: (key, service) => { captured.key = key; captured.service = service; return () => {} } }
  registerNewsService(ctx, { news, log: () => {} })
  assert.equal(captured.key, NEWS_SERVICE_KEY)
  news.begin('sess-d', { id: 'c-4', messages: 2, before: 500 })
  assert.equal(captured.service.latest().sessions['sess-d'].id, 'c-4')

  // The descriptor the Gateway reads: one zero-argument direct method.
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(captured.service), '@deepseek-ai/dsh-typert-protocol/remote-methods').value
  assert.equal(descriptor.version, 1)
  assert.deepEqual(descriptor.methods.map((method) => method.method), ['latest'])
  assert.equal(descriptor.methods[0].invocation.kind, 'direct')

  // A store that throws answers an empty table: a banner is never worth a 500.
  const broken = new (captured.service.constructor)({ table() { throw new Error('boom') } })
  assert.deepEqual(broken.latest(), { sessions: {} })
})

test('a host without a Gateway keeps the fold and registers nothing', () => {
  const { news } = store()
  assert.equal(typeof registerNewsService({}, { news, log: () => {} }), 'function')
})
