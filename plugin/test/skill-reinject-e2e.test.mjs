import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(pkg, '_tmp')
const block = (name, body) => '<skill_content name="' + name + '">\n<skill_instructions>\n' + body + '\n</skill_instructions>\n</skill_content>'
const msg = (role, text) => ({ id: role + '-x', role, content: [{ type: 'text', text }], source: { kind: role === 'system' ? 'system-prompt' : role === 'assistant' ? 'model' : 'user' } })

function mount({ meter, llm }) {
  mkdirSync(scratch, { recursive: true })
  const disposers = []
  const tools = new Map()
  const handlers = new Map()
  const provided = {}
  const ctx = {
    logger: { debug() {} },
    provide(key, service) { provided[key] = service; return () => { delete provided[key] } },
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } },
    on(event, handler) { if (!handlers.has(event)) handlers.set(event, handler) },
    get(service) { if (service === 'tokenMeter') return meter; if (service === 'llm') return llm; return Object.prototype.hasOwnProperty.call(provided, service) ? provided[service] : undefined },
    inject() {},
  }
  const archive = mkdtempSync(join(scratch, 'skill-e2e-'))
  apply(ctx, { archive, protectMessages: 1 })
  return { tools, handlers, provided, close: async () => { for (const d of disposers.reverse()) d(); await new Promise((r) => setTimeout(r, 50)); rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) } }
}

// kind 'user' -> a user /skill invocation; 'ptc' -> a model tool/ptc-dispatch (run_code) load.
function skillSession(kind, skillName, body) {
  const skillEvent = kind === 'user'
    ? { type: 'user/message', data: { role: 'user', id: 'skill-1', content: [{ type: 'text', text: block(skillName, body) }], source: { kind: 'skill-invocation', name: skillName, form: 'instructions' } } }
    : { type: 'tool/ptc-dispatch', data: { name: 'skill', arguments: { name: skillName }, isError: false, content: [{ type: 'text', text: block(skillName, body) }] } }
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'system/message', data: { turn: 1, step: 1, message: msg('system', 'you are a tool') } },
    { type: 'user/message', data: msg('user', 'we need a rust kernel for folding') },
    skillEvent,
    { type: 'assistant/message', data: { turn: 1, step: 1, message: msg('assistant', 'here is the plan, step by step, long enough to fold') } },
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'turn/end', data: { turn: 1 } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'step/start', data: { turn: 2, step: 1 } },
    { type: 'user/message', data: msg('user', 'now write it') },
    { type: 'step/end', data: { turn: 2, step: 1 } },
    { type: 'turn/end', data: { turn: 2 } },
  ]
  const surface = kind === 'user' ? [2, 3, 4, 5, 10] : [2, 3, 5, 10]
  const TOKENS = { 2: 20, 3: 6000, 4: 6000, 5: 6000, 10: 20 }
  const appends = []
  let nextSeq = events.length
  const session = {
    id: 'skill-e2e-' + kind, header: {},
    surface: { nodes: surface.slice() },
    get seq() { return nextSeq },
    eventAt(seq) { return events[seq] },
    deriveEventMessage(e) { return e.data && e.data.message ? e.data.message : e.data },
    requestHeader() { return { config: { provider: 'deepseek', model: 'deepseek-chat' } } },
    toolHistory() { return undefined },
    append(type, data, options) {
      const event = { seq: nextSeq, type, data, options }
      appends.push(event)
      events.push({ seq: nextSeq, type, data })
      const op = options && options.surfaceOp
      if (op && op.op === 'append') session.surface.nodes.push(nextSeq)
      else if (op && op.op === 'replace') { session.surface.nodes = session.surface.nodes.filter((s) => s < op.startSeq || s > op.endSeq); session.surface.nodes.push(nextSeq) }
      nextSeq += 1
      return { seq: event.seq }
    },
  }
  const meter = {
    measure() { return { totalTokens: 26000, nodes: Object.entries(TOKENS).map(([seq, tokens]) => ({ seq: Number(seq), tokens })) } },
    estimateMessage() { return 60 },
    contextPressure() { return { contextWindow: 200000 } },
  }
  return { session, appends, meter }
}

test('a REAL fold over a skill invocation re-injects it on the very next pre-step', async (t) => {
  const { session, appends, meter } = skillSession('user', 'grill-me', 'ASK QUESTIONS RELENTLESSLY')
  const llm = { async *stream(options) { yield { type: 'text-delta', text: 'plan: grill the user' }; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const m = mount({ meter, llm }); t.after(m.close)
  const folded = await m.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(folded.status, 'folded')
  const summary = appends.find((e) => e.type === 'compaction/summary')
  assert.ok(summary && summary.data.shadowedRange)
  assert.ok(summary.data.shadowedSeqs.includes(4), 'the skill-invocation event is inside the folded span')
  assert.equal(session.surface.nodes.includes(4), false, 'the fold removed the skill from the surface')
  const decision = await m.handlers.get('agent/pre-step')({ agent: { session }, step: 2, turn: 2, messages: [], signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  const injected = decision.messages.filter((x) => x.source && x.source.form === 'skill-reinvoke')
  assert.equal(injected.length, 1)
  assert.equal(injected[0].source.name, 'grill-me')
  assert.match(injected[0].content[0].text, /ASK QUESTIONS RELENTLESSLY/)
})

test('a REAL fold over a PTC skill dispatch re-injects it on the next pre-step', async (t) => {
  const { session, appends, meter } = skillSession('ptc', 'research', 'FIND PRIMARY SOURCES')
  const llm = { async *stream(options) { yield { type: 'text-delta', text: 'plan: research' }; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const m = mount({ meter, llm }); t.after(m.close)
  const folded = await m.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(folded.status, 'folded')
  const summary = appends.find((e) => e.type === 'compaction/summary')
  const range = summary.data.shadowedRange
  assert.ok(range.start <= 4 && 4 <= range.end, 'the ptc-dispatch event sits inside the folded seq range')
  const decision = await m.handlers.get('agent/pre-step')({ agent: { session }, step: 2, turn: 2, messages: [], signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  const injected = decision.messages.filter((x) => x.source && x.source.form === 'skill-reinvoke')
  assert.equal(injected.length, 1)
  assert.equal(injected[0].source.name, 'research')
  assert.match(injected[0].content[0].text, /FIND PRIMARY SOURCES/)
})

test("fold release names stop re-attachment on the next pre-step, and unknown names are reported", async (t) => {
  const { session, appends, meter } = skillSession('user', 'grill-me', 'ASK QUESTIONS RELENTLESSLY')
  const llm = { async *stream() { yield { type: 'text-delta', text: 'plan: grill the user' }; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const m = mount({ meter, llm }); t.after(m.close)
  const fold = m.tools.get('fold')
  const folded = await fold.execute({ release: ['grill-me', 'ghost-skill'] }, { agent: { session }, signal: new AbortController().signal })
  assert.equal(folded.status, 'folded')
  assert.deepEqual(folded.released, ['grill-me'])
  assert.deepEqual(folded.ignored, ['ghost-skill'])
  const rendered = fold.output.render({}, folded)[0].text
  assert.match(rendered, /Stopped re-attaching: grill-me\./)
  assert.match(rendered, /Not released, ignored: ghost-skill\./)
  const decision = await m.handlers.get('agent/pre-step')({ agent: { session }, step: 2, turn: 2, messages: [], signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  const injected = decision.messages.filter((x) => x.source && x.source.form === 'skill-reinvoke')
  assert.equal(injected.length, 0, 'a released skill is not re-attached after the fold')
  const summary = appends.find((e) => e.type === 'compaction/summary')
  assert.ok(summary)
})

test('a fold that fails still records the names it was asked to release', async (t) => {
  const { session, meter } = skillSession('user', 'grill-me', 'ASK QUESTIONS RELENTLESSLY')
  const llm = { async *stream() { throw new Error('summary model down') } }
  const m = mount({ meter, llm }); t.after(m.close)
  // One pre-step first: it is what registers the live session the Remote resolves by id.
  await m.handlers.get('agent/pre-step')({ agent: { session }, step: 2, turn: 2, messages: [], signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  const fold = m.tools.get('fold')
  await assert.rejects(() => fold.execute({ release: ['grill-me'] }, { agent: { session }, signal: new AbortController().signal }))
  const plan = await m.provided.adgcSkillRelease.plan(session.id)
  assert.equal(plan.rows.find((row) => row.name === 'grill-me').state, 'released')
})
