import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply, inject, name, projectDeclared } from '../index.js'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(pkg, '_tmp')

// Reconstruct a block's full original through unfold's bounded paging: line pages join
// with '\n', char pages (a single huge line, or a giant line inside a block) concatenate
// in place. Used where a test proves the whole original comes back, now that unfold hands
// back one bounded page at a time instead of the whole block in one call.
async function readAll(unfold, block, sess, startLine = 1, endLine = 0) {
  let text = ''
  let fromLine = startLine
  let charFrom = null
  let guard = 0
  while (guard++ < 100000) {
    const args = { block, from_line: fromLine }
    if (endLine) args.to_line = endLine
    if (charFrom !== null) args.char_from = charFrom
    const got = await unfold.execute(args, sess)
    if (!got.found) break
    if (got.char_from !== undefined) {
      if (charFrom === null && text.length > 0) text += '\n'
      text += got.text
      if (got.next_char != null) { charFrom = got.next_char; continue }
      charFrom = null
      if (got.next_line != null) { fromLine = got.next_line; continue }
      break
    }
    if (got.lines > 0 && text.length > 0) text += '\n'
    text += got.text
    if (got.next_line != null) { fromLine = got.next_line; continue }
    break
  }
  return text
}

function fakeContext(disposers, services = {}) {
  const tools = new Map()
  const handlers = new Map()
  // What the plugin publishes for the client's Remote methods (adgcNews, adgcStats).
  const provided = {}
  const ctx = {
    logger: {
      debug(line) {
        if (Array.isArray(services.lines)) services.lines.push(line)
      },
    },
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
      return disposer
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
    // The plugin now registers two `agent/pre-step` listeners: the reminder, then the
    // instruction diff with `prepend`. This double keeps the first one registered as the
    // handler it hands out - the reminder, which is what the tests here drive. The chain
    // itself, and the prepend that puts the diff outside it, is asserted in
    // instruction-diff.test.
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, handler)
    },
    get(key) {
      return services[key]
    },
    provide(key, service) {
      provided[key] = service
      return () => { delete provided[key] }
    },
    // cordis mounts an optional plugin body once every requested service is
    // present; the fold commands opt in through exactly that seam.
    inject(deps, callback) {
      const names = Array.isArray(deps) ? deps : Object.keys(deps)
      if (names.some((key) => services[key] === undefined)) return
      const scope = { ...ctx }
      for (const key of names) scope[key] = services[key]
      callback(scope)
    },
  }
  return { ctx, tools, handlers, provided }
}

/**
 * Mount on a given archive, and tear down on demand.
 *
 * A second mount on the same archive has to wait for the first kernel to die: two
 * kernels on one SQLite file contend for the write lock, and Windows keeps the
 * handle open for a moment after the kill. Teardown is idempotent so a test can
 * close early and the cleanup hook can still run.
 */
function mountOn(archive, config = {}, services = {}) {
  const disposers = []
  const { ctx, tools, handlers, provided } = fakeContext(disposers, services)
  apply(ctx, { archive, ...config })
  let closed = false
  return {
    tools,
    handlers,
    provided,
    async close() {
      if (closed) return
      closed = true
      for (const dispose of disposers.splice(0).reverse()) dispose()
      await new Promise((resolve) => setTimeout(resolve, 50))
    },
  }
}

/** Mount the plugin on a scratch archive, and make sure its kernel dies with the test. */
function mount(t, config = {}, services = {}) {
  mkdirSync(scratch, { recursive: true })
  const archive = mkdtempSync(join(scratch, 'plugin-'))
  const mounted = mountOn(archive, config, services)
  t.after(async () => {
    await mounted.close()
    rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return mounted
}

test('declares what it needs and what it is called', () => {
  assert.equal(name, 'dsh-adg-compact')
  assert.deepEqual(inject, ['tools'])
})

test('a config key the schema dropped is reported, not silently defaulted', async (t) => {
  // A renamed knob keeps the number the user set under the old name and falls back
  // to the default: the platform passes unknown keys straight through, and the
  // settings form can neither show nor delete them.
  mkdirSync(scratch, { recursive: true })
  const archive = mkdtempSync(join(scratch, 'plugin-'))
  const disposers = []
  const { ctx } = fakeContext(disposers, {})
  const seen = []
  ctx.logger = { debug(line) { seen.push(line) } }
  apply(ctx, { archive, protectMessages: 1, protectTurns: 1 })
  t.after(async () => {
    for (const dispose of disposers.reverse()) dispose()
    await new Promise((resolve) => setTimeout(resolve, 50))
    rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const warned = seen.filter((line) => /unknown config keys/.test(line))
  assert.equal(warned.length, 1)
  assert.match(warned[0], /: protectTurns$/)
  assert.doesNotMatch(warned[0], /protectMessages/)
})

// BEGIN TOOL_CONTRACTS
/**
 * 六工具下发给模型的原文与契约：description（路由文案）、parameters、output.schema。
 * 逐字钉住是故意的——改一个字就是一次要人看的改动，不该混在重构里悄悄发生。
 * 由 node scripts/gen-tool-contracts.mjs --write 重出，不要手改。
 */
const TOOL_CONTRACTS = {
  fold: {
    description: 'Fold a settled span of this conversation into one note, keeping the original in the local archive, retrievable with unfold. The range is chosen for you: the stretch before the newest user message, or - when that is too small - the settled work after it, never across a tool call and its result, never over a note, never over the newest user message. Nothing outside the span changes. Refuses with a reason when nothing is safely foldable, and the reason says what is in the way. The newest messages are off-limits and the window slides forward as work continues, so a refusal now is not a promise about later - but do not retry, do more work and fold again. Pass focus to name something that must survive; call recall instead when you only need one detail.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        focus: {
          type: 'string',
          description: 'What the note must not lose, in your own words. Optional.'
        },
        release: {
          type: 'array',
          items: {
            type: 'string'
          },
          description: 'Skill names this fold should stop re-attaching. Optional.'
        }
      }
    },
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        status: {
          type: 'string',
          description: 'folded or deferred'
        },
        block: {
          type: 'string',
          description: 'Archive block holding the original span.'
        },
        from_turn: {
          type: 'integer'
        },
        to_turn: {
          type: 'integer'
        },
        messages: {
          type: 'integer',
          description: 'How many surface messages the note replaced.'
        },
        before: {
          type: 'integer',
          description: 'Tokens the span held.'
        },
        after: {
          type: 'integer',
          description: 'Tokens the note costs.'
        },
        reason: {
          type: 'string',
          description: 'Why nothing was folded.'
        },
        detail: {
          type: 'string',
          description: 'One sentence explaining the refusal.'
        },
        released: {
          type: 'array',
          items: {
            type: 'string'
          },
          description: 'Skill names this fold released.'
        },
        ignored: {
          type: 'array',
          items: {
            type: 'string'
          },
          description: "Names not released: not in this session's skill ledger, or the write did not save."
        }
      },
      required: [
        'status'
      ]
    }
  },
  unfold: {
    description: 'Read back verbatim what fold archived or what a tool spilled. Use it when you think what you need has been folded or trimmed away. Ask for one line range on a long block rather than the whole thing. A single over-long line is paged by char: a char cut names from_line plus char_from/char_to, and you keep calling from the returned next_char until it is absent.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        block: {
          type: 'string',
          description: 'Block id from fold or recall, or the handle of a trimmed tool output.'
        },
        from_line: {
          type: 'integer',
          description: 'First line to read, 1-based. Optional.'
        },
        to_line: {
          type: 'integer',
          description: 'Last line to read, inclusive. Optional.'
        },
        char_from: {
          type: 'integer',
          description: 'Within the single line from_line: the 0-based char to start at. A char-cut handle names this.'
        },
        char_to: {
          type: 'integer',
          description: 'Within that line: the char to stop before (exclusive). A char-cut handle names this.'
        }
      },
      required: [
        'block'
      ]
    },
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        block: {
          type: 'string'
        },
        found: {
          type: 'boolean'
        },
        text: {
          type: 'string'
        },
        lines: {
          type: 'integer',
          description: 'Lines returned.'
        },
        total_lines: {
          type: 'integer',
          description: 'Lines the block holds.'
        },
        from_line: {
          type: 'integer'
        },
        to_line: {
          type: 'integer'
        },
        char_from: {
          type: 'integer',
          description: 'First char of this page within its line (char mode).'
        },
        char_to: {
          type: 'integer',
          description: 'Within that line, the end of the requested range (char mode). Echo it back with char_from to read the next page.'
        },
        total_chars: {
          type: 'integer',
          description: 'Chars in the line (char mode).'
        },
        next_char: {
          type: 'integer',
          description: 'Pass as char_from for the next page; absent when the range is fully read.'
        },
        next_line: {
          type: 'integer',
          description: 'Pass as from_line for the next page of a long block; absent when the block is fully read.'
        }
      },
      required: [
        'block',
        'found',
        'text'
      ]
    }
  },
  recall: {
    description: 'Full-text search across every span fold has archived in this profile. Use it to find one fact that was folded away without paying for the whole block: hits come back with the surrounding lines, and the block id plus line number to pass to unfold if you want more. Hits from the current session come first, then hits from other sessions; both groups run newest to oldest, and matching lines within a block run from the highest line number to the lowest.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          description: 'Words to find; plain text, case-insensitive.'
        },
        limit: {
          type: 'integer',
          description: 'Maximum hits to return (1-50). Defaults to 10.'
        },
        context_lines: {
          type: 'integer',
          description: 'Lines shown around each hit (0-10).'
        },
        cursor: {
          type: 'string',
          description: 'Where the previous page stopped, to read the next one.'
        }
      },
      required: [
        'query'
      ]
    },
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string'
        },
        total: {
          type: 'integer',
          description: 'Hits returned on this page (has_more says if another page follows).'
        },
        hits: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              block: {
                type: 'string'
              },
              line: {
                type: 'integer'
              },
              text: {
                type: 'string'
              },
              at: {
                type: 'string',
                description: 'When this block was archived, local time.'
              },
              before: {
                type: 'array',
                items: {
                  type: 'string'
                }
              },
              after: {
                type: 'array',
                items: {
                  type: 'string'
                }
              }
            },
            required: [
              'block',
              'line',
              'text'
            ]
          }
        },
        has_more: {
          type: 'boolean',
          description: 'More hits remain on the next page.'
        },
        cursor: {
          type: 'string',
          description: 'Pass this back to read the next page.'
        },
        scanned_blocks: {
          type: 'integer',
          description: 'Blocks the search walked.'
        }
      },
      required: [
        'query',
        'total',
        'hits'
      ]
    }
  },
  budget: {
    description: 'How much context this conversation is using, how much of the archive it is sitting on, and what fold would leave alone. Read-only.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {}
    },
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tokens: {
          type: 'integer',
          description: 'Tokens the next request will carry.'
        },
        window: {
          type: 'integer',
          description: 'The routed model context window, when known.'
        },
        percent: {
          type: 'integer',
          description: 'Share of the window in use.'
        },
        blocks: {
          type: 'integer',
          description: 'Archived spans held for this profile.'
        },
        bytes: {
          type: 'integer',
          description: 'Archive size on disk.'
        },
        protect_messages: {
          type: 'integer',
          description: 'How many newest messages stay out of the next fold.'
        },
        min_fold_tokens: {
          type: 'integer'
        },
        foldable_tokens: {
          type: 'integer',
          description: 'Tokens a fold would take out right now; 0 when nothing is foldable.'
        },
        foldable_messages: {
          type: 'integer'
        },
        foldable_reason: {
          type: 'string',
          description: 'Why a fold would take nothing, when it would take nothing.'
        },
        note: {
          type: 'string'
        },
        skills: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              name: {
                type: 'string'
              },
              state: {
                type: 'string',
                description: 'already, pending or released'
              }
            }
          },
          description: 'Skill ledger of this session, one entry per skill loaded. Omitted when empty.'
        }
      },
      required: [
        'tokens'
      ]
    }
  },
  delay: {
    description: 'Estimate how far the CURRENT big stage has progressed, so the SECOND (half-forced) reminder can land at its projected end - you may schedule this only once per fold cycle. A big stage is one coherent unit of work - the smallest chunk that still makes a clean checkpoint (say, one function changed with its test, not a whole module or a single edit). It ends where you would no longer need its middle steps verbatim; a handoff to someone else would suffice. When unsure, err smaller - an oversized stage reads as low completion and is more likely refused. percent = completion of the current big stage, 0-100 (100 = done, call fold instead); this is your estimate, not a measurement. The projected end cannot pass the half-forced reminder threshold or the forced-fold / compaction-engine threshold, whichever comes first. A share that would project beyond it is refused: the reply says when the next reminder will now come, how much earlier that is, and the smallest share that still fits. You may split the work into a smaller stage and call delay again.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        percent: {
          type: 'integer',
          description: 'Estimated completion of the current big stage, 0-100. 100 means done (fold instead).'
        }
      },
      required: [
        'percent'
      ]
    },
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        recorded: {
          type: 'boolean',
          description: 'Whether the next reminder threshold was re-timed.'
        },
        percent: {
          type: 'integer'
        },
        next_threshold: {
          type: 'integer',
          description: 'Tokens grown since the last fold at which the next reminder fires.'
        },
        detail: {
          type: 'string',
          description: 'One line for the model.'
        }
      },
      required: [
        'recorded',
        'detail'
      ]
    }
  },
  stash: {
    description: "Save important work so it survives the next fold. Call it just before you fold: the text is kept outside the conversation, and once the fold replaces the span that held it, it is put back into context verbatim as a user message led by 'Important info you stashed before the fold:'. It is one-shot — after it is brought back it is not kept, so stash again to carry it across another fold. Passing an empty string clears the current stash. Use it for the parts a fold would otherwise lose and a summary would not mention.",
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        content: {
          type: 'string',
          description: 'The text to stash; an empty string clears the current stash.'
        }
      },
      required: [
        'content'
      ]
    },
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        stored: {
          type: 'boolean',
          description: 'Whether a new stash was written (false when cleared).'
        },
        cleared: {
          type: 'boolean',
          description: 'Whether this call cleared the stash instead of writing one.'
        },
        chars: {
          type: 'integer',
          description: 'How many characters were stashed (0 when cleared).'
        }
      },
      required: [
        'stored'
      ]
    }
  }
}
// END TOOL_CONTRACTS

test('registers six tools with complete output contracts', (t) => {
  const { tools } = mount(t)
  assert.deepEqual([...tools.keys()].sort(), ['budget', 'delay', 'fold', 'recall', 'stash', 'unfold'])
  for (const tool of tools.values()) {
    assert.equal(tool.parameters.type, 'object')
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(typeof tool.output.schema, 'object')
    assert.equal(tool.output.schema.additionalProperties, false)
  }
  assert.equal(tools.get('fold').isConcurrencySafe(), false)
  assert.equal(tools.get('recall').isConcurrencySafe(), true)
  // The literal contract is the routing text the model reads: a diff here is a review event,
  // not a refactor - that is the whole point of pinning it.
  for (const [name, expected] of Object.entries(TOOL_CONTRACTS)) {
    const tool = tools.get(name)
    assert.deepEqual(
      { description: tool.description, parameters: tool.parameters, schema: tool.output.schema },
      expected,
      name + ': the tool contract the model sees changed',
    )
  }
})

// Guard: every tool's `parameters` and `output.schema` must stay inside the JSON-Schema
// subset the host's PTC type generator accepts. dsh-tools' jsonSchemaToTs first runs
// assertSupportedJsonSchema and, on any keyword outside that subset, silently degrades the
// whole node to `unknown` (the keyword sets live in dsh-tools' json-schema module:
// CONSTRAINT_KEYWORDS / ANNOTATION_KEYWORDS). This plugin registers tools through bare
// ctx.tools.register, which validates output.schema only - parameters are never checked -
// so without this a stray minimum / maximum could creep back in and quietly break the PTC
// signature again, exactly the way it did before.
const PTC_SCHEMA_KEYWORDS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'description', 'title', 'default', 'examples',
])
function schemaKeywordsOutsidePtc(node, path, out) {
  if (Array.isArray(node)) {
    node.forEach((item, index) => schemaKeywordsOutsidePtc(item, path + '[' + index + ']', out))
    return out
  }
  if (!node || typeof node !== 'object') return out
  for (const key of Object.keys(node)) {
    if (!PTC_SCHEMA_KEYWORDS.has(key)) out.push(path + '.' + key)
  }
  if (node.properties && typeof node.properties === 'object') {
    for (const [key, value] of Object.entries(node.properties)) schemaKeywordsOutsidePtc(value, path + '.properties.' + key, out)
  }
  if (node.items) schemaKeywordsOutsidePtc(node.items, path + '.items', out)
  if (Array.isArray(node.oneOf)) node.oneOf.forEach((item, index) => schemaKeywordsOutsidePtc(item, path + '.oneOf[' + index + ']', out))
  return out
}

test('the six tools keep their schemas inside the PTC type-generator subset', (t) => {
  const { tools } = mount(t)
  for (const [name, tool] of tools) {
    assert.deepEqual(schemaKeywordsOutsidePtc(tool.parameters, name + '.parameters', []), [], name + ': a parameter schema keyword outside the PTC subset would degrade the whole parameter node to unknown')
    assert.deepEqual(schemaKeywordsOutsidePtc(tool.output.schema, name + '.output', []), [], name + ': an output schema keyword outside the PTC subset would degrade the returned type to unknown')
  }
})

test('the tool boundary keeps only the keys a tool declares', () => {
  const schema = { type: 'object', additionalProperties: false, properties: { status: { type: 'string' }, block: { type: 'string' } } }
  // Declared keys survive; internal/undeclared ones (compactionId, *Seq, shadowed*, summary, foldable) are kept back.
  assert.deepEqual(
    projectDeclared(schema, { status: 'folded', block: 'b1', compactionId: 'x', summary: [], shadowedSeqs: [1], foldable: 5, after: 60 }),
    { status: 'folded', block: 'b1' },
  )
  // An undefined optional field is dropped, not turned into a key.
  assert.deepEqual(projectDeclared(schema, { status: 'deferred', detail: 'why' }), { status: 'deferred' })
  // Non-objects and schemas without properties pass straight through.
  assert.equal(projectDeclared(schema, 'text'), 'text')
  assert.deepEqual(projectDeclared({ type: 'object' }, { a: 1 }), { a: 1 })
  // A nested shape the schema closes is projected too: an array of objects keeps only each
  // item's declared keys, so an undeclared key at any depth is dropped (recall's hits.items
  // declares additionalProperties:false, and this is the guard against a leak that deep).
  const nested = { type: 'object', additionalProperties: false, properties: { hits: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { block: { type: 'string' }, text: { type: 'string' } } } } } }
  assert.deepEqual(
    projectDeclared(nested, { hits: [{ block: 'b', text: 't', leak: 'x' }] }),
    { hits: [{ block: 'b', text: 't' }] },
  )
})

test('the /hotfold and /coldfold commands ride in only when a command registry is present', (t) => {
  const registered = new Map()
  const commands = {
    register(definition) {
      registered.set(definition.name, definition)
      return () => registered.delete(definition.name)
    },
  }
  mount(t, {}, { commands })
  assert.deepEqual([...registered.keys()].sort(), ['coldfold', 'hotfold'])
  for (const name of ['hotfold', 'coldfold']) {
    const def = registered.get(name)
    assert.equal(def.name, name)
    assert.equal(typeof def.handler, 'function')
    assert.equal(typeof def.input.hint, 'string')
    assert.match(def.description, /fold/i)
  }
})

test('no command registry, no fold commands - and the tools still load', (t) => {
  const { tools } = mount(t)
  assert.deepEqual([...tools.keys()].sort(), ['budget', 'delay', 'fold', 'recall', 'stash', 'unfold'])
})

test('the fold tool says why it needs a session', async (t) => {
  const { tools } = mount(t)
  await assert.rejects(() => tools.get('fold').execute({}, {}), /needs a live session/)
})

test('registers both automatic behaviours', (t) => {
  const { handlers } = mount(t)
  assert.equal(typeof handlers.get('tools/post-execute'), 'function')
  assert.equal(typeof handlers.get('agent/pre-step'), 'function')
})

test('slims a large text result and keeps the rest of the decision', async (t) => {
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const text = Array.from({ length: 400 }, (_, index) => 'line ' + index + ' of a long command output').join('\n')
  const decision = await slim(
    { name: 'bash', signal: new AbortController().signal, agent: { session: { id: 'sess-large-1' } } },
    { isError: false, content: [{ type: 'text', text }] },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'accept')
  const shown = decision.content[0].text
  assert.ok(shown.length < text.length / 2)
  assert.match(shown, /elided/)
  assert.match(shown, /^line 0 of a long command output/)
})

test('leaves small results, failures, the skill loader and its own output alone', async (t) => {
  const { handlers } = mount(t)
  const slim = handlers.get('tools/post-execute')
  const small = { isError: false, content: [{ type: 'text', text: 'ok' }] }
  assert.deepEqual(await slim({ name: 'bash', signal: new AbortController().signal }, small, async () => ({ kind: 'accept' })), { kind: 'accept' })

  const big = { isError: false, content: [{ type: 'text', text: 'x'.repeat(20000) }] }
  assert.deepEqual(await slim({ name: 'bash', signal: new AbortController().signal }, { ...big, isError: true }, async () => ({ kind: 'accept' })), { kind: 'accept' })
  assert.deepEqual(await slim({ name: 'unfold', signal: new AbortController().signal }, big, async () => ({ kind: 'accept' })), { kind: 'accept' })
  // The skill loader hands over a whole procedure: hardcoded, never cut, whatever the config says.
  assert.deepEqual(await slim({ name: 'skill', signal: new AbortController().signal }, big, async () => ({ kind: 'accept' })), { kind: 'accept' })
})

test('a tool the config exempts from slimming is handed over exactly as produced', async (t) => {
  const wide = Array.from({ length: 400 }, (_, index) => 'line ' + index + ' of a long command output').join('\n')
  const result = { isError: false, content: [{ type: 'text', text: wide }] }
  const exec = { name: 'bash', signal: new AbortController().signal, agent: { session: { id: 'sess-exempt-1' } } }
  const run = (config) => mount(t, config).handlers.get('tools/post-execute')(exec, result, async () => ({ kind: 'accept' }))

  // The control: the same result, no entry - it is cut, so the list is what spares it.
  const cut = await run({ slimThresholdTokens: 1000 })
  assert.ok(cut.content[0].text.length < wide.length / 2, 'control: this result really is over the threshold')

  // Case and stray spaces are ignored; nothing is cut, spilled or marked.
  const kept = await run({ slimThresholdTokens: 1000, slimSkipTools: ' Bash ' })
  assert.deepEqual(kept, { kind: 'accept' })

  // The gate sits above the run_code branch too: that result is not even parsed.
  const logs = Array.from({ length: 400 }, (_, index) => 'log line ' + index)
  const rc = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-exempt-2' } } }
  const rcResult = { isError: false, value: { logs }, content: [{ type: 'text', text: logs.join('\n') }] }
  const rcKept = await mount(t, { slimThresholdTokens: 1000, slimSkipTools: 'run_code' })
    .handlers.get('tools/post-execute')(rc, rcResult, async () => ({ kind: 'accept' }))
  assert.deepEqual(rcKept, { kind: 'accept' })
})

test('the threshold is in tokens, and a bigger setting lets more through', async (t) => {
  const text = Array.from({ length: 400 }, (_, index) => 'line ' + index + ' of a long command output').join('\n')
  const big = { isError: false, content: [{ type: 'text', text }] }
  const call = (handlers, extra) => handlers.get('tools/post-execute')(
    { name: 'bash', signal: new AbortController().signal, agent: { session: { id: 'sess-threshold-1' } } },
    big,
    async () => ({ kind: 'accept' }),
    extra,
  )
  const tight = await call(mount(t, { slimThresholdTokens: 1000 }).handlers)
  assert.ok(tight.content[0].text.length < text.length / 2)

  const loose = mount(t, { slimThresholdTokens: 100000 })
  assert.deepEqual(await call(loose.handlers), { kind: 'accept' })
})

test('a failed command keeps its output, and a search result is never cut', async (t) => {
  const { handlers } = mount(t)
  const slim = handlers.get('tools/post-execute')
  const text = Array.from({ length: 400 }, (_, index) => 'row ' + index + ' of a long table').join('\n')
  const content = [{ type: 'text', text }]

  const failed = await slim(
    { name: 'bash', signal: new AbortController().signal },
    { isError: false, value: { exitCode: 1 }, content },
    async () => ({ kind: 'accept' }),
  )
  assert.deepEqual(failed, { kind: 'accept' })

  const searched = await slim(
    { name: 'grep', signal: new AbortController().signal },
    { isError: false, content },
    async () => ({ kind: 'accept' }),
  )
  assert.deepEqual(searched, { kind: 'accept' })
})

test('a multi-block result keeps its blocks and only shortens the wide ones', async (t) => {
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const wide = Array.from({ length: 600 }, (_, index) => 'stdout line ' + index).join('\n')
  const decision = await slim(
    { name: 'bash', signal: new AbortController().signal, agent: { session: { id: 'sess-multiblock-1' } } },
    { isError: false, content: [{ type: 'text', text: wide }, { type: 'text', text: 'tail note' }] },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.content.length, 2)
  assert.ok(decision.content[0].text.length < wide.length / 2)
  assert.equal(decision.content[1].text, 'tail note')
})

test('a lossy bash result spills its original and unfold reads it back', async (t) => {
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const wide = Array.from({ length: 400 }, (_, index) => 'line ' + index + ' of a long command output for spill testing').join('\n')
  const exec = { name: 'bash', signal: new AbortController().signal, agent: { session: { id: 'sess-spill-1' } } }
  const decision = await slim(exec, { isError: false, content: [{ type: 'text', text: wide }] }, async () => ({ kind: 'accept' }))
  assert.equal(decision.kind, 'accept')
  const shown = decision.content[0].text
  assert.match(shown, /lines elided \(~/)
  const match = shown.match(/unfold (b[0-9a-z]+)/)
  assert.ok(match, 'the cut text must name the spill block: ' + shown)
  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-spill-1' } }, signal: new AbortController().signal }
  assert.equal(await readAll(unfold, match[1], sess), wide, 'paging the block reconstructs the untouched original from the spill store')
})

test('a spilled from_line/to_line handle cuts the stored original exactly, despite lossless line folding', async (t) => {
  // Regression for the line-number drift. The kernel's gap line numbers are counted on a
  // buffer where blank runs are merged and >=3 repeated lines folded, but the kernel maps
  // them back to the STORED original's line numbers (origin map). So `unfold <block>
  // from_line A to_line B` must return exactly original lines A..B - not the normalized slice.
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const parts = []
  for (let i = 0; i < 400; i += 1) {
    parts.push('INFO row ' + i + ' payload padding padding')
    if (i % 40 === 0) { parts.push('DUP', 'DUP', 'DUP') }
    if (i % 50 === 0) { parts.push('', '', '') }
  }
  const wide = parts.join('\n')
  const exec = { name: 'bash', signal: new AbortController().signal, agent: { session: { id: 'sess-drift-1' } } }
  const decision = await slim(exec, { isError: false, content: [{ type: 'text', text: wide }] }, async () => ({ kind: 'accept' }))
  const shown = decision.content[0].text
  assert.match(shown, /lines elided \(~/)
  const m = shown.match(/unfold (b[0-9a-z]+) from_line (\d+) to_line (\d+)/)
  assert.ok(m, 'the cut names a spill block AND an original line range: ' + shown)
  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-drift-1' } }, signal: new AbortController().signal }
  const whole = await readAll(unfold, m[1], sess)
  assert.equal(whole, wide, 'paging the block returns the exact original, despite lossless line folding')
  const a = Number(m[2])
  const b = Number(m[3])
  const slice = wide.split('\n').slice(a - 1, b).join('\n')
  assert.ok(slice.length > 0, 'the named range must cover real original lines')
  const sliceBack = await readAll(unfold, m[1], sess, a, b)
  assert.equal(sliceBack, slice, 'from_line/to_line (paged) is exact against the stored original')
  assert.equal(sliceBack.split('\n').length, b - a + 1, 'the paged slice carries exactly the named lines')
})

test('a read result is trimmed but never spilled: the source is cheap to re-read', async (t) => {
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const wide = Array.from({ length: 400 }, (_, index) => 'line ' + index + ' of a long command output for spill testing').join('\n')
  const exec = { name: 'read', signal: new AbortController().signal, agent: { session: { id: 'sess-read-1' } } }
  const decision = await slim(exec, { isError: false, content: [{ type: 'text', text: wide }] }, async () => ({ kind: 'accept' }))
  const shown = decision.content[0].text
  assert.match(shown, /lines elided \(~/)
  // The text carries no "N: " line numbers, so the hint cannot name a file range.
  assert.match(shown, /\[re-run narrower\]/)
  assert.doesNotMatch(shown, /offset=/)
})

/** A read result as the model sees it: envelope, numbered lines, DSH's footer. */
function readEnvelope(offset, count, total = offset + count - 1) {
  const lines = ['<path>C:\\work\\sample.txt</path>', '<type>file</type>', '<content>']
  for (let i = 0; i < count; i += 1) {
    const number = offset + i
    lines.push(number + ': payload line ' + number + ' of a read result for the hint')
  }
  const end = offset + count - 1
  const footer = end < total
    ? '(Showing lines ' + offset + '-' + end + ' of ' + total + '. Use offset=' + (end + 1) + ' to continue.)'
    : '(End of file - total ' + total + ' lines)'
  lines.push('', footer, '</content>')
  return lines.join('\n')
}

test('a read hint names the file lines to re-read, not the result text lines the kernel counted', async (t) => {
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  for (const offset of [1, 501]) {
    const wide = readEnvelope(offset, 400, 1000)
    const exec = { name: 'read', signal: new AbortController().signal, agent: { session: { id: 'sess-read-offset-' + offset } } }
    const decision = await slim(exec, { isError: false, content: [{ type: 'text', text: wide }] }, async () => ({ kind: 'accept' }))
    const shown = decision.content[0].text
    const hint = shown.match(/\[re-read with offset=(\d+)\]/)
    assert.ok(hint, 'offset ' + offset + ': the read hint names a file line: ' + shown)
    const from = Number(hint[1])
    const shownNumbers = new Set(shown.split('\n').map((line) => /^(\d+):/.exec(line)).filter(Boolean).map((m) => Number(m[1])))
    const missing = []
    for (let number = offset; number < offset + 400; number += 1) if (!shownNumbers.has(number)) missing.push(number)
    assert.ok(missing.length > 0, 'offset ' + offset + ': the result was cut')
    assert.equal(from, missing[0], 'offset ' + offset + ': the re-read starts at the first file line the cut took away')
  }
})

test('a read cut that removed the envelope or the first numbered line falls back to re-run narrower', async (t) => {
  // A window whose middle is dense with error lines makes the kernel drop the head
  // anchor down past the envelope's first numbered line. The text then cannot say
  // which file line it counts from, so it must not print an offset at all.
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const lines = []
  for (let i = 0; i < 55; i += 1) {
    const number = 1 + i
    if (i < 17) lines.push('head pad ' + number + ' ' + 'x'.repeat(64))
    else if (i >= 37) lines.push('tail pad ' + number + ' ' + 'x'.repeat(64))
    else lines.push('error: step ' + number + ' failed hard ' + 'y'.repeat(135))
  }
  const wide = ['<path>C:\\work\\sample.txt</path>', '<type>file</type>', '<content>']
    .concat(lines.map((text, i) => (1 + i) + ': ' + text))
    .concat(['', '(End of file - total 55 lines)', '</content>']).join('\n')
  const exec = { name: 'read', signal: new AbortController().signal, agent: { session: { id: 'sess-read-headless-1' } } }
  const decision = await slim(exec, { isError: false, content: [{ type: 'text', text: wide }] }, async () => ({ kind: 'accept' }))
  const shown = decision.content[0].text
  assert.match(shown, /lines elided \(~/, 'this window must actually be cut: ' + shown)
  const shownNumbers = shown.split('\n').map((line) => /^(\d+):/.exec(line)).filter(Boolean).map((m) => Number(m[1]))
  assert.ok(shownNumbers[0] > 1, 'the cut must drop file line 1 so the envelope no longer anchors the count: ' + shown)
  assert.doesNotMatch(shown, /re-read with offset/)
  assert.match(shown, /\[re-run narrower\]/)
})

test('a numbered-looking result from a tool that is not read still says re-run narrower', async (t) => {
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const wide = Array.from({ length: 400 }, (_, index) => (index + 1) + ': match line ' + index + ' payload padding padding').join('\n')
  const exec = { name: 'glob', signal: new AbortController().signal, agent: { session: { id: 'sess-glob-1' } } }
  const decision = await slim(exec, { isError: false, content: [{ type: 'text', text: wide }] }, async () => ({ kind: 'accept' }))
  const shown = decision.content[0].text
  assert.match(shown, /lines elided \(~/)
  assert.match(shown, /\[re-run narrower\]/)
  assert.doesNotMatch(shown, /offset=/)
})

test('a read result that is spilled keeps its unfold handle verbatim', async (t) => {
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000, slimSpillSkipTools: '' })
  const slim = handlers.get('tools/post-execute')
  const wide = readEnvelope(501, 400)
  const exec = { name: 'read', signal: new AbortController().signal, agent: { session: { id: 'sess-read-spill-1' } } }
  const decision = await slim(exec, { isError: false, content: [{ type: 'text', text: wide }] }, async () => ({ kind: 'accept' }))
  const shown = decision.content[0].text
  const handle = shown.match(/\[unfold (b[0-9a-z]+) from_line (\d+) to_line (\d+)\]/)
  assert.ok(handle, 'a spilled read keeps a block handle on its original lines: ' + shown)
  assert.doesNotMatch(shown, /re-read with offset|re-run narrower/)
  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-read-spill-1' } }, signal: new AbortController().signal }
  const a = Number(handle[2])
  const b = Number(handle[3])
  const sliceBack = await readAll(unfold, handle[1], sess, a, b)
  assert.equal(sliceBack, wide.split('\n').slice(a - 1, b).join('\n'), 'the handle cuts the stored read text exactly')
})

test('a read result with one huge line is archived, so the cut line reads back whole', async (t) => {
  // A character cut inside a line has no narrower re-read: the same read returns
  // the same cut. Even a read result must therefore be spilled in that case.
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const wide = 'head line\n' + 'x'.repeat(9000) + '\ntail line'
  const exec = { name: 'read', signal: new AbortController().signal, agent: { session: { id: 'sess-read-2' } } }
  const decision = await slim(exec, { isError: false, content: [{ type: 'text', text: wide }] }, async () => ({ kind: 'accept' }))
  const shown = decision.content[0].text
  assert.match(shown, /chars elided/)
  const match = shown.match(/unfold (b[0-9a-z]+)/)
  assert.ok(match, 'a character-cut read must still be archived: ' + shown)
  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-read-2' } }, signal: new AbortController().signal }
  assert.equal(await readAll(unfold, match[1], sess), wide, 'paging the block returns the whole original line')
})

test('a character cut with nowhere to archive it is handed back whole', async (t) => {
  // No session means no spill store. Silent loss is worse than an oversized
  // result, so the untouched original wins.
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const wide = 'x'.repeat(9000)
  const exec = { name: 'bash', signal: new AbortController().signal }
  const decision = await slim(exec, { isError: false, content: [{ type: 'text', text: wide }] }, async () => ({ kind: 'accept' }))
  assert.equal(decision.content[0].text, wide)
  assert.doesNotMatch(decision.content[0].text, /chars elided/)
})

test('a character cut names a char range that pages the original back, never a dead end', async (t) => {
  // The PTC defect: unfold returns the whole line, inspect re-cuts it, a new block
  // appears - a loop that never reaches the original. The cut must instead hand back
  // a coordinate (line + char range) that pages the archived original one slice at a time.
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const line = '中'.repeat(3000) // one 3000-char CJK line: ~3000 tokens, over the 1000 threshold
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-char-range-1' } } }
  const result = { isError: false, value: { logs: [line] }, content: [{ type: 'text', text: line }] }
  const decision = await slim(exec, result, async () => ({ kind: 'accept' }))
  const shown = decision.content[0].text
  const m = shown.match(/unfold (b[0-9a-z]+) from_line (\d+) char_from (\d+) char_to (\d+)/)
  assert.ok(m, 'the char cut must name a line and a char range to page back: ' + shown)
  const [, block, fromLine, charFrom, charTo] = m
  assert.equal(fromLine, '1', 'the huge line is line 1')
  assert.equal(Number(charFrom), 260, 'the elided middle starts after the 260-char head')
  assert.equal(Number(charTo), 2900, 'and ends before the 100-char tail (3000 - 100)')

  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-char-range-1' } }, signal: new AbortController().signal }
  let got = await unfold.execute({ block, from_line: Number(fromLine), char_from: Number(charFrom), char_to: Number(charTo) }, sess)
  assert.equal(got.found, true)
  assert.ok(got.text.length > 0, 'the first page is non-empty')
  assert.equal(got.text, line.slice(260, 260 + got.text.length), 'the page is the exact original slice, not a 360-char fragment')
  let rebuilt = got.text
  let guard = 0
  while (got.next_char != null && guard++ < 100) {
    got = await unfold.execute({ block, from_line: Number(fromLine), char_from: got.next_char, char_to: Number(charTo) }, sess)
    rebuilt += got.text
  }
  assert.equal(rebuilt, line.slice(260, 2900), 'paging the char range reconstructs the exact elided middle')
})

test('a paged char slice fits under the threshold, so inspecting it is not cut again', async (t) => {
  // The self-cap is what makes recovery not depend on the model's discipline: a page
  // is small enough that putting it back in a run_code result is not cut, so the
  // fetch->inspect loop converges instead of re-cutting forever.
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const line = '中'.repeat(3000)
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-char-range-2' } } }
  const result = { isError: false, value: { logs: [line] }, content: [{ type: 'text', text: line }] }
  const shown = (await slim(exec, result, async () => ({ kind: 'accept' }))).content[0].text
  const m = shown.match(/unfold (b[0-9a-z]+) from_line (\d+) char_from (\d+) char_to (\d+)/)
  assert.ok(m)
  const [, block, fromLine, charFrom, charTo] = m
  const unfold = tools.get('unfold')
  const page = (await unfold.execute({ block, from_line: Number(fromLine), char_from: Number(charFrom), char_to: Number(charTo) }, { agent: { session: { id: 'sess-char-range-2' } }, signal: new AbortController().signal })).text
  // Feed the page back through the slim pipeline exactly as a PTC inspect would.
  const exec2 = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-char-range-2b' } } }
  const again = await slim(exec2, { isError: false, value: { logs: [page] }, content: [{ type: 'text', text: page }] }, async () => ({ kind: 'accept' }))
  assert.equal(again.content, undefined, 'the page is under the threshold, so nothing is cut and the result is untouched')
})

test('a char cut on a line with ANSI control codes pages back the text that was shown', async (t) => {
  // The C range is measured on the line AS SHOWN (ANSI/CR stripped). unfold normalizes the
  // raw archived line the same way before slicing, so the paged middle is exactly the clean
  // text the model saw - not the raw bytes, and not shifted by the escape-prefix length.
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const clean = '0123456789'.repeat(800) // 8000 chars, the stripped body
  const line = '\u001b[31m' + clean + '\u001b[0m'
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-ansi-1' } } }
  const result = { isError: false, value: { logs: [line] }, content: [{ type: 'text', text: line }] }
  const shown = (await slim(exec, result, async () => ({ kind: 'accept' }))).content[0].text
  const m = shown.match(/unfold (b[0-9a-z]+) from_line (\d+) char_from (\d+) char_to (\d+)/)
  assert.ok(m, 'an ANSI-bearing long line must still get a char-range handle: ' + shown)
  const [, block, fromLine, charFrom, charTo] = m
  assert.equal(Number(charFrom), 260)
  assert.equal(Number(charTo), 7900, 'the range is measured on the normalized line (8000 - 100)')
  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-ansi-1' } }, signal: new AbortController().signal }
  let got = await unfold.execute({ block, from_line: Number(fromLine), char_from: Number(charFrom), char_to: Number(charTo) }, sess)
  let rebuilt = got.text
  let guard = 0
  while (got.next_char != null && guard++ < 100) {
    got = await unfold.execute({ block, from_line: Number(fromLine), char_from: got.next_char, char_to: Number(charTo) }, sess)
    rebuilt += got.text
  }
  assert.equal(rebuilt, clean.slice(260, 7900), 'the paged middle is the clean text shown, not shifted raw bytes')
})

test('a long line ending in a bare carriage return pages back its middle', async (t) => {
  // line_body strips trailing CR/LF before strip_controls; the reader must too, or a bare
  // trailing CR looks like a cursor-return to an empty tail and the middle comes back empty.
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const clean = 'X'.repeat(6000)
  const line = clean + '\r'
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-cr-end' } } }
  const result = { isError: false, value: { logs: [line] }, content: [{ type: 'text', text: line }] }
  const shown = (await slim(exec, result, async () => ({ kind: 'accept' }))).content[0].text
  const m = shown.match(/unfold (b[0-9a-z]+) from_line (\d+) char_from (\d+) char_to (\d+)/)
  assert.ok(m, 'a bare-CR-ended long line must still get a char-range handle: ' + shown)
  const [, block, fromLine, charFrom, charTo] = m
  assert.equal(Number(charTo), 5900, 'total is 6000 (trailing CR is a line ending, not content)')
  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-cr-end' } }, signal: new AbortController().signal }
  let got = await unfold.execute({ block, from_line: Number(fromLine), char_from: Number(charFrom), char_to: Number(charTo) }, sess)
  let rebuilt = got.text
  let guard = 0
  while (got.next_char != null && guard++ < 100) {
    got = await unfold.execute({ block, from_line: Number(fromLine), char_from: got.next_char, char_to: Number(charTo) }, sess)
    rebuilt += got.text
  }
  assert.equal(rebuilt, clean.slice(260, 5900), 'the middle pages back fully, not empty')
})

test('a single-line JSON document that is structurally shrunk pages back to the exact original under PTC', async (t) => {
  // The reported defect: a single-line JSON tool result is structurally shrunk (I/S markers)
  // into ONE compact line. Retrieving it whole re-slims into another structural cut and loops
  // forever, so the information could not be recovered. unfold now pages it, and the page lands
  // under the threshold so it is not cut again - the document comes back.
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const doc = { items: Array.from({ length: 400 }, (_, i) => ({ id: i, name: 'item ' + i, blob: 'x'.repeat(60) })), note: 'end' }
  const json = JSON.stringify(doc)
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-json-1' } } }
  const result = { isError: false, value: { logs: [json] }, content: [{ type: 'text', text: json }] }
  const shown = (await slim(exec, result, async () => ({ kind: 'accept' }))).content[0].text
  assert.doesNotMatch(shown, /chars elided/, 'a JSON document is shrunk structurally, not by a char cut')
  const handles = [...shown.matchAll(/unfold (b[0-9a-z]+) from_line 1/g)]
  assert.equal(handles.length, 1, 'one document-level handle, not one per elided array/string: ' + shown.slice(0, 200))
  const block = handles[0][1]
  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-json-1' } }, signal: new AbortController().signal }
  assert.equal(await readAll(unfold, block, sess), json, 'paging the block reconstructs the exact single-line JSON')
  // A page put back through the PTC slim must not be cut again - that is what makes it converge.
  const page = await unfold.execute({ block, from_line: 1, char_from: 0 }, sess)
  assert.ok(page.next_char != null, 'the document is bigger than one page, so there is a next_char')
  const again = await slim(
    { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-json-2' } } },
    { isError: false, value: { logs: [page.text] }, content: [{ type: 'text', text: page.text }] },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(again.content, undefined, 'a paged slice is under the threshold, so it is not cut again')
})

test('a block whose text ends in a newline pages back byte for byte', async (t) => {
  // Regression: paging must not swallow the block's final newline, across MANY pages too.
  // Old whole-block unfold returned raw (newline included); the paged path must reproduce
  // that exactly, or "paged back == original" fails for any fold or spill block ending in a
  // newline. 2000 lines at this threshold forces dozens of pages, so the multi-page path is
  // covered, not just a single page.
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const wide = Array.from({ length: 2000 }, (_, i) => 'line ' + i + ' of a trailing-newline block').join('\n') + '\n'
  const exec = { name: 'bash', signal: new AbortController().signal, agent: { session: { id: 'sess-tailnl-1' } } }
  const shown = (await slim(exec, { isError: false, content: [{ type: 'text', text: wide }] }, async () => ({ kind: 'accept' }))).content[0].text
  const m = shown.match(/unfold (b[0-9a-z]+)/)
  assert.ok(m, 'the wide block is spilled: ' + shown)
  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-tailnl-1' } }, signal: new AbortController().signal }
  assert.equal(await readAll(unfold, m[1], sess), wide, 'the trailing newline comes back too, byte for byte')
})

test('a character cut on a re-readable tool with nowhere to archive is handed back whole', async (t) => {
  // A char cut cannot be narrowed by re-reading (the same read returns the same cut), so even
  // a cheap-to-re-read tool (read) must hand the whole result back when no block can hold it,
  // rather than drop the elided middle behind a re-read hint that cannot reach it.
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const wide = 'Q'.repeat(9000)
  const exec = { name: 'read', signal: new AbortController().signal } // no session: no spill store
  const decision = await slim(exec, { isError: false, content: [{ type: 'text', text: wide }] }, async () => ({ kind: 'accept' }))
  assert.equal(decision.content[0].text, wide, 'a char cut with no block and no narrower re-read must hand the whole result back')
  assert.doesNotMatch(decision.content[0].text, /elided/)
})

test('a run_code result is trimmed chunk by chunk, and its value is left whole', async (t) => {
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const bigChunk = Array.from({ length: 400 }, (_, i) => 'line ' + i + ' of a long tool output chunk').join('\n')
  const smallChunk = 'a short tail chunk from another tool'
  const logs = [bigChunk, smallChunk]
  const rendered = 'returned value'
  const contentText = logs.join('\n') + '\n' + rendered
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-run-code-1' } } }
  const result = { isError: false, value: { logs, result: rendered }, content: [{ type: 'text', text: contentText }] }
  const decision = await slim(exec, result, async () => ({ kind: 'accept' }))
  assert.equal(decision.kind, 'accept')
  const shown = decision.content[0].text
  assert.match(shown, /lines elided \(~/, 'the fat chunk is cut')
  assert.ok(shown.includes(smallChunk), 'the small chunk survives whole')
  assert.ok(shown.endsWith(rendered), 'the rendered return stays at the tail')
  const ids = [...shown.matchAll(/unfold (b[0-9a-z]+)/g)].map((m) => m[1])
  assert.equal(ids.length, 1, 'only the fat chunk earns a recovery hint')
  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-run-code-1' } }, signal: new AbortController().signal }
  assert.equal(await readAll(unfold, ids[0], sess), bigChunk, 'paging the block returns just that chunk, not the whole run_code output')
  assert.equal(result.value.logs.length, 2, 'the program value is untouched')
  assert.equal(result.value.logs[0], bigChunk, 'the program value is untouched')
})

test('a host-framed run_code result (text blocks concatenated, no separator) is trimmed chunk by chunk', async (t) => {
  // The host renders a run_code result as its logs' text blocks joined with '' - a
  // console.log entry already ends with its own newline. A newline-joined fixture is not
  // what the model sees: a frame that needs an invented separator never matches.
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const bigChunk = Array.from({ length: 400 }, (_, i) => 'line ' + i + ' of a long tool output chunk').join('\n') + '\n'
  const smallChunk = 'a short tail chunk from another tool\n'
  const logs = [bigChunk, smallChunk]
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-run-code-host-1' } } }
  const result = { isError: false, value: { logs }, content: [{ type: 'text', text: logs.join('') }] }
  const decision = await slim(exec, result, async () => ({ kind: 'accept' }))
  assert.equal(decision.kind, 'accept')
  const shown = decision.content[0].text
  assert.match(shown, /lines elided \(~/, 'the fat chunk is cut')
  assert.ok(shown.includes(smallChunk), 'the small chunk survives whole')
  const ids = [...shown.matchAll(/unfold (b[0-9a-z]+)/g)].map((m) => m[1])
  assert.equal(ids.length, 1, 'only the fat chunk earns a recovery hint')
  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-run-code-host-1' } }, signal: new AbortController().signal }
  assert.equal(await readAll(unfold, ids[0], sess), bigChunk, 'paging the block returns that chunk, newline included')
  assert.equal(result.value.logs.length, 2, 'the program value is untouched')
})

test('a host-framed run_code details block rides beside the trimmed logs verbatim', async (t) => {
  // The host appends its details (a sandbox notice, a truncation note) as a second text
  // block after the logs. It is not part of any log unit and must survive whole.
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const bigChunk = Array.from({ length: 400 }, (_, i) => 'line ' + i + ' of a long tool output chunk').join('\n') + '\n'
  const notice = 'File sandbox enforcement is partial on this host.'
  const logs = [bigChunk]
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-run-code-host-2' } } }
  const result = { isError: false, value: { logs, sandbox: { enforcement: 'partial' } }, content: [{ type: 'text', text: logs.join('') }, { type: 'text', text: notice }] }
  const decision = await slim(exec, result, async () => ({ kind: 'accept' }))
  const shown = decision.content[0].text
  assert.match(shown, /lines elided \(~/, 'the fat chunk is cut')
  assert.ok(shown.endsWith(notice), 'the details block stays at the tail, verbatim')
})

test('a run_code of many small chunks is left whole, never cut as one blob', async (t) => {
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const chunk = (n) => Array.from({ length: 40 }, (_, i) => 'line ' + i + ' of chunk ' + n).join('\n')
  const logs = Array.from({ length: 30 }, (_, n) => chunk(n))
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-run-code-2' } } }
  const result = { isError: false, value: { logs }, content: [{ type: 'text', text: logs.join('\n') }] }
  assert.deepEqual(await slim(exec, result, async () => ({ kind: 'accept' })), { kind: 'accept' }, 'each chunk fits, so nothing is cut - no whole-blob fallback')
})

test('a run_code return value is trimmed like a log chunk, and unfold reads it back', async (t) => {
  const { tools, handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const bigReturn = Array.from({ length: 400 }, (_, i) => 'return row ' + i + ' of a long returned value').join('\n')
  const logs = ['a tiny log line']
  const contentText = logs.join('\n') + '\n' + bigReturn
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-run-code-ret' } } }
  const result = { isError: false, value: { logs, result: bigReturn }, content: [{ type: 'text', text: contentText }] }
  const decision = await slim(exec, result, async () => ({ kind: 'accept' }))
  assert.equal(decision.kind, 'accept')
  const shown = decision.content[0].text
  assert.match(shown, /lines elided \(~/, 'the big return is cut')
  assert.ok(shown.includes('a tiny log line'), 'the tiny log survives')
  const match = shown.match(/unfold (b[0-9a-z]+)/)
  assert.ok(match, 'the trimmed return names its block: ' + shown)
  const unfold = tools.get('unfold')
  const sess = { agent: { session: { id: 'sess-run-code-ret' } }, signal: new AbortController().signal }
  assert.equal(await readAll(unfold, match[1], sess), bigReturn, 'paging the block returns the full return value')
  assert.equal(result.value.result, bigReturn, 'value untouched')
})

test('a run_code return is trimmed but a sandbox notice in the tail is kept', async (t) => {
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const bigReturn = Array.from({ length: 400 }, (_, i) => 'line ' + i + ' of a huge returned blob').join('\n')
  const notice = 'File sandbox enforcement is partial on this host.'
  const logs = ['tiny']
  const contentText = logs.join('\n') + '\n' + bigReturn + '\n' + notice
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-run-code-sb' } } }
  const result = { isError: false, value: { logs, result: bigReturn, sandbox: { enforcement: 'partial' } }, content: [{ type: 'text', text: contentText }] }
  const decision = await slim(exec, result, async () => ({ kind: 'accept' }))
  const shown = decision.content[0].text
  assert.match(shown, /lines elided \(~/)
  assert.ok(shown.includes(notice), 'the sandbox notice is preserved verbatim')
  assert.ok(shown.trimEnd().endsWith(notice), 'the notice stays at the tail')
})

test('a run_code with no logs still trims a huge return value', async (t) => {
  const { handlers } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  const bigReturn = Array.from({ length: 400 }, (_, i) => 'value line ' + i + ' of a big no-log return').join('\n')
  const exec = { name: 'run_code', signal: new AbortController().signal, agent: { session: { id: 'sess-run-code-nolog' } } }
  const result = { isError: false, value: { logs: [], result: bigReturn }, content: [{ type: 'text', text: bigReturn }] }
  const decision = await slim(exec, result, async () => ({ kind: 'accept' }))
  assert.equal(decision.kind, 'accept')
  assert.match(decision.content[0].text, /lines elided \(~/, 'a zero-log run_code still trims its return')
})

test('a setting saved mid-session is already in force on the next call', async (t) => {
  // The host hands volatile settings over as live accessors; a snapshot would
  // leave a saved change waiting for a reload. Only binary and archive are read
  // once, because the kernel process is started with them.
  let threshold = 300
  const { handlers } = mount(t, { slimThresholdTokens: { get: () => threshold } })
  const slim = handlers.get('tools/post-execute')
  const text = Array.from({ length: 400 }, (_, index) => 'line ' + index).join('\n')
  const call = () => slim(
    { name: 'bash', signal: new AbortController().signal },
    { isError: false, content: [{ type: 'text', text }] },
    async () => ({ kind: 'accept' }),
  )
  assert.ok((await call()).content, 'the old threshold should still cut')
  threshold = 10_000_000
  assert.deepEqual(await call(), { kind: 'accept' }, 'the new threshold should already apply')
})

test('a disabled plugin touches nothing', async (t) => {
  const { handlers } = mount(t, { enabled: false })
  const slim = handlers.get('tools/post-execute')
  const big = { isError: false, content: [{ type: 'text', text: 'x'.repeat(20000) }] }
  assert.deepEqual(await slim({ name: 'bash', signal: new AbortController().signal }, big, async () => ({ kind: 'accept' })), { kind: 'accept' })
})

/** A meter whose reading the test moves by hand. */
function fakeMeter(readings) {
  return {
    measure: () => ({ totalTokens: readings.tokens }),
    contextPressure: () => (readings.window ? { contextWindow: readings.window } : {}),
    // The platform's own cost of one message: four characters a token, plus role
    // framing. Only the trim ledger reads it, and only to price what it removed.
    estimateMessage: (message) => {
      const text = (message.content || []).map((block) => (block.type === 'text' ? block.text : JSON.stringify(block))).join('')
      return Math.ceil(text.length / 4) + 4
    },
  }
}

/** A meter that prices the envelope too: totalTokens includes the tool schemas, surfaceTokens
 * is the bare surface. Proves the REAL wiring seeds the baseline only once tools are priced. */
function surfaceMeter(readings) {
  return {
    measure: () => ({ totalTokens: readings.tokens, surfaceTokens: readings.surface }),
    contextPressure: () => (readings.window ? { contextWindow: readings.window } : {}),
    estimateMessage: () => 5,
  }
}

const settle = (handlers, agent) => handlers.get('agent/pre-step')({ agent, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))

test('the soft threshold scales with the window and stops at the ceiling', async (t) => {
  const readings = { tokens: 1000, window: 200000 }
  const { handlers } = mount(t, {}, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent) // first look only records the baseline
  readings.tokens = 1000 + 59999
  assert.deepEqual((await settle(handlers, agent)).messages, [])
  readings.tokens = 1000 + 60000 // 30% of a 200k window
  assert.equal((await settle(handlers, agent)).messages.length, 1)

  const wide = { tokens: 1000, window: 1000000 }
  const other = mount(t, {}, { tokenMeter: fakeMeter(wide) })
  const session = { surface: { nodes: [] } }
  await settle(other.handlers, { session })
  wide.tokens = 1000 + 79999
  assert.deepEqual((await settle(other.handlers, { session })).messages, [])
  wide.tokens = 1000 + 80000 // the ceiling: 30% of a million would be 300k
  assert.equal((await settle(other.handlers, { session })).messages.length, 1)
})

test('the unheeded ladder escalates soft, half-forced, then forced', async (t) => {
  const readings = { tokens: 1000, window: 300000 }
  // noteLanguage 'zh' would make the note Chinese; the reminder text itself stays English.
  // softGrowthRatio 0.1: soft at 30k; the default half rung is 60% of 300k = 180k,
  // then one more step to the forced rung at 210k.
  const { handlers } = mount(t, { noteLanguage: 'zh', softGrowthRatio: 0.1 }, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  readings.tokens = 31000 // grown 30,000
  const first = (await settle(handlers, agent)).messages[0].content[0].text
  assert.match(first, /Soft reminder 1:/)
  assert.match(first, /checkpoint, not the end of the task/)
  assert.doesNotMatch(first, /[\u4e00-\u9fff]/, 'the reminder carries no Chinese even under noteLanguage zh')

  readings.tokens = 60999
  assert.deepEqual((await settle(handlers, agent)).messages, [])
  readings.tokens = 181000 // grown 180,000 -> the default half rung
  const second = (await settle(handlers, agent)).messages[0].content[0].text
  assert.match(second, /Reminder 2 \(half-forced\):/)
  assert.match(second, /call fold immediately/)
  assert.match(second, /retrievable/)
  assert.doesNotMatch(second, /[\u4e00-\u9fff]/, 'the repeat reminder carries no Chinese either')

  readings.tokens = 211000 // grown 210,000 -> forced
  assert.match((await settle(handlers, agent)).messages[0].content[0].text, /Reminder 3 \(forced\):/)
})

test('a step wider than the first threshold is clamped to it', async (t) => {
  const readings = { tokens: 1000, window: 200000 }
  // The configured rung is off here, so the second reminder is the clamped step itself.
  const { handlers } = mount(t, { noticeStep: 500000, softGrowthRatio: 0.1, halfForcedRatio: 0, halfForcedCeiling: 0 }, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  readings.tokens = 1000 + 20000 // soft at 10% of 200k
  assert.equal((await settle(handlers, agent)).messages.length, 1)
  readings.tokens = 1000 + 39999 // one short of the clamped 20k step (T1 = 20k)
  assert.deepEqual((await settle(handlers, agent)).messages, [])
  readings.tokens = 1000 + 40000
  assert.equal((await settle(handlers, agent)).messages.length, 1)
})

test('a forced fold that cannot run leaves the step alone', async (t) => {
  const readings = { tokens: 1000, window: 100000 }
  const { handlers } = mount(t, { forceFoldAt: 0.8 }, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  readings.tokens = 90000 // past 80%: the plugin tries to fold on its own
  const decision = await settle(handlers, agent)
  assert.equal(decision.kind, 'enter')
})

test('the growth notice stays silent without a meter', async (t) => {
  const { handlers } = mount(t)
  const preStep = handlers.get('agent/pre-step')
  const decision = { kind: 'enter', messages: [] }
  assert.deepEqual(await preStep({ agent: { session: { surface: { nodes: [] } } } }, async () => decision), decision)
  assert.deepEqual(await preStep({ agent: { session: { surface: { nodes: [] } } } }, async () => ({ kind: 'reject' })), { kind: 'reject' })
})
/** A session whose log ends on this turn's start, `idle` minutes after the last one. */
test('a restart continues the growth of a session instead of starting from zero', async (t) => {
  const readings = { tokens: 61000, window: 300000 }
  const { handlers } = mount(t, { softGrowthRatio: 0.2 }, { tokenMeter: fakeMeter(readings) })
  await settle(handlers, { session: { id: 'restart-1' } }) // records and persists a 61k baseline
  // A restart is a new process: the WeakMap is empty and only the archive remembers.
  readings.tokens = 122000 // 61k of growth, exactly the 20% threshold of a 300k window
  const resumed = await settle(handlers, { session: { id: 'restart-1' } })
  assert.equal(resumed.messages.length, 1, 'the archived baseline is reused, so growth did not reset')
})

test("a forked session starts from its own token, not its parent's", async (t) => {
  // The platform hands a plugin no parent id for a user fork (only subagent
  // sessions carry header.parentSession), so a branch cannot inherit. Even when a
  // plausible parent baseline exists, a seeded child seeds from its own tokens.
  const readings = { tokens: 61000, window: 300000 }
  const { handlers } = mount(t, { softGrowthRatio: 0.2 }, { tokenMeter: fakeMeter(readings) })
  await settle(handlers, { session: { id: 'branch-parent' } }) // a 61k parent baseline exists
  const child = { session: { id: 'branch-child', header: { isSeeded: true, parentSession: 'branch-parent' } } }
  readings.tokens = 152000
  await settle(handlers, child) // seeds its own baseline at 152k, ignoring the parent
  readings.tokens = 182000 // only 30k of its own growth, under the 60k threshold
  assert.equal((await settle(handlers, child)).messages.length, 0, 'a fork does not inherit; it starts from its own token')
})

test('a subagent session does not inherit the baseline of its parent', async (t) => {
  const readings = { tokens: 61000, window: 300000 }
  const { handlers } = mount(t, { softGrowthRatio: 0.2 }, { tokenMeter: fakeMeter(readings) })
  await settle(handlers, { session: { id: 'sub-parent' } }) // parent baseline 61k persisted
  const agent = { session: { id: 'sub-child', header: { parentSession: 'sub-parent', origin: 'subagent' } } }
  readings.tokens = 152000
  await settle(handlers, agent) // a subagent seeds its own baseline here
  readings.tokens = 182000 // only 30k of its own growth, under the 60k threshold
  assert.equal((await settle(handlers, agent)).messages.length, 0, 'a subagent starts from its own token count')
})

test('a baseline left high by a fold re-anchors down, so growth counts from the real size', async (t) => {
  // Reproduces the fold bug: the fold settles the baseline from a provider-anchored
  // total that overstates the small post-fold remainder (83,000 here, truth 26,000).
  // A warm session used to keep that inflated anchor forever; it must re-anchor down
  // so the reminder fires at 26,000 + threshold, not 83,000 + threshold.
  const readings = { tokens: 83000, window: 1048576 }
  const { handlers } = mount(t, { softGrowthRatio: 0.3, softGrowthCeiling: 256000 }, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { id: 'fold-inflated-1', surface: { nodes: [] } } }
  await settle(handlers, agent) // seed: baseline recorded as 83,000
  readings.tokens = 26000 // the fold lands and the meter re-reads the real remainder
  assert.deepEqual((await settle(handlers, agent)).messages, [], 'the downward re-anchor is silent')
  readings.tokens = 26000 + 256000 - 1
  assert.deepEqual((await settle(handlers, agent)).messages, [], 'still under the threshold from the real size')
  readings.tokens = 26000 + 256000
  assert.equal((await settle(handlers, agent)).messages.length, 1, 'fires at 26,000 + 256k, proving the 83k anchor was dropped')
})

test('the real wiring seeds the baseline only once the tool envelope is priced, so a fresh session grows from the floor', async (t) => {
  const readings = { tokens: 0, surface: 0, window: 300000 }
  const { handlers } = mount(t, { softGrowthRatio: 0.1 }, { tokenMeter: surfaceMeter(readings) })
  const agent = { session: { id: 'env-seed-1', surface: { nodes: [] } } }
  // Empty surface: total 0 -> defers, never seeds a 0 baseline.
  assert.deepEqual((await settle(handlers, agent)).messages, [], 'nothing to seed on an empty surface')
  // Partial: system prompt only, tool schemas not priced yet (total == surface) -> still defers.
  readings.tokens = 5000; readings.surface = 5000
  assert.deepEqual((await settle(handlers, agent)).messages, [], 'an unpriced-tools reading is not a baseline')
  // Enveloped: tools priced (total 40,000 > surface 5,000) -> baseline 40,000, silent.
  readings.tokens = 40000; readings.surface = 5000
  assert.deepEqual((await settle(handlers, agent)).messages, [], 'the enveloped total becomes the baseline')
  // Growth counts from 40,000: 10% of a 300k window is 30,000.
  readings.tokens = 40000 + 30000 - 1
  assert.deepEqual((await settle(handlers, agent)).messages, [], 'still under T1 from the floor')
  readings.tokens = 40000 + 30000
  assert.equal((await settle(handlers, agent)).messages.length, 1, 'soft fires one real T1 after the envelope, not 40k early')
})

function wakingSession(idle) {
  const now = 1_700_000_000_000
  const events = [
    { type: 'turn/start', time: now - idle * 60000 - 60000 },
    { type: 'turn/end', time: now - idle * 60000 },
    { type: 'turn/start', time: now },
  ]
  return {
    surface: { nodes: [] },
    get seq() {
      return events.length
    },
    eventAt(seq) {
      return events[seq]
    },
  }
}

const stepOf = (handlers, agent, step) => handlers.get('agent/pre-step')(
  { agent, step, turn: 2, signal: new AbortController().signal },
  async () => ({ kind: 'enter', messages: [] }),
)

test('a session that wakes up after the cache expired folds before the step runs', async (t) => {
  // Fifteen minutes set explicitly; twenty is past it. The fold is tried once, on
  // the first step of the turn, and the log says how long the silence was.
  const lines = []
  const { handlers } = mount(t, { idleFoldMode: 'cold', idleFoldAfterMinutes: 15 }, { tokenMeter: fakeMeter({ tokens: 1000, window: 1000000 }), lines })
  await stepOf(handlers, { session: wakingSession(20) }, 1)
  assert.equal(lines.filter((line) => /cold fold after 20 min idle/.test(line)).length, 1)
})

test('a short silence, a later step and a zero setting all leave the cache alone', async (t) => {
  const lines = []
  const { handlers } = mount(t, { idleFoldMode: 'cold', idleFoldAfterMinutes: 15 }, { tokenMeter: fakeMeter({ tokens: 1000, window: 1000000 }), lines })
  const cold = () => lines.filter((line) => /cold fold/.test(line))

  await stepOf(handlers, { session: wakingSession(14) }, 1) // inside the configured 15
  assert.deepEqual(cold(), [])
  await stepOf(handlers, { session: wakingSession(20) }, 2) // mid-turn: the cache is warm
  assert.deepEqual(cold(), [])

  const off = []
  const zero = mount(t, { idleFoldMode: 'off' }, { tokenMeter: fakeMeter({ tokens: 1000, window: 1000000 }), lines: off })
  await stepOf(zero.handlers, { session: wakingSession(600) }, 1)
  assert.deepEqual(off.filter((line) => /cold fold/.test(line)), [])
})

test('a custom cache lifetime moves the trigger', async (t) => {
  const lines = []
  const { handlers } = mount(t, { idleFoldMode: 'cold', idleFoldAfterMinutes: 5 }, { tokenMeter: fakeMeter({ tokens: 1000, window: 1000000 }), lines })
  await stepOf(handlers, { session: wakingSession(6) }, 1)
  assert.equal(lines.filter((line) => /cold fold after 6 min idle/.test(line)).length, 1)
})

test('the idle fold mode is the only gate: warm never cold-folds on the waking step', async (t) => {
  const lines = []
  const warm = mount(t, { idleFoldMode: 'warm', idleFoldAfterMinutes: 15 }, { tokenMeter: fakeMeter({ tokens: 1000, window: 1000000 }), lines })
  await stepOf(warm.handlers, { session: wakingSession(20) }, 1)
  assert.equal(lines.filter((line) => /cold fold/.test(line)).length, 0, 'the warm mode leaves the cold path alone')
  const cold = mount(t, { idleFoldMode: 'cold', idleFoldAfterMinutes: 15 }, { tokenMeter: fakeMeter({ tokens: 1000, window: 1000000 }), lines })
  await stepOf(cold.handlers, { session: wakingSession(20) }, 1)
  assert.equal(lines.filter((line) => /cold fold after 20 min idle/.test(line)).length, 1, 'the cold mode is the one that folds on waking')
})

test('a warm idle timer reaches the session-event hook and wakes its live agent with the English message', async (t) => {
  const calls = []
  const events = []
  const session = {
    id: 'idle-warm-sess', header: {}, surface: { nodes: [] },
    get seq() { return events.length }, eventAt(i) { return events[i] },
  }
  const agent = { session, status: 'idle', followup(message) { calls.push(message) } }
  const lines = []
  const { handlers } = mount(t, { idleFoldMode: 'warm', idleFoldWarmTrigger: 'session', idleFoldAfterMinutes: 10, minFoldTokens: 100 }, { tokenMeter: fakeMeter({ tokens: 50000, window: 1000000 }), lines })
  await handlers.get('agent/pre-step')({ agent, step: 1, turn: 1, signal: new AbortController().signal }, async () => ({ kind: 'reject' }))
  const original = globalThis.setTimeout
  let held = null
  globalThis.setTimeout = (fn, ms) => { held = { fn, ms }; return { unref() {} } }
  try {
    handlers.get('session/event')(session, { type: 'turn/end', time: Date.now(), data: { turn: 1 } })
  } finally { globalThis.setTimeout = original }
  assert.ok(held, 'the warm mode armed a timer from the turn-end event')
  assert.ok(held.ms <= 10 * 60_000 && held.ms > 9 * 60_000)
  held.fn()
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].content[0].text, 'You may first save important work by calling the stash tool (its content is carried back after the fold), then call the fold tool once with a focus you choose, and do nothing else.')
  assert.match(calls[0].content[0].text, /fold tool once/)
  assert.equal(calls[0].source.kind, 'dsh-adg-compact')
})

test('a confirmed warm preheat fold concludes the turn; an ordinary fold does not', async (t) => {
  const calls = []
  const events = []
  const session = { id: 'idle-conclude-sess', header: {}, surface: { nodes: [] }, get seq() { return events.length }, eventAt(i) { return events[i] } }
  const agent = { session, status: 'idle', followup(message) { calls.push(message) } }
  const { handlers, tools } = mount(t, { idleFoldMode: 'warm', idleFoldWarmTrigger: 'session', idleFoldAfterMinutes: 10, minFoldTokens: 100 }, { tokenMeter: fakeMeter({ tokens: 50000, window: 1000000 }) })
  await handlers.get('agent/pre-step')({ agent, step: 1, turn: 1, signal: new AbortController().signal }, async () => ({ kind: 'reject' }))
  const original = globalThis.setTimeout
  let held = null
  globalThis.setTimeout = (fn, ms) => { held = { fn, ms }; return { unref() {} } }
  try { handlers.get('session/event')(session, { type: 'turn/end', time: Date.now(), data: { turn: 1 } }) } finally { globalThis.setTimeout = original }
  held.fn()
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
  assert.equal(calls.length, 1)
  handlers.get('session/event')(session, { type: 'turn/start', data: { turn: 2 } })
  const decision = await handlers.get('agent/pre-step')({ agent, step: 1, turn: 2, messages: [calls[0]], signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  assert.equal(decision.kind, 'enter')
  let concluded = 0
  const exec = { agent, signal: new AbortController().signal, concludeTurn() { concluded += 1 } }
  const out = await tools.get('fold').execute({}, exec)
  assert.equal(out.status, 'deferred')
  assert.equal(concluded, 1, 'a confirmed preheat fold result carries concludesTurn')
  handlers.get('session/event')(session, { type: 'turn/end', time: Date.now(), data: { turn: 2 } })
  concluded = 0
  await tools.get('fold').execute({}, exec)
  assert.equal(concluded, 0, 'an ordinary fold is not a preheat turn and never concludes it')
})

test('a thrown preheat fold spends the turn and the next pre-step is rejected', async (t) => {
  const calls = []
  const events = []
  const session = { id: 'idle-reject-sess', header: {}, surface: { nodes: [] }, get seq() { return events.length }, eventAt(i) { return events[i] } }
  const agent = { session, status: 'idle', followup(message) { calls.push(message) } }
  const { handlers, tools } = mount(t, { idleFoldMode: 'warm', idleFoldWarmTrigger: 'session', idleFoldAfterMinutes: 10, minFoldTokens: 100 }, { tokenMeter: fakeMeter({ tokens: 50000, window: 1000000 }) })
  await handlers.get('agent/pre-step')({ agent, step: 1, turn: 1, signal: new AbortController().signal }, async () => ({ kind: 'reject' }))
  const original = globalThis.setTimeout
  let held = null
  globalThis.setTimeout = (fn, ms) => { held = { fn, ms }; return { unref() {} } }
  try { handlers.get('session/event')(session, { type: 'turn/end', time: Date.now(), data: { turn: 1 } }) } finally { globalThis.setTimeout = original }
  held.fn()
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
  handlers.get('session/event')(session, { type: 'turn/start', data: { turn: 2 } })
  await handlers.get('agent/pre-step')({ agent, step: 1, turn: 2, messages: [calls[0]], signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  // A surface node without deriveEventMessage makes foldSpan throw: the attempt is spent.
  session.surface.nodes = [1]
  events[1] = { type: 'user/message', data: { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'x' }], source: { kind: 'user' } } }
  await assert.rejects(() => tools.get('fold').execute({}, { agent, signal: new AbortController().signal }))
  const rejected = await handlers.get('agent/pre-step')({ agent, step: 2, turn: 2, messages: [], signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  assert.deepEqual(rejected, { kind: 'reject' }, 'the spent preheat turn dies before another model call')
})

test('agent/created re-arms a resumed idle session from its last turn/end', (t) => {
  const events = [{ type: 'turn/end', time: Date.now() - 5 * 60_000 }]
  const session = {
    id: 'idle-created-sess', header: {}, surface: { nodes: [] },
    get seq() { return events.length }, eventAt(i) { return events[i] },
  }
  const agent = { session, status: 'idle', followup() {} }
  const { handlers } = mount(t, { idleFoldMode: 'warm', idleFoldWarmTrigger: 'session', idleFoldAfterMinutes: 10, minFoldTokens: 100 }, { tokenMeter: fakeMeter({ tokens: 50000, window: 1000000 }) })
  const original = globalThis.setTimeout
  let held = null
  globalThis.setTimeout = (fn, ms) => { held = { fn, ms }; return { unref() {} } }
  try {
    handlers.get('agent/created')({ agent, source: 'resume' })
  } finally { globalThis.setTimeout = original }
  assert.ok(held, 'a session opened after the plugin loaded gets its timer from the creation hook')
  assert.ok(held.ms <= 5 * 60_000 && held.ms > 4 * 60_000, 'five of the ten minutes remain')
})

test('a direct idle preheat folds in the background and spends no foreground turn', async (t) => {
  const calls = []
  const events = []
  const session = { id: 'idle-direct-sess', header: {}, surface: { nodes: [] }, get seq() { return events.length }, eventAt(i) { return events[i] } }
  const agent = { session, status: 'idle', followup(message) { calls.push(message) } }
  const lines = []
  const { handlers } = mount(t, { idleFoldMode: 'warm', idleFoldWarmTrigger: 'direct', idleFoldAfterMinutes: 10, minFoldTokens: 100 }, { tokenMeter: fakeMeter({ tokens: 50000, window: 1000000 }), lines })
  await handlers.get('agent/pre-step')({ agent, step: 1, turn: 1, signal: new AbortController().signal }, async () => ({ kind: 'reject' }))
  const original = globalThis.setTimeout
  let held = null
  globalThis.setTimeout = (fn, ms) => { held = { fn, ms }; return { unref() {} } }
  try { handlers.get('session/event')(session, { type: 'turn/end', time: Date.now(), data: { turn: 1 } }) } finally { globalThis.setTimeout = original }
  assert.ok(held, 'the direct launcher arms the same idle timer')
  await held.fn()
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
  assert.equal(calls.length, 0, 'no synthetic user message, no foreground turn')
  assert.match(lines.join('\n'), /idle preheat \(direct\) deferred/, 'the plugin ran the fold itself')
})

test('an idle preheat in flight and a typed /hotfold share one fold lock', async (t) => {
  const events = []
  const session = { id: 'idle-lock-sess', header: {}, surface: { nodes: [] }, get seq() { return events.length }, eventAt(i) { return events[i] } }
  const agent = { session, status: 'idle', followup() {} }
  const registered = new Map()
  const commands = { register(definition) { registered.set(definition.name, definition); return () => registered.delete(definition.name) } }
  const { handlers } = mount(t, { idleFoldMode: 'warm', idleFoldWarmTrigger: 'direct', idleFoldAfterMinutes: 10, minFoldTokens: 100 }, { tokenMeter: fakeMeter({ tokens: 50000, window: 1000000 }), commands })
  await handlers.get('agent/pre-step')({ agent, step: 1, turn: 1, signal: new AbortController().signal }, async () => ({ kind: 'reject' }))
  const original = globalThis.setTimeout
  let held = null
  globalThis.setTimeout = (fn, ms) => { held = { fn, ms }; return { unref() {} } }
  try { handlers.get('session/event')(session, { type: 'turn/end', time: Date.now(), data: { turn: 1 } }) } finally { globalThis.setTimeout = original }
  const pending = held.fn() // the preheat takes the lock before its first await
  const refused = await registered.get('hotfold').handler({ agent, rawInput: '', signal: new AbortController().signal })
  assert.equal(refused.kind, 'error', 'the person is told, not charged twice')
  assert.match(refused.text, /already running/)
  await pending
})
test('a direct preheat on a settled conversation writes the four compaction events with turn null', async (t) => {
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'system/message', data: { turn: 1, step: 1, message: { id: 'sys-1', role: 'system', content: [{ type: 'text', text: 'you are a tool' }], source: { kind: 'system-prompt' } } } },
    { type: 'user/message', data: { id: 'user-1', role: 'user', content: [{ type: 'text', text: 'we need a rust kernel for folding' }], source: { kind: 'user' } } },
    { type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'assistant-1', role: 'assistant', content: [{ type: 'text', text: 'here is the plan, step by step' }], source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' } } } },
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'turn/end', data: { turn: 1 } },
  ]
  const TOKENS = [0, 0, 20, 6000, 6000, 0, 0]
  const appends = []
  let nextSeq = events.length
  const session = {
    id: 'idle-direct-e2e-sess', header: {},
    get seq() { return nextSeq },
    surface: { nodes: [2, 3, 4] },
    eventAt(seq) { return events[seq] },
    deriveEventMessage(event) { return event.data.message || event.data },
    requestHeader() { return { config: { provider: 'deepseek', model: 'deepseek-chat' } } },
    toolHistory() { return undefined },
    append(type, data, options) { const event = { seq: nextSeq, type, data, options }; appends.push(event); events.push({ type, data }); nextSeq += 1; return { seq: event.seq } },
  }
  const meter = {
    measure: () => ({ totalTokens: 12040, nodes: TOKENS.map((tokens, seq) => ({ seq, tokens })) }),
    estimateMessage: () => 60,
    contextPressure: () => ({ contextWindow: 100000 }),
  }
  const llm = { async *stream() { yield { type: 'text-delta', text: 'plan: ' }; yield { type: 'text-delta', text: 'a rust kernel does the bytes' }; yield { type: 'finish', reason: { kind: 'stop' } } } }
  const agent = { session, status: 'idle', followup() { throw new Error('the direct launcher must not wake the model') } }
  const { handlers } = mount(t, { idleFoldMode: 'warm', idleFoldWarmTrigger: 'direct', idleFoldAfterMinutes: 10, minFoldTokens: 100, protectMessages: 1 }, { tokenMeter: meter, llm })
  await handlers.get('agent/pre-step')({ agent, step: 1, turn: 1, signal: new AbortController().signal }, async () => ({ kind: 'reject' }))
  const original = globalThis.setTimeout
  let held = null
  globalThis.setTimeout = (fn, ms) => { held = { fn, ms }; return { unref() {} } }
  try { handlers.get('session/event')(session, { type: 'turn/end', time: Date.now(), data: { turn: 1 } }) } finally { globalThis.setTimeout = original }
  await held.fn()
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
  const types = appends.map((entry) => entry.type)
  assert.ok(types.includes('compaction/start') && types.includes('compaction/summary') && types.includes('compaction/end'), 'the four-part bracket landed: ' + types.join(','))
  assert.ok(appends.some((entry) => entry.type === 'user/message' && entry.data.source && entry.data.source.kind === 'compact-checkpoint'), 'the checkpoint note is the only user message written')
  assert.equal(appends.find((entry) => entry.type === 'compaction/start').data.turn, null, 'a settled fold names no turn')
  assert.equal(appends.find((entry) => entry.type === 'compaction/end').data.turn, null)
  assert.equal(appends.some((entry) => entry.type === 'user/message' && entry.data.source && entry.data.source.form === 'idle-preheat'), false, 'no synthetic preheat message')
})


// ------------------------------------------------------------ the composer ledger
//
// The strip under the input box counts what actually happened: a trim that really
// shortened a result, a fold that landed. It is persisted per Session, so a
// reloaded plugin serves yesterday's counters before the Session has seen a turn.

/** A result wide enough for the trimmer to cut, reused by both ledger tests. */
const WIDE = Array.from({ length: 400 }, (_, index) => 'line ' + index + ' of a long command output').join('\n')

const trimExec = (id) => ({ name: 'bash', signal: new AbortController().signal, agent: { session: { id } } })

test('a trim lands in the ledger the composer strip reads', async (t) => {
  const { handlers, provided } = mount(t, { slimThresholdTokens: 1000 }, { tokenMeter: fakeMeter({ tokens: 1000 }) })
  const slim = handlers.get('tools/post-execute')
  await slim(trimExec('sess-ledger-1'), { isError: false, content: [{ type: 'text', text: WIDE }] }, async () => ({ kind: 'accept' }))

  const record = (await provided.adgcStats.latest()).sessions['sess-ledger-1']
  assert.equal(record.slims, 1)
  assert.ok(record.slimSaved > 1000, 'the saving is the platform estimate of the text that left')
  assert.equal(record.segments, 1)
  assert.equal(record.folds, 0, 'a Session that never folded has no folds')
  // A Session that was never touched has no record at all: the strip stays hidden.
  assert.equal((await provided.adgcStats.latest()).sessions['nobody'], undefined)
})

test('a result too small to cut is not counted', async (t) => {
  const { handlers, provided } = mount(t, { slimThresholdTokens: 1000 })
  const slim = handlers.get('tools/post-execute')
  await slim(trimExec('sess-ledger-2'), { isError: false, content: [{ type: 'text', text: 'short output' }] }, async () => ({ kind: 'accept' }))
  assert.deepEqual((await provided.adgcStats.latest()).sessions, {})
})

test('a reloaded plugin reads its counters back out of the archive', async (t) => {
  mkdirSync(scratch, { recursive: true })
  const meter = { tokenMeter: fakeMeter({ tokens: 1000 }) }
  const archive = mkdtempSync(join(scratch, 'ledger-'))
  // One cleanup hook, so the order of teardown never depends on registration.
  const mounts = []
  t.after(async () => {
    for (const mounted of mounts.reverse()) await mounted.close()
    rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  const first = mountOn(archive, { slimThresholdTokens: 1000 }, meter)
  mounts.push(first)
  const slim = first.handlers.get('tools/post-execute')
  await slim(trimExec('sess-kept'), { isError: false, content: [{ type: 'text', text: WIDE }] }, async () => ({ kind: 'accept' }))
  const before = (await first.provided.adgcStats.latest()).sessions['sess-kept']
  assert.equal(before.slims, 1)
  await first.close()

  // A fresh process on the same archive, with nothing folded or trimmed in it yet.
  const second = mountOn(archive, { slimThresholdTokens: 1000 }, meter)
  mounts.push(second)
  const after = (await second.provided.adgcStats.latest()).sessions['sess-kept']
  assert.deepEqual(after, before)
  assert.equal((await second.provided.adgcNews.latest()).sessions['sess-kept'], undefined,
    'the ledger survives a reload; the banner is news and does not')
})

// ------------------------------------------------------------ soft reminder + delay
//
// The third voice: fires on its own threshold, asks whether the big stage is done,
// one-shot until a delay re-arms it, muted once a hard notice owns the stage, and
// cleared by any fold with the baseline. delay answers with a completion percent;
// the next reminder lands at grown * 100 / p.

test('the soft reminder fires first, then a delay lands the half-forced second rung', async (t) => {
  const readings = { tokens: 1000, window: 300000 }
  // softGrowthRatio 0.1: soft first = 10% of the window = 30,000; step = 30,000.
  const { handlers, tools } = mount(t, { softGrowthRatio: 0.1 }, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  readings.tokens = 31000 // grown 30,000 = the soft first threshold
  const first = (await settle(handlers, agent)).messages
  assert.equal(first.length, 1)
  const text = first[0].content[0].text
  assert.match(text, /Soft reminder 1:/)
  assert.match(text, /big stage is finished/)
  assert.match(text, /call delay/)
  assert.doesNotMatch(text, /[\u4e00-\u9fff]/, 'the soft reminder is English scaffolding')

  readings.tokens = 40000 // one-shot: silent until a delay or a fold (grown 39k < T1+step 60k)
  assert.deepEqual((await settle(handlers, agent)).messages, [])

  const delayed = await tools.get('delay').execute({ percent: 50 }, { agent })
  assert.equal(delayed.recorded, true)
  assert.equal(delayed.next_threshold, 78000) // grown 39,000 * 100 / 50
  assert.match(delayed.detail, /39,000/)

  const twice = await tools.get('delay').execute({ percent: 40 }, { agent })
  assert.equal(twice.recorded, false, 'a second delay in one cycle is refused')
  assert.match(twice.detail, /already scheduled/)

  readings.tokens = 1000 + 77999
  assert.deepEqual((await settle(handlers, agent)).messages, [])
  readings.tokens = 1000 + 78000
  assert.match((await settle(handlers, agent)).messages[0].content[0].text, /Reminder 2 \(half-forced\):/)
})

test('delay refuses the two ends and cannot schedule', async (t) => {
  const readings = { tokens: 1000, window: 300000 }
  const { handlers, tools } = mount(t, {}, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  readings.tokens = 31000
  assert.equal((await tools.get('delay').execute({ percent: 100 }, { agent })).recorded, false)
  const zero = await tools.get('delay').execute({ percent: 0 }, { agent })
  assert.equal(zero.recorded, false)
  assert.match(zero.detail, /1-100/)
  await assert.rejects(() => tools.get('delay').execute({ percent: 'lots' }, { agent }), /0 to 100/)
})

test('the half-forced rung closes scheduling for the rest of the cycle', async (t) => {
  const readings = { tokens: 1000, window: 300000 }
  // softGrowthRatio 0.1: soft at 30k; the default half rung is 60% of 300k = 180k.
  const { handlers, tools } = mount(t, { softGrowthRatio: 0.1 }, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  readings.tokens = 31000
  assert.match((await settle(handlers, agent)).messages[0].content[0].text, /Soft reminder 1:/)
  readings.tokens = 61000
  assert.deepEqual((await settle(handlers, agent)).messages, [], 'under the default half rung')
  readings.tokens = 181000 // grown 180,000 -> the half-forced rung
  const first = (await settle(handlers, agent)).messages[0].content[0].text
  assert.match(first, /checkpoint, not the end of the task/)
  assert.match(first, /Reminder 2 \(half-forced\):/)
  assert.doesNotMatch(first, /Soft reminder/)
  const blocked = await tools.get('delay').execute({ percent: 50 }, { agent })
  assert.equal(blocked.recorded, false)
  assert.match(blocked.detail, /half-forced reminder has already fired/)
})

test('a configured half-forced threshold is the second rung, and delay can only pull it earlier', async (t) => {
  const readings = { tokens: 1000, window: 300000 }
  // softGrowthRatio 0.1 -> T1 = 30,000; halfForcedRatio 0.5 -> the rung is 150,000.
  const { handlers, tools } = mount(t, { softGrowthRatio: 0.1, halfForcedRatio: 0.5 }, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  readings.tokens = 31000
  assert.match((await settle(handlers, agent)).messages[0].content[0].text, /Soft reminder 1:/)
  readings.tokens = 61000                                      // grown 60,000
  const over = await tools.get('delay').execute({ percent: 30 }, { agent }) // lands at 200,000, past the rung
  assert.equal(over.recorded, false)
  assert.match(over.detail, /half-forced reminder threshold/)
  assert.match(over.detail, /41%-99%/)
  const ok = await tools.get('delay').execute({ percent: 50 }, { agent })    // next 120,000: earlier than the rung
  assert.equal(ok.recorded, true)
  assert.equal(ok.next_threshold, 120000)
  readings.tokens = 1000 + 121000
  assert.match((await settle(handlers, agent)).messages[0].content[0].text, /Reminder 2 \(half-forced\):/)
  const late = await tools.get('delay').execute({ percent: 50 }, { agent })
  assert.equal(late.recorded, false)
  assert.match(late.detail, /half-forced reminder has already fired/)
})

test('by default the soft rung is 30% of the window, still capped at 80k', async (t) => {
  const narrow = { tokens: 1000, window: 200000 }
  const a = mount(t, {}, { tokenMeter: fakeMeter(narrow) })
  const sa = { session: { surface: { nodes: [] } } }
  await settle(a.handlers, sa)
  narrow.tokens = 1000 + 59999
  assert.deepEqual((await settle(a.handlers, sa)).messages, [])
  narrow.tokens = 1000 + 60000 // 30% of 200k
  assert.match((await settle(a.handlers, sa)).messages[0].content[0].text, /Soft reminder 1:/)

  // On a 1M window 30% would be 300k; the 80k ceiling binds first.
  const big = { tokens: 1000, window: 1000000 }
  const c = mount(t, {}, { tokenMeter: fakeMeter(big) })
  const sc = { session: { surface: { nodes: [] } } }
  await settle(c.handlers, sc)
  big.tokens = 1000 + 79999
  assert.deepEqual((await settle(c.handlers, sc)).messages, [])
  big.tokens = 1000 + 80000 // capped at 80k
  assert.match((await settle(c.handlers, sc)).messages[0].content[0].text, /Soft reminder 1:/)
})

test('by default the half-forced rung is 60% of the window, capped at 300k', async (t) => {
  const big = { tokens: 1000, window: 1000000 }
  const { handlers } = mount(t, {}, { tokenMeter: fakeMeter(big) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  big.tokens = 1000 + 80000 // soft at the 80k ceiling
  assert.match((await settle(handlers, agent)).messages[0].content[0].text, /Soft reminder 1:/)
  big.tokens = 1000 + 299999
  assert.deepEqual((await settle(handlers, agent)).messages, [], 'under the 300k ceiling of the half rung')
  big.tokens = 1000 + 300000
  assert.match((await settle(handlers, agent)).messages[0].content[0].text, /Reminder 2 \(half-forced\):/)
})

test('softGrowthRatio 0 starts the ladder at a half-forced Reminder 1 with no delay', async (t) => {
  const readings = { tokens: 1000, window: 300000 }
  // T1 is off; halfForcedRatio 0.1 -> T2 = 30,000; stepOf(T2) = 30,000.
  const { handlers, tools } = mount(t, { softGrowthRatio: 0, halfForcedRatio: 0.1 }, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  readings.tokens = 1000 + 29999
  assert.deepEqual((await settle(handlers, agent)).messages, [], 'the zero soft threshold is off, not an 8k floor')
  readings.tokens = 1000 + 30000
  const first = (await settle(handlers, agent)).messages[0].content[0].text
  assert.match(first, /Reminder 1 \(half-forced\):/)
  assert.doesNotMatch(first, /Soft reminder/)
  assert.doesNotMatch(first, /second reminder/i)
  const d = await tools.get('delay').execute({ percent: 50 }, { agent })
  assert.equal(d.recorded, false)
  assert.match(d.detail, /no soft reminder/i)
  readings.tokens = 1000 + 60000
  assert.match((await settle(handlers, agent)).messages[0].content[0].text, /Reminder 2 \(forced\):/)
})

test('delay after the second rung reports scheduling is closed', async (t) => {
  const readings = { tokens: 1000, window: 300000 }
  const { handlers, tools } = mount(t, { softGrowthRatio: 0.1 }, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  readings.tokens = 31000
  await settle(handlers, agent) // soft rung
  readings.tokens = 181000
  await settle(handlers, agent) // half-forced rung at the default 180k -> notices = 2
  const res = await tools.get('delay').execute({ percent: 50 }, { agent })
  assert.equal(res.recorded, false)
  assert.match(res.detail, /half-forced reminder has already fired/)
})

test('delay refuses a projection past the forced-fold / engine ceiling, and a fitting share still schedules', async (t) => {
  const readings = { tokens: 1000, window: 300000 }           // ceiling 80% = 240,000
  // The configured rung is off: this test is about the occupancy ceiling only.
  const { handlers, tools } = mount(t, { softGrowthRatio: 0.1, halfForcedRatio: 0, halfForcedCeiling: 0 }, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  readings.tokens = 31000                                      // soft rung (grown 30k)
  assert.match((await settle(handlers, agent)).messages[0].content[0].text, /Soft reminder 1:/)
  readings.tokens = 40000                                      // grown 39,000
  const over = await tools.get('delay').execute({ percent: 10 }, { agent })
  assert.equal(over.recorded, false)
  assert.match(over.detail, /ceiling/)
  assert.match(over.detail, /17%-99%/)
  assert.match(over.detail, /instead come at ~61,000 tokens in context, ~330,000 tokens earlier/)
  assert.match(over.detail, /You may split the work into a smaller stage and call delay again\./)
  assert.doesNotMatch(over.detail, /grown on a .* baseline/)
  const ok = await tools.get('delay').execute({ percent: 25 }, { agent })
  assert.equal(ok.recorded, true)
  assert.equal(ok.next_threshold, 156000)                     // 39,000*100/25
})

test('above the forced-fold ceiling the ladder stays quiet', async (t) => {
  const readings = { tokens: 40000, window: 100000 }
  const { handlers } = mount(t, { forceFoldAt: 0.8 }, { tokenMeter: fakeMeter(readings) })
  const agent = { session: { surface: { nodes: [] } } }
  await settle(handlers, agent)
  readings.tokens = 80000 // 80% occupancy: a forced fold owns the stage
  assert.deepEqual((await settle(handlers, agent)).messages, [])
})
