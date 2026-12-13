import test from 'node:test'
import assert from 'node:assert/strict'
import { createReminder } from '../lib/reminder.mjs'

const baseCfg = {
  enabled: true, noticeStep: 0,
  softGrowthRatio: 0.1, softGrowthCeiling: 100000,
  forceFoldAt: 0.8, minFoldTokens: 8000,
}

// The reminder module is a deep module: tests drive its three-intent interface
// (advance / delay / reset) with a fake measure and an in-memory store, the same
// way the host drives it with a real token meter and the kernel's state table.

function mount(overrides = {}) {
  const cfg = { ...baseCfg, ...overrides }
  const metrics = { tokens: 0, window: 300000 }
  const rows = new Map()
  const store = {
    load: async (id) => (rows.has(id) ? rows.get(id) : undefined),
    save: async (id, text) => { rows.set(id, text); return true },
  }
  const reminder = createReminder({
    cfg,
    measure: () => ({ tokens: metrics.tokens, window: metrics.window }),
    store,
    log: () => {},
  })
  const session = { id: 's1' }
  return { cfg, metrics, rows, reminder, session, set: (t) => { metrics.tokens = t } }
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
  assert.match(over.detail, /past the/)
  assert.match(over.detail, /17%-99%/)                        // smallest fitting share = 17%
  // The refused attempt did not spend the one delay: a fitting share still schedules.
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

test('a configured half-forced threshold skips the soft rung and refuses delay', async () => {
  // window 300k, ratio 5% -> T2 = max(minFoldTokens 8000, 15000) = 15000
  const m = mount({ halfForcedRatio: 0.05 })
  m.set(10000)
  assert.equal(await m.reminder.advance(m.session), undefined, 'seed')
  m.set(10000 + 14999)
  assert.equal(await m.reminder.advance(m.session), undefined, 'under T2 stays silent - and never a soft rung')
  m.set(10000 + 15000)
  const first = await m.reminder.advance(m.session)
  assert.equal(first.form, 'notice', 'the first reminder is half-forced, not soft')
  assert.match(first.text, /Reminder 1 \(half-forced\):/)
  assert.match(first.text, /Soft reminders are off/)
  const d = await m.reminder.delay(m.session, 50)
  assert.equal(d.recorded, false)
  assert.match(d.detail, /fixed half-forced threshold/)
  // the next forced rung is one T2 further on (step = round(T2) = 15000)
  m.set(10000 + 29999)
  assert.equal(await m.reminder.advance(m.session), undefined)
  m.set(10000 + 30000)
  const next = await m.reminder.advance(m.session)
  assert.equal(next.form, 'notice')
  assert.match(next.text, /Reminder 2 \(forced\):/)
})

test('a half-forced ceiling alone is an absolute threshold when the window is unknown', async () => {
  const m = mount({ halfForcedCeiling: 20000 })
  m.metrics.window = 0
  m.set(5000)
  assert.equal(await m.reminder.advance(m.session), undefined)
  m.set(5000 + 19999)
  assert.equal(await m.reminder.advance(m.session), undefined)
  m.set(5000 + 20000)
  const first = await m.reminder.advance(m.session)
  assert.equal(first.form, 'notice')
  assert.match(first.text, /Reminder 1 \(half-forced\):/)
})
