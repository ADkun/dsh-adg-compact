import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CACHE_DROP_POINTS,
  CACHE_RATE_LOOKBACK,
  MAX_TIMER_MS,
  billedInput,
  cacheShare,
  createIdleFold,
  expectedCacheShare,
  judgeWarmFold,
  lastTurnEndAt,
  recentCacheShares,
} from '../lib/idle-fold.mjs'
import { renderIdlePreheat } from '../lib/fold.mjs'

const usage = (input, read, write = 0, output = 999) => ({ inputTokens: input, cacheReadTokens: read, cacheWriteTokens: write, outputTokens: output })
const near = (a, b) => Math.abs(a - b) < 1e-9

function fakeClock(start) {
  let at = start
  const timers = []
  return {
    now: () => at,
    advance: (ms) => { at += ms },
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer },
    clearTimer: (timer) => { if (timer) timer.cleared = true },
    timers,
  }
}

function fakeSession(events = [], header = {}) {
  return {
    header,
    events,
    get seq() { return this.events.length },
    eventAt(i) { return this.events[i] },
  }
}

function fakeAgent(session) {
  return { session, status: 'idle', sent: [], followup(message) { this.sent.push(message) } }
}

function controller(cfg, clock, more = {}) {
  return createIdleFold({
    cfg,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    log: more.log || (() => {}),
    tokenCount: more.tokenCount || (() => 50000),
    findAgent: more.findAgent || (() => undefined),
    makePreheatMessage: more.makePreheatMessage || (() => ({ id: 'preheat-msg', role: 'user', content: [{ type: 'text', text: renderIdlePreheat() }], source: { kind: 'dsh-adg-compact', form: 'idle-preheat' } })),
    onWarning: more.onWarning || (() => {}),
    foldNow: more.foldNow,
  })
}

const warmCfg = (over = {}) => ({ enabled: true, idleFoldMode: 'warm', idleFoldWarmTrigger: 'session', idleFoldAfterMinutes: 10, idleFoldIncludeSubagents: false, minFoldTokens: 100, ...over })
const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve() }

test('the billed input is the three exclusive buckets, and excludes output', () => {
  assert.equal(billedInput(usage(100, 900, 100, 99999)), 1100)
  assert.equal(cacheShare(usage(100, 900)), 90)
  assert.ok(near(cacheShare(usage(100, 900, 100)), 81.81818181818181))
  assert.equal(cacheShare(usage(100, 0, 100)), 0)
  assert.equal(cacheShare({ outputTokens: 100 }), null)
  assert.equal(cacheShare(undefined), null)
  assert.equal(expectedCacheShare(usage(500, 500), 100), 90)
  assert.equal(expectedCacheShare(usage(500, 500), 0), null)
  assert.equal(expectedCacheShare(usage(500, 500), 1000), null)
  assert.equal(CACHE_DROP_POINTS, 20)
  assert.equal(CACHE_RATE_LOOKBACK, 5)
})

test('the cache drop needs actual to be at least 20 points below both the mean and the expectation', () => {
  const now = usage(500, 500) // 50%
  assert.equal(judgeWarmFold({ usage: now, promptTokens: 250, recent: [80] }).mean5, 80) // expected 75
  assert.equal(judgeWarmFold({ usage: now, promptTokens: 250, recent: [70] }).mean5, 70) // exactly 20 below
  assert.equal(judgeWarmFold({ usage: now, promptTokens: 250, recent: [69.99] }), null, 'one thousandth below the 20pt margin is quiet')
  assert.equal(judgeWarmFold({ usage: now, promptTokens: 250, recent: [80] }).expected, 75)
  assert.equal(judgeWarmFold({ usage: now, promptTokens: 250, recent: [80, 80] }).mean5, 80, 'the mean is arithmetic over the lookback list')
  assert.equal(judgeWarmFold({ usage: now, promptTokens: 250, recent: [0] }), null, 'a zero mean is never judged')
  assert.equal(judgeWarmFold({ usage: now, promptTokens: 250, recent: [] }), null, 'no baseline, no judgement')
  assert.ok(judgeWarmFold({ usage: now, promptTokens: 250, recent: [90] }), 'both comparisons are 20+ points below')
  assert.equal(judgeWarmFold({ usage: now, promptTokens: 600, recent: [90] }), null, 'the expectation can veto the mean')
})

test('when expected cannot be worked out, the mean is the only comparison', () => {
  assert.equal(judgeWarmFold({ usage: usage(500, 500), promptTokens: 0, recent: [80] }).actual, 50)
  assert.equal(judgeWarmFold({ usage: usage(500, 500), promptTokens: 0, recent: [80] }).expected, null)
  assert.equal(judgeWarmFold({ usage: usage(500, 500), promptTokens: 0, recent: [69] }), null)
  assert.equal(judgeWarmFold({ usage: undefined, promptTokens: 100, recent: [90] }), null)
})

test('previous cache shares are the newest five usage-bearing requests before the fold itself', () => {
  const events = [
    { type: 'assistant/message', data: { usage: usage(100, 900) } },
    { type: 'assistant/message', data: { usage: usage(100, 800) } },
    { type: 'user/message', data: {} },
    { type: 'compaction/summary', data: { usage: usage(200, 800) } },
    { type: 'assistant/message', data: { usage: usage(100, 900) } },
    { type: 'assistant/message', data: { usage: usage(100, 900) } },
    { type: 'assistant/message', data: { usage: usage(100, 900) } },
  ]
  const session = fakeSession(events)
  const shares = recentCacheShares(session, { limit: 5 })
  assert.equal(shares.length, 5)
  assert.ok(near(shares.reduce((a, b) => a + b, 0) / 5, 87.77777777777777))
  assert.equal(recentCacheShares(session, { limit: 5, beforeSeq: 2 }).length, 2)
  assert.deepEqual(recentCacheShares(fakeSession([])), [])
})

test('the last turn end is the idle boundary, and an open turn is not idle', () => {
  assert.equal(lastTurnEndAt(fakeSession([])), null)
  const closed = fakeSession([{ type: 'turn/start', time: 1000 }, { type: 'turn/end', time: 2000 }, { type: 'session/title', time: 2500 }])
  assert.equal(lastTurnEndAt(closed), 2000)
  const open = fakeSession([{ type: 'turn/end', time: 2000 }, { type: 'turn/start', time: 3000 }, { type: 'user/message', time: 3001 }])
  assert.equal(lastTurnEndAt(open), null)
})

test('a quiet warm session is preheated once, by an English synthetic user message, with its own focus asked for', async () => {
  const clock = fakeClock(1_000_000)
  const session = fakeSession()
  const agent = fakeAgent(session)
  const ctl = controller(warmCfg(), clock)
  ctl.learnAgent(agent)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 1 } })
  assert.equal(clock.timers.length, 1)
  assert.equal(clock.timers[0].ms, 10 * 60_000)
  clock.advance(10 * 60_000)
  await clock.timers[0].fn(); await flush()
  assert.equal(agent.sent.length, 1)
  const message = agent.sent[0]
  assert.equal(message.content[0].text, 'You may first save important work by calling the stash tool (its content is carried back after the fold), then call the fold tool once with a focus you choose, and do nothing else.')
  assert.doesNotMatch(message.content[0].text, /[\u4e00-\u9fff]/)
  assert.equal(message.source.kind, 'dsh-adg-compact')
  assert.equal(message.source.form, 'idle-preheat')
  assert.equal(ctl.observe(session, { type: 'turn/start', data: { turn: 2 } }), undefined)
  assert.equal(ctl.isPreheatTurn(session), false, 'turn/start alone no longer proves the preheat turn')
  assert.equal(ctl.confirmPreheat(session, 2, [message]), true)
  assert.equal(ctl.isPreheatTurn(session), true)
  // This is our preheat turn: ending it does not re-arm the timer.
  ctl.observe(session, { type: 'turn/end', time: clock.now() + 1, data: { turn: 2 } })
  assert.equal(clock.timers.length, 1)
})

test('a preheat turn is confirmed only by its own claimed message id, and a thrown fold leaves it spent', async () => {
  const clock = fakeClock(1_000_000)
  const session = fakeSession()
  const agent = fakeAgent(session)
  const ctl = controller(warmCfg(), clock)
  ctl.learnAgent(agent)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 1 } })
  clock.advance(10 * 60_000); await clock.timers[0].fn(); await flush()
  const message = agent.sent[0]
  ctl.observe(session, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(ctl.isPreheatTurn(session), false)
  assert.equal(ctl.confirmPreheat(session, 2, []), false)
  assert.equal(ctl.confirmPreheat(session, 2, [{ ...message, id: 'someone-else' }]), false)
  assert.equal(ctl.confirmPreheat(session, 2, [message, { id: 'other' }]), false)
  assert.equal(ctl.isPreheatTurn(session), false)
  assert.equal(ctl.confirmPreheat(session, 2, [message]), true)
  assert.equal(ctl.isPreheatTurn(session), true)
  ctl.afterFoldError(session, new Error('summary failed'))
  assert.equal(ctl.preheatSpent(session, 2), true)
  assert.equal(ctl.preheatSpent(session, 3), false)
})

test('a normal turn clears the timer and its end re-arms from that turn/end', () => {
  const clock = fakeClock(1_000_000)
  const session = fakeSession()
  const agent = fakeAgent(session)
  const ctl = controller(warmCfg(), clock)
  ctl.learnAgent(agent)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 1 } })
  assert.equal(clock.timers.length, 1)
  ctl.observe(session, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(clock.timers[0].cleared, true, 'a new turn stops the idle timer')
  clock.advance(60_000)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 2 } })
  assert.equal(clock.timers.length, 2)
  assert.equal(clock.timers[1].ms, 10 * 60_000, 're-armed from this turn/end, not the old one')
})

test('only the warm mode arms; subagents are skipped unless the checkbox says otherwise', async () => {
  for (const mode of ['off', 'cold']) {
    const clock = fakeClock(1)
    const ctl = controller(warmCfg({ idleFoldMode: mode }), clock)
    const session = fakeSession(); ctl.observe(session, { type: 'turn/end', time: 1, data: { turn: 1 } })
    assert.equal(clock.timers.length, 0, mode + ' arms no idle timer')
  }
  const clock = fakeClock(1)
  const sub = fakeSession([], { origin: 'subagent' })
  const ctl = controller(warmCfg(), clock)
  ctl.observe(sub, { type: 'turn/end', time: 1, data: { turn: 1 } })
  assert.equal(clock.timers.length, 0)
  ctl.observe(sub, { type: 'turn/start', data: { turn: 2 } }); ctl.observe(sub, { type: 'turn/end', time: 2, data: { turn: 2 } })
  assert.equal(clock.timers.length, 0)
  const onCfg = warmCfg({ idleFoldIncludeSubagents: true })
  const on = controller(onCfg, clock)
  const subAgent = fakeAgent(sub)
  on.learnAgent(subAgent)
  on.observe(sub, { type: 'turn/end', time: 3, data: { turn: 3 } })
  assert.equal(clock.timers.length, 1, 'the checkbox admits subagent sessions')
  onCfg.idleFoldIncludeSubagents = false
  clock.advance(10 * 60_000); await clock.timers[0].fn(); await flush()
  assert.equal(subAgent.sent.length, 0, 'unchecking before the due time stops the wake')
})

test('a due time with too little context is silently spent, no message and no retry', async () => {
  const clock = fakeClock(1_000_000)
  const lines = []
  const session = fakeSession()
  const agent = fakeAgent(session)
  const ctl = controller(warmCfg(), clock, { tokenCount: () => 99, log: (line) => lines.push(line) })
  ctl.learnAgent(agent)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 1 } })
  clock.advance(10 * 60_000)
  await clock.timers[0].fn(); await flush()
  assert.equal(agent.sent.length, 0)
  assert.match(lines.join('\n'), /below minFoldTokens/)
  assert.equal(clock.timers.length, 1)
})

test('a preheat turn that never folds is logged and not retried; a later normal turn re-arms fresh', async () => {
  const clock = fakeClock(1_000_000)
  const lines = []
  const session = fakeSession()
  const agent = fakeAgent(session)
  const ctl = controller(warmCfg(), clock, { log: (line) => lines.push(line) })
  ctl.learnAgent(agent)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 1 } })
  clock.advance(10 * 60_000); await clock.timers[0].fn(); await flush()
  ctl.observe(session, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(ctl.confirmPreheat(session, 2, [agent.sent[0]]), true)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 2 } })
  assert.match(lines.join('\n'), /without a fold/)
  assert.equal(clock.timers.length, 1, 'the preheat turn does not re-arm')
  ctl.observe(session, { type: 'turn/start', data: { turn: 3 } })
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 3 } })
  assert.equal(clock.timers.length, 2, 'a later real turn arms a fresh idle period')
})

test('a reload re-arms from the log remaining time and lets an already-overdue period go', () => {
  const clock = fakeClock(10_000_000)
  const session = fakeSession([{ type: 'turn/end', time: clock.now() - 4 * 60_000 }])
  const agent = { ...fakeAgent(session), status: 'idle' }
  const ctl = controller(warmCfg(), clock)
  ctl.reconcile([agent])
  assert.equal(clock.timers.length, 1)
  assert.equal(clock.timers[0].ms, 6 * 60_000)
  const old = fakeSession([{ type: 'turn/end', time: clock.now() - 12 * 60_000 }])
  ctl.reconcile([{ ...fakeAgent(old), status: 'idle' }])
  assert.equal(clock.timers.length, 1, 'overdue periods are not caught up')
})

test('an idle time past the platform timer limit waits in chunks and is not fired in 1 ms', async () => {
  const clock = fakeClock(1_000_000)
  const session = fakeSession()
  const agent = fakeAgent(session)
  const ctl = controller(warmCfg({ idleFoldAfterMinutes: 40_000 }), clock)
  ctl.learnAgent(agent)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 1 } })
  assert.equal(clock.timers.length, 1)
  assert.equal(clock.timers[0].ms, MAX_TIMER_MS)
  clock.advance(MAX_TIMER_MS)
  await clock.timers[0].fn()
  assert.equal(clock.timers.length, 2, 'the rest is scheduled once the first chunk has run')
  clock.advance(clock.timers[1].ms)
  await clock.timers[1].fn(); await flush()
  assert.equal(agent.sent.length, 1)
})

test('a warm preheat fold reports a cache drop once, against the last five prior shares', async () => {
  const clock = fakeClock(1_000_000)
  const events = [
    { type: 'assistant/message', data: { usage: usage(100, 900) } },
    { type: 'assistant/message', data: { usage: usage(100, 900) } },
  ]
  const session = fakeSession(events)
  const agent = fakeAgent(session)
  const warnings = []
  const ctl = controller(warmCfg(), clock, { onWarning: async (_s, v) => warnings.push(v) })
  ctl.learnAgent(agent)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 1 } })
  clock.advance(10 * 60_000); await clock.timers[0].fn(); await flush()
  ctl.observe(session, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(ctl.confirmPreheat(session, 2, [agent.sent[0]]), true)
  const current = usage(800, 200) // 20%, expected = 88%, mean5 = 90%
  await ctl.afterFold(session, { status: 'folded', warm: true, usage: current, summarySeq: 2, promptTokens: 120 })
  assert.equal(warnings.length, 1)
  assert.ok(warnings[0].actual <= 20.01 && warnings[0].actual >= 19.99)
  assert.ok(warnings[0].expected > 80)
  assert.equal(warnings[0].mean5, 90)
  await ctl.afterFold(session, { status: 'folded', warm: true, usage: current, summarySeq: 2, promptTokens: 120 })
  assert.equal(warnings.length, 1, 'the attempt is spent after one report')
})

test('the expected share uses the fold own trailing-ask estimate, not the preheat message size', async () => {
  const clock = fakeClock(1_000_000)
  const session = fakeSession([{ type: 'assistant/message', data: { usage: usage(50, 950) } }])
  const agent = fakeAgent(session)
  const warnings = []
  const ctl = controller(warmCfg(), clock, { onWarning: async (_s, v) => warnings.push(v) })
  ctl.learnAgent(agent)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 1 } })
  clock.advance(10 * 60_000); await clock.timers[0].fn(); await flush()
  ctl.observe(session, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(ctl.confirmPreheat(session, 2, [agent.sent[0]]), true)
  // actual 75%, mean5 95%: the fold's own ask (500 tokens) makes expected 50%, so
  // the expectation vetoes a warning; a 40-token preheat-message estimate would
  // have made expected 96% and wrongly alerted.
  await ctl.afterFold(session, { status: 'folded', warm: true, usage: usage(250, 750), summarySeq: 2, promptTokens: 500 })
  assert.equal(warnings.length, 0, 'a 500-token ask makes the expected share 50%, so actual 75% is fine')
})

test('a failed or non-warm preheat fold never reports a cache warning', async () => {
  const clock = fakeClock(1_000_000)
  const session = fakeSession([{ type: 'assistant/message', data: { usage: usage(100, 900) } }])
  const agent = fakeAgent(session)
  const warnings = []
  const ctl = controller(warmCfg(), clock, { onWarning: async (_s, v) => warnings.push(v) })
  ctl.learnAgent(agent)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 1 } })
  clock.advance(10 * 60_000); await clock.timers[0].fn(); await flush()
  ctl.observe(session, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(ctl.confirmPreheat(session, 2, [agent.sent[0]]), true)
  await ctl.afterFold(session, { status: 'deferred', reason: 'nothing_foldable' })
  assert.equal(warnings.length, 0)
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 2 } })
  // A new period, a new attempt, but a cold fallback is not judged as a warm hit.
  ctl.observe(session, { type: 'turn/start', data: { turn: 3 } }); ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 3 } })
  clock.advance(10 * 60_000); await clock.timers[clock.timers.length - 1].fn(); await flush()
  ctl.observe(session, { type: 'turn/start', data: { turn: 4 } })
  assert.equal(ctl.confirmPreheat(session, 4, [agent.sent[agent.sent.length - 1]]), true)
  await ctl.afterFold(session, { status: 'folded', warm: false, usage: usage(800, 200), summarySeq: 1 })
  assert.equal(warnings.length, 0)
})

test('the preheat prompt is one English line, with no idle-time preface', () => {
  assert.equal(renderIdlePreheat(), 'You may first save important work by calling the stash tool (its content is carried back after the fold), then call the fold tool once with a focus you choose, and do nothing else.')
  assert.match(renderIdlePreheat(), /^[A-Z]/, 'the first letter is capitalised')
  assert.doesNotMatch(renderIdlePreheat(), /idle|expired|[\u4e00-\u9fff]/i)
})

// ------------------------------------------------- the direct (background) launcher
//
// `idleFoldWarmTrigger: 'direct'` runs the same fold `/hotfold` runs, from the timer,
// instead of spending a foreground turn on a synthetic user message. Everything the
// idle period promises - once per period, no retry, the cache judgement - is unchanged.

const directCfg = (over = {}) => warmCfg({ idleFoldWarmTrigger: 'direct', ...over })

function armed(ctl, session, clock) {
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 1 } })
  assert.equal(clock.timers.length, 1, 'the idle period is armed')
}

test('a direct warm preheat runs the fold itself and writes no synthetic user message', async () => {
  const clock = fakeClock(1_000_000)
  const session = fakeSession()
  const agent = fakeAgent(session)
  const folded = []
  const ctl = controller(directCfg(), clock, { foldNow: async (target) => { folded.push(target); return { status: 'folded' } } })
  ctl.learnAgent(agent)
  armed(ctl, session, clock)
  clock.advance(10 * 60_000)
  await clock.timers[0].fn(); await flush()
  assert.deepEqual(folded, [session], 'the plugin folds the session in the background')
  assert.equal(agent.sent.length, 0, 'no foreground turn is spent on a synthetic message')
  assert.equal(clock.timers.length, 1, 'the period is spent: nothing re-arms until the next turn/end')
  ctl.observe(session, { type: 'turn/start', data: { turn: 2 } })
  ctl.observe(session, { type: 'turn/end', time: clock.now(), data: { turn: 2 } })
  assert.equal(clock.timers.length, 2, 'a later real turn opens a fresh idle period')
})

test('a direct preheat that throws, defers or finds a fold in flight is logged and never retried', async () => {
  const cases = [
    { folder: async () => { throw new Error('summary failed') }, want: /idle preheat \(direct\) fold failed: summary failed/ },
    { folder: async () => ({ status: 'deferred', reason: 'nothing_foldable' }), want: /idle preheat \(direct\) deferred/ },
    { folder: async () => ({ busy: true }), want: /idle preheat \(direct\) skipped: a fold is already running in this session/ },
  ]
  for (const { folder, want } of cases) {
    const clock = fakeClock(1_000_000)
    const session = fakeSession()
    const lines = []
    const ctl = controller(directCfg(), clock, { log: (line) => lines.push(line), foldNow: folder })
    const agent = fakeAgent(session)
    ctl.learnAgent(agent)
    armed(ctl, session, clock)
    clock.advance(10 * 60_000)
    await clock.timers[0].fn(); await flush()
    assert.match(lines.join('\n'), want)
    assert.equal(clock.timers.length, 1, 'no retry, no re-arm')
    assert.equal(agent.sent.length, 0, 'the foreground turn is never spent')
  }
})

test('a direct preheat fold is still judged for a cache drop, against the last five prior shares', async () => {
  const clock = fakeClock(1_000_000)
  const session = fakeSession([
    { type: 'turn/end', time: 1_000_000, data: { turn: 1 } },
    { type: 'assistant/message', data: { usage: usage(100, 900) } },
  ])
  const warnings = []
  const result = { status: 'folded', warm: true, usage: usage(800, 200), summarySeq: 2, promptTokens: 120 }
  const ctl = controller(directCfg(), clock, { foldNow: async () => result, onWarning: async (_s, v) => warnings.push(v) })
  ctl.learnAgent(fakeAgent(session))
  armed(ctl, session, clock)
  clock.advance(10 * 60_000)
  await clock.timers[0].fn(); await flush()
  // The fold door reports the result back to the idle module; a direct fold is the same fold.
  await ctl.afterFold(session, result, true)
  assert.equal(warnings.length, 1, 'the direct launcher is judged like the session launcher')
  assert.ok(warnings[0].actual <= 20.01 && warnings[0].actual >= 19.99)
  assert.equal(warnings[0].mean5, 90)
  await ctl.afterFold(session, result, true)
  assert.equal(warnings.length, 1, 'one attempt, one verdict')
})

test('a foreign fold report cannot consume the direct attempt, and a turn does not clear it', async () => {
  const clock = fakeClock(1_000_000)
  const session = fakeSession([
    { type: 'turn/end', time: 1_000_000, data: { turn: 1 } },
    { type: 'assistant/message', data: { usage: usage(100, 900) } },
  ])
  const warnings = []
  const result = { status: 'folded', warm: true, usage: usage(800, 200), summarySeq: 2, promptTokens: 120 }
  const ctl = controller(directCfg(), clock, { foldNow: async () => result, onWarning: async (_s, v) => warnings.push(v) })
  ctl.learnAgent(fakeAgent(session))
  armed(ctl, session, clock)
  clock.advance(10 * 60_000)
  await clock.timers[0].fn(); await flush()
  // A fold that is not the direct launcher's own report must not consume the attempt.
  await ctl.afterFold(session, { ...result, usage: usage(50, 950) }, false)
  assert.equal(warnings.length, 0, 'a foreign fold report is ignored')
  // The user comes back while the direct request is in flight: the attempt survives.
  ctl.observe(session, { type: 'turn/start', data: { turn: 2 } })
  await ctl.afterFold(session, result, true)
  assert.equal(warnings.length, 1, 'the attempt outlived the turn opening and judged its own fold')
})

test('the session launcher wakes the model and never folds in the background', async () => {
  const clock = fakeClock(1_000_000)
  const session = fakeSession()
  const agent = fakeAgent(session)
  let folded = 0
  const ctl = controller(warmCfg({ idleFoldWarmTrigger: 'session' }), clock, { foldNow: async () => { folded += 1; return { status: 'folded' } } })
  ctl.learnAgent(agent)
  armed(ctl, session, clock)
  clock.advance(10 * 60_000)
  await clock.timers[0].fn(); await flush()
  assert.equal(agent.sent.length, 1, 'the model is woken with the synthetic message')
  assert.equal(folded, 0, 'the plugin does not fold behind the model')
})
