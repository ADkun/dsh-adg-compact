import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { apply } from '../index.js'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(pkg, '_tmp')
const seamPath = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-compaction')
assert.equal(
  seamPath.startsWith(join(pkg, 'node_modules', '@deepseek-ai', 'dsh-compaction') + sep),
  true,
  'the compaction seam under test must be the pinned devDependency under plugin/node_modules, not a global host copy: ' + seamPath,
)

/**
 * The compaction engine is a thin adapter: the platform contract on one side,
 * this plugin's one fold path on the other. These tests hold the adapter to the
 * contract - what compactIfNeeded / compactNow / compactRegion write, how a
 * failure is named, and that the log the engine produces is a log the platform
 * reader reopens (the M-1 judgement) - not to the fold itself, which
 * fold-e2e.test.mjs already owns.
 */

function fakeSession(options = {}) {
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
  if (options.settled) {
    log.push({ type: 'step/end', data: { turn: 2, step: 1 } })
    log.push({ type: 'turn/end', data: { turn: 2 } })
  }
  // A crashed run can leave an unmatched start behind: the platform reads it
  // as the compaction lock, and every engine door must refuse to add another.
  if (options.dangling) {
    log.push({ type: 'compaction/start', data: { compactionId: 'adgc-dangling0000000', turn: 2 } })
  }
  // Tool-pairing balance reads event.seq, so every event carries its own.
  const events = log.map((event, seq) => ({ ...event, seq }))
  const surfaceSeqs = [2, 3, 4, 9]
  const appends = []
  let nextSeq = events.length
  const session = {
    id: 'session-engine-test',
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
    append(type, data, opts) {
      // The one door that can be made to fail: a surface that refuses the
      // replacement, which is exactly the post-start failure I15 is about.
      if (options.rejectReplace && opts && opts.surfaceOp && opts.surfaceOp.op === 'replace') {
        throw new Error('the surface refused the replacement')
      }
      const event = { seq: nextSeq, type, data }
      if (opts) event.options = opts
      events.push(event)
      appends.push(event)
      nextSeq += 1
      return { seq: event.seq }
    },
  }
  return { session, appends, events }
}

function msg(role, text) {
  const source = role === 'assistant'
    ? { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }
    : { kind: role === 'system' ? 'system-prompt' : 'user' }
  return { id: role + '-1', role, content: [{ type: 'text', text }], source }
}

// Indexed by log seq; the two foldable messages sit between them.
const TOKENS = [0, 0, 20, 6000, 6000, 0, 0, 0, 0, 20]

/**
 * A meter whose total drops once a compaction has landed, the way a real one
 * does - so a fold that clears the threshold is not chased by a second one.
 */
function fakeMeter(events, total = 12040, tokens = TOKENS) {
  return {
    measure() {
      const folded = events.some((event) => event.type === 'compaction/end')
      return { totalTokens: folded ? 900 : total, nodes: tokens.map((nodeTokens, seq) => ({ seq, tokens: nodeTokens })) }
    },
    estimateMessage() {
      return 60
    },
    contextPressure() {
      return { contextWindow: 100000 }
    },
  }
}

function fakeLlm(seen, options = {}) {
  return {
    async resolveModelInfo() {
      return { context: { contextWindow: 100000 }, defaultMaxTokens: 1024 }
    },
    async *stream(opts) {
      seen.push(opts)
      if (options.empty) {
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      yield { type: 'text-delta', text: 'plan: ' }
      yield { type: 'text-delta', text: 'a rust kernel does the bytes' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

async function mount({ events, meter, llm, config, options_noReflect }) {
  mkdirSync(scratch, { recursive: true })
  const disposers = []
  const tools = new Map()
  const provided = {}
  const ctx = {
    logger: { debug() {} },
    provide(key, service) {
      provided[key] = service
      return () => { delete provided[key] }
    },
    // A cordis context hosts services through reflect.provide; the engine's
    // Service base registers itself there. A context without one cannot host
    // a service at all - the degradation path these tests pin.
    ...(options_noReflect ? {} : { reflect: { provide(key, service) { provided[key] = service } } }),
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
      return disposer
    },
    tools: { register(definition) { tools.set(definition.name, definition); return () => tools.delete(definition.name) } },
    on() {},
    get(service) {
      if (service === 'tokenMeter') return meter
      if (service === 'llm') return llm
      return undefined
    },
    inject() {},
  }
  const archive = mkdtempSync(join(scratch, 'archive-'))
  await apply(ctx, {
    archive,
    protectMessages: 1,
    minFoldTokens: 100,
    thresholdRatio: 0.1,
    retainRatio: 0.03,
    ...config,
  })
  return {
    tools,
    provided,
    engine: provided.compaction,
    archive,
    close: async () => {
      for (const dispose of disposers.reverse()) dispose()
      await new Promise((resolve) => setTimeout(resolve, 50))
      rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    },
  }
}

function agentFor(session, options = {}) {
  return {
    session,
    options: { provider: 'deepseek', model: 'deepseek-chat' },
    runMaintenance: options.runMaintenance || ((fn) => fn(new AbortController().signal)),
  }
}

/** The platform's own log validator, if it is installed next to the CLI. */
async function loadValidator() {
  const candidates = [
    process.env.DSH_INSTALL,
    join(homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@deepseek-ai', 'dsh'),
    join(process.execPath, '..', '..', 'node_modules', '@deepseek-ai', 'dsh'),
  ].filter(Boolean)
  for (const root of candidates) {
    const file = join(root, 'node_modules', '@deepseek-ai', 'dsh-session-format-v3-to-v4', 'lib', 'index.js')
    if (existsSync(file)) return import(pathToFileURL(file).href)
  }
  return undefined
}

function artifact(events) {
  return {
    header: { version: 4, id: 'session-engine-test', createdAt: 1, isSeeded: false, delegationDepth: 0 },
    inheritedEventCount: 0,
    events: events.map((row, seq) => ({
      seq,
      type: row.type,
      data: row.data,
      surfaceOp: row.options ? row.options.surfaceOp : 'append',
      ...(row.options && row.options.sourceEventSeqs ? { sourceEventSeqs: row.options.sourceEventSeqs } : {}),
    })),
  }
}

/** The four events, in the one order the platform accepts (R1). */
function bracket(appends) {
  return appends.map((event) => event.type)
}

test('pressure below the threshold is a no-op that writes nothing', async (t) => {
  const { session, appends, events } = fakeSession()
  const mount_ = await mount({ events, meter: fakeMeter(events, 9000), llm: fakeLlm([]) })
  t.after(mount_.close)
  assert.ok(mount_.engine, 'the engine registers itself as ctx.compaction')

  const result = await mount_.engine.compactIfNeeded(agentFor(session), 'pressure', new AbortController().signal)
  assert.equal(result, null)
  assert.equal(appends.length, 0)
})

test('a stretch below minFoldTokens is a no-op even above the pressure threshold', async (t) => {
  const { session, appends, events } = fakeSession()
  const mount_ = await mount({ events, meter: fakeMeter(events), llm: fakeLlm([]), config: { minFoldTokens: 100000 } })
  t.after(mount_.close)

  const result = await mount_.engine.compactIfNeeded(agentFor(session), 'pressure', new AbortController().signal)
  assert.equal(result, null, 'the planner refused the stretch; the engine folds nothing')
  assert.equal(appends.length, 0)
})

test('pressure above the threshold folds through the one fold path, in platform order', async (t) => {
  const { session, appends, events } = fakeSession()
  const seen = []
  const mount_ = await mount({ events, meter: fakeMeter(events), llm: fakeLlm(seen) })
  t.after(mount_.close)

  const result = await mount_.engine.compactIfNeeded(agentFor(session), 'pressure', new AbortController().signal)
  assert.ok(result, 'the fold landed, so the engine reports the transaction')
  assert.deepEqual(bracket(appends), ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])

  // The transaction record names the same identity and the same seqs the log holds.
  assert.equal(result.compactionId, appends[0].data.compactionId)
  assert.equal(result.startSeq, appends[0].seq)
  assert.equal(result.summarySeq, appends[1].seq)
  assert.equal(result.endSeq, appends[3].seq)
  assert.deepEqual(result.shadowedRange, { start: 3, end: 4 })
  assert.deepEqual(result.shadowedSeqs, [3, 4])
  assert.equal(result.shadowedTokenCount, 12000)
  assert.deepEqual(result.summary, [{ type: 'text', text: 'plan: a rust kernel does the bytes' }])
  assert.equal(appends[1].data.shadowedTokenCount, 12000, 'the pricing event carries the heuristic price (R3/I17)')
  assert.equal(appends[2].options.surfaceOp.op, 'replace')

  // The replacement is a checkpoint note carrying the transaction identity.
  assert.equal(appends[2].data.source.kind, 'compact-checkpoint')
  assert.equal(appends[2].data.source.compactionId, result.compactionId)

  // And the whole log is one the platform reader reopens (M-1).
  const validator = await loadValidator()
  if (!validator) {
    t.skip('the platform validator is not installed next to this CLI')
    return
  }
  const known = new Set(events.map((event) => event.type))
  assert.doesNotThrow(() => validator.assertReleasedV4Relationships(artifact(events), known))
})

test('context-overflow folds even below the pressure threshold', async (t) => {
  const { session, appends, events } = fakeSession()
  const mount_ = await mount({ events, meter: fakeMeter(events, 9000), llm: fakeLlm([]) })
  t.after(mount_.close)

  const result = await mount_.engine.compactIfNeeded(agentFor(session), 'context-overflow', new AbortController().signal)
  assert.ok(result, 'overflow forces a useful reduction below the threshold')
  assert.deepEqual(bracket(appends), ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])
})

test('compactNow returns the full transaction identity, carries the command id, and reopens', async (t) => {
  const { session, appends, events } = fakeSession({ settled: true })
  const mount_ = await mount({ events, meter: fakeMeter(events), llm: fakeLlm([]) })
  t.after(mount_.close)

  const result = await mount_.engine.compactNow(agentFor(session), new AbortController().signal, 'cmd-7')
  assert.ok(result)
  assert.equal(result.sourceCommandId, 'cmd-7')
  assert.equal(result.compactionId, appends[0].data.compactionId)
  for (const event of appends) {
    if (event.type === 'user/message') {
      assert.equal(event.data.source.compactionId, result.compactionId)
      continue
    }
    assert.equal(event.data.compactionId, result.compactionId)
    assert.equal(event.data.sourceCommandId, 'cmd-7')
  }
  assert.equal(appends[2].data.source.sourceCommandId, 'cmd-7')
  assert.equal(appends[0].data.turn, null, 'a settled session names no turn')

  const validator = await loadValidator()
  if (!validator) {
    t.skip('the platform validator is not installed next to this CLI')
    return
  }
  const known = new Set(events.map((event) => event.type))
  assert.doesNotThrow(() => validator.assertReleasedV4Relationships(artifact(events), known))
})

test('a busy agent fails as busy and writes nothing', async (t) => {
  const { session, appends, events } = fakeSession()
  const mount_ = await mount({ events, meter: fakeMeter(events), llm: fakeLlm([]) })
  t.after(mount_.close)

  const agent = agentFor(session, { runMaintenance: () => { throw new Error('the agent is active') } })
  await assert.rejects(
    () => mount_.engine.compactNow(agent, new AbortController().signal),
    (error) => error.name === 'ManualCompactionError' && error.code === 'busy',
  )
  assert.equal(appends.length, 0)
})

test('a failed summary writes no event and is named "summary" (I15, before start)', async (t) => {
  const { session, appends, events } = fakeSession()
  const mount_ = await mount({ events, meter: fakeMeter(events), llm: fakeLlm([], { empty: true }) })
  t.after(mount_.close)

  await assert.rejects(
    () => mount_.engine.compactNow(agentFor(session), new AbortController().signal),
    (error) => error.name === 'ManualCompactionError' && error.code === 'summary',
  )
  assert.equal(appends.length, 0, 'nothing before the start is written (I15)')
})

test('a replacement refused after the start leaves an end carrying the error (I15)', async (t) => {
  const { session, appends, events } = fakeSession()
  const mount_ = await mount({ events, meter: fakeMeter(events), llm: fakeLlm([]), config: {} })
  t.after(mount_.close)
  // The surface refuses the replacement: the failure sits after the start, so
  // the only legal record left is an end carrying the error.

  withRejectingAppend(session)
  await assert.rejects(
    () => mount_.engine.compactNow(agentFor(session), new AbortController().signal),
    (error) => error.name === 'ManualCompactionError' && error.code === 'commit',
  )
  assert.deepEqual(bracket(appends), ['compaction/start', 'compaction/summary', 'compaction/end'])
  assert.match(appends[2].data.error, /refused|changed|smaller|nothing/)
})

function withRejectingAppend(session) {
  const original = session.append
  session.append = (type, data, opts) => {
    if (opts && opts.surfaceOp && opts.surfaceOp.op === 'replace') {
      throw new Error('the surface refused the replacement')
    }
    return original(type, data, opts)
  }
  return session
}


test('a dangling compaction/start locks the session: busy, and nothing is written', async (t) => {
  const { session, appends, events } = fakeSession({ dangling: true })
  const mount_ = await mount({ events, meter: fakeMeter(events), llm: fakeLlm([]) })
  t.after(mount_.close)

  await assert.rejects(
    () => mount_.engine.compactNow(agentFor(session), new AbortController().signal),
    (error) => error.name === 'ManualCompactionError' && error.code === 'busy',
  )
  await assert.rejects(() => mount_.engine.compactIfNeeded(agentFor(session), 'pressure', new AbortController().signal), /open compaction\/start/)
  assert.equal(appends.length, 0, 'a locked session receives no further events')
})

test('compactRegion folds a positionally valid range whose seqs are not monotonic', async (t) => {
  // What a landed replacement leaves behind: a fresh high-seq note sitting at
  // an older surface position. The contract folds by position - start may be
  // numerically GREATER than end - and only a positionally reversed range is
  // refused.
  const note = { id: 'b3333333333', role: 'user', content: [{ type: 'text', text: 'the folded checkpoint (archived as block b3333333333)' }], source: { kind: 'compact-checkpoint', block: 'b3333333333' } }
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'system/message', data: { turn: 1, step: 1, message: msg('system', 'you are a tool') } },
    { type: 'user/message', data: msg('user', 'first question') },
    { type: 'assistant/message', data: { turn: 1, step: 1, message: msg('assistant', 'first answer') } },
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'turn/end', data: { turn: 1 } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'step/start', data: { turn: 2, step: 1 } },
    { type: 'user/message', data: msg('user', 'second question') },
    { type: 'assistant/message', data: { turn: 2, step: 1, message: msg('assistant', 'second answer') } },
    { type: 'step/end', data: { turn: 2, step: 1 } },
    { type: 'turn/end', data: { turn: 2 } },
  ]
  for (let seq = events.length; seq < 20; seq += 1) events.push({ type: 'session/title', data: { title: 'x' } })
  events.push({ type: 'user/message', data: note }) // seq 20: the note that replaced an older position
  events.forEach((event, seq) => { event.seq = seq })
  const appends = []
  let nextSeq = events.length
  const session = {
    id: 'session-odd-surface',
    get seq() { return nextSeq },
    surface: { nodes: [2, 3, 20, 9, 10] }, // position order, not seq order
    eventAt(seq) { return events[seq] },
    deriveEventMessage(event) { return event.data.message || event.data },
    requestHeader() { return { config: { provider: 'deepseek', model: 'deepseek-chat' } } },
    toolHistory() { return undefined },
    append(type, data, opts) {
      const event = { seq: nextSeq, type, data }
      if (opts) event.options = opts
      events.push(event)
      appends.push(event)
      nextSeq += 1
      return { seq: event.seq }
    },
  }
  const tokens = Array.from({ length: 21 }, (_, seq) => 0)
  tokens[2] = 20; tokens[3] = 6000; tokens[20] = 500; tokens[9] = 6000; tokens[10] = 6000
  const mount_ = await mount({ events, meter: fakeMeter(events, 12520, tokens), llm: fakeLlm([]) })
  t.after(mount_.close)

  const result = await mount_.engine.compactRegion(20, 9, agentFor(session))
  assert.deepEqual(result.shadowedRange, { start: 20, end: 9 }, 'start is greater than end, by position this is legal')
  assert.deepEqual(result.shadowedSeqs, [20, 9])
  assert.deepEqual(appends.map((event) => event.type), ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])
})

test('a context that cannot host a service keeps the plugin, minus the engine', async (t) => {
  const { events } = fakeSession()
  const mount_ = await mount({ events, meter: fakeMeter(events), llm: fakeLlm([]), options_noReflect: true })
  t.after(mount_.close)
  assert.equal(mount_.engine, undefined, 'the engine stays out when the service cannot be registered')
  assert.deepEqual([...mount_.tools.keys()].sort(), ['budget', 'delay', 'fold', 'recall', 'stash', 'unfold'], 'the six tools load exactly as before')
})
test('_resolveSpec reports the budgets the engine acts on', async (t) => {
  const { session, events } = fakeSession()
  const mount_ = await mount({ events, meter: fakeMeter(events), llm: fakeLlm([]) })
  t.after(mount_.close)

  const spec = await mount_.engine._resolveSpec(agentFor(session))
  assert.equal(spec.contextWindow, 100000)
  assert.equal(spec.thresholdTokens, 10000)
  assert.equal(spec.retainTokens, Math.floor((100000 - 1024) * 0.03))
})

test('compactRegion folds the named span; a reversed or missing range is refused', async (t) => {
  const { session, appends, events } = fakeSession()
  const mount_ = await mount({ events, meter: fakeMeter(events), llm: fakeLlm([]) })
  t.after(mount_.close)

  const result = await mount_.engine.compactRegion(3, 4, agentFor(session))
  assert.ok(result)
  assert.deepEqual(result.shadowedRange, { start: 3, end: 4 })
  assert.deepEqual(bracket(appends), ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])

  await assert.rejects(() => mount_.engine.compactRegion(4, 3, agentFor(session)), /reversed|malformed/)
  await assert.rejects(() => mount_.engine.compactRegion(999, 1000, agentFor(session)), /not found|no longer|corrupt/i)
})
