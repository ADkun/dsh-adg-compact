import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(pkg, '_tmp')

function fakeContext(disposers, services) {
  const tools = new Map()
  const handlers = new Map()
  const provided = {}
  const ctx = {
    logger: { debug() {} },
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } },
    on(event, handler) { if (!handlers.has(event)) handlers.set(event, handler) },
    get(key) { return services[key] },
    provide(key, service) { provided[key] = service; return () => { delete provided[key] } },
    inject(deps, cb) { const names = Array.isArray(deps) ? deps : Object.keys(deps); if (names.some((k) => services[k] === undefined)) return; const scope = { ...ctx }; for (const k of names) scope[k] = services[k]; cb(scope) },
  }
  return { ctx, tools, handlers, provided }
}
function mountOn(t, config, services) {
  mkdirSync(scratch, { recursive: true })
  const archive = mkdtempSync(join(scratch, 'stash-int-'))
  const disposers = []
  const { ctx, tools, handlers } = fakeContext(disposers, services)
  apply(ctx, { archive, ...config })
  t.after(async () => {
    for (const d of disposers.splice(0).reverse()) d()
    await new Promise((r) => setTimeout(r, 60))
    rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return { tools, handlers }
}
function sessionWith(id, events) {
  return {
    id, header: {}, surface: { nodes: [] },
    get seq() { return events.length },
    eventAt(i) { return events[i] },
    deriveEventMessage(e) { return e.data && e.data.message ? e.data.message : e.data },
    requestHeader() { return { config: { provider: 'p', model: 'm' } } },
    toolHistory() { return undefined },
  }
}
const step = (handlers, session, turn = 1) => handlers.get('agent/pre-step')(
  { agent: { session }, step: turn, turn, messages: [], signal: new AbortController().signal },
  async () => ({ kind: 'enter', messages: [] }),
)
const meter = { measure: () => ({ totalTokens: 1000 }), contextPressure: () => ({ contextWindow: 100000 }) }

test('the stash tool saves; a fold after it splices the text back verbatim; the copy landing consumes it', async (t) => {
  const { tools, handlers } = mountOn(t, {}, { tokenMeter: meter })
  const events = []
  const session = sessionWith('stash-int-1', events)
  const saved = await tools.get('stash').execute({ content: 'the exact important text' }, { agent: { session }, signal: new AbortController().signal })
  assert.equal(saved.stored, true)
  assert.equal(saved.cleared, false)
  assert.equal(saved.chars, 24)

  // Before any fold, the step is untouched.
  const before = await step(handlers, session)
  assert.equal(before.messages.filter((m) => m.source && m.source.form === 'stash-reinvoke').length, 0)

  // A fold lands after the save -> the stash is spliced back, verbatim.
  events.push({ type: 'compaction/summary', seq: 0, data: { compactionId: 'c', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [] } })
  const spliced = await step(handlers, session)
  const injected = spliced.messages.filter((m) => m.source && m.source.form === 'stash-reinvoke')
  assert.equal(injected.length, 1)
  assert.equal(injected[0].content[0].text, 'Important info you stashed before the fold:\n\nthe exact important text')

  // The copy lands on the surface (it becomes a real user message). The next step
  // consumes the row - one-shot - and splices nothing more.
  events.push({ type: 'user/message', seq: 1, data: { message: injected[0] } })
  session.surface.nodes.push(1)
  const after = await step(handlers, session, 2)
  assert.equal(after.messages.filter((m) => m.source && m.source.form === 'stash-reinvoke').length, 0)
})

test('an empty string clears the stash so it is never carried', async (t) => {
  const { tools, handlers } = mountOn(t, {}, { tokenMeter: meter })
  const events = []
  const session = sessionWith('stash-int-2', events)
  await tools.get('stash').execute({ content: 'draft text' }, { agent: { session }, signal: new AbortController().signal })
  const cleared = await tools.get('stash').execute({ content: '' }, { agent: { session }, signal: new AbortController().signal })
  assert.deepEqual(cleared, { stored: false, cleared: true, chars: 0 })
  events.push({ type: 'compaction/summary', seq: 0, data: { compactionId: 'c', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [] } })
  const d = await step(handlers, session)
  assert.equal(d.messages.filter((m) => m.source && m.source.form === 'stash-reinvoke').length, 0)
})

test('a large stash survives a plugin reload and is still carried back', async (t) => {
  mkdirSync(scratch, { recursive: true })
  const archive = mkdtempSync(join(scratch, 'stash-int-reload-'))
  const big = 'IMPORTANT ' + 'x'.repeat(70000)

  // First mount: save a large stash, then tear the plugin down (a reload). The archive,
  // and the stash row in it, stay on disk.
  const d1 = []
  const c1 = fakeContext(d1, { tokenMeter: meter })
  apply(c1.ctx, { archive })
  const events = []
  const saved = await c1.tools.get('stash').execute({ content: big }, { agent: { session: sessionWith('stash-int-big', events) }, signal: new AbortController().signal })
  assert.equal(saved.stored, true)
  for (const dispose of d1.splice(0).reverse()) dispose()
  await new Promise((r) => setTimeout(r, 80))

  // Second mount on the SAME archive: the large row must read back (payload path) and be
  // carried after a fold - the exact scenario that silently lost it before the fix.
  const d2 = []
  const c2 = fakeContext(d2, { tokenMeter: meter })
  apply(c2.ctx, { archive })
  t.after(async () => { for (const dispose of d2.splice(0).reverse()) dispose(); await new Promise((r) => setTimeout(r, 60)); rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })
  const session2 = sessionWith('stash-int-big', events)
  events.push({ type: 'compaction/summary', seq: 0, data: { compactionId: 'c', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [] } })
  const d = await step(c2.handlers, session2)
  const injected = d.messages.filter((m) => m.source && m.source.form === 'stash-reinvoke')
  assert.equal(injected.length, 1, 'the large stash is read back from disk and carried after a reload')
  assert.equal(injected[0].content[0].text, 'Important info you stashed before the fold:\n\n' + big)
})
