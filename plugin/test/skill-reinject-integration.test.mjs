import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(pkg, '_tmp')
const block = (name, body) => '<skill_content name="' + name + '">\n<skill_instructions>\n' + body + '\n</skill_instructions>\n</skill_content>'

function fakeContext(disposers, services, provided) {
  const tools = new Map()
  const handlers = new Map()
  const ctx = {
    logger: { debug() {} },
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } },
    on(event, handler) { if (!handlers.has(event)) handlers.set(event, handler) },
    get(key) { return services[key] },
    provide(key, service) { if (provided) provided[key] = service; return () => {} },
    inject(deps, cb) { const names = Array.isArray(deps) ? deps : Object.keys(deps); if (names.some((k) => services[k] === undefined)) return; const scope = { ...ctx }; for (const k of names) scope[k] = services[k]; cb(scope) },
  }
  return { ctx, handlers }
}
function mountOn(t, config, services) {
  mkdirSync(scratch, { recursive: true })
  const archive = mkdtempSync(join(scratch, 'skill-int-'))
  const disposers = []
  const provided = {}
  const { ctx, handlers } = fakeContext(disposers, services, provided)
  apply(ctx, { archive, ...config })
  t.after(async () => { for (const d of disposers.splice(0).reverse()) d(); await new Promise((r) => setTimeout(r, 30)); rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })
  handlers.provided = provided
  return handlers
}
const lowMeter = { measure: () => ({ totalTokens: 1000 }), contextPressure: () => ({ contextWindow: 100000 }) }
function sessionOf(events, surfaceSeqs) {
  return { id: 'skill-int', header: {}, surface: { nodes: surfaceSeqs }, get seq() { return events.length }, eventAt(i) { return events[i] }, deriveEventMessage(e) { return e.data && e.data.message ? e.data.message : e.data }, requestHeader() { return { config: { provider: 'p', model: 'm' } } }, toolHistory() { return undefined } }
}
const userSkillEvent = (name, body, seq) => ({ type: 'user/message', seq, data: { role: 'user', id: 'u' + seq, content: [{ type: 'text', text: block(name, body) }], source: { kind: 'skill-invocation', name, form: 'instructions' } } })
const ptcEvent = (name, body, seq) => ({ type: 'tool/ptc-dispatch', seq, data: { name: 'skill', arguments: { name }, isError: false, content: [{ type: 'text', text: block(name, body) }] } })
const summaryEvent = (cid, start, end, seq) => ({ type: 'compaction/summary', seq, data: { compactionId: cid, shadowedRange: { start, end }, shadowedSeqs: [] } })
const step = (handlers, session) => handlers.get('agent/pre-step')({ agent: { session }, step: 1, turn: 1, messages: [], signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))

test('a folded user skill is spliced back after the fold event', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const session = sessionOf([userSkillEvent('grill-me', 'ASK QUESTIONS', 0), summaryEvent('c1', 0, 0, 1)], [1])
  const decision = await step(handlers, session)
  const injected = decision.messages.filter((m) => m.source && m.source.form === 'skill-reinvoke')
  assert.equal(injected.length, 1)
  assert.equal(injected[0].source.name, 'grill-me')
  assert.equal(injected[0].source.category, 'user')
  assert.equal(injected[0].role, 'user')
  assert.match(injected[0].content[0].text, /ASK QUESTIONS/)
})

test('a folded model (PTC) skill is spliced back too', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const session = sessionOf([ptcEvent('research', 'FIND SOURCES', 0), summaryEvent('c1', 0, 0, 1)], [1])
  const decision = await step(handlers, session)
  const injected = decision.messages.filter((m) => m.source && m.source.form === 'skill-reinvoke')
  assert.deepEqual(injected.map((m) => [m.source.name, m.source.category]), [['research', 'model']])
})

test('the master switch off leaves the step untouched', async (t) => {
  const handlers = mountOn(t, { reinjectSkills: false }, { tokenMeter: lowMeter })
  const session = sessionOf([userSkillEvent('grill-me', 'ASK', 0), summaryEvent('c1', 0, 0, 1)], [1])
  const decision = await step(handlers, session)
  assert.equal(decision.messages.length, 0)
})

test('the model switch off drops a model skill but keeps a user one', async (t) => {
  const handlers = mountOn(t, { reinjectModelSkills: false }, { tokenMeter: lowMeter })
  const session = sessionOf([ptcEvent('research', 'M', 0), summaryEvent('c1', 0, 0, 1)], [1])
  assert.equal((await step(handlers, session)).messages.length, 0)
  const s2 = sessionOf([userSkillEvent('grill-me', 'U', 0), summaryEvent('c1', 0, 0, 1)], [1])
  const d2 = await step(handlers, s2)
  assert.equal(d2.messages.filter((m) => m.source && m.source.form === 'skill-reinvoke').length, 1)
})

test('the cap keeps only the first N after ordering', async (t) => {
  const handlers = mountOn(t, { reinjectSkillsMax: 1 }, { tokenMeter: lowMeter })
  const session = sessionOf([userSkillEvent('a', 'A', 0), userSkillEvent('b', 'B', 1), summaryEvent('c1', 0, 1, 2)], [2])
  const decision = await step(handlers, session)
  assert.deepEqual(decision.messages.filter((m) => m.source && m.source.form === 'skill-reinvoke').map((m) => m.source.name), ['a'])
})

test('a body already on the surface is not injected again', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const already = { type: 'user/message', seq: 1, data: { role: 'user', id: 'i1', content: [{ type: 'text', text: block('grill-me', 'ASK') }], source: { kind: 'dsh-adg-compact', form: 'skill-reinvoke', name: 'grill-me', category: 'user' } } }
  const session = sessionOf([userSkillEvent('grill-me', 'ASK', 0), already, summaryEvent('c1', 0, 0, 2)], [1, 2])
  const decision = await step(handlers, session)
  assert.equal(decision.messages.filter((m) => m.source && m.source.form === 'skill-reinvoke').length, 0)
})

test('no fold yet means nothing is injected', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const session = sessionOf([userSkillEvent('grill-me', 'ASK', 0)], [0])
  const decision = await step(handlers, session)
  assert.equal(decision.messages.length, 0)
})

test('the live Remote drops a row from the pre-step splice, survives clear, and undrop restores it', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const events = [
    userSkillEvent('drop-me', 'OLD DROP', 0),
    userSkillEvent('keep', 'KEEP', 1),
    summaryEvent('c1', 0, 1, 2),
  ]
  const session = sessionOf(events, [2])
  const namesOf = (decision) => decision.messages.filter((m) => m.source && m.source.form === 'skill-reinvoke').map((m) => m.source.name)
  const first = await step(handlers, session)
  assert.deepEqual(namesOf(first).sort(), ['drop-me', 'keep'])

  const remote = handlers.provided.adgcSkillMute
  assert.ok(remote, 'the skill-mute Remote was provided')

  // Mute it, then drop it: the row leaves the plan and the pre-step stops carrying it,
  // even though its old body only existed before the cutoff.
  await remote.mute('skill-int', 'drop-me', true)
  const droppedPlan = await remote.drop('skill-int', 'drop-me')
  assert.deepEqual(droppedPlan.rows.map((r) => r.name), ['keep'])
  assert.deepEqual(namesOf(await step(handlers, session)), ['keep'])

  // Restore all only restores mutes: the dropped row stays gone.
  const cleared = await remote.clear('skill-int')
  assert.deepEqual(cleared.rows.map((r) => r.name), ['keep'])

  // cutoff was session.seq (3) at drop time, so the very first event appended after
  // the drop is seq 3 (=== cutoff). It resurrects the row unmuted and the step splices
  // the new body once the fold shadows it.
  events.push(userSkillEvent('drop-me', 'BRAND NEW DROP', 3))
  events.push(summaryEvent('c2', 3, 3, 4))
  session.surface.nodes = [4]
  const resurrected = await remote.plan('skill-int')
  const row = resurrected.rows.find((r) => r.name === 'drop-me')
  assert.ok(row, 'the load at seq === cutoff brought the row back')
  assert.notEqual(row.state, 'blocked')
  assert.equal(row.state, 'pending')
  const carriedAgain = (await step(handlers, session)).messages.filter((m) => m.source && m.source.form === 'skill-reinvoke' && m.source.name === 'drop-me')
  assert.equal(carriedAgain.length, 1)
  assert.match(carriedAgain[0].content[0].text, /BRAND NEW DROP/)

  // Dropping it again cuts off that reload too (cutoff now 5), and undrop restores it.
  const droppedAgain = await remote.drop('skill-int', 'drop-me')
  assert.deepEqual(droppedAgain.rows.map((r) => r.name), ['keep'])
  assert.equal(namesOf(await step(handlers, session)).includes('drop-me'), false)

  const undone = await remote.undrop('skill-int', 'drop-me', false)
  const back = undone.rows.find((r) => r.name === 'drop-me')
  assert.ok(back, 'undrop brings the row back into plan')
  assert.notEqual(back.state, 'blocked')
  const restoredStep = await step(handlers, session)
  assert.deepEqual(namesOf(restoredStep), ['drop-me'])
  assert.match(restoredStep.messages.find((m) => m.source && m.source.form === 'skill-reinvoke').content[0].text, /BRAND NEW DROP/)
})
