/**
 * The words, and the surface as the planner sees it.
 *
 * Everything model-facing that this plugin says in its own voice lives here: the
 * transcript that goes into the archive, the frame around a note, the growth
 * notice. The instruction that asks for a note belongs to the kernel, next to the
 * code that decides which bytes the note replaces - so a second client of the
 * same kernel gets the same notes for free.
 *
 * Pure apart from one import of the session-log seam, so it can be read, tested
 * and reused.
 */

import { randomUUID } from 'node:crypto'

import { eventAt } from './session-log.mjs'

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g
const LATIN = /[A-Za-z]/g

/**
 * The surface as a flat list of nodes, in the shape the planner wants.
 *
 * Node identity, roles and tool-call pairing all cross the process boundary; no
 * message body does, except the span that is on its way into the archive.
 */
export function readSurface(session, meter) {
  const seqs = session.surface.nodes || []
  const turns = turnMap(session, seqs)
  const measured = new Map()
  const heuristic = new Map()
  if (meter && typeof meter.measure === 'function') {
    try {
      const measurement = meter.measure(session)
      for (const node of measurement.nodes || []) {
        measured.set(node.seq, Number(node.tokens) || 0)
        // The platform prices a replacement with its fixed estimator, not with
        // the routed price, so the shadow price has to speak that language.
        heuristic.set(node.seq, Number(node.heuristicTokens) || Number(node.tokens) || 0)
      }
    } catch {
      // an unmeasured surface falls back to a per-message estimate
    }
  }
  const nodes = []
  for (const seq of seqs) {
    const event = eventAt(session, seq)
    if (!event) continue
    const message = session.deriveEventMessage(event)
    if (!message) continue
    const role = kindOf(event.type)
    if (!role) continue
    const source = message.source && typeof message.source.kind === 'string' ? message.source.kind : ''
    const text = flat(message.content)
    nodes.push({
      seq,
      id: String(message.id || seq),
      role,
      kind: event.type,
      turn: turns.get(seq) || Number(event.data && event.data.turn) || 0,
      step: Number(event.data && event.data.step) || 0,
      bytes: Buffer.byteLength(text, 'utf8'),
      tokens: measured.get(seq) || estimate(meter, message, text),
      heuristic: heuristic.get(seq) || measured.get(seq) || estimate(meter, message, text),
      toolCalls: toolCallsOf(message.content),
      toolResult: typeof message.toolCallId === 'string' ? message.toolCallId : undefined,
      checkpoint: source === 'compact-checkpoint',
      source,
      message,
    })
  }
  return nodes
}

/**
 * The turn state a log-recorded compaction is judged against: the open turn (or
 * none), plus the last turn that ever opened.
 *
 * A fold that runs inside a turn names that turn. A fold that runs after the last
 * turn already ended - a fold command at rest - runs outside every turn and must
 * name none: `turn: null` is the platform's own value for a compaction with no open
 * turn, and a start whose `turn` is not the open one makes the log corrupt. `lastTurn`
 * is kept only to answer "has any turn happened yet" for the plan call; it is never
 * a compaction owner.
 */
export function turnState(session) {
  const state = { openTurn: undefined, lastTurn: 0 }
  const end = typeof session.seq === 'number' ? session.seq : 0
  for (let seq = 0; seq < end; seq += 1) {
    const event = eventAt(session, seq)
    if (!event || !event.data) continue
    if (event.type === 'turn/start' && Number(event.data.turn) > 0) {
      state.openTurn = Number(event.data.turn)
      state.lastTurn = state.openTurn
    } else if (event.type === 'turn/end') {
      state.openTurn = undefined
    }
  }
  return state
}


/**
 * The `open_turn` field a plan call should carry. `null` means every turn is
 * settled and foldable; a number names the still-open turn whose goal stays whole;
 * omitting the key keeps the kernel's safe "protect the newest task" default, used
 * when the caller cannot tell (a harness with no turn events at all).
 */
export function planTail(session) {
  let state
  try {
    state = turnState(session)
  } catch {
    return {}
  }
  if (!state || !state.lastTurn) return {}
  return { open_turn: state.openTurn == null ? null : state.openTurn }
}

/**
 * How far back a silence check looks for this turn's own `turn/start`, in events.
 *
 * Not 3 or 8: a turn opens by claiming everything the harness injected - the skill
 * catalogue, the runtime snapshot, the clock, this plugin's own notice - so a
 * dozen events can sit between `turn/start` and the first pre-step.
 *
 * 40 is not quite enough for one session in 300: measured over 3,581 real pre-step
 * moments, 11 had their own start 44 to 122 events back (a resume splices and claims
 * a great deal first). Those answer "unknown" and skip the cold fold. Widening it is
 * not free - the window is also what keeps a *closed* older start out of sight - so
 * the miss stays, and it errs on the side of folding less.
 */
const IDLE_SCAN = 40

/**
 * The event kinds that mean someone was working inside that turn.
 *
 * A denylist was the first attempt and it failed the way denylists do: the log also
 * carries stamps written at load time, and the sweep of 1,091 real logs found eleven
 * kinds sitting between a turn boundary and its `turn/start` - `sandbox/mode` 1,131
 * times, `approval/policy` 1,128, `permission/preset` 934, `subagent/descriptor`,
 * `model/selection`, `session/title`, `command/run`, plus the wake-up's own two. One
 * of those in the window measured four idle hours as one second and the cold fold
 * never fired.
 *
 * The list is built from what actually appears *inside* a turn (408,335 events over
 * 1,098 logs): the PTC dispatch pair 125,090 times, steps, assistant turns, tool
 * calls and results, todo writes, presented deliverables, approvals and the images a
 * step was looking at. `system/message` and `developer/message` are deliberately
 * absent: they are declarations written around turn boundaries, so counting them as
 * work would understate silence - and understated silence never folds at all.
 */
const ACTIVITY = new Set([
  'user/message',
  'assistant/message',
  'tool/call',
  'tool/result',
  'tool/ptc-dispatch',
  'tool/ptc-dispatch-start',
  'step/start',
  'step/end',
  'todo/write',
  'deliverables/presented',
  'command/run',
  'command/done',
  'image/offload',
  'approval/asked',
  'approval/decided',
])

/**
 * Whether one event is a sign of work.
 *
 * `user/message` needs a second look, twice over. A rewind writes an empty user
 * message stamped with the moment the session was resumed - all 72 user messages
 * found between a turn boundary and the next `turn/start` in real logs are exactly
 * that, `source.kind: "dsh-rewind"`, text `(empty message)`. Counting one as work
 * would read an interrupted-plus-rewound session as "just active" and never fold it.
 *
 * Past that exclusion, the user is working whenever the message carries a non-empty
 * text block or any other content block: an image-only message is still a person at
 * the keyboard, and skipping it would make an interrupted turn's silence look older
 * than it is.
 */
function isActivity(event) {
  if (!ACTIVITY.has(event.type)) return false
  if (event.type !== 'user/message') return true
  const data = event.data || {}
  const source = data.source ? String(data.source.kind || '') : ''
  if (source.split('/')[0] === 'dsh-rewind') return false
  const content = Array.isArray(data.content) ? data.content : []
  return content.some((block) => {
    if (!block || typeof block.type !== 'string' || block.type === '') return false
    return block.type === 'text' ? String(block.text || '').trim() !== '' : true
  })
}

/**
 * How far back the previous boundary and its last activity are looked for.
 *
 * `IDLE_SCAN` is small on purpose (finding this turn's own start), but the previous
 * turn can be hundreds of events behind: a long agentic turn writes thousands. With
 * the same 40-event window, the interrupted branch below never ran once in 3,574
 * real `turn/start` events - every interrupted turn answered "unknown" and the cold
 * fold silently never happened. Real logs are read in memory, so 2,000 is cheap.
 */
const BOUNDARY_SCAN = 2000

/**
 * How long the session sat still before this turn woke it up, in minutes.
 *
 * Read from the log, not from memory: a session resumed in a new process has no
 * memory of when it was last touched, and the log does. The answer is the gap
 * between this turn's own `turn/start` and the moment the last turn ended.
 *
 * Not "the newest event before it": resuming a session appends bookkeeping first
 * (`session/end-seed`, `agent/inbox/spliced`) stamped with the clock of the wake-up
 * itself, which measured a silence of 0 minutes on a session that had sat still for
 * an hour. A `turn/end` is the honest end of activity.
 *
 * When the newest turn behind this one was interrupted - and an interruption writes
 * no `turn/end` - the silence is read from that turn's own last clocked moment,
 * not from its start and not from the turn before it: both would report an hour of
 * silence for a turn that was working a minute ago, and a cold fold on a warm
 * prefix pays full price to save money.
 *
 * Which step of the turn this is gets decided by the caller (`payload.step`), not
 * here - the log cannot tell, because the events that follow `turn/start` (claimed
 * user messages first of all) look the same on step 1 and step 9. What this
 * function refuses to do is guess: a missing `turn/start`, nothing clocked behind
 * it, a missing timestamp or a log too short to hold a turn all answer "unknown",
 * and an unknown silence is never treated as a long one.
 */
export function idleMinutes(session) {
  if (!session || typeof session.eventAt !== 'function') return undefined
  const end = Number(session.seq)
  if (!Number.isFinite(end) || end <= 0) return undefined
  const at = (seq) => eventAt(session, seq)
  for (let seq = end - 1; seq >= 0 && seq >= end - IDLE_SCAN; seq -= 1) {
    const event = at(seq)
    if (!event || event.type !== 'turn/start') continue
    if (!Number.isFinite(Number(event.time))) return undefined
    const started = Number(event.time)
    // The nearest turn boundary behind this one decides how the silence is read.
    // A `turn/end` newer than this `turn/start` means this start belongs to a turn
    // that already closed, so the current turn's own start fell outside the scan
    // window: the answer would be the silence between two old turns, which is long
    // by construction. Unknown is the honest answer there.
    for (let ahead = seq + 1; ahead <= end - 1 && ahead <= seq + IDLE_SCAN; ahead += 1) {
      const next = at(ahead)
      if (next && next.type === 'turn/end') return undefined
    }
    let closed
    let open
    for (let back = seq - 1; back >= 0 && back > seq - BOUNDARY_SCAN; back -= 1) {
      const previous = at(back)
      if (!previous || !Number.isFinite(Number(previous.time))) continue
      if (previous.type === 'turn/end') {
        closed = Number(previous.time)
        break
      }
      if (previous.type === 'turn/start') {
        open = Number(previous.time)
        break
      }
    }
    if (closed !== undefined) return (started - closed) / 60000
    if (open === undefined) return undefined
    // The turn before this one never ended: it was interrupted, and the loop writes
    // no `turn/end` for that. Its own last clocked moment is the best evidence of
    // when it stopped - reading the silence from its `turn/start` (or from the turn
    // before it) would call an hour-long turn an hour of silence while it was
    // working a minute ago, and fire a cold fold on a prefix the provider still
    // holds: full price, and a switched model, to save money.
    let last
    for (let back = seq - 1; back >= 0 && back > seq - BOUNDARY_SCAN; back -= 1) {
      const previous = at(back)
      if (!previous) continue
      if (previous.type === 'turn/start') break
      // Only `ACTIVITY` counts. Everything else in there is bookkeeping written by
      // the wake-up itself, stamped with the wake-up's clock: counting it would call
      // four idle hours three seconds and the cold fold would never fire.
      if (!isActivity(previous)) continue
      if (!Number.isFinite(Number(previous.time))) continue
      if (last === undefined) last = Number(previous.time)
    }
    // Nothing clocked inside it: the turn opened and recorded nothing, so the
    // silence is unknown, and unknown is never read as long.
    return last === undefined ? undefined : (started - last) / 60000
  }
  return undefined
}

/**
 * Which turn each surface node belongs to.
 *
 * Only some event kinds carry `data.turn`; a user message never does, because the
 * loop appends it with nothing but `{ surfaceOp: 'append' }`. Reading the turn off
 * the event would make every user node turn 0, and a planner that protects "the
 * last turn" would then treat the opening of the conversation as old news. So the
 * turn is taken from the last `turn/start` before the node's seq.
 */
function turnMap(session, seqs) {
  const turns = new Map()
  if (seqs.length === 0 || typeof session.eventAt !== 'function') return turns
  let first = seqs[0]
  let last = seqs[0]
  for (const seq of seqs) {
    if (seq < first) first = seq
    if (seq > last) last = seq
  }
  let current = 0
  for (let seq = 0; seq <= last; seq += 1) {
    const event = eventAt(session, seq)
    if (event && event.type === 'turn/start' && event.data && Number(event.data.turn) > 0) {
      current = Number(event.data.turn)
    }
    if (seq >= first) turns.set(seq, current)
  }
  return turns
}

function kindOf(type) {
  switch (type) {
    case 'system/message': return 'system'
    case 'developer/message': return 'developer'
    case 'user/message': return 'user'
    case 'assistant/message': return 'assistant'
    case 'tool/result': return 'tool'
    default: return undefined
  }
}

function toolCallsOf(blocks) {
  const calls = []
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block && block.type === 'tool-call' && typeof block.id === 'string') calls.push(block.id)
  }
  return calls
}

function estimate(meter, message, text) {
  if (meter && typeof meter.estimateMessage === 'function') {
    try {
      const value = Number(meter.estimateMessage(message))
      if (value > 0) return value
    } catch {
      // fall through to characters
    }
  }
  return Math.max(1, Math.round((text || '').length / 3.6))
}

/** The planner's request: shape only, and only the shape it uses. */
export function planNodes(nodes) {
  return nodes.map((node) => ({
    id: node.id,
    role: node.role,
    kind: node.kind,
    bytes: node.bytes,
    tokens: node.tokens,
    turn: node.turn,
    step: node.step,
    ...(node.toolCalls.length > 0 ? { tool_calls: node.toolCalls } : {}),
    ...(node.toolResult ? { tool_result: node.toolResult } : {}),
    ...(node.checkpoint ? { checkpoint: true } : {}),
    ...(node.source ? { source: node.source } : {}),
  }))
}

/**
 * The same nodes as a payload: one JSON object per line.
 *
 * The kernel's header is 16-bit long, so a few hundred tool calls do not fit in
 * it - and a session too long to plan is a session that can never be folded. The
 * payload channel is 32-bit, so the surface travels there.
 */
export function planPayload(nodes) {
  if (nodes.length === 0) return Buffer.alloc(0)
  return Buffer.from(nodes.map((node) => JSON.stringify(node)).join('\n') + '\n', 'utf8')
}

const IMAGE_SNIPPET_CHARS = 40

function clipSnippet(text) {
  const chars = Array.from(text)
  return chars.length > IMAGE_SNIPPET_CHARS ? chars.slice(0, IMAGE_SNIPPET_CHARS).join('') + '…' : text
}

/** File names from the `<path>…</path>` wrappers of a tool result, in order. */
function toolResultPathLabels(blocks) {
  const labels = []
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (!block || block.type !== 'text' || typeof block.text !== 'string') continue
    const wrapped = /<path>([^<]+)<\/path>/g
    let match
    while ((match = wrapped.exec(block.text))) {
      const name = match[1].trim().split(/[\\/]/).filter(Boolean).pop()
      if (name) labels.push(clipSnippet(name))
    }
  }
  return labels
}

/** The opening words of one message, for the note's image list. */
function messageTextSnippet(blocks) {
  const parts = []
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  const flat = parts.join(' ').replace(/\s+/g, ' ').trim()
  return flat ? clipSnippet(flat) : ''
}

function blockOutput(block, options) {
  if (!block) return undefined
  if (block.type === 'text') return String(block.text || '')
  if (block.type === 'reasoning') return '[reasoning] ' + String(block.text || '')
  if (block.type === 'tool-call') return '[call ' + String(block.name) + '] ' + safeJson(block.arguments)
  if (block.type === 'image') return imagePlaceholder(block, resolveReadable(options.imagePath, block.attachment))
  if (block.type === 'tool-addition') return '[tool ' + String(block.toolName) + ']'
  if (block.type === 'file') return filePlaceholder(block, resolveReadable(options.filePath, block.attachment))
  return undefined
}

/**
 * One span as a durable, readable transcript plus where each of its images sits.
 *
 * Line numbers in unfold are lines of this text, so the shape must stay stable: a
 * header line per message, then its blocks. Reasoning and tool calls are kept - a
 * note that loses why a thing was done is worth much less on the way back in.
 * Image occurrences carry the line that unfold would show and the context the
 * note's image list needs: role, kind, source, tool name, opening text and path.
 */
export function spanDocument(span, options = {}) {
  // The planner never splits a tool call from its result at a span boundary
  // (plan.rs: a_boundary_never_splits_a_tool_call_from_its_result), and an
  // explicit range is checked by the host's toolPairingBalancedBefore/After
  // before it reaches foldSpan, so scanning the whole span for names is enough.
  const toolNames = new Map()
  for (const node of span) {
    const blocks = node && node.message && Array.isArray(node.message.content) ? node.message.content : []
    for (const block of blocks) {
      if (block && block.type === 'tool-call' && typeof block.id === 'string' && typeof block.name === 'string' && !toolNames.has(block.id)) {
        toolNames.set(block.id, block.name)
      }
    }
  }
  const lines = []
  const images = []
  for (const node of span) {
    lines.push('### ' + node.role + ' - turn ' + node.turn)
    const blocks = node && node.message && Array.isArray(node.message.content) ? node.message.content : []
    const pathLabels = node.role === 'tool' || node.kind === 'tool/result' ? toolResultPathLabels(blocks) : []
    let imageIndex = 0
    let rendered = false
    for (const block of blocks) {
      const output = blockOutput(block, options)
      if (output === undefined) continue
      rendered = true
      if (block.type === 'image') {
        const ref = block.attachment && typeof block.attachment === 'object' ? block.attachment : {}
        const callId = node.toolResult || (node.message && node.message.toolCallId)
        images.push({
          attachmentId: typeof ref.attachmentId === 'string' ? ref.attachmentId : '',
          line: lines.length + 1,
          role: node.role,
          kind: node.kind,
          source: typeof node.source === 'string' ? node.source : '',
          toolName: typeof callId === 'string' ? toolNames.get(callId) : undefined,
          snippet: pathLabels[imageIndex] || messageTextSnippet(blocks),
          path: resolveReadable(options.imagePath, block.attachment),
          mediaType: ref.mediaType,
          width: Number(ref.width) || undefined,
          height: Number(ref.height) || undefined,
        })
        imageIndex += 1
      }
      for (const piece of output.split('\n')) lines.push(piece)
    }
    if (!rendered) lines.push('')
    lines.push('')
  }
  return { text: lines.join('\n'), images }
}

/** One span as the archived transcript (see spanDocument). */
export function spanText(span, options = {}) {
  return spanDocument(span, options).text
}

const IMAGE_REF = /\[image:\s*([^\]\n]+?)\s*\]/g

function normalizeAttachmentId(id) {
  return String(id || '').trim().replace(/^sha256:/i, '').toLowerCase()
}

function matchImageKey(token, keys) {
  let raw = String(token || '').trim()
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")) || (raw.startsWith('`') && raw.endsWith('`'))) raw = raw.slice(1, -1).trim()
  raw = raw.replace(/^sha256:/i, '').toLowerCase()
  if (!/^[0-9a-f]{8,}$/.test(raw)) return undefined
  if (keys.includes(raw)) return raw
  const matches = keys.filter((key) => key.startsWith(raw))
  return matches.length === 1 ? matches[0] : undefined
}

/**
 * Replace a summary's [image: <attachment id>] citations with numbered links.
 *
 * A full sha256 id, or any unambiguous prefix of at least 8 hex digits, resolves
 * to one image of the span. Unknown or ambiguous citations are removed and
 * reported so the fold can log them; the note never points at a picture that is
 * not there.
 */
export function applyImageRefs(note, images, { language = 'en' } = {}) {
  const occurrences = new Map()
  for (const image of Array.isArray(images) ? images : []) {
    if (!image) continue
    const key = normalizeAttachmentId(image.attachmentId)
    if (!key) continue
    if (!occurrences.has(key)) occurrences.set(key, { attachmentId: image.attachmentId, list: [] })
    occurrences.get(key).list.push(image)
  }
  const keys = [...occurrences.keys()]
  const numbers = new Map()
  const entries = []
  const dropped = []
  const zh = language === 'zh'
  const text = String(note || '').replace(IMAGE_REF, (whole, token) => {
    const key = matchImageKey(token, keys)
    if (!key) {
      dropped.push(String(token).trim())
      return ''
    }
    let number = numbers.get(key)
    if (number === undefined) {
      number = entries.length + 1
      numbers.set(key, number)
      const found = occurrences.get(key)
      entries.push({ number, attachmentId: found.attachmentId, occurrences: found.list })
    }
    return zh ? '[图' + number + ']' : '[image ' + number + ']'
  })
  return { text: text.trim(), entries, dropped }
}

function imageOriginLabel(image, zh) {
  const kind = String(image.kind || '')
  const source = String(image.source || '')
  const tool = typeof image.toolName === 'string' && image.toolName ? image.toolName : ''
  if (kind === 'tool/result' || image.role === 'tool') {
    if (!tool) return zh ? '工具结果' : 'tool result'
    return zh ? '工具 ' + tool + ' 结果' : 'tool ' + tool + ' result'
  }
  if (kind === 'user/message' || image.role === 'user') {
    if (source.split('/')[0] === 'ptc-mode') return zh ? 'PTC 注入' : 'PTC injection'
    return zh ? '用户消息' : 'user message'
  }
  if (image.role === 'assistant') return zh ? '助手消息' : 'assistant message'
  if (image.role === 'developer') return zh ? '开发者消息' : 'developer message'
  if (image.role === 'system') return zh ? '系统消息' : 'system message'
  return zh ? '消息' : 'message'
}

function occurrenceLabel(image, zh) {
  const snippet = typeof image.snippet === 'string' ? image.snippet : ''
  const words = snippet ? (zh ? '「' + snippet + '」' : '"' + snippet + '"') : (zh ? '（无文字）' : '(no text)')
  return imageOriginLabel(image, zh) + (zh ? '' : ' ') + words
}

/** The list of images a note cites: numbered like the markers in its body. */
export function formatImageList(entries, language = 'en') {
  if (!Array.isArray(entries) || entries.length === 0) return ''
  const zh = language === 'zh'
  const lines = [zh ? '图片（摘要引用）：' : 'Images the note refers to:']
  for (const entry of entries) {
    const occurrences = Array.isArray(entry.occurrences) ? entry.occurrences : []
    const lineNumbers = occurrences.map((image) => Number(image.line)).filter((line) => Number.isFinite(line) && line > 0)
    const lineLabel = zh
      ? (lineNumbers.length ? '归档第 ' + lineNumbers.join('、') + ' 行' : '归档行未知')
      : (lineNumbers.length ? 'archive line' + (lineNumbers.length === 1 ? ' ' : 's ') + lineNumbers.join(', ') : 'archive line unknown')
    const labels = []
    for (const image of occurrences) {
      const label = occurrenceLabel(image, zh)
      if (!labels.includes(label)) labels.push(label)
    }
    const located = occurrences.find((image) => typeof image.path === 'string' && image.path)
    const where = located ? ' · path "' + located.path + '"' : ' · ' + entry.attachmentId + (zh ? '（无可读路径）' : ' (no readable path)')
    lines.push(entry.number + ') ' + lineLabel + ' · ' + labels.join(zh ? '；' : '; ') + where)
  }
  return lines.join('\n')
}

/** Resolve one readable path without letting a bad reference break the transcript. */
function resolveReadable(resolver, ref) {
  if (typeof resolver !== 'function' || !ref || typeof ref !== 'object') return undefined
  try {
    const value = resolver(ref)
    return typeof value === 'string' && value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * The archived placeholder of one image block.
 *
 * Everything the next reader needs to open the picture again: media type, pixel
 * size, the durable attachment id, and the execution-world path when one could be
 * resolved. An image with no attachment reference is marked unreadable rather than
 * pretending it is still there.
 */
export function imagePlaceholder(block, path) {
  const ref = block && block.attachment && typeof block.attachment === 'object' ? block.attachment : undefined
  if (!ref) return '[image (unreadable)]'
  const type = typeof ref.mediaType === 'string' && ref.mediaType ? ref.mediaType.slice(ref.mediaType.lastIndexOf('/') + 1) : ''
  const width = Number(ref.width)
  const height = Number(ref.height)
  const dims = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? width + 'x' + height : ''
  const head = '[image' + (type ? ' ' + type : '') + (dims ? ' ' + dims : '')
  const id = typeof ref.attachmentId === 'string' && ref.attachmentId ? ref.attachmentId : ''
  const readable = typeof path === 'string' && path ? path : ''
  if (readable) return head + (id ? ' · ' + id : '') + ' · path "' + readable + '"]'
  if (id) return head + ' · attachment ' + id + ' (no readable path)]'
  return head + ' (unreadable)]'
}

/** The archived placeholder of one file block: name, byte length, readable path. */
export function filePlaceholder(block, path) {
  const ref = block && block.attachment && typeof block.attachment === 'object' ? block.attachment : undefined
  if (!ref) return '[file]'
  const name = typeof ref.name === 'string' && ref.name ? ref.name : 'file'
  const bytes = Number(ref.bytes)
  const body = 'file ' + name + (Number.isFinite(bytes) ? ' (' + bytes + ' B)' : '')
  const readable = typeof path === 'string' && path ? path : ''
  return readable ? '[' + body + ' · path "' + readable + '"]' : '[' + body + ']'
}

function flat(blocks) {
  const out = []
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (!block) continue
    if (typeof block.text === 'string') out.push(block.text)
    else if (block.type === 'tool-call') out.push(safeJson(block.arguments))
  }
  return out.join('\n')
}

function safeJson(value) {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** Local wall-clock time to the second, e.g. 2025-12-09 18:32:34. */
export function formatStamp(ms) {
  const d = new Date(Number(ms))
  if (Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

/**
 * The frame around a note, in the conversation's own language.
 *
 * It does three jobs: it says this is a checkpoint and not something a person
 * said, it names the block that holds the original, and it says what kind of
 * question the archive can answer. Every number is one the fold measured.
 */
export function renderNote(note, meta) {
  const zh = meta.language === 'zh'
  const stamp = meta.at ? ' · ' + (zh ? '摘要于 ' : 'summarised at ') + meta.at : ''
  const head = zh
    ? '【已折叠上下文 · 第 ' + meta.fromTurn + '–' + meta.toTurn + ' 轮 · ' + meta.messages + ' 条消息 → 1 条笔记' + stamp + '】'
    : '[context folded - turns ' + meta.fromTurn + '-' + meta.toTurn + ' - ' + meta.messages + ' messages became this note' + stamp + ']'
  let where = zh
    ? '原文归档为区块 ' + meta.block + '（' + meta.lines + ' 行）：折叠块通常很大，别直接整块 unfold——先用 recall 检索定位到相关行，再用 unfold ' + meta.block + ' from_line/to_line 只取那一段。'
    : 'The original is archived as block ' + meta.block + ' (' + meta.lines + ' lines): a folded span is usually large, so do not unfold it whole - first recall to find the lines you need, then unfold ' + meta.block + ' from_line/to_line for just that range.'
  const merged = Array.isArray(meta.merged) ? meta.merged.filter(Boolean) : []
  if (merged.length > 0) {
    where += zh
      ? ' 本条还把 ' + merged.length + ' 条更早的笔记合并了进来，它们的原文分别在区块 ' + merged.join('、') + '：同样先 recall 定位、再 unfold 按行分段取。'
      : ' This note also merged ' + merged.length + ' earlier note' + (merged.length === 1 ? '' : 's') + '; their originals are in blocks ' + merged.join(', ') + ' - likewise recall to locate, then unfold a line range to read.'
  }
  const tail = zh ? '【折叠段结束】' : '[end of folded span]'
  return [head, where, '', note.trim(), '', tail].join('\n')
}

/**
 * Why a fold did not happen, in a sentence a reader can act on.
 *
 * Every reason ends by saying whether to try again, because a model that reads
 * only "refused" tends to resend the same request - and each attempt is a full
 * model round trip.
 */
export function describeReason(reason, need, window, { advice = false } = {}) {
  const tail = []
  if (window && window.messages) tail.push(window.messages + ' messages')
  const hot = tail.length > 0 ? ' (the newest ' + tail.join(' + ') + ')' : ''
  // Only a fold that just refused adds the advice: budget runs one step earlier,
  // when "nothing to fold" is a fact about now, not a verdict.
  //
  // The advice used to say "resending now will not change that". True while the
  // window was measured in tokens, false since it is measured in messages: the
  // window is counted from the tail, so every new message slides it forward and a
  // retry does free something. It is still a bad idea - each retry is a full model
  // round trip - so the advice now says what actually happens.
  const stop = advice ? '; it grows as work continues, so fold again later rather than retrying now' : ''
  switch (reason) {
    // Neither of these goes away by asking again, and saying otherwise costs a
    // model round trip every time the model believes it: a developer message in the
    // middle of a turn or a stretch that never grows will not "pass on its own".
    case 'too_small':
      return need > 0
        ? 'the biggest stretch available is about ' + fmt(need) + ' tokens short of the minimum worth folding' + stop
        : 'the biggest stretch available is below the minimum worth folding' + stop
    case 'nothing_foldable':
      return 'nothing is foldable right now: what is left is the protected tail' + hot +
        ', the newest user message, or something already inside a note' + stop
    case 'tool_pairing':
      // A window boundary cutting through a call/result pair is the common cause,
      // and a smaller tail is the way out, so say so instead of blaming the pair.
      return 'the only stretch available would separate a tool call from its result' +
        (window && window.messages ? ' - a shorter protected tail would leave a whole pair behind it' : '') + stop
    case 'nothing_replayable':
      return 'this stretch is all harness injections (skill catalogue, snapshots, reminders), so there is nothing left to fold' + stop
    case 'empty':
      return 'this conversation has nothing old enough to fold yet'
    default:
      return String(reason).replace(/_/g, ' ')
  }
}

/**
 * The sentence naming the skills a fold would re-inject, so the model can stop
 * re-attaching one at the decision point the reminder marks. The ask is about
 * present need: a released skill comes back when the skill tool loads it again,
 * so releasing it is never a promise to never need it. Empty when none are in
 * effect: without names the notice reads exactly as it did before.
 */
function releaseClause(skills) {
  const names = (Array.isArray(skills) ? skills : []).map((name) => String(name == null ? '' : name).trim()).filter(Boolean)
  if (names.length === 0) return ''
  return 'Skills re-injected after a fold: ' + names.join(', ') +
    ". Name any you do not need right now in fold's release. A released skill comes back if it is loaded again. "
}

/**
 * The notice, in two voices.
 *
 * Both ask the same narrow question - is the stage in your hands finished - which
 * is the only checkpoint a model can answer honestly at a step boundary. Neither
 * says "stop": a reminder that reads like an ending gets obeyed as one, and the
 * fold is the cheap move here, not the exit. The second voice adds how often it
 * has been said and the one reassurance that makes folding mid-task attractive -
 * the note is not a loss, unfold and recall bring the text back.
 *
 * English, like the fold rules and directive themselves: the notice is
 * scaffolding that steers the model, so it reads the same whether the
 * conversation runs in Chinese or English. Only a note's body and frame follow
 * the span's language; the surrounding instructions never do.
 */
export function renderHalfForcedNotice({ n, grown, total, window, threshold, skills }) {
  const share = window > 0
    ? ' (' + Math.round((total / window) * 100) + '% of ' + fmt(window) + ')'
    : ''
  const over = Math.max(0, grown - threshold)
  const mark = over > 0
    ? ', ' + fmt(over) + ' past the ' + fmt(threshold) + '-token mark.'
    : ', at the ' + fmt(threshold) + '-token mark.'
  return 'Reminder ' + n + ' (half-forced): the context has grown by ' + fmt(grown) + ' tokens since the last fold, now ' + fmt(total) + share + mark +
    ' This is ' + (n === 1 ? 'the half-forced reminder for this cycle' : 'the second reminder') + ', and scheduling is now closed - do not call delay. ' +
    'Folding is a checkpoint, not the end of the task: finish the stage you are on, start nothing new until you have called fold. You may first save important work by calling the stash tool (its content is carried back into context after the fold), then call fold immediately and carry on with your work. ' +
    releaseClause(skills) +
    'Anything you fold stays retrievable with unfold and recall, so folding loses nothing you may still need.'
}

export function renderForcedNotice({ n, grown, total, window, threshold, skills }) {
  const share = window > 0
    ? ' (' + Math.round((total / window) * 100) + '% of ' + fmt(window) + ')'
    : ''
  const over = Math.max(0, grown - threshold)
  const mark = over > 0
    ? ', ' + fmt(over) + ' past the ' + fmt(threshold) + '-token mark.'
    : ', at the ' + fmt(threshold) + '-token mark.'
  return 'Reminder ' + n + ' (forced): the context has grown by ' + fmt(grown) + ' tokens since the last fold, now ' + fmt(total) + share + mark +
    ' You have been reminded ' + n + ' times without folding. ' +
    'Folding is a checkpoint, not the end of the task: if the stage you are on is finished, call fold now; if it needs a few more steps, take those steps and call fold immediately - then start the next stage, not before. You may first save important work by calling the stash tool — its content is carried back into context after the fold. ' +
    releaseClause(skills) +
    'Anything you fold stays retrievable with unfold and recall, so folding loses nothing you may still need.'
}

function fmt(value) {
  return Number(value || 0).toLocaleString('en-US')
}

/**
 * The soft reminder: the one the model can answer.
 *
 * Same shape as the growth notice (real numbers, English scaffolding, never an
 * ending), but it asks a question and names the lever - fold if the big stage is
 * done, else `delay` with an estimate - so the fold lands at a stage boundary
 * instead of wherever the growth happened to cross a threshold.
 *
 * minPercent is the smallest completion share this cycle's delay ceiling still
 * accepts (1..99), 1 when there is no ceiling (every 1-99 share fits), 0 when
 * no 1-99 share fits. It is the same delayLimit the delay() refusal reads.
 */
export function renderSoftNotice({ n, grown, total, window, minPercent, skills }) {
  const share = window > 0
    ? ' (' + Math.round((total / window) * 100) + '% of ' + fmt(window) + ')'
    : ''
  const choice = minPercent === 0
    ? 'This is a checkpoint you must answer now - call fold if the current big stage is finished. No completion share fits this cycle - fold now, or split the task into a smaller stage and call delay. '
    : 'This is a checkpoint you must answer now - call fold if the current big stage is finished, or call delay with how much of it is done. This cycle accepts ' + minPercent + '%-99%. 100% means the stage is finished - call fold instead. If that range cannot cover the current big stage, split the task into a smaller stage and call delay. '
  return 'Soft reminder ' + n + ': context has grown by ' + fmt(grown) + ' tokens since the last fold, now ' + fmt(total) + share + '. ' +
    choice +
    'If you fold, you may first save important work by calling the stash tool, which carries it back after the fold. ' +
    'Stash is for folding only: never call it before a delay. ' +
    releaseClause(skills) +
    'Do not continue without one of these two: if you ignore this reminder, the next one comes as a half-forced reminder and you will no longer be able to schedule it. ' +
    'Folding is a checkpoint, not the end of the task - unfold and recall bring everything back.'
}

/** What the model reads back after a successful `delay`: the confirmed schedule. */
export function delayText({ percent, grown, next }) {
  return 'Recorded ~' + percent + '% of the current big stage done. The next reminder is now fixed at ~' + fmt(next) +
    ' tokens grown (you are at ' + fmt(grown) + '); scheduling is closed for this cycle - fold now if the stage is actually finished.'
}

/**
 * The ceiling a delay landing had to stay below, named: the configured half-forced
 * rung when one is set, and the occupancy where the forced fold or the compaction
 * engine takes over. Whichever binds is the first of them.
 */
function ceilingText(d) {
  const parts = []
  if (d.halfTokens > 0) parts.push('the half-forced reminder threshold at ~' + fmt(d.halfTokens) + ' tokens')
  if (d.window > 0) parts.push('the forced fold at ' + d.forcePercent + '% and the compaction engine at ' + d.enginePercent + '% of the ' + fmt(d.window) + '-token window')
  return parts.length > 1 ? 'the first of ' + parts.join(', ') : parts[0]
}

/**
 * What `delay` says when it cannot schedule the next half-forced reminder. One home
 * for the wording, next to delayText: the reminder module decides when to refuse,
 * this says how.
 */
export function delayRefusal(kind, info) {
  const d = info || {}
  switch (kind) {
    case 'disabled': return 'The plugin is disabled.'
    case 'too-early': return 'No reminder has fired yet this cycle - keep working; when the soft reminder comes, answer it with fold or delay.'
    case 'no-soft': return 'This cycle has no soft reminder - the half-forced reminder is the first one, so there is no delay to schedule. Keep working; fold when the stage is done.'
    case 'escalated': return 'The half-forced reminder has already fired for this cycle - fold now; scheduling is no longer available until after the next fold.'
    case 'once': return 'You have already scheduled this cycle - the next reminder is fixed; fold now if the stage is finished.'
    case 'done': return '100% means the stage is done - call fold now.'
    case 'zero': return '0% cannot project the stage length - give an estimate of 1-100, or fold if the stage is actually done.'
    case 'no-growth': return 'Nothing has accumulated since the last fold to project the stage - keep working.'
    case 'no-baseline': return 'No growth baseline for this session yet.'
    case 'over-ceiling': return 'Delay not recorded: projecting that share would put the next reminder at ~' + fmt(d.landing) + ' tokens - past the ~' + fmt(d.thresholdAbs) + '-token ceiling (' + ceilingText(d) + '). You are at ~' + fmt(d.currentAbs) + ' tokens in context. The next reminder will instead come at ~' + fmt(d.nextAbs) + ' tokens in context, ~' + fmt(d.diff) + ' tokens earlier than the ~' + fmt(d.landing) + ' tokens your share projected. A share of ' + d.minPercent + '%-99% would still fit below the ceiling; 100% means the stage is finished - call fold instead. You may split the work into a smaller stage and call delay again.'
    case 'over-ceiling-past': return 'The next reminder cannot be scheduled inside the ~' + fmt(d.thresholdAbs) + '-token ceiling (' + ceilingText(d) + '): you have already grown ~' + fmt(d.grown) + ' tokens on a ' + fmt(d.baseline) + ' baseline (~' + fmt(d.currentAbs) + ' tokens in context), and no completion share keeps the reminder before the ceiling. Fold now.'
    default: return 'delay cannot schedule right now.'
  }
}

/**
 * Chinese when the span itself is mostly Chinese; a note in the wrong language is
 * a tax on every later step. The kernel takes the language by name, because it
 * puts the word into "Write in {language}".
 */
export function detectLanguage(text) {
  const cjk = String(text || '').match(CJK)
  const latin = String(text || '').match(LATIN)
  const cjkCount = cjk ? cjk.length : 0
  const latinCount = latin ? latin.length : 0
  return cjkCount > 40 && cjkCount * 2 >= latinCount ? 'Chinese' : 'English'
}

/** A transaction identity the compaction events and the checkpoint note share. */
export function newCompactionId() {
  return 'adgc-' + randomUUID().replace(/-/g, '').slice(0, 20)
}

/**
 * The one English user message the idle-preheat timer puts into a quiet session.
 * It says two things, in order: the model may first save important work by calling
 * the stash tool, then call the fold tool once with a focus of its own - and do
 * nothing else. No idle time or cache preface - the working model does not need them.
 */
export function renderIdlePreheat() {
  return 'You may first save important work by calling the stash tool (its content is carried back after the fold), then call the fold tool once with a focus you choose, and do nothing else.'
}
