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
    save: async (id, record) => { saves.push(record); return true },
  })
  // Hydrated from load once, and only once.
  assert.deepEqual([...(await store.rules('s')).muted], ['a'])
  assert.equal(loads, 1)
  // A switch is a write, and the write carries the whole record.
  await store.set('s', 'b', true)
  assert.equal(loads, 1, 'a write does not re-read the archive')
  assert.deepEqual(saves[saves.length - 1], { muted: ['a', 'b'], dropped: {} })
  // Removing the last mute with no drops hands save an empty record; the slot owner
  // turns that into state.delete (never a row holding two empty containers).
  await store.set('s', 'a', false)
  await store.set('s', 'b', false)
  assert.deepEqual(saves[saves.length - 1], { muted: [], dropped: {} }, 'the last mute removed with no drops saves an empty record')
  assert.equal((await store.rules('s')).muted.size, 0)
  // Reset is the same empty write.
  await store.set('s', 'c', true)
  await store.clear('s')
  assert.deepEqual(saves[saves.length - 1], { muted: [], dropped: {} })
  // A load that throws degrades to no rules rather than failing a step.
  const broken = createSessionMutes({ load: async () => { throw new Error('archive gone') }, save: async () => true, log: () => {} })
  assert.equal((await broken.rules('x')).muted.size, 0)
  assert.equal(await broken.set('x', 'n', true), true)
})

test('rules hydrate a legacy muted-only record and read dropped cutoffs defensively as copies', async () => {
  const store = createSessionMutes({
    load: async () => ({ muted: ['Keep'], dropped: { a: -3, b: 'not-a-seq', c: 0, Drop: 42 } }),
    save: async () => true,
  })
  const rules = await store.rules('s')
  assert.deepEqual([...rules.muted], ['keep'])
  assert.deepEqual([...rules.dropped], [['drop', 42]])
  // Mutating the returned copies cannot mutate the store.
  rules.muted.add('phantom')
  rules.dropped.set('phantom', 99)
  const again = await store.rules('s')
  assert.deepEqual([...again.muted], ['keep'])
  assert.deepEqual([...again.dropped], [['drop', 42]])
  const legacy = createSessionMutes({ load: async () => ({ muted: ['a'] }), save: async () => true })
  assert.deepEqual((await legacy.rules('s')).dropped.size, 0)
})

test('drop unmutes and records the cutoff, and only an empty muted AND empty dropped clears the slot', async () => {
  const saved = []
  const store = createSessionMutes({
    load: async () => ({ muted: ['DropMe', 'keep'] }),
    save: async (id, record) => { saved.push(record); return true },
  })
  assert.equal(await store.drop('s', 'DropMe', 25), true)
  let rules = await store.rules('s')
  assert.deepEqual([...rules.muted], ['keep'], 'a drop removes the name from muted so a later resurrection is not muted')
  assert.deepEqual([...rules.dropped], [['dropme', 25]])
  // Toggling off the last mute leaves dropped non-empty: the record keeps dropped and is not an empty write.
  assert.equal(await store.set('s', 'keep', false), true)
  assert.deepEqual(saved[saved.length - 1], { muted: [], dropped: { dropme: 25 } })
  // Invalid cutoffs or names never write.
  const count = saved.length
  assert.equal(await store.drop('s', 'x', 0), false)
  assert.equal(await store.drop('s', 'x', -2), false)
  assert.equal(await store.drop('s', 'x', NaN), false)
  assert.equal(await store.drop('s', '', 10), false)
  assert.equal(saved.length, count, 'invalid drop cutoffs never persist')
})

test('clear empties only muted and keeps dropped (and still writes when dropped is non-empty)', async () => {
  const saved = []
  const store = createSessionMutes({
    load: async () => ({ muted: ['a'], dropped: { b: 12 } }),
    save: async (id, record) => { saved.push(record); return true },
  })
  assert.equal(await store.clear('s'), true)
  assert.deepEqual(saved, [{ muted: [], dropped: { b: 12 } }], 'clear writes the record because dropped still has a key')
  const rules = await store.rules('s')
  assert.equal(rules.muted.size, 0)
  assert.deepEqual([...rules.dropped], [['b', 12]])
})

test('undrop lifts the cutoff and restores the prior mute state for both wasMuted values', async () => {
  const store = createSessionMutes({ load: async () => ({ muted: [] }), save: async () => true })
  await store.drop('s', 'was-muted', 10)
  await store.drop('s', 'was-open', 11)
  assert.equal(await store.undrop('s', 'was-muted', true), true)
  assert.equal(await store.undrop('s', 'was-open', false), true)
  const rules = await store.rules('s')
  assert.deepEqual([...rules.muted], ['was-muted'])
  assert.equal(rules.dropped.size, 0)
})

test('a failed drop or undrop write rolls back BOTH muted and dropped and answers false', async () => {
  for (const failMode of ['false', 'throw']) {
    const store = createSessionMutes({
      load: async () => ({ muted: ['m'], dropped: { old: 5 } }),
      save: async () => {
        if (failMode === 'throw') throw new Error('disk gone')
        return false
      },
      log: () => {},
    })
    assert.equal(await store.drop('s', 'm', 20), false)
    let rules = await store.rules('s')
    assert.deepEqual([...rules.muted], ['m'], 'rolled-back drop restores muted membership (' + failMode + ')')
    assert.deepEqual([...rules.dropped], [['old', 5]], 'rolled-back drop removes the new cutoff (' + failMode + ')')

    for (const wasMuted of [false, true]) {
      assert.equal(await store.undrop('s', 'old', wasMuted), false, 'a refused undrop answers false (' + failMode + ')')
      rules = await store.rules('s')
      assert.deepEqual([...rules.dropped], [['old', 5]], 'rolled-back undrop keeps the old cutoff (' + failMode + ')')
      assert.equal(rules.muted.has('old'), false, 'rolled-back undrop does not leave a restored mute behind (' + failMode + ')')
    }
  }
})

test('concurrent drop, set and clear on one session serialize without lost updates', async () => {
  const store = createSessionMutes({ load: async () => ({ muted: ['a'] }), save: async () => { await new Promise((r) => setTimeout(r, 2)); return true } })
  await Promise.all([
    store.drop('s', 'a', 50),
    store.set('s', 'b', true),
    store.drop('s', 'c', 60),
    store.undrop('s', 'c', true),
  ])
  const rules = await store.rules('s')
  assert.deepEqual([...rules.muted].sort(), ['b', 'c'])
  assert.deepEqual([...rules.dropped], [['a', 50]])
})

test('a repeated set that changes nothing does not write', async () => {
  const saves = []
  const store = createSessionMutes({ load: async () => null, save: async (id, record) => { saves.push(record); return true } })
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
    save: async (id, record) => { saved.push(record.muted.slice().sort()); return true },
  })
  // Both switches start before either has hydrated: reading the same old set here is
  // exactly the lost update that used to drop one of them.
  await Promise.all([store.set('s', 'a', true), store.set('s', 'b', true)])
  assert.deepEqual([...(await store.rules('s')).muted].sort(), ['a', 'b'], 'both names survive the race')
  assert.deepEqual(saved[saved.length - 1], ['a', 'b'], 'the last write carries both')
})

test('a write that does not land rolls the store back and answers false', async () => {
  const refuses = createSessionMutes({ load: async () => null, save: async () => false })
  assert.equal(await refuses.set('s', 'a', true), false, 'a rejected write answers false')
  assert.equal((await refuses.rules('s')).muted.has('a'), false, 'the phantom mute is rolled back')

  const throws = createSessionMutes({ load: async () => null, save: async () => { throw new Error('archive gone') }, log: () => {} })
  assert.equal(await throws.set('s', 'b', true), false)
  assert.equal((await throws.rules('s')).muted.has('b'), false, 'a throwing write is rolled back too')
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
    events,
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

  const muted = await service.mute('s', 'grill-me', true)
  assert.equal(muted.rows.find((row) => row.name === 'grill-me').state, 'blocked')
  assert.equal(muted.muted, 1)

  const cleared = await service.clear('s')
  assert.equal(cleared.rows.find((row) => row.name === 'grill-me').state, 'pending')
  assert.equal(cleared.muted, 0)
})

test('drop and undrop answer with the fresh plan and cutoff at the live session seq, without blocking resurrection', async () => {
  const session = foldedSession('grill-me')
  const sessions = new Map([['s', session]])
  const mutes = createSessionMutes({ load: async () => null, save: async () => true })
  const service = serviceOver(sessions, mutes)

  // Mute it first so we also verify drop un-mutes and undrop(wasMuted=true) re-mutes.
  await service.mute('s', 'grill-me', true)
  const dropped = await service.drop('s', 'grill-me')
  assert.deepEqual(dropped.rows, [], 'drop removes the row from the plan and answers with that plan')
  assert.deepEqual([...(await mutes.rules('s')).muted], [], 'drop unmuted the entry')
  assert.equal((await mutes.rules('s')).dropped.get('grill-me'), 2, 'cutoff came from live session.seq')

  // clear leaves the drop intact.
  const afterClear = await service.clear('s')
  assert.deepEqual(afterClear.rows, [], 'clear does not undo a drop')

  // Undo of a previously blocked row brings it back blocked.
  const undone = await service.undrop('s', 'grill-me', true)
  assert.deepEqual(undone.rows, [{ name: 'grill-me', category: 'user', state: 'blocked' }])

  // Drop again (now unmuted) and undo with wasMuted=false: back to pending, unmuted.
  await service.drop('s', 'grill-me')
  const reopened = await service.undrop('s', 'grill-me', false)
  assert.deepEqual(reopened.rows, [{ name: 'grill-me', category: 'user', state: 'pending' }])
})

test('drop does not write when the live session seq is not a finite number above zero', async () => {
  const session = foldedSession('grill-me')
  Object.defineProperty(session, 'seq', { get: () => 0 })
  let saves = 0
  const mutes = createSessionMutes({ load: async () => null, save: async () => { saves += 1; return true } })
  const service = serviceOver(new Map([['s', session]]), mutes)
  const plan = await service.drop('s', 'grill-me')
  assert.equal(saves, 0, 'an invalid session.seq never reaches save')
  assert.deepEqual((await mutes.rules('s')).dropped.size, 0)
  assert.deepEqual(Array.isArray(plan.rows), true)
})

test('service write methods answer null when the store write fails or throws, so the panel keeps its claim and warns', async () => {
  let mode = 'ok'
  const mutes = createSessionMutes({
    load: async () => null,
    save: async () => {
      if (mode === 'throw') throw new Error('disk full')
      return mode !== 'false'
    },
  })
  const service = serviceOver(new Map([['s', foldedSession('grill-me')]]), mutes)
  const rules = () => mutes.rules('s')

  // Seed real state while writes land.
  assert.ok(await service.mute('s', 'grill-me', true))
  assert.equal((await rules()).muted.has('grill-me'), true)

  // save -> false: mute (change of value), clear, drop, undrop all answer null and roll back.
  mode = 'false'
  assert.equal(await service.mute('s', 'grill-me', false), null)
  assert.equal((await rules()).muted.has('grill-me'), true, 'failed unmute rolled back')
  assert.equal(await service.clear('s'), null)
  assert.equal((await rules()).muted.has('grill-me'), true, 'failed clear rolled back')
  assert.equal(await service.drop('s', 'grill-me'), null)
  assert.equal((await rules()).dropped.size, 0, 'failed drop left no cutoff')
  assert.equal((await rules()).muted.has('grill-me'), true, 'failed drop left mute untouched')

  // Seed a drop while writes land, then fail undrop (both false and throw).
  mode = 'ok'
  assert.ok(await service.drop('s', 'grill-me'))
  assert.equal((await rules()).dropped.get('grill-me'), 2)
  mode = 'false'
  assert.equal(await service.undrop('s', 'grill-me', true), null)
  assert.equal((await rules()).dropped.get('grill-me'), 2, 'failed undrop kept the cutoff')

  // save throws: same null + rollback contract. Seed a real mute first so clear also writes.
  mode = 'ok'
  await service.mute('s', 'keep-me', true)
  mode = 'throw'
  assert.equal(await service.undrop('s', 'grill-me', true), null)
  assert.equal(await service.mute('s', 'other-name', true), null)
  assert.equal(await service.clear('s'), null)
  assert.equal((await rules()).dropped.get('grill-me'), 2, 'throwing save still leaves prior cutoffs intact')
  assert.deepEqual([...(await rules()).muted], ['keep-me'], 'throwing mute and clear both rolled back')
  assert.equal((await rules()).muted.has('grill-me'), false)

  mode = 'ok'
  const undone = await service.undrop('s', 'grill-me', false)
  assert.ok(undone && Array.isArray(undone.rows))
  assert.deepEqual(undone.rows, [{ name: 'grill-me', category: 'user', state: 'pending' }])
})

test('an unknown session id answers the empty plan from plan, mute, clear, drop and undrop alike', async () => {
  const service = serviceOver(new Map(), createSessionMutes({ load: async () => null, save: async () => true }))
  const empty = { session: 'ghost', enabled: false, cap: 0, muted: 0, rows: [], unknown: true }
  assert.deepEqual(await service.plan('ghost'), empty)
  assert.deepEqual(await service.mute('ghost', 'a', true), empty)
  assert.deepEqual(await service.clear('ghost'), empty)
  assert.deepEqual(await service.drop('ghost', 'a'), empty)
  assert.deepEqual(await service.undrop('ghost', 'a', true), empty)
})

test('the remote-methods declaration names exactly plan / mute / clear / drop / undrop, each a direct invocation', () => {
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
  assert.deepEqual(declaration.methods.map((method) => method.method), ['plan', 'mute', 'clear', 'drop', 'undrop'])
  for (const method of declaration.methods) assert.equal(method.invocation.kind, 'direct')
})
