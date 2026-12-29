import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'
import { REINJECT_FRAMING } from '../lib/skill-reinject.mjs'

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
const summaryEvent = (cid, start, end, seq, seqs = []) => ({ type: 'compaction/summary', seq, data: { compactionId: cid, shadowedRange: { start, end }, shadowedSeqs: seqs } })
const step = (handlers, session) => handlers.get('agent/pre-step')({ agent: { session }, step: 1, turn: 1, messages: [], signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
const injectedOf = (decision) => decision.messages.filter((m) => m.source && m.source.form === 'skill-reinvoke')

test('a folded user skill is spliced back after the fold event', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const session = sessionOf([userSkillEvent('grill-me', 'ASK QUESTIONS', 0), summaryEvent('c1', 0, 0, 1)], [1])
  const decision = await step(handlers, session)
  const injected = injectedOf(decision)
  assert.equal(injected.length, 1)
  assert.equal(injected[0].source.name, 'grill-me')
  assert.equal(injected[0].role, 'user')
  assert.match(injected[0].content[0].text, /ASK QUESTIONS/)
  assert.ok(injected[0].content[0].text.startsWith(REINJECT_FRAMING + '\n\n'), 'the body carries the framing line')
})

test('a folded model (PTC) skill is spliced back too', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const session = sessionOf([ptcEvent('research', 'FIND SOURCES', 0), summaryEvent('c1', 0, 0, 1)], [1])
  const decision = await step(handlers, session)
  assert.deepEqual(injectedOf(decision).map((m) => m.source.name), ['research'])
})

test('the master switch off leaves the step untouched', async (t) => {
  const handlers = mountOn(t, { reinjectSkills: false }, { tokenMeter: lowMeter })
  const session = sessionOf([userSkillEvent('grill-me', 'ASK', 0), summaryEvent('c1', 0, 0, 1)], [1])
  const decision = await step(handlers, session)
  assert.equal(decision.messages.length, 0)
})

test('a body already on the surface is not injected again', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const already = { type: 'user/message', seq: 1, data: { role: 'user', id: 'i1', content: [{ type: 'text', text: block('grill-me', 'ASK') }], source: { kind: 'dsh-adg-compact', form: 'skill-reinvoke', name: 'grill-me' } } }
  const session = sessionOf([userSkillEvent('grill-me', 'ASK', 0), already, summaryEvent('c1', 0, 0, 2)], [1, 2])
  const decision = await step(handlers, session)
  assert.equal(injectedOf(decision).length, 0)
})

test('a skill whose body left the surface stays alone until a fold shadows it', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const events = [userSkillEvent('grill-me', 'ASK', 0)]
  const session = sessionOf(events, [])
  assert.equal(injectedOf(await step(handlers, session)).length, 0, 'no fold has taken the body, so the step leaves it alone')
  events.push(summaryEvent('c1', 0, 0, 1))
  session.surface.nodes = [1]
  assert.deepEqual(injectedOf(await step(handlers, session)).map((m) => m.source.name), ['grill-me'])
})

test('a PTC skill whose run_code result still carries the body is not re-attached before a fold', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const events = [
    { type: 'tool/call', seq: 0, data: { name: 'run_code', callId: 'rc1', arguments: '{}' } },
    { type: 'tool/ptc-dispatch', seq: 1, data: { name: 'skill', arguments: { name: 'bugzilla-resolve' }, isError: false, content: [{ type: 'text', text: block('bugzilla-resolve', 'FILL THE BUG') }], rootCallId: 'rc1' } },
    { type: 'tool/result', seq: 2, data: { message: { role: 'tool', toolCallId: 'rc1', source: { kind: 'tool', callId: 'rc1' }, content: [{ type: 'text', text: 'FILL THE BUG raw body' }] } } },
  ]
  const session = sessionOf(events, [2])
  assert.equal(injectedOf(await step(handlers, session)).length, 0, 'the run_code result is still on the surface: nothing was folded away')
  events.push(summaryEvent('c1', 1, 2, 3))
  session.surface.nodes = [3]
  assert.deepEqual(injectedOf(await step(handlers, session)).map((m) => m.source.name), ['bugzilla-resolve'])
})

test('a PTC skill stays put through a fold that spares its run_code result, and returns once that result is folded too', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const events = [
    { type: 'tool/call', seq: 0, data: { name: 'run_code', callId: 'rc1', arguments: '{}' } },
    { type: 'tool/ptc-dispatch', seq: 1, data: { name: 'skill', arguments: { name: 'bugzilla-resolve' }, isError: false, content: [{ type: 'text', text: block('bugzilla-resolve', 'FILL THE BUG') }], rootCallId: 'rc1' } },
    { type: 'tool/result', seq: 2, data: { message: { role: 'tool', toolCallId: 'rc1', source: { kind: 'tool', callId: 'rc1' }, content: [{ type: 'text', text: 'FILL THE BUG raw body' }] } } },
  ]
  const session = sessionOf(events, [2])
  events.push(summaryEvent('c1', 0, 1, 3, [0, 1]))
  session.surface.nodes = [2, 3]
  assert.equal(injectedOf(await step(handlers, session)).length, 0, 'the fold hull reaches the dispatch, but the run_code result that carries the body is still on the surface')
  events.push(summaryEvent('c2', 2, 3, 4, [2, 3]))
  session.surface.nodes = [4]
  assert.deepEqual(injectedOf(await step(handlers, session)).map((m) => m.source.name), ['bugzilla-resolve'], 'once the carrier is folded away too, the body comes back')
})

test('the live Remote releases a skill from the pre-step splice, a fresh load revives it, and re-ticking restores it', async (t) => {
  const handlers = mountOn(t, {}, { tokenMeter: lowMeter })
  const events = [
    userSkillEvent('release-me', 'OLD BODY', 0),
    userSkillEvent('keep', 'KEEP BODY', 1),
    summaryEvent('c1', 0, 1, 2),
  ]
  const session = sessionOf(events, [2])
  const namesOf = (decision) => injectedOf(decision).map((m) => m.source.name)
  assert.deepEqual(namesOf(await step(handlers, session)).sort(), ['keep', 'release-me'])

  const remote = handlers.provided.adgcSkillRelease
  assert.ok(remote, 'the skill-release Remote was provided')
  const released = await remote.release('skill-int', 'release-me', true)
  assert.deepEqual(released.rows, [
    { name: 'release-me', state: 'released' },
    { name: 'keep', state: 'pending' },
  ])
  assert.deepEqual(namesOf(await step(handlers, session)), ['keep'], 'a released skill leaves the step')

  // A real load at seq === cutoff (3) brings it back with the new body.
  events.push(userSkillEvent('release-me', 'BRAND NEW BODY', 3), summaryEvent('c2', 3, 3, 4))
  session.surface.nodes = [4]
  const revived = await remote.plan('skill-int')
  assert.equal(revived.rows.find((row) => row.name === 'release-me').state, 'pending')
  const carried = injectedOf(await step(handlers, session))
  const fresh = carried.find((m) => m.source.name === 'release-me')
  assert.ok(fresh)
  assert.match(fresh.content[0].text, /BRAND NEW BODY/)
  assert.doesNotMatch(fresh.content[0].text, /OLD BODY/)

  // Release again at the current seq (5), then re-tick: release lifts the waterline.
  const again = await remote.release('skill-int', 'release-me', true)
  assert.equal(again.rows.find((row) => row.name === 'release-me').state, 'released')
  assert.deepEqual(namesOf(await step(handlers, session)), ['keep'])
  const restored = await remote.release('skill-int', 'release-me', false)
  assert.equal(restored.rows.find((row) => row.name === 'release-me').state, 'pending')
  assert.deepEqual(namesOf(await step(handlers, session)).sort(), ['keep', 'release-me'])
})
test('a reminder names the skills still in effect, and drops one the moment it is released', async (t) => {
  const meter = { tokens: 1000, measure: () => ({ totalTokens: meter.tokens }), contextPressure: () => ({ contextWindow: 300000 }) }
  const handlers = mountOn(t, { softGrowthRatio: 0.1, halfForcedRatio: 0, halfForcedCeiling: 0 }, { tokenMeter: meter })
  const session = sessionOf([userSkillEvent('grill-me', 'ASK', 0), userSkillEvent('unslop', 'TIGHTEN', 1)], [0, 1])
  await step(handlers, session) // seeds the growth baseline, silent
  meter.tokens = 31000 // grown 30,000 = T1
  const soft = (await step(handlers, session)).messages.find((m) => m.source && m.source.form === 'soft-notice')
  assert.match(soft.content[0].text, /Skills re-injected after a fold: grill-me, unslop\. Name any you do not need right now in fold's release\. A released skill comes back if it is loaded again\./)

  const remote = handlers.provided.adgcSkillRelease
  await remote.release('skill-int', 'unslop', true)
  meter.tokens = 61000 // the next rung
  const half = (await step(handlers, session)).messages.find((m) => m.source && m.source.form === 'notice')
  assert.match(half.content[0].text, /Reminder 2 \(half-forced\):/)
  assert.match(half.content[0].text, /Skills re-injected after a fold: grill-me\. Name any you do not need right now in fold's release\. A released skill comes back if it is loaded again\./)
  assert.doesNotMatch(half.content[0].text, /unslop/)

  await remote.release('skill-int', 'grill-me', true)
  meter.tokens = 91000
  const forced = (await step(handlers, session)).messages.find((m) => m.source && m.source.form === 'notice')
  assert.match(forced.content[0].text, /Reminder 3 \(forced\):/)
  assert.doesNotMatch(forced.content[0].text, /Skills re-injected after a fold/, 'no names in effect, no sentence')
})

test('with re-injection switched off the reminder names no skills', async (t) => {
  const meter = { tokens: 1000, measure: () => ({ totalTokens: meter.tokens }), contextPressure: () => ({ contextWindow: 300000 }) }
  const handlers = mountOn(t, { softGrowthRatio: 0.1, reinjectSkills: false }, { tokenMeter: meter })
  const session = sessionOf([userSkillEvent('grill-me', 'ASK', 0)], [0])
  await step(handlers, session)
  meter.tokens = 31000
  const soft = (await step(handlers, session)).messages.find((m) => m.source && m.source.form === 'soft-notice')
  assert.match(soft.content[0].text, /Soft reminder 1:/)
  assert.doesNotMatch(soft.content[0].text, /Skills re-injected after a fold/)
})
