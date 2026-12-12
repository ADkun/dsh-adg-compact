import test from 'node:test'
import assert from 'node:assert/strict'
import { createReminder } from '../lib/reminder.mjs'

const baseCfg = {
  enabled: true, growthRatio: 0.5, growthCeiling: 500000, noticeStep: 0,
  softEnabled: true, softGrowthRatio: 0.1, softGrowthCeiling: 100000,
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

test('hard notice: arms at the scaled threshold, then repeats every step', async () => {
  const m = mount({ growthRatio: 0.5, growthCeiling: 500000, softEnabled: false })
  // window 300k -> threshold 150k, step 37.5k. Seed the baseline first.
  m.set(100000)
  assert.equal(await m.reminder.advance(m.session), undefined, 'first sight seeds the baseline, silent')
  m.set(100000 + 149999)
  assert.equal(await m.reminder.advance(m.session), undefined, 'just under the threshold stays silent')
  m.set(100000 + 150000)
  const first = await m.reminder.advance(m.session)
  assert.equal(first && first.form, 'notice', 'the half-forced notice fires at the threshold')
  // One step is a quarter of the threshold (37,500): before it, silent; at it, again.
  m.set(100000 + 150000 + 37499)
  assert.equal(await m.reminder.advance(m.session), undefined, 'a step short of the next rung stays silent')
  m.set(100000 + 150000 + 37500)
  const second = await m.reminder.advance(m.session)
  assert.equal(second && second.form, 'notice', 'the forced rung fires one step later')
  assert.match(second.text, /Reminder 2:/, 'the second notice names its number')
})

test('soft reminder: fires once at its own threshold, then waits for delay', async () => {
  const m = mount({ growthRatio: 0.9, growthCeiling: 270000 })
  // soft first threshold = max(8000, min(300000*0.1, 100000)) = 30000
  m.set(10000)
  assert.equal(await m.reminder.advance(m.session), undefined)
  m.set(10000 + 30000)
  const soft = await m.reminder.advance(m.session)
  assert.equal(soft && soft.form, 'soft-notice')
  assert.match(soft.text, /Soft reminder 1:/)
  assert.match(soft.text, /call delay/)
  m.set(10000 + 40000)
  assert.equal(await m.reminder.advance(m.session), undefined, 'one-shot: silent until delay re-arms it')
  const delayed = await m.reminder.delay(m.session, 50)
  assert.equal(delayed.recorded, true)
  assert.equal(delayed.next_threshold, 80000) // grown 40000 * 100 / 50
  m.set(10000 + 80000)
  const again = await m.reminder.advance(m.session)
  assert.equal(again && again.form, 'soft-notice')
  assert.match(again.text, /Soft reminder 2:/)
})

test('delay refuses the two ends and reports why, without scheduling', async () => {
  const m = mount({ growthRatio: 0.9, growthCeiling: 270000 })
  m.set(10000); await m.reminder.advance(m.session)
  m.set(20000)
  assert.equal((await m.reminder.delay(m.session, 100)).recorded, false)
  assert.match((await m.reminder.delay(m.session, 100)).detail, /100% means the stage is done/)
  assert.equal((await m.reminder.delay(m.session, 0)).recorded, false)
  assert.match((await m.reminder.delay(m.session, 0)).detail, /0% cannot project/)
})

test('a hard notice mutes the soft reminder for the rest of the fold cycle', async () => {
  const m = mount({ growthRatio: 0.2, growthCeiling: 180000, noticeStep: 20000 })
  // window 300k -> hard threshold 60k; soft first 30k; both crossed at one step.
  m.set(10000); await m.reminder.advance(m.session)
  m.set(10000 + 60000)
  const hard = await m.reminder.advance(m.session)
  assert.equal(hard && hard.form, 'notice', 'the hard notice owns the stage')
  assert.equal(await m.reminder.advance(m.session), undefined, 'the soft one stays quiet this cycle')
  const d = await m.reminder.delay(m.session, 40)
  assert.equal(d.recorded, false)
  assert.match(d.detail, /hard reminder already fired/)
})

test('at forceFoldAt the soft reminder stays silent even past its threshold', async () => {
  const m = mount({ growthRatio: 0.9, growthCeiling: 900000, forceFoldAt: 0.8 })
  m.metrics.window = 100000
  // soft first = max(8000, min(10000, 100000)) = 10000
  m.set(70000); await m.reminder.advance(m.session)
  m.set(85000) // grown 15000 >= 10000, but 85% of the window >= forceFoldAt
  assert.equal(await m.reminder.advance(m.session), undefined, 'the forced-fold ceiling silences the soft voice')
})

test('reset re-anchors the baseline and clears the soft sub-state', async () => {
  const m = mount({ growthRatio: 0.9, growthCeiling: 270000 })
  m.set(10000); await m.reminder.advance(m.session)
  m.set(40000)
  const soft = await m.reminder.advance(m.session)
  assert.equal(soft && soft.form, 'soft-notice')
  // A fold settles at 12000: reset re-anchors, soft state cleared.
  m.set(12000)
  await m.reminder.reset(m.session)
  const saved = JSON.parse(m.rows.get('s1'))
  assert.equal(saved.tokens, 12000)
  assert.equal(saved.soft, undefined, 'the soft sub-state is dropped with the baseline')
  // Counting restarts from the new baseline: a fresh first reminder at +30000.
  m.set(12000 + 29999)
  assert.equal(await m.reminder.advance(m.session), undefined)
  m.set(12000 + 30000)
  const fresh = await m.reminder.advance(m.session)
  assert.equal(fresh && fresh.form, 'soft-notice')
  assert.match(fresh.text, /Soft reminder 1:/, 'the count restarts after a fold')
})

test('an old growth_json (with a soft sub-state) still decodes and round-trips', async () => {
  const m = mount({ growthRatio: 0.9, growthCeiling: 270000 })
  const legacy = { tokens: 1000, noticeTokens: 1000, notices: 3, window: 300000,
    soft: { count: 2, next: null, lastGrown: 9000, p: 50, fired: true, muted: false } }
  m.rows.set('s1', JSON.stringify(legacy))
  m.set(1000)
  assert.equal(await m.reminder.advance(m.session), undefined, 'a stored baseline is reused, not crashed on')
  const saved = JSON.parse(m.rows.get('s1'))
  assert.equal(saved.notices, 3)
  assert.equal(saved.soft.count, 2)
  assert.equal(saved.soft.fired, true)
  assert.equal(saved.soft.p, 50)
})

test('soft reminders off: delay schedules nothing and says so', async () => {
  const m = mount({ softEnabled: false })
  m.set(20000); await m.reminder.advance(m.session)
  const d = await m.reminder.delay(m.session, 40)
  assert.equal(d.recorded, false)
  assert.match(d.detail, /Soft reminders are off/)
})

test('a missing measurement never wipes the stored baseline (I29)', async () => {
  const rows = new Map([['s1', JSON.stringify({ tokens: 100000, noticeTokens: 100000, notices: 0, window: 300000 })]])
  let saves = 0
  const reminder = createReminder({
    cfg: { ...baseCfg },
    measure: () => null,
    store: { load: async (id) => rows.get(id), save: async (id, text) => { saves += 1; rows.set(id, text); return true } },
    log: () => {},
  })
  assert.equal(await reminder.advance({ id: 's1' }), undefined)
  assert.equal(saves, 0, 'no measurement -> no write at all')
  assert.deepEqual(JSON.parse(rows.get('s1')), { tokens: 100000, noticeTokens: 100000, notices: 0, window: 300000 })
})

test('a read failure keeps the in-memory baseline and never overwrites the archive (I29)', async () => {
  let saves = 0
  const reminder = createReminder({
    cfg: { ...baseCfg, softEnabled: false },
    measure: () => ({ tokens: 50000, window: 300000 }),
    store: { load: async () => { throw new Error('transient') }, save: async () => { saves += 1; return true } },
    log: () => {},
  })
  // First step: the read fails, the seed is kept pending, nothing is written.
  assert.equal(await reminder.advance({ id: 's1' }), undefined)
  assert.equal(saves, 0, 'a pending (unconfirmed) baseline is never persisted')
})

test('a count below the baseline re-anchors down instead of reporting negative growth (I30)', async () => {
  const rows = new Map([['s1', JSON.stringify({ tokens: 100000, noticeTokens: 100000, notices: 0, window: 300000 })]])
  const reminder = createReminder({
    cfg: { ...baseCfg, softEnabled: false },
    measure: () => ({ tokens: 40000, window: 300000 }), // shrank under the anchor
    store: { load: async (id) => rows.get(id), save: async (id, t) => { rows.set(id, t); return true } },
    log: () => {},
  })
  assert.equal(await reminder.advance({ id: 's1' }), undefined, 'silent: the baseline moved down to the truth')
  assert.equal(JSON.parse(rows.get('s1')).tokens, 40000, 're-anchored to the lower measurement')
})

test('a swapped window re-anchors the baseline to the current count (I30)', async () => {
  const rows = new Map([['s1', JSON.stringify({ tokens: 100000, noticeTokens: 100000, notices: 0, window: 300000 })]])
  const reminder = createReminder({
    cfg: { ...baseCfg, softEnabled: false },
    measure: () => ({ tokens: 120000, window: 200000 }), // a different model
    store: { load: async (id) => rows.get(id), save: async (id, t) => { rows.set(id, t); return true } },
    log: () => {},
  })
  assert.equal(await reminder.advance({ id: 's1' }), undefined)
  const saved = JSON.parse(rows.get('s1'))
  assert.equal(saved.tokens, 120000)
  assert.equal(saved.window, 200000)
})

test('delay with nothing accumulated refuses and says so', async () => {
  const m = mount({ growthRatio: 0.9, growthCeiling: 270000 })
  m.set(30000); await m.reminder.advance(m.session) // seed baseline at 30000
  const d = await m.reminder.delay(m.session, 50)
  assert.equal(d.recorded, false)
  assert.match(d.detail, /Nothing has accumulated/)
})
