import test from 'node:test'
import assert from 'node:assert/strict'

import { createSkillReleases, registerSkillReleaseService, SKILL_RELEASE_SERVICE_KEY } from '../lib/skill-release.mjs'
import { createSkillReinject } from '../lib/skill-reinject.mjs'

// --------------------------------------------------------------- the store

test('the store hydrates once and writes every release change through', async () => {
  let loads = 0
  const saves = []
  const store = createSkillReleases({
    load: async () => { loads += 1; return { released: { a: 5 } } },
    save: async (id, record) => { saves.push(record); return true },
  })
  assert.deepEqual([...(await store.rules('s', 10)).released], [['a', 5]])
  assert.equal(loads, 1)
  assert.equal(await store.set('s', 'b', true, 12), true)
  assert.equal(loads, 1, 'a write does not re-read the archive')
  assert.deepEqual(saves[saves.length - 1], { released: { a: 5, b: 12 } })
  assert.equal(await store.set('s', 'a', false, 13), true)
  assert.deepEqual(saves[saves.length - 1], { released: { b: 12 } })
  // Removing the last release saves an empty object; the slot owner turns that into state.delete.
  assert.equal(await store.set('s', 'b', false, 14), true)
  assert.deepEqual(saves[saves.length - 1], { released: {} })
  assert.equal((await store.rules('s', 15)).released.size, 0)
})

test('a failed read is not cached, and no write is built on a failed read', async () => {
  let healthy = false
  const logs = []
  const saves = []
  const store = createSkillReleases({
    load: async () => { if (!healthy) throw new Error('archive gone'); return { released: { keep: 5 } } },
    save: async (id, record) => { saves.push(record); return true },
    log: (line) => logs.push(line),
  })
  // The first read degrades to no rules for this call only.
  assert.equal((await store.rules('x', 1)).released.size, 0)
  assert.equal(logs.length, 1)
  // A write on top of that failed read is refused rather than overwriting the archive.
  assert.equal(await store.set('x', 'n', true, 1), false)
  assert.equal(saves.length, 0, 'the archive is never overwritten from an empty base')
  assert.equal(logs.length, 2, 'the failed read was retried, not cached')
  // Once the archive answers again, the next call sees what is really stored.
  healthy = true
  assert.equal((await store.rules('x', 2)).released.get('keep'), 5)
  assert.equal(logs.length, 2)
})

test('a legacy muted and dropped record folds into released once, with muted watermarked at the current seq', async () => {
  const saves = []
  let record = { muted: ['Keep'], dropped: { a: -3, b: 'not-a-seq', c: 0, Drop: 42 } }
  const store = createSkillReleases({
    load: async () => record,
    save: async (id, next) => { saves.push(next); record = next; return true },
  })
  const rules = await store.rules('s', 17)
  assert.deepEqual([...rules.released], [['keep', 17], ['drop', 42]])
  assert.deepEqual(saves, [{ released: { keep: 17, drop: 42 } }], 'the migrated record is written back once')
  // Mutating the returned copy cannot mutate the store.
  rules.released.set('phantom', 99)
  const again = await store.rules('s', 18)
  assert.deepEqual([...again.released], [['keep', 17], ['drop', 42]])
  assert.equal(saves.length, 1, 'no second migration write')
  // An invalid current seq falls back to 1 so a muted name still becomes released.
  const legacy = createSkillReleases({ load: async () => ({ muted: ['a'] }), save: async () => true })
  assert.deepEqual([...(await legacy.rules('s', 0)).released], [['a', 1]])
  // A migrated muted name never overrides an existing released waterline.
  const both = createSkillReleases({ load: async () => ({ released: { keep: 4 }, muted: ['keep'] }), save: async () => true })
  assert.deepEqual([...(await both.rules('s', 30)).released], [['keep', 4]])
})

test('set writes a waterline only with a finite positive cutoff and skips no-op writes', async () => {
  const saves = []
  const store = createSkillReleases({ load: async () => null, save: async (id, record) => { saves.push(record); return true } })
  assert.equal(await store.set('s', 'a', true, 10), true)
  assert.equal(saves.length, 1)
  assert.equal(await store.set('s', 'a', true, 10), true)
  assert.equal(saves.length, 1, 'releasing at the same cutoff is not a write')
  assert.equal(await store.set('s', 'a', true, 11), true)
  assert.equal(saves.length, 2, 'a newer cutoff is a write')
  assert.equal((await store.rules('s', 12)).released.get('a'), 11)
  assert.equal(await store.set('s', 'never', false, 12), true)
  assert.equal(saves.length, 2, 'lifting a waterline that is not there is not a write')
  assert.equal(await store.set('s', 'x', true, 0), false)
  assert.equal(await store.set('s', 'x', true, -2), false)
  assert.equal(await store.set('s', 'x', true, NaN), false)
  assert.equal(await store.set('s', '', true, 10), false)
  assert.equal(saves.length, 2, 'invalid cutoffs and names never persist')
})

test('a write that does not land rolls the store back and answers false', async () => {
  for (const failMode of ['false', 'throw']) {
    const store = createSkillReleases({
      load: async () => ({ released: { old: 5 } }),
      save: async () => {
        if (failMode === 'throw') throw new Error('disk gone')
        return false
      },
      log: () => {},
    })
    assert.equal(await store.set('s', 'old', false, 20), false, 'a refused lift answers false (' + failMode + ')')
    assert.equal((await store.rules('s', 20)).released.get('old'), 5, 'the old waterline is restored (' + failMode + ')')
    assert.equal(await store.set('s', 'new', true, 20), false, 'a refused release answers false (' + failMode + ')')
    assert.equal((await store.rules('s', 20)).released.has('new'), false, 'the phantom release is rolled back (' + failMode + ')')
  }
})

test('concurrent switches on one session serialize without lost updates', async () => {
  const saved = []
  const store = createSkillReleases({
    load: async () => null,
    save: async (id, record) => { saved.push(Object.keys(record.released).sort()); await new Promise((r) => setTimeout(r, 2)); return true },
  })
  await Promise.all([store.set('s', 'a', true, 10), store.set('s', 'b', true, 11)])
  assert.deepEqual([...(await store.rules('s', 12)).released.keys()].sort(), ['a', 'b'], 'both names survive the race')
  assert.deepEqual(saved[saved.length - 1], ['a', 'b'], 'the last write carries both')
})

// --------------------------------------------------------------- the service

function foldedSession(name) {
  const block = '<skill_content name="' + name + '">\n<skill_instructions>\nBODY\n</skill_instructions>\n</skill_content>'
  const events = [
    { type: 'user/message', seq: 0, data: { role: 'user', id: 'u', content: [{ type: 'text', text: block }], source: { kind: 'skill-invocation', name, form: 'instructions' } } },
    { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } },
  ]
  return {
    id: 's', header: {}, surface: { nodes: [1] },
    get seq() { return events.length },
    events,
    eventAt(i) { return events[i] },
    deriveEventMessage(event) { return event.data && event.data.message ? event.data.message : event.data },
  }
}

function serviceOver(sessions, releases) {
  const plan = createSkillReinject({
    cfg: { reinjectSkills: true, reinjectSkillsBlocklist: '', forceFoldAt: 0.8 },
    measure: () => null,
  })
  const provided = {}
  registerSkillReleaseService(
    { provide: (key, service) => { provided[key] = service; return () => {} } },
    { sessions, releases, plan: (session, options) => plan.plan(session, options), log: () => {} },
  )
  return provided[SKILL_RELEASE_SERVICE_KEY]
}

test('release answers with the fresh plan after the write, and lifting it restores pending', async () => {
  const sessions = new Map([['s', foldedSession('grill-me')]])
  const releases = createSkillReleases({ load: async () => null, save: async () => true })
  const service = serviceOver(sessions, releases)
  const before = await service.plan('s')
  assert.deepEqual(before.rows, [{ name: 'grill-me', state: 'pending' }])
  const released = await service.release('s', 'grill-me', true)
  assert.deepEqual(released.rows, [{ name: 'grill-me', state: 'released' }])
  assert.equal((await releases.rules('s', 2)).released.get('grill-me'), 2, 'cutoff came from the live session seq')
  const back = await service.release('s', 'grill-me', false)
  assert.deepEqual(back.rows, [{ name: 'grill-me', state: 'pending' }])
  assert.equal((await releases.rules('s', 3)).released.size, 0)
})

test('release does not write when the live session seq is not a finite number above zero', async () => {
  const session = foldedSession('grill-me')
  Object.defineProperty(session, 'seq', { get: () => 0 })
  let saves = 0
  const releases = createSkillReleases({ load: async () => null, save: async () => { saves += 1; return true } })
  const service = serviceOver(new Map([['s', session]]), releases)
  assert.equal(await service.release('s', 'grill-me', true), null, 'an invalid session.seq answers null like a failed write')
  assert.equal(saves, 0, 'an invalid session.seq never reaches save')
  assert.equal((await releases.rules('s', 1)).released.size, 0)
})

test('release answers null when the store write fails or throws, so the panel keeps its old list and warns', async () => {
  let mode = 'ok'
  const releases = createSkillReleases({
    load: async () => null,
    save: async () => {
      if (mode === 'throw') throw new Error('disk full')
      return mode !== 'false'
    },
  })
  const service = serviceOver(new Map([['s', foldedSession('grill-me')]]), releases)
  const rules = () => releases.rules('s', 99)
  assert.ok(await service.release('s', 'grill-me', true))
  assert.equal((await rules()).released.has('grill-me'), true)
  mode = 'false'
  assert.equal(await service.release('s', 'grill-me', false), null)
  assert.equal((await rules()).released.has('grill-me'), true, 'failed lift rolled back')
  mode = 'throw'
  assert.equal(await service.release('s', 'other', true), null)
  assert.equal((await rules()).released.has('other'), false, 'failed release rolled back')
  mode = 'ok'
  const out = await service.release('s', 'grill-me', false)
  assert.deepEqual(out.rows, [{ name: 'grill-me', state: 'pending' }])
})

test('an unknown session id answers the empty plan from plan and release alike', async () => {
  const service = serviceOver(new Map(), createSkillReleases({ load: async () => null, save: async () => true }))
  const empty = { session: 'ghost', enabled: false, standDown: false, rows: [], unknown: true }
  assert.deepEqual(await service.plan('ghost'), empty)
  assert.deepEqual(await service.release('ghost', 'a', true), empty)
})

test('the remote-methods declaration names exactly plan / release, each a direct invocation', () => {
  const provided = {}
  registerSkillReleaseService(
    { provide: (key, service) => { provided[key] = service; return () => {} } },
    { sessions: new Map(), releases: createSkillReleases({}), plan: async () => ({ rows: [] }), log: () => {} },
  )
  assert.equal(SKILL_RELEASE_SERVICE_KEY, 'adgcSkillRelease')
  const service = provided.adgcSkillRelease
  assert.ok(service)
  assert.equal(service.typertRemote.namespace, 'adgcSkillRelease')
  const declaration = Object.getPrototypeOf(service)['@deepseek-ai/dsh-typert-protocol/remote-methods']
  assert.ok(declaration, 'the declaration lives on the prototype, like the other services')
  assert.deepEqual(declaration.methods.map((method) => method.method), ['plan', 'release'])
  for (const method of declaration.methods) assert.equal(method.invocation.kind, 'direct')
})
