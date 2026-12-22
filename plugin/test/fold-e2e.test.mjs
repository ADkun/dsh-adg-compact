import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

import { apply } from '../index.js'
import { Kernel } from '../lib/kernel.mjs'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(pkg, '_tmp')

/**
 * A session that records what it is handed.
 *
 * The point of this file is the platform contract, not this plugin's taste: the
 * pricing event must come first, the replacement must sit immediately after it,
 * and the replacement must name every node it shadows.
 */
function fakeSession(options = {}) {
  // The log is shaped like a real one: a turn opens with turn/start and step/start,
  // a user message *is* its own data, and the two model-authored kinds wrap their
  // message beside the turn and step they belong to.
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
  // A settled log: every turn, including the newest, has already closed. This is the
  // state a fold command runs in when typed at rest, and the compaction it writes must name no
  // turn - not the last turn number.
  if (options.settled) {
    log.push({ type: 'step/end', data: { turn: 2, step: 1 } })
    log.push({ type: 'turn/end', data: { turn: 2 } })
  }
  const events = log
  const surfaceSeqs = [2, 3, 4, 9]
  const appends = []
  let nextSeq = events.length
  const session = {
    id: 'session-test',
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
  return { session, appends, events }
}

function msg(role, text) {
  const source = role === 'assistant'
    ? { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }
    : { kind: role === 'system' ? 'system-prompt' : 'user' }
  return { id: role + '-1', role, content: [{ type: 'text', text }], source }
}

// Indexed by log seq: the markers carry none, and the two big messages sit
// between them. (Surface seqs are 2, 3, 4 and 9.)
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

function mount({ meter, llm, config, services = {} }) {
  mkdirSync(scratch, { recursive: true })
  const disposers = []
  const tools = new Map()
  const handlers = new Map()
  const provided = {}
  const ctx = {
    logger: { debug() {} },
    provide(key, service) {
      provided[key] = service
      return () => { delete provided[key] }
    },
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
      return disposer
    },
    tools: { register(definition) { tools.set(definition.name, definition); return () => tools.delete(definition.name) } },
    // First registration wins: the plugin registers two pre-step listeners (the reminder,
    // then the instruction diff), and the folds these tests drive are the reminder's.
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, handler)
    },
    get(service) {
      if (service === 'tokenMeter') return meter
      if (service === 'llm') return llm
      if (Object.prototype.hasOwnProperty.call(services, service)) return services[service]
      return undefined
    },
    // This fixture composes no command registry, so the plugin's optional fold commands
    // stay out and these tests stay about the tool and the log contract.
    inject() {},
  }
  const archive = mkdtempSync(join(scratch, 'archive-'))
  // The fixture is four nodes long; these tests pin the protected tail to one
  // message rather than lean on the shipped default, which is what keeps the span
  // below foldable.
  apply(ctx, { archive, protectMessages: 1, ...config })
  return {
    tools,
    handlers,
    provided,
    archive,
    close: async () => {
      for (const dispose of disposers.reverse()) dispose()
      // Windows holds the child's SQLite handle for a moment after the kill.
      await new Promise((resolve) => setTimeout(resolve, 50))
      rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    },
  }
}

/**
 * The platform's own log validator, if it is installed next to the running CLI.
 *
 * Not vendored: the point of the check is that the *shipped* reader accepts the
 * log this plugin writes, and a copy would keep passing after the real one moved.
 */
async function loadValidator() {
  const candidates = [
    process.env.DSH_INSTALL,
    join(homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@deepseek-ai', 'dsh'),
    join(process.execPath, '..', '..', 'node_modules', '@deepseek-ai', 'dsh'),
    join(process.execPath, '..', '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh'),
  ].filter(Boolean)
  for (const root of candidates) {
    const file = join(root, 'node_modules', '@deepseek-ai', 'dsh-session-format-v3-to-v4', 'lib', 'index.js')
    if (existsSync(file)) return import(pathToFileURL(file).href)
  }
  return undefined
}

test('every tool hands the model only the keys its output contract declares', async (t) => {
  const { session } = fakeSession()
  const mount_ = mount({ meter: fakeMeter(), llm: fakeLlm([]) })
  t.after(mount_.close)
  const exec = { agent: { session }, signal: new AbortController().signal }
  // Drive each tool once against a real fold: the archive block the fold writes is what
  // unfold and recall read back, and budget prices the same surface. If any tool hands out
  // a key its output.schema does not declare, the host would reject the call - this asserts
  // none does, for the four tools this test drives, through the one boundary.
  const folded = await mount_.tools.get('fold').execute({}, exec)
  const values = [
    ['fold', folded],
    ['unfold', await mount_.tools.get('unfold').execute({ block: folded.block }, exec)],
    ['recall', await mount_.tools.get('recall').execute({ query: 'user' }, exec)],
    ['budget', await mount_.tools.get('budget').execute({}, exec)],
  ]
  for (const [name, value] of values) {
    const declared = mount_.tools.get(name).output.schema.properties
    for (const key of Object.keys(value)) {
      assert.ok(declared[key], name + ' returned an undeclared key: ' + key)
    }
  }
})

test('a host whose meter cannot price a message still counts the fold, and books no saving', async (t) => {
  // A meter that can say how big the surface is but not what one message costs:
  // the fold itself still has numbers (from the surface), yet the ledger must not
  // turn a character guess into a saving it cannot measure (I38).
  const priced = fakeMeter()
  const meter = { measure: priced.measure, contextPressure: priced.contextPressure }
  const { session } = fakeSession()
  const mount_ = mount({ meter, llm: fakeLlm([]) })
  t.after(mount_.close)

  const value = await mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(value.status, 'folded')
  const record = (await mount_.provided.adgcStats.latest()).sessions['session-test']
  assert.equal(record.folds, 1, 'the fold happened, so it is counted')
  assert.equal(record.foldSaved, 0, 'a saving the meter could not price is 0, not a guess from another ruler')
})

test('a fold prices its span, then replaces it', async (t) => {
  const { session, appends } = fakeSession()
  const seen = []
  const mount_ = mount({ meter: fakeMeter(), llm: fakeLlm(seen) })
  t.after(mount_.close)

  const value = await mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })

  assert.equal(value.status, 'folded')
  assert.equal(value.from_turn, 1)
  assert.equal(value.to_turn, 1)
  assert.equal(value.messages, 2)
  assert.equal(value.before, 12000)
  assert.equal(value.after, 60)
  assert.match(value.block, /^b[0-9a-f]{10}$/)

  // The value the tool returns must fit its declared output contract
  // (additionalProperties: false): every key is a declared property, and none of the
  // internal transaction record (compactionId, *Seq, shadowed*, summary) leaks out. The
  // host validates tool results against this schema, so a mismatch fails the whole call
  // even though the fold landed - the bug this test locks shut.
  const declared = mount_.tools.get('fold').output.schema.properties
  for (const key of Object.keys(value)) {
    assert.ok(declared[key], 'the fold tool returned an undeclared key: ' + key)
  }
  assert.equal(value.compactionId, undefined)
  assert.equal(value.summary, undefined)
  assert.equal(value.shadowedSeqs, undefined)

  // A compaction is a bracket: start, summary, replacement, end. The platform
  // refuses to reload a log whose summary has no start before it.
  assert.deepEqual(appends.map((event) => event.type), [
    'compaction/start',
    'compaction/summary',
    'user/message',
    'compaction/end',
  ])
  // The system head is never rewritten: only a `system/message` may do that, and a
  // fold writes none.
  assert.equal(appends.some((event) => event.type === 'system/message'), false)
  const [start, summary, replacement, end] = appends

  assert.equal(start.data.compactionId, summary.data.compactionId)
  assert.equal(start.data.turn, 2)
  assert.equal(end.data.compactionId, summary.data.compactionId)
  assert.equal(end.data.turn, 2)
  assert.equal(end.data.error, undefined)

  assert.equal(summary.type, 'compaction/summary')
  assert.equal(summary.data.compactionId.length > 0, true)
  // The span starts at the user message: the system head is never part of a fold.
  assert.deepEqual(summary.data.shadowedRange, { start: 3, end: 4 })
  assert.deepEqual(summary.data.shadowedSeqs, [3, 4])
  assert.equal(summary.data.shadowedTokenCount, 12000)
  assert.equal(summary.data.maxTokens, 6000)
  assert.equal(summary.data.provider, 'deepseek')
  assert.equal(summary.data.model, 'deepseek-chat')
  assert.equal(summary.data.llmStreamCall, true)
  assert.deepEqual(summary.data.summary, [{ type: 'text', text: 'plan: a rust kernel does the bytes' }])
  // This fake provider reports no usage, so the platform's optional field is simply
  // absent - never a fabricated zero.
  assert.equal('usage' in summary.data, false)

  assert.equal(replacement.type, 'user/message')
  assert.deepEqual(replacement.options.surfaceOp, { op: 'replace', startSeq: 3, endSeq: 4 })
  assert.deepEqual(replacement.options.sourceEventSeqs, [summary.seq, 3, 4])
  assert.equal(replacement.data.source.kind, 'compact-checkpoint')
  assert.equal(replacement.data.source.compactionId, summary.data.compactionId)
  assert.match(replacement.data.content[0].text, /context folded - turns 1-1 - 2 messages became this note/)
  assert.match(replacement.data.content[0].text, new RegExp('block ' + value.block + ' \\(\\d+ lines\\)'))
  assert.match(replacement.data.content[0].text, /a rust kernel does the bytes/)

  // A warm fold reuses the session's own request: same head, same messages, so
  // the provider serves the prefix from its cache instead of charging for it
  // again. Only the trailing ask is new.
  assert.equal(seen.length, 1)
  assert.equal(seen[0].purpose, 'compaction')
  assert.equal(seen[0].provider, 'deepseek')
  assert.equal(seen[0].model, 'deepseek-chat')
  // The cap is the configured share of the span (default 50%).
  assert.equal(seen[0].maxTokens, 6000)
  assert.equal(seen[0].messages[0].role, 'system')
  // The head is the session's own, verbatim - that is the cache hit.
  assert.equal(seen[0].messages[0].content[0].text, 'you are a tool')
  assert.deepEqual(seen[0].messages.slice(0, 3).map((message) => message.role), ['system', 'user', 'assistant'])
  // An empty toolHistory is not a declaration; when the session declares tools
  // they travel too, because the tool block sits in front of the messages.
  assert.equal('tools' in seen[0], false)
  assert.equal('toolHistory' in seen[0], false)
  // The rules ride the trailing message, not a system prompt: replacing the head
  // would move the prefix off the one the provider cached.
  const last = seen[0].messages[seen[0].messages.length - 1]
  assert.equal(last.role, 'user')
  assert.match(last.content[0].text, /fold one stretch of a live conversation/)
  assert.match(last.content[0].text, /Write in English/)
  assert.doesNotMatch(last.content[0].text, /Aim for/)
  // And the ask says which stretch, because the whole session is in the request.
  assert.match(last.content[0].text, /the last 2 messages above/)
  assert.match(last.content[0].text, /\u201cwe need a rust kernel for folding\u201d/)
  assert.match(last.content[0].text, /Fold that stretch into the note your instructions describe\.$/)
  assert.doesNotMatch(last.content[0].text, /you are a tool/)
})

test('a folded image keeps a readable path in the archive and the note maps its citation to that line', async (t) => {
  const { session, appends, events } = fakeSession()
  const id = 'sha256:' + 'ab'.repeat(32)
  const image = { type: 'image', attachment: { attachmentId: id, mediaType: 'image/png', width: 640, height: 480, bytes: 1234 } }
  events[3].data.content = [{ type: 'text', text: 'look at this screenshot' }, image]
  const seen = []
  const llm = {
    async *stream(options) {
      seen.push(options)
      yield { type: 'text-delta', text: 'The button is misaligned (see [image: ' + id + ']). Ignore [image: deadbeef].' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const path = 'C:\\work\\img\\ab.png'
  const services = {
    attachments: { imageHostPath: (ref) => ref === image.attachment ? 'C:\\host\\attachments\\ab\\object' : undefined },
    fs: { processPathFromHostPath: (host) => host === 'C:\\host\\attachments\\ab\\object' ? path : undefined },
  }
  const mount_ = mount({ meter: fakeMeter(), llm, services })
  t.after(mount_.close)
  const exec = { agent: { session }, signal: new AbortController().signal }
  const value = await mount_.tools.get('fold').execute({}, exec)
  assert.equal(value.status, 'folded')
  // The warm request carried the real image block to the summary model.
  assert.ok(seen[0].messages.some((message) => Array.isArray(message.content) && message.content.some((block) => block.type === 'image')))

  const unfolded = await mount_.tools.get('unfold').execute({ block: value.block }, exec)
  const archiveLines = unfolded.text.split('\n')
  const at = archiveLines.findIndex((line) => line.includes(id))
  assert.ok(at >= 0, unfolded.text)
  const lineNo = (unfolded.from_line || 1) + at
  assert.ok(archiveLines[at].includes('[image png 640x480 · ' + id + ' · path "' + path + '"]'), archiveLines[at])

  const replacement = appends.find((event) => event.type === 'user/message')
  const text = replacement.data.content[0].text
  assert.match(text, /\[image 1\]/)
  assert.doesNotMatch(text, /deadbeef/)
  assert.match(text, new RegExp('Images the note refers to:\\n1\\) archive line ' + lineNo + ' · user message "look at this screenshot" · path "C:\\\\work\\\\img\\\\ab\\.png"'))
})

test('the fold leaves its cost in the log and a record the banner can read', async (t) => {
  const { session, appends } = fakeSession()
  const usage = { inputTokens: 120, cacheReadTokens: 11880, cacheWriteTokens: 0, outputTokens: 34 }
  const llm = {
    async *stream() {
      yield { type: 'usage', usage }
      yield { type: 'text-delta', text: 'plan: ' }
      yield { type: 'text-delta', text: 'a rust kernel does the bytes' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const mount_ = mount({ meter: fakeMeter(), llm })
  t.after(mount_.close)

  const value = await mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(value.status, 'folded')

  // The platform's own usage field on compaction/summary: the request's cost
  // belongs in the log, where the UI and the usage projection can find it.
  const summary = appends.find((event) => event.type === 'compaction/summary')
  assert.deepEqual(summary.data.usage, usage)

  // And the banner reads back the same fold through the Remote method's shape.
  const table = mount_.provided.adgcNews.latest()
  assert.equal(typeof table, 'object')
  const record = table.sessions['session-test']
  assert.equal(record.phase, 'done')
  assert.equal(record.outcome, 'folded')
  assert.equal(record.messages, 2)
  assert.equal(record.before, 12000)
  assert.equal(record.after, 60)
  assert.equal(record.block, value.block)
  assert.equal(record.model, 'deepseek/deepseek-chat')
  assert.equal(record.warm, true)
  assert.deepEqual(record.usage, usage)
  assert.deepEqual(record.turns, [1, 1])
  assert.ok(record.endedAt >= record.startedAt)

  // The ledger behind the composer strip takes the same fold, with the numbers the
  // banner just reported: one fold, and what it took out of the spanned text.
  const counted = (await mount_.provided.adgcStats.latest()).sessions['session-test']
  assert.equal(counted.folds, 1)
  assert.equal(counted.foldSaved, 12000 - 60)
  assert.equal(counted.slims, 0)
})

test('a real fold persists the baseline, and a resumed session continues from it', async (t) => {
  const { session } = fakeSession()
  const readings = { tokens: 12040 }
  const base = fakeMeter()
  const meter = {
    ...base,
    measure: () => ({ ...base.measure(), totalTokens: readings.tokens }),
  }
  const m = mount({ meter, llm: fakeLlm([]), config: { softGrowthRatio: 0.2 } })
  t.after(m.close)
  const folded = await m.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(folded.status, 'folded')
  // A fresh process keeps the archive but loses the in-memory cache. The post-fold
  // baseline (12040) is read back, so 20k of new growth crosses the 20% threshold of
  // this 100k window and the notice appears; a zero baseline would have reset growth.
  readings.tokens = 12040 + 20000
  const decision = await m.handlers.get('agent/pre-step')(
    { agent: { session: { id: 'session-test' } }, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages: [] }),
  )
  assert.equal(decision.messages.length, 1, 'the folded baseline survives into the next process')
})

test('a fold clears the soft reminder state, so the next one is Soft reminder 1 again', async (t) => {
  const { session } = fakeSession()
  const readings = { tokens: 12040 }
  const base = fakeMeter()
  const meter = { ...base, measure: () => ({ ...base.measure(), totalTokens: readings.tokens }) }
  const m = mount({ meter, llm: fakeLlm([]), config: { minFoldTokens: 300, softGrowthRatio: 0.01 } })
  t.after(m.close)
  const preStep = m.handlers.get('agent/pre-step')
  const step = () => preStep({ agent: { session }, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  await step() // seed baseline at 12,040
  readings.tokens = 12040 + 1500 // grown 1,500 >= soft first threshold (1% of 100k = 1,000)
  assert.match((await step()).messages[0].content[0].text, /Soft reminder 1:/)
  const folded = await m.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(folded.status, 'folded')
  readings.tokens = readings.tokens + 1500 // grow again past the soft threshold from the reset baseline
  assert.match((await step()).messages[0].content[0].text, /Soft reminder 1:/, 'the fold cleared soft state and the baseline, so the count restarts at 1')
})

test('a fold that settled high self-heals: a warm session re-anchors down and reminds on time', async (t) => {
  const { session } = fakeSession()
  const readings = { tokens: 83699 } // the inflated settle the fold leaves behind
  const base = fakeMeter()
  const meter = { ...base, measure: () => ({ ...base.measure(), totalTokens: readings.tokens }) }
  const m = mount({ meter, llm: fakeLlm([]), config: { softGrowthRatio: 0.2 } })
  t.after(m.close)
  const folded = await m.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(folded.status, 'folded')
  // Same mount, same session object: the in-memory cache is warm, so only the new
  // downward re-anchor in ensureGrowthState can correct the inflated 83,699 settle.
  // The threshold here is 20% of the 100k window = 20,000.
  const preStep = m.handlers.get('agent/pre-step')
  const step = () => preStep({ agent: { session }, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  readings.tokens = 26000 // the real post-fold remainder: a drop below the anchor
  assert.deepEqual((await step()).messages, [], 'the re-anchor is silent')
  readings.tokens = 26000 + 20000 - 1
  assert.deepEqual((await step()).messages, [], 'not yet: it counts from 26,000')
  readings.tokens = 26000 + 20000
  assert.equal((await step()).messages.length, 1, 'reminds at 26,000 + 20k, not 83,699 + 20k')
})

test('a non-default summary budget flows into the request and the event', async (t) => {
  const { session, appends } = fakeSession()
  const seen = []
  const mount_ = mount({ meter: fakeMeter(), llm: fakeLlm(seen), config: { summaryBudgetPercent: 20 } })
  t.after(mount_.close)

  const value = await mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(value.status, 'folded')
  assert.equal(value.before, 12000)
  // 20% of 12000, not the 50% default: proves cfg.summaryBudgetPercent is really read.
  assert.equal(seen[0].maxTokens, 2400)
  const summary = appends.find((event) => event.type === 'compaction/summary')
  assert.equal(summary.data.maxTokens, 2400)
})

test('the focus line rides at the end of the summarising request, not in its system prompt', async (t) => {
  const { session } = fakeSession()
  const seen = []
  const mount_ = mount({ meter: fakeMeter(), llm: fakeLlm(seen) })
  t.after(mount_.close)

  await mount_.tools.get('fold').execute({ focus: 'keep the kernel decisions' }, { agent: { session }, signal: new AbortController().signal })

  const messages = seen[0].messages
  const last = messages[messages.length - 1]
  assert.equal(last.role, 'user')
  assert.match(last.content[0].text, /PROTECTED — the caller insists on keeping: keep the kernel decisions$/)
  for (const message of messages.slice(0, -1)) {
    assert.doesNotMatch(message.content[0].text, /keep the kernel decisions/)
  }
})

test('nothing is written when the span is too small', async (t) => {
  const { session, appends } = fakeSession()
  const mount_ = mount({
    meter: { measure: () => ({ totalTokens: 100, nodes: TOKENS.map((_, seq) => ({ seq, tokens: 10 })) }), estimateMessage: () => 5, contextPressure: () => ({}) },
    llm: { async *stream() { throw new Error('must not be called') } },
  })
  t.after(mount_.close)

  const value = await mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(value.status, 'deferred')
  assert.equal(value.reason, 'too_small')
  assert.match(value.detail, /short of the minimum/)
  assert.equal(appends.length, 0)
  // The read-only budget view reads the same plan and must say the same thing, with no
  // phantom count and the refusal's own words.
  const view = await mount_.tools.get('budget').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(view.foldable_tokens, 0)
  assert.equal(view.foldable_messages, 0)
  assert.match(view.foldable_reason, /short of the minimum/)
  // A fold that did not land is not a fold: the ledger has nothing to show, so the
  // strip stays hidden rather than advertising a saving that never happened.
  assert.deepEqual((await mount_.provided.adgcStats.latest()).sessions, {})
})

test('nothing is written when the note would not be smaller', async (t) => {
  const { session, appends } = fakeSession()
  const mount_ = mount({
    meter: {
      measure: () => ({ totalTokens: 12040, nodes: TOKENS.map((tokens, seq) => ({ seq, tokens })) }),
      estimateMessage: () => 999999,
      contextPressure: () => ({}),
    },
    llm: fakeLlm([]),
  })
  t.after(mount_.close)

  await assert.rejects(() => mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal }), /would not be smaller/)
  assert.equal(appends.length, 0)
  // The note has to carry its block id, so the span is archived before its size is
  // judged: the refusal leaves one block behind, unreferenced and harmless.
  assert.equal(blocksIn(mount_.archive), 1)
})

/** How many blocks the archive holds: the payload files are the archive. */
function blocksIn(archive) {
  const root = join(archive, 'payload')
  if (!existsSync(root)) return 0
  return readdirSync(root, { recursive: true }).filter((name) => String(name).endsWith('.zst')).length
}

test('a failed summary writes neither an event nor a block', async (t) => {
  const { session, appends } = fakeSession()
  const mount_ = mount({
    meter: fakeMeter(),
    llm: { async *stream() { throw new Error('the upstream went away') } },
  })
  t.after(mount_.close)

  await assert.rejects(
    () => mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal }),
    /the upstream went away/,
  )
  // Nothing to unwind: the span is only archived after the note is in hand.
  assert.equal(appends.length, 0)
  assert.equal(blocksIn(mount_.archive), 0)
  // It waited, so the banner is told - with the reason, and that nothing changed.
  const record = mount_.provided.adgcNews.latest().sessions['session-test']
  assert.equal(record.phase, 'done')
  assert.equal(record.outcome, 'unchanged')
  assert.match(record.reason, /the upstream went away/)
})

test('a replacement the log refuses still closes the bracket', async (t) => {
  const { session, appends } = fakeSession()
  const write = session.append
  session.append = (type, data, options) => {
    if (type === 'user/message') throw new Error('the log refused the replacement')
    return write(type, data, options)
  }
  const mount_ = mount({ meter: fakeMeter(), llm: fakeLlm([]) })
  t.after(mount_.close)

  await assert.rejects(
    () => mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal }),
    /the log refused the replacement/,
  )
  // A start with no end is the compaction lock: the closing marker is written even
  // when the replacement fails, and it carries the reason.
  assert.deepEqual(appends.map((event) => event.type), ['compaction/start', 'compaction/summary', 'compaction/end'])
  assert.match(appends[2].data.error, /the log refused the replacement/)
  // The banner reads the same failure, and says the conversation is unchanged.
  const record = mount_.provided.adgcNews.latest().sessions['session-test']
  assert.equal(record.phase, 'done')
  assert.equal(record.outcome, 'unchanged')
  assert.match(record.reason, /the log refused the replacement/)
})

test('a span that moved while it was being folded is left alone', async (t) => {
  const { session, appends } = fakeSession()
  const mount_ = mount({
    meter: fakeMeter(),
    // The summary takes a while. A rewind lands in that window and one of the seqs
    // this plan was made for is no longer on the surface: the range no longer means
    // what it meant, so nothing may be written - not even a start.
    llm: {
      async *stream() {
        session.surface.nodes = session.surface.nodes.filter((seq) => seq !== 4)
        yield { type: 'text-delta', text: 'a shorter note' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  })
  t.after(mount_.close)

  await assert.rejects(
    () => mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal }),
    /changed while it was being folded/,
  )
  assert.equal(appends.length, 0)
  const record = mount_.provided.adgcNews.latest().sessions['session-test']
  assert.equal(record.outcome, 'unchanged')
  assert.match(record.reason, /changed while it was being folded/)
})

/**
 * One turn, eight tool calls, and the user message only at the very top.
 *
 * This is the shape that made "protect the last N turns" mean "protect the whole
 * conversation": an agentic run that never hands the turn back. Protection is now
 * the newest few messages, so this session has to be foldable mid-turn.
 */
function longSession({ wallAfter = -1, clockAtEnd = false } = {}) {
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'system/message', data: { turn: 1, step: 1, message: msg('system', 'you are a tool') } },
    { type: 'user/message', data: msg('user', 'go through every file and tell me what breaks') },
  ]
  const surfaceSeqs = [2, 3]
  const tokens = new Map([[2, 20], [3, 100]])
  for (let i = 0; i < 8; i += 1) {
    events.push({
      type: 'assistant/message',
      data: {
        turn: 1,
        step: i + 2,
        message: { id: 'a' + i, role: 'assistant', content: [{ type: 'tool-call', id: 'c' + i, name: 'bash', arguments: { command: 'wc -l f' + i } }], source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' } },
      },
    })
    surfaceSeqs.push(events.length - 1)
    tokens.set(events.length - 1, 1500)
    events.push({
      type: 'tool/result',
      data: {
        turn: 1,
        step: i + 2,
        message: { id: 't' + i, role: 'tool', content: [{ type: 'text', text: 'file f' + i + ' has 900 lines' }], toolCallId: 'c' + i, source: { kind: 'tool', name: 'bash' } },
      },
    })
    surfaceSeqs.push(events.length - 1)
    tokens.set(events.length - 1, 3000)
    if (i === wallAfter) {
      // A tool set changed mid-turn: the log records it as a developer message,
      // which may never be folded. It used to end the turn for good.
      events.push({
        type: 'developer/message',
        data: { turn: 1, step: i + 2, message: { id: 'dev', role: 'developer', content: [{ type: 'text', text: 'mcp server added' }], source: { kind: 'developer' } } },
      })
      surfaceSeqs.push(events.length - 1)
      tokens.set(events.length - 1, 200)
    }
  }
  if (clockAtEnd) {
    // The harness appends its own user-role messages; in a long session one of
    // them is the newest, and it must not stand in for the task.
    events.push({
      type: 'user/message',
      data: { message: { id: 'clock', role: 'user', content: [{ type: 'text', text: 'now 2026-12-08 15:44' }], source: { kind: 'time-context' } } },
    })
    surfaceSeqs.push(events.length - 1)
    tokens.set(events.length - 1, 20)
  }
  const appends = []
  let nextSeq = events.length
  const session = {
    id: 'session-long',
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
  const meter = {
    measure() {
      return {
        totalTokens: [...tokens.values()].reduce((sum, value) => sum + value, 0),
        nodes: [...tokens].map(([seq, value]) => ({ seq, tokens: value, heuristicTokens: value })),
      }
    },
    estimateMessage() {
      return 60
    },
    contextPressure() {
      return { contextWindow: 1000000 }
    },
  }
  return { session, appends, surfaceSeqs, meter }
}

test('a session that never hands the turn back is still foldable', async (t) => {
  const { session, appends, surfaceSeqs, meter } = longSession()
  // A protected tail of 3 messages / 5,000 tokens, pinned on purpose. This is the
  // guard for the bug where a single-turn run had nothing foldable at all.
  const mount_ = mount({ meter, llm: fakeLlm([]), config: { protectMessages: 3 } })
  t.after(mount_.close)

  const value = await mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })

  assert.equal(value.status, 'folded')
  assert.equal(value.from_turn, 1)
  assert.equal(value.to_turn, 1)
  const [start, summary, replacement, end] = appends
  assert.deepEqual([start.type, summary.type, replacement.type, end.type],
    ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])
  // The newest three messages and the opening user message stay where they are.
  for (const seq of surfaceSeqs.slice(-3)) assert.equal(summary.data.shadowedSeqs.includes(seq), false)
  assert.equal(summary.data.shadowedSeqs.includes(surfaceSeqs[1]), false)
  assert.equal(summary.data.shadowedSeqs.length > 0, true)
  // The span starts after the opening user message and stops before the tail.
  assert.equal(summary.data.shadowedRange.start, surfaceSeqs[2])
  assert.equal(summary.data.shadowedRange.end < surfaceSeqs[surfaceSeqs.length - 3], true)
})

test('a developer message in the middle of a turn only splits the stretch', async (t) => {
  const { session, appends, surfaceSeqs, meter } = longSession({ wallAfter: 0 })
  const mount_ = mount({ meter, llm: fakeLlm([]), config: { protectMessages: 3 } })
  t.after(mount_.close)

  const value = await mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(value.status, 'folded')
  const summary = appends[1]
  const wall = surfaceSeqs[4]
  // The stretch before the wall is too small, so the fold starts after it instead
  // of leaving the rest of the turn unfoldeable.
  assert.equal(summary.data.shadowedSeqs.includes(wall), false)
  assert.equal(summary.data.shadowedRange.start, surfaceSeqs[5])
  assert.equal(summary.data.shadowedSeqs.length > 0, true)
})

test('a time stamp appended by the harness is not the newest user message', async (t) => {
  const { session, appends, surfaceSeqs, meter } = longSession({ clockAtEnd: true })
  const mount_ = mount({ meter, llm: fakeLlm([]), config: { protectMessages: 3 } })
  t.after(mount_.close)

  const value = await mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(value.status, 'folded')
  const summary = appends[1]
  // The task (surface node 1) stays verbatim; the note begins after it.
  assert.equal(summary.data.shadowedSeqs.includes(surfaceSeqs[1]), false)
  assert.equal(summary.data.shadowedRange.start, surfaceSeqs[2])
})

test('budget reports the window and the archive', async (t) => {
  const { session } = fakeSession()
  const mount_ = mount({ meter: fakeMeter(), llm: fakeLlm([]) })
  t.after(mount_.close)

  const value = await mount_.tools.get('budget').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(value.tokens, 12040)
  assert.equal(value.window, 100000)
  assert.equal(value.percent, 12)
  assert.equal(value.protect_messages, 1)

  assert.equal(value.min_fold_tokens, 8000)
  assert.equal(value.blocks, 0)
  // The foldable triple is projected from the same plan the fold itself reads, so its
  // two states must stay coherent: a positive count means messages too and no reason;
  // nothing foldable means a reason and no phantom count.
  assert.equal(typeof value.foldable_tokens, 'number')
  assert.equal(typeof value.foldable_messages, 'number')
  if (value.foldable_tokens > 0) {
    assert.ok(value.foldable_messages > 0)
    assert.equal('foldable_reason' in value, false)
  } else {
    assert.equal(typeof value.foldable_reason, 'string')
  }
})
test('a fold after every turn has ended names no turn, and the log still loads', async (t) => {
  // The reported corruption: a fold command typed when the last turn had already closed. The
  // compaction must name no turn (null), not the last turn number - the platform
  // refuses a start whose turn is not the open one, so naming turn 2 here makes the
  // whole session unloadable the next time it is opened.
  const { session, appends, events } = fakeSession({ settled: true })
  const mount_ = mount({ meter: fakeMeter(), llm: fakeLlm([]) })
  t.after(mount_.close)

  const value = await mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(value.status, 'folded')
  const [start, , , end] = appends
  assert.equal(start.type, 'compaction/start')
  assert.equal(start.data.turn, null)
  assert.equal(end.type, 'compaction/end')
  assert.equal(end.data.turn, null)

  const validator = await loadValidator()
  if (!validator) {
    t.diagnostic('the platform validator is not installed next to this CLI; skipped loader check')
    return
  }
  const artifact = (rows) => ({
    header: { version: 4, id: 'session-settled', createdAt: 1, isSeeded: false, delegationDepth: 0 },
    inheritedEventCount: 0,
    events: rows.map((row, seq) => ({
      seq,
      type: row.type,
      data: row.data,
      surfaceOp: row.options ? row.options.surfaceOp : 'append',
      ...(row.options && row.options.sourceEventSeqs ? { sourceEventSeqs: row.options.sourceEventSeqs } : {}),
    })),
  })
  const known = new Set(events.map((event) => event.type))
  assert.doesNotThrow(() => validator.assertReleasedV4Relationships(artifact(events), known))
})

test('the log this plugin writes is a log the platform can load', async (t) => {
  const validator = await loadValidator()
  if (!validator) {
    t.skip('the platform validator is not installed next to this CLI')
    return
  }
  const { session, events } = fakeSession()
  const mount_ = mount({ meter: fakeMeter(), llm: fakeLlm([]) })
  t.after(mount_.close)
  await mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })

  const artifact = (rows) => ({
    header: { version: 4, id: 'session-test', createdAt: 1, isSeeded: false, delegationDepth: 0 },
    inheritedEventCount: 0,
    // Row-level surface fields, the way the persistence layer writes them.
    events: rows.map((row, seq) => ({
      seq,
      type: row.type,
      data: row.data,
      surfaceOp: row.options ? row.options.surfaceOp : 'append',
      ...(row.options && row.options.sourceEventSeqs ? { sourceEventSeqs: row.options.sourceEventSeqs } : {}),
    })),
  })
  const known = new Set(events.map((event) => event.type))
  assert.doesNotThrow(() => validator.assertReleasedV4Relationships(artifact(events), known))

  // The bracket is not decoration: drop the start and the same log is refused.
  const withoutStart = events.filter((event) => event.type !== 'compaction/start')
  assert.throws(() => validator.assertReleasedV4Relationships(artifact(withoutStart), known), /compaction\/start/)

// A session already holding two checkpoint notes, whose combined token weight
// crosses the note-zone threshold (20% of the 100k window = 20k; the two notes are
// 24k). The next fold must merge them into one higher-level note.
function mergeSession() {
  const note = (block, text) => ({ id: block, role: 'user', content: [{ type: 'text', text: text + ' (archived as block ' + block + ')' }], source: { kind: 'compact-checkpoint', block } })
  const plain = (role, text) => {
    const source = role === 'assistant' ? { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' } : { kind: role === 'system' ? 'system-prompt' : 'user' }
    return { id: role + '-x', role, content: [{ type: 'text', text }], source }
  }
  const log = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'system/message', data: { turn: 1, step: 1, message: plain('system', 'you are a tool') } },
    { type: 'user/message', data: note('b1111111111', 'old note one') },
    { type: 'user/message', data: note('b2222222222', 'old note two') },
    { type: 'user/message', data: plain('user', 'now continue the work') },
    { type: 'assistant/message', data: { turn: 1, step: 1, message: plain('assistant', 'doing the work') } },
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'turn/end', data: { turn: 1 } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'step/start', data: { turn: 2, step: 1 } },
    { type: 'user/message', data: plain('user', 'the new goal') },
  ]
  const events = log
  // surface: system(2), note1(3), note2(4), user(5), assistant(6), goal(11)
  const surfaceSeqs = [2, 3, 4, 5, 6, 11]
  const appends = []
  let nextSeq = events.length
  const session = {
    id: 'session-merge',
    get seq() { return nextSeq },
    surface: { nodes: surfaceSeqs },
    eventAt(seq) { return events[seq] },
    deriveEventMessage(event) { return event.data.message || event.data },
    requestHeader() { return { config: { provider: 'deepseek', model: 'deepseek-chat' } } },
    toolHistory() { return undefined },
    append(type, data, options) {
      const event = { seq: nextSeq, type, data, options }
      appends.push(event)
      // Keep options on the row so the validator sees the real surfaceOp replace.
      events.push({ type, data, options })
      nextSeq += 1
      return { seq: event.seq }
    },
  }
  return { session, appends, events, surfaceSeqs }
}

function mergeMeter() {
  const tokens = { 2: 20, 3: 12000, 4: 12000, 5: 400, 6: 400, 11: 20 }
  return {
    measure() { return { totalTokens: 24840, nodes: Object.keys(tokens).map(Number).map((seq) => ({ seq, tokens: tokens[seq] })) } },
    estimateMessage() { return 60 },
    contextPressure() { return { contextWindow: 100000 } },
  }
}

test('a fold that merges the notes lists the child blocks and stays loadable', async (t) => {
  const { session, appends, events } = mergeSession()
  const mount_ = mount({ meter: mergeMeter(), llm: fakeLlm([]) })
  t.after(mount_.close)

  const value = await mount_.tools.get('fold').execute({}, { agent: { session }, signal: new AbortController().signal })
  assert.equal(value.status, 'folded')

  const [start, summary, replacement, end] = appends
  // The span began at the first note and swallowed both notes plus the raw turns.
  assert.deepEqual(summary.data.shadowedSeqs, [3, 4, 5, 6])
  assert.deepEqual(summary.data.shadowedRange, { start: 3, end: 6 })
  // One note replaces that whole range, and it remembers where the children live.
  assert.deepEqual(replacement.options.surfaceOp, { op: 'replace', startSeq: 3, endSeq: 6 })
  assert.equal(replacement.data.source.kind, 'compact-checkpoint')
  assert.equal(replacement.data.source.block, value.block)
  const text = replacement.data.content[0].text
  assert.match(text, /merged 2 earlier notes/)
  assert.match(text, /b1111111111/)
  assert.match(text, /b2222222222/)

  // The platform reader accepts the log: the summary's shadowed span is the exact
  // current surface slice, the replacement names every node it shadows, and the
  // bracket is intact. This is the "folding the notes is legal" guarantee.
  const validator = await loadValidator()
  if (validator) {
    const artifact = (rows) => ({
      header: { version: 4, id: 'session-merge', createdAt: 1, isSeeded: false, delegationDepth: 0 },
      inheritedEventCount: 0,
      events: rows.map((row, seq) => ({
        seq,
        type: row.type,
        data: row.data,
        surfaceOp: row.options ? row.options.surfaceOp : 'append',
        ...(row.options && row.options.sourceEventSeqs ? { sourceEventSeqs: row.options.sourceEventSeqs } : {}),
      })),
    })
    const known = new Set(events.map((event) => event.type))
    assert.doesNotThrow(() => validator.assertReleasedV4Relationships(artifact(events), known))
  } else {
    t.diagnostic('the platform validator is not installed; structural asserts above still ran')
  }
})
})

test('recall of a page too big for the header still reaches the model through the payload', async (t) => {
  const { session } = fakeSession()
  const mount_ = mount({ meter: fakeMeter(), llm: fakeLlm([]) })
  t.after(mount_.close)
  // Seed one big block straight through a kernel on the same archive: enough
  // matching lines that the page cannot fit the 16-bit response header.
  const binary = join(pkg, '..', 'target', 'release', process.platform === 'win32' ? 'adgc.exe' : 'adgc')
  const seed = new Kernel({ binary, archive: mount_.archive })
  try {
    const lines = []
    for (let i = 0; i < 80; i += 1) lines.push('line ' + i + ' NEEDLE ' + 'x'.repeat(280))
    await seed.call('archive.put', { session: 'session-test', kind: 'fold' }, Buffer.from(lines.join('\n') + '\n'))
  } finally {
    seed.dispose()
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const exec = { agent: { session }, signal: new AbortController().signal }
  const value = await mount_.tools.get('recall').execute({ query: 'NEEDLE', limit: 50, context_lines: 5 }, exec)
  assert.ok(value.total >= 1, 'hits come back through the payload')
  assert.ok(value.hits[0].text.includes('NEEDLE'), 'the matched line is intact')
  // The tool's own kernel must still be alive: a dead daemon would make this throw.
  const budget = await mount_.tools.get('budget').execute({}, exec)
  assert.equal(typeof budget.tokens, 'number')
})

// A session that already carries a note on its surface: one settled turn, a checkpoint
// note, the work after it, and a new open turn. This is the layout where the note-zone
// merge decides the span - a plain plan takes only the work after the note, the merge
// takes the note with it - so budget and fold have to be asking the same question.
const NOTED_TOKENS = [0, 0, 20, 100, 100, 0, 0, 0, 0, 6000, 9000, 0, 0, 0, 0, 20]
function notedSession() {
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'system/message', data: { turn: 1, step: 1, message: msg('system', 'you are a tool') } },
    { type: 'user/message', data: msg('user', 'first ask') },
    { type: 'assistant/message', data: { turn: 1, step: 1, message: { ...msg('assistant', 'first answer'), id: 'assistant-1' } } },
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'turn/end', data: { turn: 1 } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'step/start', data: { turn: 2, step: 1 } },
    { type: 'user/message', data: { id: 'note-1', role: 'user', content: [{ type: 'text', text: 'what happened so far' }], source: { kind: 'compact-checkpoint' } } },
    { type: 'assistant/message', data: { turn: 2, step: 1, message: { ...msg('assistant', 'work after the note'), id: 'assistant-2' } } },
    { type: 'step/end', data: { turn: 2, step: 1 } },
    { type: 'turn/end', data: { turn: 2 } },
    { type: 'turn/start', data: { turn: 3 } },
    { type: 'step/start', data: { turn: 3, step: 1 } },
    { type: 'user/message', data: { ...msg('user', 'the next ask'), id: 'user-2' } },
  ]
  const appends = []
  let nextSeq = events.length
  const session = {
    id: 'session-noted',
    get seq() { return nextSeq },
    surface: { nodes: [2, 3, 4, 9, 10, 15] },
    eventAt(seq) { return events[seq] },
    deriveEventMessage(event) { return event.data.message || event.data },
    requestHeader() { return { config: { provider: 'deepseek', model: 'deepseek-chat' } } },
    toolHistory() { return undefined },
    append(type, data, options) {
      const event = { seq: nextSeq, type, data, options }
      appends.push(event)
      events.push({ type, data })
      nextSeq += 1
      return { seq: event.seq }
    },
  }
  return { session, appends, noteSeq: 9 }
}

function notedMeter() {
  return {
    measure() { return { totalTokens: 15240, nodes: NOTED_TOKENS.map((tokens, seq) => ({ seq, tokens })) } },
    estimateMessage() { return 60 },
    contextPressure() { return { contextWindow: 100000 } },
  }
}

test('budget reports the span the fold would really take, the note zone included', async (t) => {
  const { session, appends, noteSeq } = notedSession()
  const mount_ = mount({ meter: notedMeter(), llm: fakeLlm([]) })
  t.after(mount_.close)
  const exec = { agent: { session }, signal: new AbortController().signal }

  // The fold merges the note zone in: the note (6000) plus the work after it (9000).
  // Before the request was shared, budget asked without merge_notes and said 9000/1.
  const view = await mount_.tools.get('budget').execute({}, exec)
  assert.equal(view.foldable_tokens, 15000)
  assert.equal(view.foldable_messages, 2)

  const value = await mount_.tools.get('fold').execute({}, exec)
  assert.equal(value.status, 'folded')
  assert.equal(appends[1].data.shadowedSeqs.includes(noteSeq), true)
})

