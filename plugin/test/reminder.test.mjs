import test from 'node:test'
import assert from 'node:assert/strict'
import { createReminder } from '../lib/reminder.mjs'

const baseCfg = {
  enabled: true, noticeStep: 0,
  softGrowthRatio: 0.1, softGrowthCeiling: 100000,
  forceFoldAt: 0.8, minFoldTokens: 8000,
  halfForcedRatio: 0, halfForcedCeiling: 0,
}

// The reminder module is a deep module: tests drive its three-intent interface
// (advance / delay / reset) with a fake measure and an in-memory store, the same
// way the host drives it with a real token meter and the kernel's state table.

function mount(overrides = {}) {
  const cfg = { ...baseCfg, ...overrides }
  // tokens is the total request pressure; surfaceTokens is the part the bare surface
  // accounts for. The gap (tokens - surfaceTokens) is the priced envelope - the system
  // prompt and tool schemas every request carries. Defaults to 0, so a tokens>0
  // reading already counts as "enveloped" and the older tests seed exactly as before.
  const metrics = { tokens: 0, surfaceTokens: 0, window: 300000, kind: 'estimated' }
  const rows = new Map()
  const store = {
    load: async (id) => (rows.has(id) ? rows.get(id) : null),
    save: async (id, text) => { rows.set(id, text); return true },
  }
  const reminder = createReminder({
    cfg,
    measure: () => ({ tokens: metrics.tokens, surfaceTokens: metrics.surfaceTokens, window: metrics.window, kind: metrics.kind }),
    store,
    log: () => {},
  })
  const session = { id: 's1' }
  return { cfg, metrics, rows, reminder, session, set: (t, s) => { metrics.tokens = t; metrics.surfaceTokens = s === undefined ? 0 : s } }
}

test('the ladder escalates soft, then half-forced, then forced on continued growth', async () => {
  // window 300k -> T1 = 10% = 30,000; step = round(T1) = 30,000.
  const m = mount()
  m.set(10000)
  assert.equal(await m.reminder.advance(m.session), undefined, 'first sight seeds the baseline, silent')
  m.set(10000 + 29999)
  assert.equal(await m.reminder.advance(m.session), undefined, 'under T1 stays silent')
  m.set(10000 + 30000)
  const soft = await m.reminder.advance(m.session)
  assert.equal(soft && soft.form, 'soft-notice', 'the soft rung fires at T1')
  assert.match(soft.text, /Soft reminder 1:/)
  m.set(10000 + 59999)
  assert.equal(await m.reminder.advance(m.session), undefined, 'one step short of the second rung')
  m.set(10000 + 60000)
  const half = await m.reminder.advance(m.session)
  assert.equal(half && half.form, 'notice', 'the half-forced rung fires at T1 + step')
  assert.match(half.text, /Reminder 2 \(half-forced\):/)
  m.set(10000 + 89999)
  assert.equal(await m.reminder.advance(m.session), undefined)
  m.set(10000 + 90000)
  const forced = await m.reminder.advance(m.session)
  assert.equal(forced && forced.form, 'notice', 'the forced rung fires one more step on')
  assert.match(forced.text, /Reminder 3 \(forced\):/)
})

test('advance hands the names in effect to the notice it renders', async () => {
  const m = mount()
  m.set(10000); await m.reminder.advance(m.session)
  m.set(10000 + 30000)
  const soft = await m.reminder.advance(m.session, { skills: ['grill-me', 'unslop'] })
  assert.match(soft.text, /Skills re-injected after a fold: grill-me, unslop\. Name any you do not need right now in fold's release\. A released skill comes back if it is loaded again\./)
  m.set(10000 + 60000)
  const half = await m.reminder.advance(m.session, { skills: ['grill-me'] })
  assert.match(half.text, /Skills re-injected after a fold: grill-me\. Name any you do not need right now in fold's release\. A released skill comes back if it is loaded again\./)
  m.set(10000 + 90000)
  const forced = await m.reminder.advance(m.session, { skills: [] })
  assert.match(forced.text, /Reminder 3 \(forced\):/)
  assert.doesNotMatch(forced.text, /Skills re-injected after a fold/, 'no names in effect, no sentence')
})

test('a delay re-times the second rung, and can only be used once per cycle', async () => {
  const m = mount()
  m.set(10000); await m.reminder.advance(m.session) // seed
  m.set(10000 + 30000) // soft at T1
  assert.equal((await m.reminder.advance(m.session)).form, 'soft-notice')
  m.set(10000 + 35000) // grown 35,000; 50% -> next at 70,000
  const delayed = await m.reminder.delay(m.session, 50)
  assert.equal(delayed.recorded, true)
  assert.equal(delayed.next_threshold, 70000)
  const again = await m.reminder.delay(m.session, 40)
  assert.equal(again.recorded, false)
  assert.match(again.detail, /already scheduled/)
  m.set(10000 + 69999)
  assert.equal(await m.reminder.advance(m.session), undefined)
  m.set(10000 + 70000)
  const half = await m.reminder.advance(m.session)
  assert.equal(half && half.form, 'notice')
  assert.match(half.text, /Reminder 2 \(half-forced\):/)
  const after = await m.reminder.delay(m.session, 30)
  assert.equal(after.recorded, false)
  assert.match(after.detail, /half-forced reminder has already fired/)
})

test('delay refuses the two ends and reports why, without scheduling', async () => {
  const m = mount()
  m.set(10000); await m.reminder.advance(m.session)
  m.set(20000)
  assert.equal((await m.reminder.delay(m.session, 100)).recorded, false)
  assert.match((await m.reminder.delay(m.session, 100)).detail, /100% means the stage is done/)
  assert.equal((await m.reminder.delay(m.session, 0)).recorded, false)
  assert.match((await m.reminder.delay(m.session, 0)).detail, /0% cannot project/)
})

test('a delay projection past the reminder ceiling is refused with the share that fits', async () => {
  // window 300k, forceFoldAt 0.8 -> ceiling 240,000 tokens of growth.
  const m = mount()
  m.set(10000); await m.reminder.advance(m.session)          // seed
  m.set(10000 + 30000); await m.reminder.advance(m.session)  // soft fires (grown 30k)
  m.set(10000 + 39000)                                        // grown 39,000
  const over = await m.reminder.delay(m.session, 10)          // 39,000*100/10 = 390,000 > 240,000
  assert.equal(over.recorded, false)
  assert.match(over.detail, /^Delay not recorded:/)
  assert.match(over.detail, /past the/)
  assert.match(over.detail, /17%-99%/)                        // smallest fitting share = 17%
  assert.match(over.detail, /instead come at ~70,000 tokens in context, ~330,000 tokens earlier/)
  assert.match(over.detail, /You may split the work into a smaller stage and call delay again\./)
  assert.doesNotMatch(over.detail, /grown on a .* baseline/)
  assert.doesNotMatch(over.detail, /; anything lower/)
  const ok = await m.reminder.delay(m.session, 20)            // 39,000*100/20 = 195,000 <= 240,000
  assert.equal(ok.recorded, true)
  assert.equal(ok.next_threshold, 195000)
})

test('the reminder ceiling subtracts the baseline: a projection that would land past the forced fold is refused', async () => {
  // window 300k -> absolute ceiling 240,000; baseline 120,000 -> only 120,000 growth fits.
  const m = mount()
  m.set(120000); await m.reminder.advance(m.session)          // seed baseline 120,000
  m.set(120000 + 30000); await m.reminder.advance(m.session)  // soft fires (grown 30k)
  m.set(120000 + 40000)                                        // grown 40,000
  const over = await m.reminder.delay(m.session, 30)           // next 133,333 -> lands 253,333 >= 240,000
  assert.equal(over.recorded, false)
  assert.match(over.detail, /past the/)
  const ok = await m.reminder.delay(m.session, 34)             // next 117,647 -> lands 237,647 < 240,000
  assert.equal(ok.recorded, true)
  assert.equal(ok.next_threshold, 117647)
})

test('a delay on a stage already past the ceiling can only fold', async () => {
  const m = mount({})
  m.metrics.window = 100000                                   // ceiling = 80% = 80,000
  m.set(10000); await m.reminder.advance(m.session)           // seed; T1 = 10,000
  m.set(10000 + 10000); await m.reminder.advance(m.session)   // soft at T1
  m.set(10000 + 90000)                                        // grown 90,000 > 80,000
  const d = await m.reminder.delay(m.session, 50)
  assert.equal(d.recorded, false)
  assert.match(d.detail, /already grown/)
  assert.match(d.detail, /Fold now/)
})

test('at forceFoldAt the ladder stays silent even past its threshold', async () => {
  const m = mount({})
  m.metrics.window = 100000
  m.set(70000); await m.reminder.advance(m.session) // seed; T1 = 10,000 for this window
  m.set(85000) // grown 15,000 >= T1, but 85% of the window >= forceFoldAt
  assert.equal(await m.reminder.advance(m.session), undefined, 'the forced-fold ceiling silences the ladder')
})

test('reset re-anchors the baseline and clears the ladder', async () => {
  const m = mount()
  m.set(10000); await m.reminder.advance(m.session)
  m.set(40000)
  assert.equal((await m.reminder.advance(m.session)).form, 'soft-notice')
  m.set(12000) // a fold settles at 12,000
  await m.reminder.reset(m.session)
  const saved = JSON.parse(m.rows.get('s1'))
  assert.equal(saved.tokens, 12000)
  assert.equal(saved.notices, 0, 'the ladder resets with the baseline')
  assert.equal(saved.next, null)
  m.set(12000 + 29999)
  assert.equal(await m.reminder.advance(m.session), undefined)
  m.set(12000 + 30000)
  assert.match((await m.reminder.advance(m.session)).text, /Soft reminder 1:/, 'the count restarts after a fold')
})

test('an unknown window falls back to the soft ceiling as the absolute anchor', async () => {
  const m = mount({ softGrowthCeiling: 100000 })
  m.metrics.window = 0 // the route does not publish a context window
  m.set(1000); await m.reminder.advance(m.session)
  m.set(1000 + 99999)
  assert.equal(await m.reminder.advance(m.session), undefined, 'under the ceiling stays silent')
  m.set(1000 + 100000)
  const soft = await m.reminder.advance(m.session)
  assert.equal(soft.form, 'soft-notice', 'T1 = softGrowthCeiling when the window is unknown')
  assert.doesNotMatch(soft.text, /% of/, 'no percentage clause without a window')
  m.set(1000 + 200000)
  const half = await m.reminder.advance(m.session)
  assert.equal(half.form, 'notice', 'step = T1, so the second rung is one ceiling later')
  assert.match(half.text, /Reminder 2 \(half-forced\):/)
})

test('the soft reminder names the share range the ceiling leaves', async () => {
  // window 300k, forceFoldAt 0.8 -> ceiling 240,000; baseline 10,000 leaves 230,000
  // of growth; the soft rung fires at grown 30,000, where the smallest share that
  // fits is 14% (30,000*100/14 = 214,286 < 230,000; 13% would be 230,769).
  const m = mount()
  m.set(10000); await m.reminder.advance(m.session)
  m.set(10000 + 30000)
  const soft = await m.reminder.advance(m.session)
  assert.equal(soft.form, 'soft-notice')
  assert.match(soft.text, /This cycle accepts 14%-99%\./)
  assert.match(soft.text, /100% means the stage is finished - call fold instead/)
  assert.match(soft.text, /split the task into a smaller stage and call delay\./)
  assert.doesNotMatch(soft.text, /delay again/)
  // A configured half-forced rung (T2 = 50% of 300k = 150,000) is the ceiling
  // when it binds: 30,000*100/20 = 150,000 is not strictly below it, so 21%.
  const t2 = mount({ halfForcedRatio: 0.5 })
  t2.set(10000); await t2.reminder.advance(t2.session)
  t2.set(10000 + 30000)
  const softT2 = await t2.reminder.advance(t2.session)
  assert.match(softT2.text, /This cycle accepts 21%-99%\./)
})

test('the soft reminder names the share range delay accepts', async () => {
  const m = mount()
  m.set(10000); await m.reminder.advance(m.session)
  m.set(10000 + 30000)
  const soft = await m.reminder.advance(m.session)
  assert.match(soft.text, /14%-99%/)
  // 13% is the share delay refuses, and its refusal quotes the same range.
  const below = await m.reminder.delay(m.session, 13)
  assert.equal(below.recorded, false)
  assert.match(below.detail, /A share of 14%-99% would still fit/)
  // 14% is the smallest share that is actually accepted.
  const fits = await m.reminder.delay(m.session, 14)
  assert.equal(fits.recorded, true)
  assert.equal(fits.next_threshold, 214286)
})

test('with no ceiling the soft reminder names the whole 1-99 range', async () => {
  // An unknown window leaves delayCeiling at 0, and no half-forced threshold is
  // set: there is no ceiling, so every share 1-99 fits and the reminder says 1%-99%.
  const m = mount({ softGrowthCeiling: 100000 })
  m.metrics.window = 0
  m.set(1000); await m.reminder.advance(m.session)
  m.set(1000 + 100000)
  const soft = await m.reminder.advance(m.session)
  assert.equal(soft.form, 'soft-notice')
  assert.match(soft.text, /This cycle accepts 1%-99%\./)
})

test('the soft reminder says no completion share fits this cycle', async () => {
  // window 100k: T1 = 29,990 and T2 = 30,000. At the soft rung grown 29,990 leaves
  // only a 100% share below the 30,000 ceiling - no 1-99 share fits.
  const m = mount({ softGrowthRatio: 0.2999, halfForcedRatio: 0.3 })
  m.metrics.window = 100000
  m.set(10000); await m.reminder.advance(m.session)
  m.set(10000 + 29990)
  const soft = await m.reminder.advance(m.session)
  assert.equal(soft.form, 'soft-notice')
  assert.match(soft.text, /No completion share fits this cycle/)
  assert.match(soft.text, /fold now, or split the task into a smaller stage and call delay\./)
  assert.doesNotMatch(soft.text, /delay again/)
  assert.doesNotMatch(soft.text, /%-99%/)
})

test('a missing measurement never wipes the stored baseline (I29)', async () => {
  const rows = new Map([['s1', JSON.stringify({ tokens: 100000, window: 300000, notices: 0, threshold: 0, next: null, delayed: false })]])
  let saves = 0
  const reminder = createReminder({
    cfg: { ...baseCfg },
    measure: () => null,
    store: { load: async (id) => rows.get(id), save: async (id, text) => { saves += 1; rows.set(id, text); return true } },
    log: () => {},
  })
  assert.equal(await reminder.advance({ id: 's1' }), undefined)
  assert.equal(saves, 0, 'no measurement -> no write at all')
  assert.equal(JSON.parse(rows.get('s1')).tokens, 100000)
})

test('a read failure keeps the in-memory baseline and never overwrites the archive (I29)', async () => {
  let saves = 0
  const reminder = createReminder({
    cfg: { ...baseCfg },
    measure: () => ({ tokens: 50000, window: 300000 }),
    store: { load: async () => { throw new Error('transient') }, save: async () => { saves += 1; return true } },
    log: () => {},
  })
  assert.equal(await reminder.advance({ id: 's1' }), undefined)
  assert.equal(saves, 0, 'a pending (unconfirmed) baseline is never persisted')
})

test('a count below the baseline re-anchors down instead of reporting negative growth (I30)', async () => {
  const rows = new Map([['s1', JSON.stringify({ tokens: 100000, window: 300000, notices: 0, threshold: 0, next: null, delayed: false })]])
  const reminder = createReminder({
    cfg: { ...baseCfg },
    measure: () => ({ tokens: 40000, window: 300000 }),
    store: { load: async (id) => rows.get(id), save: async (id, t) => { rows.set(id, t); return true } },
    log: () => {},
  })
  assert.equal(await reminder.advance({ id: 's1' }), undefined, 'silent: the baseline moved down to the truth')
  assert.equal(JSON.parse(rows.get('s1')).tokens, 40000, 're-anchored to the lower measurement')
})

test('a swapped window re-anchors the baseline to the current count (I30)', async () => {
  const rows = new Map([['s1', JSON.stringify({ tokens: 100000, window: 300000, notices: 0, threshold: 0, next: null, delayed: false })]])
  const reminder = createReminder({
    cfg: { ...baseCfg },
    measure: () => ({ tokens: 120000, window: 200000 }),
    store: { load: async (id) => rows.get(id), save: async (id, t) => { rows.set(id, t); return true } },
    log: () => {},
  })
  assert.equal(await reminder.advance({ id: 's1' }), undefined)
  const saved = JSON.parse(rows.get('s1'))
  assert.equal(saved.tokens, 120000)
  assert.equal(saved.window, 200000)
})

test('delay with nothing accumulated refuses and says so', async () => {
  const m = mount()
  m.set(10000); await m.reminder.advance(m.session) // seed
  m.set(10000 + 30000); await m.reminder.advance(m.session) // soft fires (notices = 1)
  m.set(10000) // back to the anchor (grown 0, no re-anchor)
  const d = await m.reminder.delay(m.session, 50)
  assert.equal(d.recorded, false)
  assert.match(d.detail, /Nothing has accumulated/)
})

test('delay before the soft reminder has fired is refused', async () => {
  const m = mount()
  m.set(5000); await m.reminder.advance(m.session) // seed only, notices = 0
  const d = await m.reminder.delay(m.session, 10)
  assert.equal(d.recorded, false)
  assert.match(d.detail, /No reminder has fired yet/)
})

test('a configured half-forced threshold is the second rung, and the step carries on from it', async () => {
  // window 300k, ratio 50% -> T2 = 150,000; T1 = 30,000, step = 30,000.
  const m = mount({ halfForcedRatio: 0.5 })
  m.set(10000); await m.reminder.advance(m.session) // seed
  m.set(10000 + 30000)
  assert.equal((await m.reminder.advance(m.session)).form, 'soft-notice', 'the soft rung still comes first')
  m.set(10000 + 149999)
  assert.equal(await m.reminder.advance(m.session), undefined, 'under the rung stays silent, never at T1 + step')
  m.set(10000 + 150000)
  const half = await m.reminder.advance(m.session)
  assert.equal(half.form, 'notice', 'the second reminder is the configured half-forced rung')
  assert.match(half.text, /Reminder 2 \(half-forced\):/)
  m.set(10000 + 179999)
  assert.equal(await m.reminder.advance(m.session), undefined)
  m.set(10000 + 180000)
  const forced = await m.reminder.advance(m.session)
  assert.match(forced.text, /Reminder 3 \(forced\):/, 'one step past the rung is forced')
})

test('a delay landing below the half-forced threshold replaces it for the cycle', async () => {
  // T2 = 50% of 300k = 150,000; the occupancy ceiling is 80% = 240,000 and does not bind.
  const m = mount({ halfForcedRatio: 0.5 })
  m.set(10000); await m.reminder.advance(m.session)          // seed, baseline 10,000
  m.set(10000 + 30000); await m.reminder.advance(m.session)  // soft (grown 30,000)
  m.set(10000 + 60000)                                        // grown 60,000
  const over = await m.reminder.delay(m.session, 30)          // 60,000*100/30 = 200,000 > 150,000
  assert.equal(over.recorded, false)
  assert.match(over.detail, /41%-99%/)
  assert.match(over.detail, /half-forced reminder threshold/)
  const ok = await m.reminder.delay(m.session, 50)            // next 120,000: earlier than the rung
  assert.equal(ok.recorded, true)
  assert.equal(ok.next_threshold, 120000)
  m.set(10000 + 119999)
  assert.equal(await m.reminder.advance(m.session), undefined)
  m.set(10000 + 120000)
  assert.match((await m.reminder.advance(m.session)).text, /Reminder 2 \(half-forced\):/, 'the delay replaces the rung')
  m.set(10000 + 149999)
  assert.equal(await m.reminder.advance(m.session), undefined, 'the configured rung itself no longer fires')
  m.set(10000 + 150000)
  assert.match((await m.reminder.advance(m.session)).text, /Reminder 3 \(forced\):/, 'one step past the landing')
  const after = await m.reminder.delay(m.session, 50)
  assert.equal(after.recorded, false)
  assert.match(after.detail, /half-forced reminder has already fired/)
})

test('a half-forced threshold at or below the soft one fires first, as half-forced', async () => {
  // ratio 5% = 15,000, at or below T1 = 30,000: T2 is still a rung and comes first.
  const a = mount({ halfForcedRatio: 0.05 })
  a.set(10000); await a.reminder.advance(a.session) // seed
  a.set(10000 + 14999)
  assert.equal(await a.reminder.advance(a.session), undefined, 'under T2 stays silent')
  a.set(10000 + 15000)
  const first = await a.reminder.advance(a.session)
  assert.equal(first.form, 'notice', 'the first reminder is the half-forced rung')
  assert.match(first.text, /Reminder 1 \(half-forced\):/)
  assert.doesNotMatch(first.text, /second reminder/i)
  assert.doesNotMatch(first.text, /Soft reminder/)
  // After the skipped soft, the step is anchored at T2 (15,000), not at a zero T1.
  a.set(10000 + 29999)
  assert.equal(await a.reminder.advance(a.session), undefined)
  a.set(10000 + 30000)
  assert.match((await a.reminder.advance(a.session)).text, /Reminder 2 \(forced\):/)
  const d = await a.reminder.delay(a.session, 50)
  assert.equal(d.recorded, false)
  assert.match(d.detail, /no soft reminder/i)

  const b = mount({ halfForcedRatio: 0.05 })
  b.set(10000); await b.reminder.advance(b.session)
  b.set(10000 + 15000); await b.reminder.advance(b.session) // half-forced first
  const after = await b.reminder.delay(b.session, 50)
  assert.equal(after.recorded, false, 'no soft reminder means no delay lever')

  const eq = mount({ halfForcedRatio: 0.1 }) // T2 = 30,000 = T1
  eq.set(10000); await eq.reminder.advance(eq.session)
  eq.set(10000 + 30000)
  assert.match((await eq.reminder.advance(eq.session)).text, /Reminder 1 \(half-forced\):/, 'equality also skips the soft reminder')
})

test('softGrowthRatio 0 turns the soft reminder off and starts at the half-forced rung', async () => {
  const m = mount({ softGrowthRatio: 0, halfForcedRatio: 0.1 }) // T2 = 30,000, T1 = 0
  m.set(10000); await m.reminder.advance(m.session)
  m.set(10000 + 29999)
  assert.equal(await m.reminder.advance(m.session), undefined, 'T1 = 0 is off, not an 8,000 floor')
  m.set(10000 + 30000)
  const first = await m.reminder.advance(m.session)
  assert.equal(first.form, 'notice')
  assert.match(first.text, /Reminder 1 \(half-forced\):/)
  assert.doesNotMatch(first.text, /Soft reminder/)
  m.set(10000 + 59999)
  assert.equal(await m.reminder.advance(m.session), undefined)
  m.set(10000 + 60000)
  assert.match((await m.reminder.advance(m.session)).text, /Reminder 2 \(forced\):/)
  const d = await m.reminder.delay(m.session, 50)
  assert.equal(d.recorded, false, 'no soft reminder means no delay lever')
  assert.match(d.detail, /no soft reminder/i)

  const off = mount({ softGrowthRatio: 0, halfForcedRatio: 0 }) // both thresholds off
  off.set(10000); await off.reminder.advance(off.session)
  off.set(10000 + 999999)
  assert.equal(await off.reminder.advance(off.session), undefined, 'no threshold, no reminder')
})

test('a half-forced ceiling alone is the rung when the window is unknown', async () => {
  // window 0 -> T1 = softGrowthCeiling = 20,000; the rung is the absolute 50,000.
  const m = mount({ softGrowthCeiling: 20000, halfForcedCeiling: 50000 })
  m.metrics.window = 0
  m.set(5000); await m.reminder.advance(m.session) // seed
  m.set(5000 + 20000)
  assert.equal((await m.reminder.advance(m.session)).form, 'soft-notice', 'T1 is the soft ceiling')
  m.set(5000 + 30000)                                        // grown 30,000
  const over = await m.reminder.delay(m.session, 50)          // next 60,000 >= 50,000 of growth
  assert.equal(over.recorded, false)
  assert.match(over.detail, /61%-99%/)
  m.set(5000 + 50000)
  assert.match((await m.reminder.advance(m.session)).text, /Reminder 2 \(half-forced\):/, 'the ceiling alone is the rung')
})

test('a fresh session does not seed a zero baseline before the request envelope is priced', async () => {
  const m = mount()
  // First pre-step of a brand-new session: the system prompt and tool schemas are not
  // logged yet, so measure() reports an empty surface -> total 0.
  m.set(0) // tokens 0, surface 0
  assert.equal(await m.reminder.advance(m.session), undefined, 'an empty measurement never speaks')
  assert.equal(m.rows.size, 0, 'and never persists a zero baseline')
  // Next step: the envelope is priced; total 40,000 of which 4,000 is the surface, so
  // 36,000 is the floor (system + tools). That total becomes the baseline, not growth.
  m.set(40000, 4000)
  assert.equal(await m.reminder.advance(m.session), undefined, 'the floor becomes the baseline, silent')
  assert.equal(JSON.parse(m.rows.get('s1')).tokens, 40000, 'baseline is the first enveloped total')
  // Growth is measured from 40,000: 29,999 stays under T1 (30,000) - the 40k envelope
  // jump is not mistaken for growth.
  m.set(40000 + 29999, 4000)
  assert.equal(await m.reminder.advance(m.session), undefined, 'the envelope jump was not counted as growth')
  m.set(40000 + 30000, 4000)
  const soft = await m.reminder.advance(m.session)
  assert.equal(soft && soft.form, 'soft-notice', 'the soft rung fires one real T1 after the envelope, not 40k early')
})

test('delay projects from the enveloped baseline, not from zero', async () => {
  const m = mount()
  m.set(0)
  await m.reminder.advance(m.session) // deferred, no seed
  m.set(40000, 4000) // enveloped -> baseline 40,000
  await m.reminder.advance(m.session)
  m.set(70000, 4000) // grown 30,000 = T1 -> soft
  assert.equal((await m.reminder.advance(m.session)).form, 'soft-notice')
  m.set(76000, 4000) // grown 36,000
  const d = await m.reminder.delay(m.session, 50)
  assert.equal(d.recorded, true)
  // 36,000 * 100 / 50 = 72,000. From a zero baseline it would have been 152,000.
  assert.equal(d.next_threshold, 72000, 'the projection counts growth above the floor')
})

test('a stored zero baseline self-heals to the first enveloped measurement', async () => {
  const rows = new Map([['s1', JSON.stringify({ tokens: 0, window: 300000, notices: 0, threshold: 0, next: null, delayed: false })]])
  const reminder = createReminder({
    cfg: { ...baseCfg },
    measure: () => ({ tokens: 40000, surfaceTokens: 4000, window: 300000, kind: 'estimated' }),
    store: { load: async (id) => rows.get(id), save: async (id, t) => { rows.set(id, t); return true } },
    log: () => {},
  })
  assert.equal(await reminder.advance({ id: 's1' }), undefined, 'silent: re-anchored up to the floor, grown 0')
  assert.equal(JSON.parse(rows.get('s1')).tokens, 40000, 'the legacy 0 baseline was lifted to the enveloped total')
})

test('an unenveloped (partial) reading never re-anchors a valid baseline down', async () => {
  const rows = new Map([['s1', JSON.stringify({ tokens: 40000, window: 300000, notices: 0, threshold: 0, next: null, delayed: false })]])
  const reminder = createReminder({
    cfg: { ...baseCfg },
    // total == surface: the tool schemas are not priced yet, so this reading is partial.
    measure: () => ({ tokens: 5000, surfaceTokens: 5000, window: 300000, kind: 'estimated' }),
    store: { load: async (id) => rows.get(id), save: async (id, t) => { rows.set(id, t); return true } },
    log: () => {},
  })
  assert.equal(await reminder.advance({ id: 's1' }), undefined)
  assert.equal(JSON.parse(rows.get('s1')).tokens, 40000, 'a degenerate low reading did not clobber the real baseline')
})
