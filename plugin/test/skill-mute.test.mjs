import test from 'node:test'
import assert from 'node:assert/strict'

import { createSessionMutes, registerSkillMuteService, SKILL_MUTE_SERVICE_KEY } from '../lib/skill-mute.mjs'
import { createSkillReinject } from '../lib/skill-reinject.mjs'

// --------------------------------------------------------------- the store

test('the store hydrates once, writes every change through, and deletes the row when the last mute goes', async () => {
  let loads = 0
  const saves = []
  const store = createSessionMutes({
    load: async () => { loads += 1; return { muted: ['a'] } },
    save: async (id, names) => { saves.push(names.slice()); return true },
  })
  // Hydrated from load once, and only once.
  assert.deepEqual([...(await store.muted('s'))], ['a'])
  assert.equal(loads, 1)
  // A switch is a write, and the write carries the whole set.
  await store.set('s', 'b', true)
  assert.equal(loads, 1, 'a write does not re-read the archive')
  assert.deepEqual(saves[saves.length - 1], ['a', 'b'])
  // Removing the last mute deletes the slot: the save sees an empty list, never a row
  // holding an empty array.
  await store.set('s', 'a', false)
  await store.set('s', 'b', false)
  assert.deepEqual(saves[saves.length - 1], [], 'the last mute removed saves an empty list')
  assert.equal((await store.muted('s')).size, 0)
  // Reset is the same empty write.
  await store.set('s', 'c', true)
  await store.clear('s')
  assert.deepEqual(saves[saves.length - 1], [])
  // A load that throws degrades to "no mutes" rather than failing a step.
  const broken = createSessionMutes({ load: async () => { throw new Error('archive gone') }, save: async () => true, log: () => {} })
  assert.equal((await broken.muted('x')).size, 0)
  assert.equal(await broken.set('x', 'n', true), true)
})

test('a repeated set that changes nothing does not write', async () => {
  const saves = []
  const store = createSessionMutes({ load: async () => null, save: async (id, names) => { saves.push(names.slice()); return true } })
  assert.equal(await store.set('s', 'a', true), true)
  assert.equal(saves.length, 1)
  assert.equal(await store.set('s', 'a', true), true)
  assert.equal(saves.length, 1, 'setting an already-on name on again is not a write')
  assert.equal(await store.set('s', 'never-muted', false), true)
  assert.equal(saves.length, 1, 'clearing a name that was never muted is not a write')
})

test('two concurrent switches on one session both land (per-id serialisation)', async () => {
  const saved = []
  const store = createSessionMutes({
    load: async () => null,
    save: async (id, names) => { saved.push(names.slice().sort()); return true },
  })
  // Both switches start before either has hydrated: reading the same old set here is
  // exactly the lost update that used to drop one of them.
  await Promise.all([store.set('s', 'a', true), store.set('s', 'b', true)])
  assert.deepEqual([...(await store.muted('s'))].sort(), ['a', 'b'], 'both names survive the race')
  assert.deepEqual(saved[saved.length - 1], ['a', 'b'], 'the last write carries both')
})

test('a write that does not land rolls the store back and answers false', async () => {
  // save answers false: the switch must not linger in memory, or the panel would draw a
  // mute the archive never took.
  const refuses = createSessionMutes({ load: async () => null, save: async () => false })
  assert.equal(await refuses.set('s', 'a', true), false, 'a rejected write answers false')
  assert.equal((await refuses.muted('s')).has('a'), false, 'the phantom mute is rolled back')

  // A save that throws is the same failure.
  const throws = createSessionMutes({ load: async () => null, save: async () => { throw new Error('archive gone') }, log: () => {} })
  assert.equal(await throws.set('s', 'b', true), false)
  assert.equal((await throws.muted('s')).has('b'), false, 'a throwing write is rolled back too')
})

// --------------------------------------------------------------- the service

/** A real folded Session with one user skill in the pool, so plan's rows are real. */
function foldedSession(name) {
  const block = '<skill_content name="' + name + '">\n<skill_instructions>\nBODY\n</skill_instructions>\n</skill_content>'
  const events = [
    { type: 'user/message', seq: 0, data: { role: 'user', id: 'u', content: [{ type: 'text', text: block }], source: { kind: 'skill-invocation', name, form: 'instructions' } } },
    { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } },
  ]
  return {
    id: 's', header: {}, surface: { nodes: [1] },
    get seq() { return events.length },
    eventAt(i) { return events[i] },
    deriveEventMessage(event) { return event.data && event.data.message ? event.data.message : event.data },
  }
}

function serviceOver(sessions, mutes) {
  const plan = createSkillReinject({
    cfg: { reinjectSkills: true, reinjectUserSkills: true, reinjectModelSkills: true, reinjectSkillsMax: 0, forceFoldAt: 0.8 },
    measure: () => null,
  })
  const provided = {}
  registerSkillMuteService(
    { provide: (key, service) => { provided[key] = service; return () => {} } },
    { sessions, mutes, plan: (session, options) => plan.plan(session, options), log: () => {} },
  )
  return provided[SKILL_MUTE_SERVICE_KEY]
}

test('mute and clear answer with the plan recomputed after the write, not a stale one', async () => {
  const sessions = new Map([['s', foldedSession('grill-me')]])
  const mutes = createSessionMutes({ load: async () => null, save: async () => true })
  const service = serviceOver(sessions, mutes)

  const before = await service.plan('s')
  assert.equal(before.rows.find((row) => row.name === 'grill-me').state, 'pending')

  // The write's own answer is the new plan: the row it just muted reads blocked.
  const muted = await service.mute('s', 'grill-me', true)
  assert.equal(muted.rows.find((row) => row.name === 'grill-me').state, 'blocked')
  assert.equal(muted.muted, 1)

  // Reset answers with the plan after the clear: the row is carried again.
  const cleared = await service.clear('s')
  assert.equal(cleared.rows.find((row) => row.name === 'grill-me').state, 'pending')
  assert.equal(cleared.muted, 0)
})

test('an unknown session id answers the empty plan from plan, mute and clear alike', async () => {
  const service = serviceOver(new Map(), createSessionMutes({ load: async () => null, save: async () => true }))
  const empty = { session: 'ghost', enabled: false, cap: 0, muted: 0, rows: [], unknown: true }
  assert.deepEqual(await service.plan('ghost'), empty)
  assert.deepEqual(await service.mute('ghost', 'a', true), empty)
  assert.deepEqual(await service.clear('ghost'), empty)
})

test('the remote-methods declaration names exactly plan / mute / clear, each a direct invocation', () => {
  const provided = {}
  registerSkillMuteService(
    { provide: (key, service) => { provided[key] = service; return () => {} } },
    { sessions: new Map(), mutes: createSessionMutes({}), plan: async () => ({ rows: [] }), log: () => {} },
  )
  assert.equal(SKILL_MUTE_SERVICE_KEY, 'adgcSkillMute')
  const service = provided.adgcSkillMute
  assert.ok(service)
  assert.equal(service.typertRemote.namespace, 'adgcSkillMute')
  const declaration = Object.getPrototypeOf(service)['@deepseek-ai/dsh-typert-protocol/remote-methods']
  assert.ok(declaration, 'the declaration lives on the prototype, like the other services')
  assert.deepEqual(declaration.methods.map((method) => method.method), ['plan', 'mute', 'clear'])
  for (const method of declaration.methods) assert.equal(method.invocation.kind, 'direct')
})
