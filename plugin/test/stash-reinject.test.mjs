import test from 'node:test'
import assert from 'node:assert/strict'
import { createStashReinject, STASH_SOURCE_FORM, STASH_LEAD } from '../lib/stash-reinject.mjs'

// A session whose seq is the event count (the index the NEXT event will take) and
// whose surface lists the seqs currently shown - the shape the host presents.
function mkSession(events) {
  return {
    id: 'sess-stash',
    surface: { nodes: [] },
    get seq() { return events.length },
    eventAt(i) { return events[i] },
    deriveEventMessage(e) { return e.data && e.data.message ? e.data.message : e.data },
  }
}
function fakeStore(initial = null) {
  let row = initial
  const calls = { save: 0, clear: 0, load: 0 }
  return {
    calls,
    async load() { calls.load += 1; return row },
    async save(_session, record) { row = JSON.parse(JSON.stringify(record)); calls.save += 1; return true },
    async clear() { row = null; calls.clear += 1; return true },
    get row() { return row },
  }
}
const foldEvent = (seq) => ({ type: 'compaction/summary', seq, data: { compactionId: 'c' + seq, shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [] } })
const landedEvent = (rowId, seq, body = 'the body') => ({ type: 'user/message', seq, data: { role: 'user', id: 'i' + seq, content: [{ type: 'text', text: STASH_LEAD + '\n\n' + body }], source: { kind: 'dsh-adg-compact', form: STASH_SOURCE_FORM, id: rowId } } })

test('an empty string clears the slot', async () => {
  const store = fakeStore({ id: 'old', text: 'x', savedSeq: 0, injectedSeq: null })
  const svc = createStashReinject({ store })
  assert.deepEqual(await svc.set(mkSession([]), ''), { stored: false, cleared: true, chars: 0 })
  assert.equal(store.row, null)
})

test('a non-empty string stores one row with the save seq and no injection yet', async () => {
  const store = fakeStore()
  const svc = createStashReinject({ store })
  const out = await svc.set(mkSession([]), 'hello')
  assert.deepEqual(out, { stored: true, cleared: false, chars: 5 })
  assert.equal(store.row.text, 'hello')
  assert.equal(store.row.injectedSeq, null)
  assert.equal(store.row.savedSeq, 0)
  assert.match(store.row.id, /[0-9a-f-]{20,}/)
})

test('a stash saved but not yet folded is not injected', async () => {
  const store = fakeStore()
  const svc = createStashReinject({ store })
  const session = mkSession([])
  await svc.set(session, 'keep me')
  assert.deepEqual(await svc.messagesFor(session, {}), [])
})

test('a summary that predates the save does not trigger a newer stash', async () => {
  const store = fakeStore()
  const svc = createStashReinject({ store })
  const events = [foldEvent(0), foldEvent(1)]  // session already has folds...
  const session = mkSession(events)
  await svc.set(session, 'saved after the folds') // ...and only now a save
  assert.deepEqual(await svc.messagesFor(session, {}), [], 'no new fold since the save means nothing to carry yet')
})

test('a fold after the save injects the stash verbatim, once', async () => {
  const store = fakeStore()
  const svc = createStashReinject({ store })
  const events = []
  const session = mkSession(events)
  await svc.set(session, 'the exact text')
  events.push(foldEvent(0))
  const out = await svc.messagesFor(session, { messages: [] })
  assert.equal(out.length, 1)
  assert.equal(out[0].role, 'user')
  assert.deepEqual(out[0].source, { kind: 'dsh-adg-compact', form: STASH_SOURCE_FORM, id: store.row.id })
  assert.equal(out[0].content[0].text, STASH_LEAD + '\n\nthe exact text')
  assert.equal(store.row.injectedSeq, 1, 'the injection is stamped with the seq it was emitted at')
})

test('once the emitted copy lands on the surface, the row is consumed (one-shot)', async () => {
  const store = fakeStore()
  const svc = createStashReinject({ store })
  const events = []
  const session = mkSession(events)
  await svc.set(session, 'one shot')
  events.push(foldEvent(0))
  await svc.messagesFor(session, {})          // emits
  const rowId = store.row.id
  events.push(landedEvent(rowId, 1))          // the copy is now on the surface
  session.surface.nodes.push(1)
  assert.deepEqual(await svc.messagesFor(session, {}), [])
  assert.equal(store.row, null, 'the stash row is deleted after it lands')
})

test('if the emitted copy never landed, it is re-injected rather than lost', async () => {
  const store = fakeStore()
  const svc = createStashReinject({ store })
  const events = []
  const session = mkSession(events)
  await svc.set(session, 'still important')
  events.push(foldEvent(0))
  await svc.messagesFor(session, {})          // emits, then the step aborts
  const again = await svc.messagesFor(session, {})
  assert.equal(again.length, 1)
  assert.equal(again[0].content[0].text, STASH_LEAD + '\n\nstill important')
})

test('a newer fold consumes the stash even without a surface copy', async () => {
  const store = fakeStore()
  const svc = createStashReinject({ store })
  const events = []
  const session = mkSession(events)
  await svc.set(session, 'gone next fold')
  events.push(foldEvent(0))
  await svc.messagesFor(session, {})          // emits
  events.push(foldEvent(1))                    // a second fold sweeps past
  assert.deepEqual(await svc.messagesFor(session, {}), [])
  assert.equal(store.row, null)
})

test('a row with no text never injects', async () => {
  const store = fakeStore({ id: 'r', text: '', savedSeq: 0, injectedSeq: null })
  const svc = createStashReinject({ store })
  const events = [foldEvent(0)]
  const session = mkSession(events)
  assert.deepEqual(await svc.messagesFor(session, {}), [])
})

test('a store that throws on load leaves the step silent, never throwing', async () => {
  const store = { load: async () => { throw new Error('kernel down') }, save: async () => true, clear: async () => true }
  const svc = createStashReinject({ store, log: () => {} })
  const events = [foldEvent(0)]
  assert.deepEqual(await svc.messagesFor(mkSession(events), {}), [])
})
