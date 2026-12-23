import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SELF_KIND, eventAt, eventsInRange, kindOf, latestSummary, latestSummaryEvent, latestSummarySeq,
  messageOfEvent, readEvent, shadowedEvents, shadowedSeqsOf, surfaceMessages,
} from '../lib/session-log.mjs'

const session = (events, extra = {}) => ({
  get seq() { return events.length },
  eventAt(i) { return events[i] },
  ...extra,
})

test('kindOf drops a sub-kind and SELF_KIND is the plugin namespace', () => {
  assert.equal(kindOf({ kind: 'tool/result' }), 'tool')
  assert.equal(kindOf({ kind: 'skill-invocation' }), 'skill-invocation')
  assert.equal(kindOf(null), '')
  assert.equal(SELF_KIND, 'dsh-adg-compact')
})

test('readEvent separates an empty gap from a thrown read', () => {
  const gap = readEvent(session([]), 0)
  assert.deepEqual(gap, { event: undefined, error: null })
  const broken = readEvent({ eventAt() { throw new Error('boom') } }, 3)
  assert.equal(broken.event, undefined)
  assert.match(broken.error.message, /boom/)
  assert.equal(eventAt({ eventAt() { throw new Error('boom') } }, 3), undefined)
  assert.equal(eventAt(undefined, 1), undefined)
})

test('messageOfEvent uses deriveEventMessage, falls back to data.message, and never throws', () => {
  const event = { data: { message: { role: 'user' } } }
  assert.deepEqual(messageOfEvent({ deriveEventMessage: (e) => e.data.message }, event), { role: 'user' })
  assert.deepEqual(messageOfEvent({}, event), { role: 'user' })
  assert.equal(messageOfEvent({ deriveEventMessage() { throw new Error('bad') } }, event), undefined)
  assert.equal(messageOfEvent(session([]), undefined), undefined)
})

test('surfaceMessages walks only the nodes the log can produce', () => {
  const events = [
    { type: 'user/message', data: { message: { id: 'a', content: [] } } },
    undefined,
    { type: 'assistant/message', data: { message: { id: 'c', content: [] } } },
  ]
  const s = session(events, { surface: { nodes: [0, 1, 2] }, deriveEventMessage: (e) => e.data.message })
  assert.deepEqual(surfaceMessages(s).map((entry) => [entry.seq, entry.message.id]), [[0, 'a'], [2, 'c']])
})

test('latestSummaryEvent and latestSummarySeq take the nearest summary, with or without a range', () => {
  const events = [
    { type: 'compaction/summary', data: { compactionId: 'old', shadowedRange: { start: 0, end: 0 } } },
    { type: 'compaction/summary', data: { compactionId: 'new', shadowedRange: { start: 1, end: 1 } } },
    { type: 'assistant/message', data: {} },
  ]
  const s = session(events)
  assert.equal(latestSummaryEvent(s).seq, 1)
  assert.equal(latestSummarySeq(s), 1)
  assert.equal(latestSummarySeq(session([])), undefined)
})

test('latestSummary turns the range and the explicit seqs into one shape', () => {
  const events = [
    { type: 'assistant/message', data: {} },
    { type: 'compaction/summary', data: { compactionId: 'c1', shadowedRange: { start: 5, end: 6 }, shadowedSeqs: [5, 1, 2, 3, 6] } },
  ]
  const summary = latestSummary(session(events))
  assert.deepEqual(summary, {
    event: events[1], seq: 1, start: 5, end: 6, seqs: [5, 1, 2, 3, 6], compactionId: 'c1',
  })
  assert.deepEqual(shadowedSeqsOf({ shadowedSeqs: ['4', 2, 'x'] }), [4, 2])
  assert.equal(shadowedSeqsOf({}), null)
})

test('latestSummary refuses a malformed latest range instead of guessing an older one', () => {
  const events = [
    { type: 'compaction/summary', data: { compactionId: 'good', shadowedRange: { start: 0, end: 1 } } },
    { type: 'compaction/summary', data: { compactionId: 'bad', shadowedRange: { start: 'x', end: 1 } } },
  ]
  assert.equal(latestSummary(session(events)), undefined)
})

test('eventsInRange skips a throwing or missing seq and keeps the seq on every event', () => {
  const events = [
    { type: 'a' },
    { type: 'b', seq: 1 },
    { type: 'c' },
    { type: 'd' },
  ]
  const s = { seq: 4, eventAt(i) { if (i === 2) throw new Error('boom'); return events[i] } }
  const out = eventsInRange(s, 0, 3)
  assert.deepEqual(out.map((e) => e.seq), [0, 1, 3])
  assert.equal(out[0].type, 'a')
})

test('every session reader reads the log through the seam', async () => {
  const { readFileSync } = await import('node:fs')
  for (const file of ['skill-reinject.mjs', 'stash-reinject.mjs', 'idle-fold.mjs', 'fold.mjs', 'compaction-engine.mjs']) {
    const source = readFileSync(new URL('../lib/' + file, import.meta.url), 'utf8')
    assert.match(source, /from '\.\/session-log\.mjs'/, file + ' must import the seam')
    assert.doesNotMatch(source, /session\.eventAt\(/, file + ' must not call eventAt directly')
  }
})

test('shadowedEvents scans the numeric seq hull, not the position-ordered range', () => {
  const events = [
    { type: 'zero' },
    { type: 'one' },
    { type: 'two' },
    { type: 'three' },
    { type: 'four' },
    { type: 'five' },
    { type: 'six' },
  ]
  const s = session(events)
  const bySeqs = shadowedEvents(s, { start: 5, end: 6, seqs: [5, 1, 2, 3, 6] })
  assert.deepEqual(bySeqs.map((e) => e.seq), [1, 2, 3, 4, 5, 6])
  const fallback = shadowedEvents(s, { start: 3, end: 5, seqs: null })
  assert.deepEqual(fallback.map((e) => e.seq), [3, 4, 5])
  assert.deepEqual(shadowedEvents(s, { start: 'x', end: 2 }), [])
})
