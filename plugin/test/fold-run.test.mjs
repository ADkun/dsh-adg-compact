import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFourEvents } from '../lib/fold-run.mjs'

// A session whose only capability is append: enough to drive the bracket and to
// make any one write fail on demand. Records every event in order.
function recorder({ failOn } = {}) {
  const appends = []
  let seq = 100
  const session = {
    append(type, data, options) {
      if (failOn && failOn(type)) throw new Error('the log refused ' + type)
      const event = { seq: seq++, type, data, options }
      appends.push(event)
      return { seq: event.seq }
    },
  }
  return { session, appends }
}

const lifecycle = { compactionId: 'c1', turn: 3, sourceCommandId: 'sc' }
const summary = { provider: 'p', model: 'm', maxTokens: 100, usage: { input: 5 } }
const noteMessage = { role: 'user', content: [{ type: 'text', text: 'NOTE' }] }
const base = { note: 'NOTE', noteMessage, firstSeq: 2, lastSeq: 9, shadowedSeqs: [2, 3, 4, 9], shadowedHeuristic: 1234, sourceCommandId: 'sc' }

test('the bracket writes start, summary, replacement, end in order and adjacent', () => {
  const { session, appends } = recorder()
  const out = appendFourEvents(session, { ...base, lifecycle, summary })
  assert.deepEqual(appends.map((e) => e.type), ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])
  const [start, sum, repl, end] = appends
  assert.deepEqual(start.data, lifecycle)
  assert.deepEqual(sum.data, {
    compactionId: 'c1', sourceCommandId: 'sc',
    summary: [{ type: 'text', text: 'NOTE' }],
    shadowedRange: { start: 2, end: 9 }, shadowedSeqs: [2, 3, 4, 9], shadowedTokenCount: 1234,
    provider: 'p', model: 'm', maxTokens: 100, usage: { input: 5 },
    rawOutput: [{ type: 'text', text: 'NOTE' }], llmStreamCall: true,
  })
  assert.equal(repl.data, noteMessage)
  assert.deepEqual(repl.options, { surfaceOp: { op: 'replace', startSeq: 2, endSeq: 9 }, sourceEventSeqs: [sum.seq, 2, 3, 4, 9] })
  assert.deepEqual(end.data, lifecycle)
  assert.equal(out.startEvent.seq, start.seq)
  assert.equal(out.summarySeq, sum.seq)
  assert.equal(out.endSeq, end.seq)
})

test('a failed start writes nothing and surfaces as itself', () => {
  const { session, appends } = recorder({ failOn: (t) => t === 'compaction/start' })
  assert.throws(() => appendFourEvents(session, { ...base, lifecycle, summary }), (e) => {
    assert.match(e.message, /refused compaction\/start/)
    assert.equal(e.foldStage, undefined)
    return true
  })
  assert.equal(appends.length, 0)
})

test('a failed summary closes the start with a full-lifecycle error end, then re-throws commit', () => {
  const { session, appends } = recorder({ failOn: (t) => t === 'compaction/summary' })
  assert.throws(() => appendFourEvents(session, { ...base, lifecycle, summary }), (e) => {
    assert.equal(e.foldStage, 'commit')
    assert.match(e.message, /refused compaction\/summary/)
    return true
  })
  assert.deepEqual(appends.map((e) => e.type), ['compaction/start', 'compaction/end'])
  assert.equal(appends[1].data.compactionId, 'c1')
  assert.equal(appends[1].data.turn, 3)
  assert.equal(appends[1].data.sourceCommandId, 'sc')
  assert.match(appends[1].data.error, /refused compaction\/summary/)
})

test('a failed replacement still closes the start with a full-lifecycle error end', () => {
  const { session, appends } = recorder({ failOn: (t) => t === 'user/message' })
  assert.throws(() => appendFourEvents(session, { ...base, lifecycle, summary }), (e) => {
    assert.equal(e.foldStage, 'commit')
    assert.match(e.message, /refused user\/message/)
    return true
  })
  assert.deepEqual(appends.map((e) => e.type), ['compaction/start', 'compaction/summary', 'compaction/end'])
  assert.equal(appends[2].data.compactionId, 'c1')
  assert.equal(appends[2].data.turn, 3)
  assert.match(appends[2].data.error, /refused user\/message/)
})

test('a failed closing end is only logged: the landed fold is not thrown away', () => {
  const { session, appends } = recorder({ failOn: (t) => t === 'compaction/end' })
  const logged = []
  const out = appendFourEvents(session, { ...base, lifecycle, summary, log: (m) => logged.push(m) })
  assert.deepEqual(appends.map((e) => e.type), ['compaction/start', 'compaction/summary', 'user/message'])
  assert.equal(out.startEvent.seq, appends[0].seq)
  assert.equal(out.endSeq, undefined)
  assert.equal(out.summarySeq, appends[1].seq)
  assert.equal(logged.length, 1)
  assert.match(logged[0], /closing compaction\/end could not be written/)
})

test('when the error close itself fails, the original failure is what surfaces', () => {
  const { session, appends } = recorder({ failOn: (t) => t === 'user/message' || t === 'compaction/end' })
  assert.throws(() => appendFourEvents(session, { ...base, lifecycle, summary }), (e) => {
    assert.equal(e.foldStage, 'commit')
    assert.match(e.message, /refused user\/message/)
    return true
  })
  assert.deepEqual(appends.map((e) => e.type), ['compaction/start', 'compaction/summary'])
})

test('sourceCommandId and usage are omitted from the summary event when absent', () => {
  const { session, appends } = recorder()
  appendFourEvents(session, { ...base, sourceCommandId: undefined, lifecycle: { compactionId: 'c1', turn: 3 }, summary: { provider: 'p', model: 'm', maxTokens: 100 } })
  const sum = appends[1].data
  assert.equal('sourceCommandId' in sum, false)
  assert.equal('usage' in sum, false)
})
