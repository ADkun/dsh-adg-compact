import test from 'node:test'
import assert from 'node:assert/strict'

import { guideSpan, summarise, warmShape } from '../index.js'

function session() {
  return {
    id: 'session-test',
    surface: { nodes: [] },
    requestHeader: () => ({ config: { provider: 'magpie', model: 'group/never-stuck', reasoningEffort: 'high' } }),
  }
}

function node(role, kind, text) {
  return { message: { id: role + '-1', role, source: { kind }, content: [{ type: 'text', text }] } }
}

function imageNode(hex, text = 'look at this') {
  return {
    message: {
      id: 'u-img',
      role: 'user',
      source: { kind: 'user' },
      content: [
        { type: 'text', text },
        { type: 'image', attachment: { attachmentId: 'sha256:' + hex.repeat(64), mediaType: 'image/png', width: 640, height: 480 } },
      ],
    },
  }
}

function record(seen) {
  return {
    async *stream(options) {
      seen.push(options)
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

test('the replay holds the conversation and drops what the harness injected', async () => {
  const seen = []
  const span = [
    node('user', 'user', 'we need a rust kernel'),
    node('user', 'skill-catalog/catalog', '<system-reminder> A skill is a reusable set of instructions'),
    node('assistant', 'model', 'here is the plan'),
    node('user', 'runtime-context/snapshot', '<system-reminder> Current working directory: D:/x'),
    node('user', 'time-context/snapshot', '<system-reminder> Time sampled while preparing turn 1'),
    node('user', 'dsh-adg-compact/notice', 'The context has grown by 58,096 tokens since the last fold'),
    node('user', 'compact-checkpoint', '[context folded - turns 1-3 - 65 messages became this note]'),
  ]
  await summarise({ session: session(), span, llm: record(seen), rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true })

  const messages = seen[0].messages
  assert.equal(messages.length, 5)
  assert.equal(messages[0].role, 'system')
  assert.equal(messages[0].content[0].text, 'RULES')
  assert.deepEqual(messages.slice(1).map((message) => message.content[0].text), [
    'we need a rust kernel',
    'here is the plan',
    '[context folded - turns 1-3 - 65 messages became this note]',
    'go',
  ])
  for (const message of messages) {
    assert.doesNotMatch(message.content[0].text, /A skill is a reusable|Current working directory|Time sampled|has grown by/)
  }
})

test('a model turn is replayed whatever its source is called', async () => {
  // Narrowness is the point: dropping an assistant turn would leave its tool
  // results behind with nothing that called them, and providers refuse that.
  const seen = []
  const span = [
    node('assistant', 'a-kind-from-a-future-release', 'here is the plan'),
    { message: { id: 't-1', role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: '600 lines of output' }] } },
    node('user', 'skill-catalog/catalog', '<system-reminder> A skill is a reusable set'),
  ]
  await summarise({ session: session(), span, llm: record(seen), rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true })
  const texts = seen[0].messages.slice(1).map((message) => message.content[0].text)
  assert.deepEqual(texts, [
    'The recording you are reading starts mid-turn. Every message after this one is the session itself, in order.',
    'here is the plan',
    '600 lines of output',
    'go',
  ])
  // A conversation that opens with the model is refused by Anthropic and Gemini,
  // and the summary model can be pointed at either.
  assert.equal(seen[0].messages[1].role, 'user')
})

test('reasoning is not replayed: it is a draft, not what the session did', async () => {
  const seen = []
  const span = [
    { message: { id: 'a-1', role: 'assistant', source: { kind: 'model' }, content: [
      { type: 'reasoning', text: 'should I? yes. but first… 8,000 characters of maybe' },
      { type: 'text', text: 'I will run the tests' },
      { type: 'tool-call', id: 'c1', name: 'bash', arguments: {} },
    ] } },
  ]
  await summarise({ session: session(), span, llm: record(seen), rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true })
  const assistant = seen[0].messages.find((message) => message.role === 'assistant')
  assert.deepEqual(assistant.content.map((block) => block.type), ['text', 'tool-call'])
  assert.doesNotMatch(JSON.stringify(seen[0].messages), /8,000 characters of maybe/)
})

test('a background report keeps its place in the replay', async () => {
  // The harness speaks for itself too, and sometimes it is the only record that a
  // subagent ever reported anything.
  const seen = []
  const span = [
    node('user', 'user', 'we need a rust kernel'),
    node('user', 'subagent-settled', 'Background subagent agent-1 finished. Its closing message: the contracts hold'),
    node('user', 'tool-jobs/job', 'job 3 finished with exit code 0'),
    node('user', 'skill-catalog/catalog', '<system-reminder> A skill is a reusable set'),
  ]
  await summarise({ session: session(), span, llm: record(seen), rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true })
  const texts = seen[0].messages.map((message) => message.content[0].text)
  assert.equal(texts.length, 5)
  assert.match(texts[2], /subagent agent-1 finished/)
  assert.match(texts[3], /exit code 0/)
  assert.doesNotMatch(JSON.stringify(seen[0].messages), /A skill is a reusable set/)
})

test('a summary that never answers gives up instead of hanging', async () => {
  // The real shape: the transport answers nothing for minutes. Aborting the
  // request is a courtesy; the race is what actually frees the tool.
  const llm = {
    // eslint-disable-next-line require-yield
    async *stream() { await new Promise(() => {}) },
  }
  const started = Date.now()
  await assert.rejects(
    () => summarise({ session: session(), span: [], llm, rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true, timeoutMs: 80 }),
    /did not finish within 1s; the conversation was not changed/,
  )
  assert.ok(Date.now() - started < 5000)
})

test('a summary that answers in time comes back as text', async () => {
  const llm = {
    async *stream() {
      yield { type: 'text-delta', text: 'a note' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const result = await summarise({ session: session(), span: [], llm, rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true, timeoutMs: 5000 })
  assert.equal(result.text, 'a note')
  assert.equal(result.provider, 'magpie')
})

test('a broken transport is reported without its debugging essay', async () => {
  const llm = {
    async *stream() {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: { code: 'TRANSPORT', message: 'QwenWork: connection lost mid-reply (ECONNRESET: socket closed. For more information, pass `verbose: true` in the second argument to fetch())' },
        },
      }
    },
  }
  await assert.rejects(
    () => summarise({ session: session(), span: [], llm, rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true, timeoutMs: 5000 }),
    (error) => {
      assert.match(error.message, /connection lost mid-reply/)
      assert.doesNotMatch(error.message, /verbose|ECONNRESET/)
      return true
    },
  )
})

/** A session whose own request is what a warm fold is supposed to reuse. */
function warmSession() {
  const messages = [
    { id: 's-1', role: 'system', content: [{ type: 'text', text: 'you are a coding agent with tools' }], source: { kind: 'system-prompt' } },
    { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'make the kernel refuse a bad frame' }], source: { kind: 'user' } },
    { id: 'a-1', role: 'assistant', content: [{ type: 'reasoning', text: 'private draft' }, { type: 'tool-call', id: 'c1', name: 'bash', arguments: {} }], source: { kind: 'model' } },
    { id: 't-1', role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '51 passed' }], source: { kind: 'tool' } },
    { id: 'a-2', role: 'assistant', content: [{ type: 'text', text: 'the kernel refuses it now' }], source: { kind: 'model' } },
    { id: 'u-2', role: 'user', content: [{ type: 'text', text: 'and now write the readme' }], source: { kind: 'user' } },
  ]
  return {
    messages,
    session: {
      id: 'session-warm',
      surface: { nodes: messages.map((_, index) => index) },
      eventAt: (seq) => ({ type: 'message', data: { message: messages[seq] } }),
      deriveEventMessage: (event) => event.data.message,
      requestHeader: () => ({
        config: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high', temperature: 0.3, stop: ['</note>'], maxTokens: 512 },
        tools: [{ name: 'bash' }],
      }),
      toolHistory: () => ({ tools: [{ name: 'bash' }] }),
    },
  }
}

test('a warm fold asks with the session\'s own request, plus one new message', async () => {
  // The whole saving: the head, the tools and the messages are byte-for-byte the
  // ones the provider already cached, so the span is read at the cached rate.
  const { messages, session: warm } = warmSession()
  const seen = []
  const span = [{ seq: 3, message: messages[3] }, { seq: 4, message: messages[4] }]
  const result = await summarise({ session: warm, span, llm: record(seen), rules: 'RULES', directive: 'go', maxTokens: 900, model: '', effort: undefined })

  const options = seen[0]
  assert.equal(result.warm, true)
  assert.equal(options.provider, 'deepseek')
  assert.equal(options.model, 'deepseek-chat')
  // Every field that shapes the request header travels with it: changing one is
  // a different prefix and a different price.
  assert.equal(options.reasoningEffort, 'high')
  assert.equal(options.temperature, 0.3)
  assert.deepEqual(options.tools, [{ name: 'bash' }])
  assert.deepEqual(options.toolHistory, { tools: [{ name: 'bash' }] })
  // Ours, not the session's: the note has to fit in this call.
  assert.equal(options.maxTokens, 900)
  // A stop sequence from the session would cut the note mid-sentence.
  assert.equal('stop' in options, false)
  // The session's system prompt, and its reasoning, exactly as they were sent.
  assert.equal(options.messages[0].content[0].text, 'you are a coding agent with tools')
  assert.deepEqual(options.messages[0], messages[0])
  assert.equal(options.messages[2].content[0].type, 'reasoning')
  assert.equal(options.messages.length, 6)
  assert.deepEqual(options.messages.slice(0, 5), messages.slice(0, 5))
  // The rules ride the last message, with the ask.
  const last = options.messages[5]
  assert.equal(last.role, 'user')
  assert.equal(last.content[0].text, 'RULES\n\ngo')
})

test('a stretch that ends on a tool call takes its answers along', async () => {
  // An assistant message asking for tools with no answers behind it is a request
  // several providers refuse outright.
  const { messages, session: warm } = warmSession()
  const seen = []
  const span = [{ seq: 2, message: messages[2] }]
  await summarise({ session: warm, span, llm: record(seen), rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined })
  const roles = seen[0].messages.map((message) => message.role)
  assert.deepEqual(roles, ['system', 'user', 'assistant', 'tool', 'user'])
  assert.equal(seen[0].messages[3].content[0].text, '51 passed')
})

test('a summary reports what it cost, so a warm fold can be proved warm', async () => {
  // The provider bills cached input apart from new input; without that number the
  // whole point of a warm fold is unverifiable.
  const llm = {
    async *stream() {
      yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 34, cacheReadTokens: 5600 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const result = await summarise({ session: session(), span: [], llm, rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true })
  assert.deepEqual({ ...result.usage }, { inputTokens: 12, outputTokens: 34, cacheReadTokens: 5600 })
})

test('the guide counts the messages the request actually carries', async () => {
  // The counts are read by a model trying to locate a boundary. A cold request drops
  // the injected user messages, so a guide copied from the raw span says "the 7
  // messages above" over a request that holds 3: quotes still pinpoint the edge, but
  // the number teaches the model to distrust it.
  const span = [
    node('user', 'user', 'we need a rust kernel'),
    node('user', 'skill-catalog/catalog', '<system-reminder> A skill is a reusable set of instructions'),
    node('assistant', 'model', 'here is the plan'),
    node('user', 'runtime-context/snapshot', '<system-reminder> Current working directory: D:/x'),
    node('user', 'time-context/snapshot', '<system-reminder> Time sampled while preparing turn 1'),
    node('user', 'dsh-adg-compact/notice', 'The context has grown by 58,096 tokens since the last fold'),
    node('user', 'compact-checkpoint', '[context folded - turns 1-3 - 65 messages became this note]'),
  ]
  const seen = []
  await summarise({ session: session(), span, llm: record(seen), rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true })
  const carried = seen[0].messages.filter((message) => message.role !== 'system').length - 1
  assert.equal(carried, 3)
  const coldGuide = guideSpan(span, true)
  assert.equal(coldGuide.messages, carried)
  assert.equal(coldGuide.first_text, 'we need a rust kernel')
  assert.equal(coldGuide.last_text, '[context folded - turns 1-3 - 65 messages became this note]')
  // A warm request carries every message of the span, so the span as it is is right.
  assert.equal(guideSpan(span, false).messages, span.length)
})

test('a message that held only reasoning is not sent as an empty one', async () => {
  // Stripping the draft can leave nothing behind, and an empty message is a request
  // several providers refuse. It happens in real logs: 56 of 45,774 assistant
  // messages hold nothing but reasoning. The guide counts the same list, so the
  // number in the instruction stays true.
  const span = [
    node('user', 'user', 'we need a rust kernel'),
    { message: { id: 'a-1', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'reasoning', text: 'a private draft' }] } },
    node('assistant', 'model', 'here is the plan'),
  ]
  const seen = []
  await summarise({ session: session(), span, llm: record(seen), rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true })
  const carried = seen[0].messages.filter((message) => message.role !== 'system').length - 1
  assert.equal(carried, 2)
  assert.equal(guideSpan(span, true).messages, carried)
  for (const message of seen[0].messages) assert.ok(message.content.length > 0)
})

test('the guide is counted the cold way whenever the request turns out cold', async () => {
  // The warm path can fail after the prompt was already rendered (no route, or a
  // span ending on a call with no answer behind it). Then the request carries the
  // filtered span, and a guide counted for the warm shape overstates it.
  const span = [
    node('user', 'user', 'we need a rust kernel'),
    node('user', 'skill-catalog/catalog', '<system-reminder> A skill is a reusable set of instructions'),
    node('assistant', 'model', 'here is the plan'),
    node('user', 'dsh-adg-compact/notice', 'The context has grown by 58,096 tokens since the last fold'),
  ]
  // A session that knows its route but whose surface cannot be walked: the warm
  // prefix cannot be built, so the request is bound to end up cold even though the
  // session has a perfectly good model.
  const noSurface = session()
  assert.equal(warmShape(noSurface, span), undefined)
  const shapeCold = warmShape(noSurface, span) === undefined
  const seen = []
  await summarise({ session: noSurface, span, llm: record(seen), rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: shapeCold })
  const carried = seen[0].messages.filter((message) => message.role !== 'system').length - 1
  assert.equal(carried, 2)
  assert.equal(guideSpan(span, shapeCold).messages, carried)
})

test('the shape the caller decided is the shape that is sent', async () => {
  // The guide is rendered before the request is built, so the decision has to be
  // made once and handed down. Deciding again inside would let the sentence describe
  // a warm request while the request itself is cold - the mirror image of the bug the
  // cold fallback fixed - and it walks the whole surface twice.
  const span = [node('user', 'user', 'we need a rust kernel')]
  const coldSeen = []
  await summarise({ session: session(), span, llm: record(coldSeen), rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true, prefix: null })
  assert.equal(coldSeen[0].messages[0].role, 'system')
  assert.equal(coldSeen[0].messages[0].content[0].text, 'RULES')

  const prefix = [
    { role: 'system', content: [{ type: 'text', text: 'the session head' }] },
    { role: 'user', content: [{ type: 'text', text: 'we need a rust kernel' }] },
  ]
  const warmSeen = []
  await summarise({ session: session(), span, llm: record(warmSeen), rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: false, prefix })
  assert.equal(warmSeen[0].messages.length, 3)
  assert.equal(warmSeen[0].messages[0].content[0].text, 'the session head')
  assert.match(warmSeen[0].messages[2].content[0].text, /RULES\n\ngo/)
})

test('a stretch that is all injections has no guide to speak of', () => {
  const span = [
    node('user', 'skill-catalog/catalog', '<system-reminder> A skill is a reusable set of instructions'),
    node('user', 'time-context/snapshot', '<system-reminder> Time sampled while preparing turn 1'),
  ]
  // Cold drops both, so the guide must not promise two messages over an empty request.
  assert.equal(guideSpan(span, true).messages, 0)
  assert.equal(guideSpan(span, false).messages, 2)
})

test('a summariser model without a provider is refused by name', async () => {
  // Half-applied was the old behaviour: the model fell back to the session's while
  // the effort was forced to "low", so the setting looked accepted and did nothing.
  for (const configured of ['gpt-4o', 'magpie/']) {
    await assert.rejects(
      () => summarise({ session: session(), span: [node('user', 'user', 'x')], llm: record([]), rules: 'RULES', directive: 'go', maxTokens: 100, model: configured, effort: undefined, cold: true }),
      /needs the shape provider\/model/,
      configured,
    )
  }
})

test('a chosen model with no chosen effort starts at the bottom rung', async () => {
  // The cheap model is chosen for the bill, and the thinking is often the larger
  // half of it: inheriting an xhigh session would quietly undo the choice.
  const seen = []
  const span = [{ seq: 1, message: { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'we need a kernel' }] } }]
  const bare = { id: 'session-bare', surface: { nodes: [] } }
  await summarise({ session: bare, span, llm: record(seen), rules: 'RULES', directive: 'go', maxTokens: 100, model: 'magpie/cheap', effort: undefined })
  assert.equal(seen[0].reasoningEffort, 'low')
  // With no model chosen, following the session still means the session's effort.
  const following = []
  const high = { id: 'session-bare', surface: { nodes: [] }, requestHeader: () => ({ config: { provider: 'magpie', model: 'group/never-stuck', reasoningEffort: 'high' } }) }
  await summarise({ session: high, span, llm: record(following), rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined })
  assert.equal(following[0].reasoningEffort, 'high')
  // An explicit effort still wins.
  const asked = []
  await summarise({ session: bare, span, llm: record(asked), rules: 'RULES', directive: 'go', maxTokens: 100, model: 'magpie/cheap', effort: 'medium' })
  assert.equal(asked[0].reasoningEffort, 'medium')
})

test('a session with no route falls back to a cold request instead of failing', async () => {
  // Paying full price is a cost, not a correctness problem: the note still has to
  // be written.
  const seen = []
  const span = [{ seq: 1, message: { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'we need a kernel' }] } }]
  const bare = { id: 'session-bare', surface: { nodes: [] } }
  const result = await summarise({ session: bare, span, llm: record(seen), rules: 'RULES', directive: 'go', maxTokens: 100, model: 'magpie/cheap', effort: undefined })
  assert.equal(result.warm, false)
  assert.equal(seen[0].messages[0].role, 'system')
  assert.equal(seen[0].messages[0].content[0].text, 'RULES')
  assert.equal(seen[0].model, 'cheap')
})

/** An LLM that knows which models its provider offers, and streams a plain note. */
function catalogLlm(seen, offered) {
  return {
    async resolveModelInfo(provider, model) {
      if (!offered.includes(model)) {
        const error = new Error('pi-ai provider "' + provider + '" has no configured model "' + model + '"')
        error.code = 'UNKNOWN_MODEL'
        throw error
      }
      return { provider, id: model, name: model, reasoning: { efforts: [{ id: 'high', name: 'high' }, { id: 'low', name: 'low' }] } }
    },
    async *stream(options) {
      seen.push(options)
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

test('a summary model the provider no longer offers follows the session instead of failing', async () => {
  // The real failure: a settings value outlived the catalog entry it named (a
  // removed id). Sending it anyway died inside the transport with a bare
  // UNKNOWN_MODEL, and the setting looked fine on the page. An unusable override
  // is no override: follow the session's route, and say so.
  const seen = []
  const logs = []
  const span = [{ seq: 1, message: { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'we need a kernel' }] } }]
  const result = await summarise({
    session: session(),
    span,
    llm: catalogLlm(seen, ['group/never-stuck']),
    rules: 'RULES', directive: 'go', maxTokens: 100,
    model: 'magpie/workbuddy/hy4free', effort: undefined, cold: true,
    log: (line) => logs.push(line),
  })
  // It fell back to the session's own route, provider and all.
  assert.equal(seen[0].provider, 'magpie')
  assert.equal(seen[0].model, 'group/never-stuck')
  assert.equal(result.model, 'group/never-stuck')
  // Following the session means following its effort too (here: high).
  assert.equal(seen[0].reasoningEffort, 'high')
  assert.ok(logs.some((line) => /workbuddy\/hy4free is not available.*following the session route magpie\/group\/never-stuck/.test(line)), 'the fallback is logged, not silent')
})

test('a summary model the provider still offers is used as chosen', async () => {
  const seen = []
  const span = [{ seq: 1, message: { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'we need a kernel' }] } }]
  const result = await summarise({
    session: session(),
    span,
    llm: catalogLlm(seen, ['group/never-stuck', 'cheap']),
    rules: 'RULES', directive: 'go', maxTokens: 100,
    model: 'magpie/cheap', effort: undefined, cold: true,
  })
  assert.equal(seen[0].model, 'cheap')
  assert.equal(result.model, 'cheap')
  // A chosen model with no chosen effort still starts at the bottom rung.
  assert.equal(seen[0].reasoningEffort, 'low')
})

test('a removed summary model with no session route is refused by its own error', async () => {
  // Nothing to fall back to: the resolution error is the truthful answer, not a
  // transport failure halfway through.
  const bare = { id: 'session-bare', surface: { nodes: [] } }
  const span = [{ seq: 1, message: { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'x' }] } }]
  await assert.rejects(
    () => summarise({ session: bare, span, llm: catalogLlm([], ['group/never-stuck']), rules: 'RULES', directive: 'go', maxTokens: 100, model: 'magpie/workbuddy/hy4free', effort: undefined, cold: true }),
    /has no configured model "workbuddy\/hy4free"/,
  )
})

test('a real resolveModelInfo failure is surfaced, not papered over by a fallback', async () => {
  // Only a removed model (UNKNOWN_MODEL) is a stale setting worth overriding. A
  // bad credential or a broken adapter is a real failure: it must reach the
  // caller as itself instead of being swapped for the session route and hidden.
  const llm = {
    async resolveModelInfo() {
      const error = new Error('invalid credentials for provider "magpie"')
      error.code = 'INVALID_CREDENTIAL'
      throw error
    },
    async *stream() {
      throw new Error('the stream should never be reached')
    },
  }
  const span = [{ seq: 1, message: { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'x' }] } }]
  await assert.rejects(
    () => summarise({ session: session(), span, llm, rules: 'RULES', directive: 'go', maxTokens: 100, model: 'magpie/cheap', effort: undefined, cold: true }),
    /invalid credentials for provider "magpie"/,
  )
})


test('a cold summary on a text-only route replaces images with placeholders before sending', async () => {
  const seen = []
  const llm = {
    async resolveModelInfo() { return { provider: 'magpie', id: 'group/never-stuck', inputModalities: ['text'] } },
    async *stream(options) { seen.push(options); yield { type: 'finish', reason: { kind: 'stop' } } },
  }
  const result = await summarise({
    session: session(), span: [imageNode('aa')], llm, rules: 'RULES', directive: 'go', maxTokens: 100,
    model: '', effort: undefined, cold: true,
    imagePath: (ref) => 'C:\\img\\' + String(ref.attachmentId).slice(-4),
  })
  assert.equal(seen.length, 1)
  const sent = JSON.stringify(seen[0].messages)
  assert.ok(!sent.includes('"type":"image"'))
  assert.match(sent, /\[image png 640x480 · sha256:aaaa/)
  const text = seen[0].messages.flatMap((m) => m.content).filter((b) => b.type === 'text').map((b) => b.text).join('\n')
  assert.match(text, /path "C:\\img\\aaaa"/)
  assert.equal(result.warm, false)
})

test('a warm summary that hits an image limitation retries once with placeholders and keeps the warm shape', async () => {
  const { messages, session: warm } = warmSession()
  messages[1] = imageNode('cc', 'see the screenshot').message
  const seen = []
  const llm = {
    async *stream(options) {
      seen.push(options)
      if (seen.length === 1) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_CONTENT', message: 'image blocks are not supported' } } }
        return
      }
      yield { type: 'text-delta', text: 'note text' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const span = [{ seq: 1, message: messages[1] }, { seq: 2, message: messages[2] }]
  const result = await summarise({ session: warm, span, llm, rules: 'RULES', directive: 'go', maxTokens: 900, model: '', effort: undefined, imagePath: (ref) => 'C:\\img\\' + String(ref.attachmentId).slice(-4) })
  assert.equal(seen.length, 2)
  assert.ok(seen[0].messages.some((m) => m.content.some((b) => b.type === 'image')))
  assert.ok(!seen[1].messages.some((m) => m.content.some((b) => b.type === 'image')))
  assert.match(JSON.stringify(seen[1].messages), /\[image png 640x480 · sha256:cccc/)
  assert.equal(seen[1].messages.length, seen[0].messages.length)
  assert.equal(seen[1].messages[0].content[0].text, 'you are a coding agent with tools')
  assert.equal(result.warm, true)
  assert.equal(result.text, 'note text')
})

test('a warm summary with a chosen summary model retries an image failure cold with placeholders', async () => {
  const { messages, session: warm } = warmSession()
  messages[1] = imageNode('dd', 'see the screenshot').message
  const seen = []
  const llm = {
    async resolveModelInfo() { return { inputModalities: ['image', 'text'] } },
    async *stream(options) {
      seen.push(options)
      if (seen.length === 1) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_CONTENT', message: 'image blocks are not supported' } } }
        return
      }
      yield { type: 'text-delta', text: 'cold note' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const span = [{ seq: 1, message: messages[1] }, { seq: 2, message: messages[2] }]
  const result = await summarise({ session: warm, span, llm, rules: 'RULES', directive: 'go', maxTokens: 900, model: 'magpie/cheap', effort: undefined, imagePath: (ref) => 'C:\\img\\' + String(ref.attachmentId).slice(-4) })
  assert.equal(seen.length, 2)
  assert.equal(seen[0].provider, 'deepseek')
  assert.equal(seen[1].provider, 'magpie')
  assert.equal(seen[1].model, 'cheap')
  assert.equal(seen[1].messages[0].role, 'system')
  assert.equal(seen[1].messages[0].content[0].text, 'RULES')
  assert.ok(!seen[1].messages.some((m) => m.content.some((b) => b.type === 'image')))
  assert.match(JSON.stringify(seen[1].messages), /\[image png 640x480 · sha256:dddd/)
  assert.equal(result.warm, false)
  assert.equal(result.model, 'cheap')
})

test('a cold summary that hits a multimodal error retries once with placeholders', async () => {
  const seen = []
  const llm = {
    async *stream(options) {
      seen.push(options)
      if (seen.length === 1) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'IMAGE_OFFLOAD_REQUIRED', message: 'too many image tokens' } } }
        return
      }
      yield { type: 'text-delta', text: 'cold note' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const result = await summarise({
    session: session(), span: [imageNode('bb')], llm, rules: 'RULES', directive: 'go', maxTokens: 100,
    model: '', effort: undefined, cold: true, imagePath: () => 'C:\\img\\bb.png',
  })
  assert.equal(seen.length, 2)
  assert.ok(seen[0].messages.some((m) => m.content.some((b) => b.type === 'image')))
  assert.ok(!seen[1].messages.some((m) => m.content.some((b) => b.type === 'image')))
  assert.match(JSON.stringify(seen[1].messages), /\[image png 640x480 · sha256:bbbb/)
  assert.equal(result.text, 'cold note')
})

test('a non-image summary error is not retried', async () => {
  const seen = []
  const llm = {
    async *stream(options) {
      seen.push(options)
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'connection lost mid-reply' } } }
    },
  }
  await assert.rejects(
    () => summarise({ session: session(), span: [imageNode('ee')], llm, rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true }),
    /connection lost mid-reply/,
  )
  assert.equal(seen.length, 1)
})

test('a non-image 400 is not treated as an image failure', async () => {
  const seen = []
  const llm = {
    async *stream(options) {
      seen.push(options)
      throw Object.assign(new Error('unsupported content type: application/octet-stream'), { status: 400 })
    },
  }
  await assert.rejects(
    () => summarise({ session: session(), span: [imageNode('ee')], llm, rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true, imagePath: () => 'C:\\img\\ee.png' }),
    /unsupported content type/,
  )
  assert.equal(seen.length, 1)
})

test('an image rejection nested in a cause is still retried once', async () => {
  const seen = []
  const llm = {
    async *stream(options) {
      seen.push(options)
      if (seen.length === 1) {
        throw new Error('request failed', { cause: { failure: { status: 400, code: 'INVALID_REQUEST', message: 'image input not supported' } } })
      }
      yield { type: 'text-delta', text: 'cold note' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const result = await summarise({
    session: session(), span: [imageNode('ac')], llm, rules: 'RULES', directive: 'go', maxTokens: 100,
    model: '', effort: undefined, cold: true, imagePath: () => 'C:\\img\\ac.png',
  })
  assert.equal(seen.length, 2)
  assert.ok(!seen[1].messages.some((m) => m.content.some((b) => b.type === 'image')))
  assert.equal(result.text, 'cold note')
})

test('a real image rejection with 400 still retries once with placeholders', async () => {
  const seen = []
  const llm = {
    async *stream(options) {
      seen.push(options)
      if (seen.length === 1) throw Object.assign(new Error('image input is not supported by this model'), { status: 400 })
      yield { type: 'text-delta', text: 'note text' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const result = await summarise({
    session: session(), span: [imageNode('ef')], llm, rules: 'RULES', directive: 'go', maxTokens: 100,
    model: '', effort: undefined, cold: true, imagePath: () => 'C:\\img\\ef.png',
  })
  assert.equal(seen.length, 2)
  assert.ok(seen[0].messages.some((m) => m.content.some((b) => b.type === 'image')))
  assert.ok(!seen[1].messages.some((m) => m.content.some((b) => b.type === 'image')))
  assert.equal(result.text, 'note text')
})

test('a cold request already stripped by the modality precheck is not retried again', async () => {
  let calls = 0
  const llm = {
    async resolveModelInfo() { return { inputModalities: ['text'] } },
    async *stream() {
      calls += 1
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'IMAGE_OFFLOAD_REQUIRED', message: 'too many image tokens' } } }
    },
  }
  await assert.rejects(
    () => summarise({ session: session(), span: [imageNode('ff')], llm, rules: 'RULES', directive: 'go', maxTokens: 100, model: '', effort: undefined, cold: true }),
    /IMAGE_OFFLOAD_REQUIRED|too many image tokens|stopped early/,
  )
  assert.equal(calls, 1)
})

test('a chosen model is used as written when the host cannot say what it offers', async () => {
  // No resolveModelInfo to consult: trust the setting rather than refuse the
  // fold. A chosen model still starts at the bottom effort rung.
  const seen = []
  const llm = {
    async *stream(options) {
      seen.push(options)
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const span = [{ seq: 1, message: { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'x' }] } }]
  const result = await summarise({ session: session(), span, llm, rules: 'RULES', directive: 'go', maxTokens: 100, model: 'magpie/cheap', effort: undefined, cold: true })
  assert.equal(seen[0].model, 'cheap')
  assert.equal(result.model, 'cheap')
  assert.equal(seen[0].reasoningEffort, 'low')
})

test('a fallback to a session that sets no effort pins none of its own', async () => {
  // Following the session must not invent an effort the session never set.
  const seen = []
  const noEffort = { id: 'session-no-effort', surface: { nodes: [] }, requestHeader: () => ({ config: { provider: 'magpie', model: 'group/never-stuck' } }) }
  const span = [{ seq: 1, message: { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'x' }] } }]
  const result = await summarise({ session: noEffort, span, llm: catalogLlm(seen, ['group/never-stuck']), rules: 'RULES', directive: 'go', maxTokens: 100, model: 'magpie/workbuddy/hy4free', effort: undefined, cold: true })
  assert.equal(seen[0].model, 'group/never-stuck')
  assert.equal('reasoningEffort' in seen[0], false)
  assert.equal(result.model, 'group/never-stuck')
})
