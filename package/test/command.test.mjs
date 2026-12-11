import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply } from '../index.js'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(pkg, '_tmp')

// The same short conversation the fold e2e fixture folds: a system head, one
// user/assistant exchange, then a fresh user line held out by the protected tail.
function fakeSession() {
  const log = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'system/message', data: { turn: 1, step: 1, message: msg('system', 'you are a tool') } },
    { type: 'user/message', data: msg('user', 'we need a rust kernel for folding') },
    { type: 'assistant/message', data: { turn: 1, step: 1, message: msg('assistant', 'here is the plan, step by step') } },
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'turn/end', data: { turn: 1 } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'step/start', data: { turn: 2, step: 1 } },
    { type: 'user/message', data: msg('user', 'now write it') },
  ]
  const events = log
  const surfaceSeqs = [2, 3, 4, 9]
  const appends = []
  let nextSeq = events.length
  const session = {
    id: 'session-command',
    get seq() {
      return nextSeq
    },
    surface: { nodes: surfaceSeqs },
    eventAt(seq) {
      return events[seq]
    },
    deriveEventMessage(event) {
      return event.data.message || event.data
    },
    requestHeader() {
      return { config: { provider: 'deepseek', model: 'deepseek-chat' } }
    },
    toolHistory() {
      return undefined
    },
    append(type, data, options) {
      const event = { seq: nextSeq, type, data, options }
      appends.push(event)
      events.push({ type, data })
      nextSeq += 1
      return { seq: event.seq }
    },
  }
  return { session, appends }
}

function msg(role, text) {
  const source = role === 'assistant'
    ? { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }
    : { kind: role === 'system' ? 'system-prompt' : 'user' }
  return { id: role + '-1', role, content: [{ type: 'text', text }], source }
}

// Indexed by log seq; the markers carry none and the two big messages sit between them.
const TOKENS = [0, 0, 20, 6000, 6000, 0, 0, 0, 0, 20]

function fakeMeter() {
  return {
    measure() {
      return { totalTokens: 12040, nodes: TOKENS.map((tokens, seq) => ({ seq, tokens })) }
    },
    estimateMessage() {
      return 60
    },
    contextPressure() {
      return { contextWindow: 100000 }
    },
  }
}

function fakeLlm(seen) {
  return {
    async *stream(options) {
      seen.push(options)
      yield { type: 'text-delta', text: 'plan: ' }
      yield { type: 'text-delta', text: 'a rust kernel does the bytes' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

function fakeLlmThrows() {
  return {
    async *stream() {
      throw new Error('the summariser could not answer')
    },
  }
}

/**
 * Mount the plugin with a live kernel, a fake command registry, and the meter/llm
 * seams the fold needs. The registry mirrors cordis: register returns a disposer,
 * and ctx.inject runs the optional body only when its service is present.
 */
function mount(t, { meter, llm, config } = {}) {
  mkdirSync(scratch, { recursive: true })
  const archive = mkdtempSync(join(scratch, 'command-'))
  const disposers = []
  const registered = new Map()
  const commands = {
    register(definition) {
      registered.set(definition.name, definition)
      return () => registered.delete(definition.name)
    },
  }
  const services = { tokenMeter: meter, llm, commands }
  const ctx = {
    logger: { debug() {} },
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
      return disposer
    },
    tools: { register() { return () => {} } },
    on() {},
    get(key) {
      return services[key]
    },
    inject(deps, callback) {
      const names = Array.isArray(deps) ? deps : Object.keys(deps)
      if (names.some((key) => services[key] === undefined)) return
      const scope = { ...ctx }
      for (const key of names) scope[key] = services[key]
      callback(scope)
    },
  }
  apply(ctx, { archive, protectMessages: 1, ...config })
  t.after(async () => {
    for (const dispose of disposers.reverse()) dispose()
    await new Promise((resolve) => setTimeout(resolve, 50))
    rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return { registered }
}

const invocation = (session, rawInput) => ({
  agent: { session },
  rawInput,
  signal: new AbortController().signal,
  commandId: 'cmd-1',
  attachments: [],
})

test('the registered /hotfold command runs and reports the same way the tool does', async (t) => {
  const { session, appends } = fakeSession()
  const seen = []
  const { registered } = mount(t, { meter: fakeMeter(), llm: fakeLlm(seen) })
  const def = registered.get('hotfold')
  assert.ok(def, 'the command was registered')

  const result = await def.handler(invocation(session, ' keep the API shape '))

  assert.equal(result.kind, 'success')
  assert.match(result.text, /^folded 2 messages \(turn 1\): 12,000 \u2192 60 tokens, original in b[0-9a-f]{10}$/)
  // The command goes through the same four-event bracket as the tool.
  assert.deepEqual(appends.map((event) => event.type), [
    'compaction/start',
    'compaction/summary',
    'user/message',
    'compaction/end',
  ])
  // The text after /hotfold is the focus, and it rides the directive to the model verbatim.
  assert.match(JSON.stringify(seen[0]), /PROTECTED/)
  assert.match(JSON.stringify(seen[0]), /keep the API shape/)
})

test('an empty /hotfold still folds, and sends no focus line', async (t) => {
  const { session } = fakeSession()
  const seen = []
  const { registered } = mount(t, { meter: fakeMeter(), llm: fakeLlm(seen) })
  const result = await registered.get('hotfold').handler(invocation(session, '   '))
  assert.equal(result.kind, 'success')
  assert.match(result.text, /^folded 2 messages/)
  assert.doesNotMatch(JSON.stringify(seen[0]), /PROTECTED/)
})

test('a /hotfold with nothing to fold is a success carrying the reason', async (t) => {
  const { session } = fakeSession()
  // Protecting the whole fixture leaves no foldable span.
  const { registered } = mount(t, { meter: fakeMeter(), llm: fakeLlm([]), config: { protectMessages: 99 } })
  const result = await registered.get('hotfold').handler(invocation(session, ''))
  assert.equal(result.kind, 'success')
  assert.match(result.text, /^nothing folded:/)
})

test('a /hotfold without a live session is an error, not a throw', async (t) => {
  const { registered } = mount(t, { meter: fakeMeter(), llm: fakeLlm([]) })
  const result = await registered.get('hotfold').handler({ agent: {}, rawInput: '', signal: new AbortController().signal })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /live session/)
})

test('a /hotfold whose summary fails is an error, and writes no events', async (t) => {
  const { session, appends } = fakeSession()
  const { registered } = mount(t, { meter: fakeMeter(), llm: fakeLlmThrows() })
  const result = await registered.get('hotfold').handler(invocation(session, ''))
  assert.equal(result.kind, 'error')
  assert.match(result.text, /summariser/)
  assert.equal(appends.length, 0, 'a failed summary leaves the conversation untouched')
})

test('a second /hotfold on the same session is refused while one is in flight', async (t) => {
  const { session } = fakeSession()
  const seen = []
  const { registered } = mount(t, { meter: fakeMeter(), llm: fakeLlm(seen) })
  const def = registered.get('hotfold')
  const [a, b] = await Promise.all([def.handler(invocation(session, '')), def.handler(invocation(session, ''))])
  const kinds = [a.kind, b.kind].sort()
  assert.deepEqual(kinds, ['error', 'success'])
  const refused = a.kind === 'error' ? a : b
  assert.match(refused.text, /already running/)
  assert.equal(seen.length, 1, 'only one summary is paid for')
})

test('the /coldfold command folds through the cold shape, unlike /hotfold', async (t) => {
  // hotfold reuses the session head as the warm prefix, so its first message is the
  // session's own system message.
  const hot = fakeSession()
  const seenHot = []
  const hotMount = mount(t, { meter: fakeMeter(), llm: fakeLlm(seenHot) })
  const hotResult = await hotMount.registered.get('hotfold').handler(invocation(hot.session, ''))
  assert.equal(hotResult.kind, 'success')
  assert.equal(seenHot[0].messages[0].content[0].text, 'you are a tool')

  // coldfold drops the prefix, so its first message is the fold rules as a system
  // prompt, not the session's own head - the whole difference between the two.
  const cold = fakeSession()
  const seenCold = []
  const coldMount = mount(t, { meter: fakeMeter(), llm: fakeLlm(seenCold) })
  const coldResult = await coldMount.registered.get('coldfold').handler(invocation(cold.session, ''))
  assert.equal(coldResult.kind, 'success')
  assert.equal(seenCold[0].messages[0].role, 'system')
  assert.notEqual(seenCold[0].messages[0].content[0].text, 'you are a tool')
})

test('hot and cold folds share one in-flight guard across both commands', async (t) => {
  const { session } = fakeSession()
  const seen = []
  const { registered } = mount(t, { meter: fakeMeter(), llm: fakeLlm(seen) })
  const [a, b] = await Promise.all([
    registered.get('hotfold').handler(invocation(session, '')),
    registered.get('coldfold').handler(invocation(session, '')),
  ])
  assert.deepEqual([a.kind, b.kind].sort(), ['error', 'success'])
  assert.match((a.kind === 'error' ? a : b).text, /already running/)
  assert.equal(seen.length, 1, 'only one summary is paid for across both commands')
})
