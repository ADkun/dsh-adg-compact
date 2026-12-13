import test from 'node:test'
import assert from 'node:assert/strict'
import { foldVerdict } from '../lib/plan.mjs'

// foldVerdict is a deep module's whole surface: it turns one kernel `plan` answer
// into either "fold these indices" or "refused, and here is the one sentence why".
// The tests drive that interface directly; the words themselves live in fold.mjs and
// are asserted only by the phrases that carry meaning, not their full punctuation.

const cfg = { protectMessages: 2, minFoldTokens: 8000 }
const ADVICE = 'fold again later rather than retrying now'

test('ok: passes the planner indices through and counts the messages', () => {
  const v = foldVerdict({ lower: 2, upper: 5, tokens: 1200 }, cfg)
  assert.deepEqual(v, { ok: true, lower: 2, upper: 5, tokens: 1200, messages: 3 })
})

test('ok: numbers given as strings are counted, not concatenated', () => {
  const v = foldVerdict({ lower: '1', upper: '4', tokens: '900' }, cfg)
  assert.equal(v.ok, true)
  assert.equal(v.tokens, 900)
  assert.equal(v.messages, 3)
})

test('too_small: reports the shortfall the caller would have to make up', () => {
  const v = foldVerdict({ reason: 'too_small', lower: 0, upper: 3, tokens: 5000 }, cfg, { advice: true })
  assert.equal(v.ok, false)
  assert.equal(v.reason, 'too_small')
  assert.equal(v.foldable, 5000)
  assert.equal(v.messages, 3)
  assert.equal(v.need, 3000)
  assert.match(v.detail, /short of the minimum worth folding/)
})

test('too_small: advice is the caller\'s - budget omits the retry line the fold adds', () => {
  const plan = { reason: 'too_small', lower: 0, upper: 3, tokens: 5000 }
  const fold = foldVerdict(plan, cfg, { advice: true })
  const budget = foldVerdict(plan, cfg)
  assert.equal(fold.need, budget.need)
  assert.equal(fold.detail, budget.detail + '; it grows as work continues, so ' + ADVICE)
  assert.ok(fold.detail.includes(ADVICE))
  assert.ok(!budget.detail.includes(ADVICE))
})

test('nothing_foldable: names the protected tail by count and the note zone', () => {
  const v = foldVerdict({ reason: 'nothing_foldable', lower: 0, upper: 2, tokens: 100 }, cfg)
  assert.equal(v.foldable, 100)
  assert.match(v.detail, /nothing is foldable right now/)
  assert.match(v.detail, /the newest 2 messages/)
  assert.match(v.detail, /already inside a note/)
})

test('tool_pairing: a non-empty tail turns into the concrete way out', () => {
  const v = foldVerdict({ reason: 'tool_pairing', lower: 0, upper: 2, tokens: 400 }, cfg)
  assert.match(v.detail, /separate a tool call from its result/)
  assert.match(v.detail, /a shorter protected tail would leave a whole pair behind it/)
  assert.equal(v.need, 0)
})

test('refusal: foldable and messages come from the plan even when it says no', () => {
  const v = foldVerdict({ reason: 'tool_pairing', lower: 1, upper: 4, tokens: 700 }, cfg)
  assert.equal(v.foldable, 700)
  assert.equal(v.messages, 3)
})

test('an unknown reason falls back to spaced words, and still refuses', () => {
  const v = foldVerdict({ reason: 'weird_reason', lower: 0, upper: 1, tokens: 10 }, cfg)
  assert.equal(v.ok, false)
  assert.equal(v.reason, 'weird_reason')
  assert.equal(v.detail, 'weird reason')
})
