/**
 * The archive transcript and the image citations a note carries: the span that
 * goes into the archive, its image and file placeholders, and the numbered image
 * list. Pure; the one thing it borrows is safeJson, the serializer the surface
 * reader also uses.
 */
import { safeJson } from './fold-surface.mjs'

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
