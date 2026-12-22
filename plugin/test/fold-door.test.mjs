import test from 'node:test'
import assert from 'node:assert/strict'
import { createFoldDoor } from '../lib/fold-door.mjs'

// A door whose every dependency is a fake. foldSpan is the one thing it really
// calls, so each test says what it answers and reads back what it was handed.
function mkDoor({ span = { status: 'folded' } } = {}) {
  const calls = { span: [], reset: [], after: [], failed: [] }
  const door = createFoldDoor({
    foldSpan: async (args) => { calls.span.push(args); return typeof span === 'function' ? span(args) : span },
    cfg: { enabled: true },
    kernel: {},
    meter: () => ({ id: 'meter' }),
    llm: () => ({ id: 'llm' }),
    news: null,
    stats: null,
    imagePath: () => '',
    filePath: () => '',
    reminder: { async reset(session) { calls.reset.push(session) } },
    idleFold: {
      async afterFold(session, result, fromDirect) { calls.after.push({ session, result, fromDirect }) },
      afterFoldError(session, error, fromDirect) { calls.failed.push({ session, error, fromDirect }) },
    },
    log: () => {},
  })
  return { door, calls }
}
const session = (id) => ({ id })

test('a session folds one at a time: the second caller is told busy', async () => {
  let release
  const gate = new Promise((done) => { release = done })
  const { door, calls } = mkDoor({ span: async () => { await gate; return { status: 'folded', block: 'b1' } } })
  const s = session('s1')
  const first = door.fold(s, {})
  assert.deepEqual(await door.fold(s, {}), { status: 'busy' })
  assert.equal(calls.span.length, 1, 'only one summary is paid for')
  release()
  assert.equal((await first).status, 'folded')
  assert.equal((await door.fold(s, {})).status, 'folded', 'the lock is released when the fold lands')
})

test('the lock is per session: another conversation folds while the first is in flight', async () => {
  let release
  const gate = new Promise((done) => { release = done })
  const { door, calls } = mkDoor({ span: async (args) => { if (args.session.id === 'a') await gate; return { status: 'folded' } } })
  const first = door.fold(session('a'), {})
  assert.equal((await door.fold(session('b'), {})).status, 'folded')
  release()
  await first
  assert.equal(calls.span.length, 2)
})

test('a fold that throws releases the lock', async () => {
  let first = true
  const { door } = mkDoor({ span: async () => { if (first) { first = false; throw new Error('boom') } return { status: 'deferred', reason: 'nothing_foldable' } } })
  const s = session('s1')
  await assert.rejects(() => door.fold(s, {}), /boom/)
  assert.equal((await door.fold(s, {})).status, 'deferred')
})

test('the reminder baseline resets once on a landed fold and never on a refusal', async () => {
  const s = session('s1')
  const folded = mkDoor()
  await folded.door.fold(s, {})
  assert.deepEqual(folded.calls.reset, [s])
  const refused = mkDoor({ span: { status: 'deferred', reason: 'nothing_foldable' } })
  await refused.door.fold(s, {})
  assert.deepEqual(refused.calls.reset, [])
})

test('the door hands foldSpan its own option names, with the defaults filled in', async () => {
  const { door, calls } = mkDoor()
  const s = session('s1')
  const signal = new AbortController().signal
  await door.fold(s, { focus: 'keep the lock story', relax: true, cold: true, range: { start: 1, end: 4 }, sourceCommandId: 'cmd-1', signal })
  const args = calls.span[0]
  assert.equal(args.session, s)
  assert.equal(args.focus, 'keep the lock story')
  assert.equal(args.relax, true)
  assert.equal(args.cold, true)
  assert.deepEqual(args.range, { start: 1, end: 4 })
  assert.equal(args.sourceCommandId, 'cmd-1')
  assert.equal(args.signal, signal)
  assert.deepEqual(args.meter, { id: 'meter' })
  assert.deepEqual(args.llm, { id: 'llm' })
  await door.fold(session('s2'), {})
  const bare = calls.span[1]
  assert.equal(bare.relax, false)
  assert.equal(bare.cold, false)
  assert.equal(bare.range, null)
})

test('the idle preheat report follows the door: ordinary, direct, or not at all', async () => {
  const s = session('s1')
  const result = { status: 'folded', warm: true }
  const ordinary = mkDoor({ span: result })
  await ordinary.door.fold(s, {})
  assert.equal(ordinary.calls.after.length, 1)
  assert.equal(ordinary.calls.after[0].fromDirect, false)
  const direct = mkDoor({ span: result })
  await direct.door.fold(s, { report: 'direct' })
  assert.equal(direct.calls.after[0].fromDirect, true)
  const quiet = mkDoor({ span: result })
  await quiet.door.fold(s, { report: 'none' })
  assert.deepEqual(quiet.calls.after, [])
})

test('a fold that throws reports the failure to the same doors, and still throws', async () => {
  const s = session('s1')
  const boom = async () => { throw new Error('summary refused') }
  const ordinary = mkDoor({ span: boom })
  await assert.rejects(() => ordinary.door.fold(s, {}), /summary refused/)
  assert.equal(ordinary.calls.failed.length, 1)
  assert.equal(ordinary.calls.failed[0].fromDirect, false)
  assert.deepEqual(ordinary.calls.reset, [])
  const quiet = mkDoor({ span: boom })
  await assert.rejects(() => quiet.door.fold(s, { report: 'none' }), /summary refused/)
  assert.deepEqual(quiet.calls.failed, [])
})

test('a busy answer reports nothing and resets nothing', async () => {
  let release
  const gate = new Promise((done) => { release = done })
  const { door, calls } = mkDoor({ span: async () => { await gate; return { status: 'folded' } } })
  const s = session('s1')
  const first = door.fold(s, {})
  assert.equal((await door.fold(s, { report: 'direct' })).status, 'busy')
  assert.deepEqual(calls.after, [])
  assert.deepEqual(calls.failed, [])
  assert.deepEqual(calls.reset, [])
  release()
  await first
})
