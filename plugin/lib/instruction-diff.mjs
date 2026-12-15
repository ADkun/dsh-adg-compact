/**
 * The instruction diff: the host re-sends a whole AGENTS.md whenever one line of it
 * changes, and this turns that send into a diff against what the model already read.
 *
 * Where this sits is the whole trick. The plugin registers its \`agent/pre-step\`
 * listener with \`prepend: true\`, so it runs outside every other listener on that
 * event - including the host's own instruction injection, which splices its message
 * into the decision on the way back out. Being outermost therefore means this sees the
 * finished array, and being outermost also means the rewrite is the last word on the
 * text the model reads. Only \`content[].text\` is replaced; \`source\` is copied exactly
 * as it came, because the host's reconciliation and its de-duplication both read
 * \`source\`, and a source that lied about what was sent would corrupt both.
 *
 * Four rules hold the thing up:
 *
 *   1. What cannot be read exactly is passed through untouched. Bytes are saved only
 *      where it is provable what those bytes are - and "provable" means the host's own
 *      sha1 of the file it rendered, not a body that merely looks like a body.
 *   2. A snapshot is the body the model was shown, not the file on disk. A budget cut,
 *      an escape, a de-duplication have all been applied to it already, so reading the
 *      file instead would drift from the truth the moment one of those kicked in.
 *   3. A fold that swallowed an injection invalidates that file's snapshot: the
 *      model's copy went with it, so the next change must be sent whole.
 *   4. Only the log advances a snapshot. A step's own decision is never a base - a step
 *      the user stopped appends nothing, and a diff against a body the model never read
 *      reads as "everything not shown still stands" about text it has never had.
 *
 * Two limits are stated rather than hedged: a model that misreads one diff gets no
 * second opinion, and rebuilding a file's text from a log means replaying its diff
 * chain - the file on disk stays the truth.
 */

import { createHash } from 'node:crypto'

/** The source and form a host instruction injection carries; anything else is left alone. */
const INSTRUCTION_KIND = 'agent-instructions'
const INSTRUCTION_FORM = 'instructions'

/** The frame the host wraps every injection in. We rewrite inside it, never around it. */
const FRAME_OPEN = '<system-reminder>'
const FRAME_CLOSE = '</system-reminder>'
/** How the host keeps a body from closing that frame early; undone before any hashing. */
const ESCAPED_CLOSE = '<\\/system-reminder>'

/** A budget omission or cut rewrites the body in ways we cannot account for: hands off. */
const BUDGET_MARK = 'Workspace instruction budget '

/** The sentence a changed section carries today, and the one we put in its place. */
const CHANGED_SENTENCE = 'This file changed after it was loaded. Use the following content instead of the previously loaded instructions from this file.'
const DIFF_SENTENCE = 'This file changed after it was loaded. The diff below is the only difference: everything not shown still stands as you already have it.'
const REMOVED_SENTENCE = 'The previously loaded instructions from this file no longer apply.'

/** Three lines of context, as \`git diff -U3\`: enough to place a change, not a re-read. */
const CONTEXT = 3

/** Past either bound the diff is not worth its own cost, and the full body is cheaper. */
const MAX_LINES = 5000
const MAX_CELLS = 4e6

/**
 * The four section heads the host renders, and the shape that follows each one.
 *
 * \`body\` counts the lines from the head line to the first body line; \`guidance\`
 * validates the sentence a section carries in between. Where the host has exactly one
 * wording this compares it exactly; the added section has two (workspace scoped,
 * user-global) and appends an application hint, so only its opening is checked - the
 * membership test against \`source.changes\` carries the rest of the weight.
 */
const HEADS = [
  ['Instructions from: ', { kind: 'baseline', body: 2, guidance: null }],
  ['Additional instructions from: ', { kind: 'added', body: 4, guidance: (line) => line.startsWith('These ') }],
  ['Updated instructions from: ', { kind: 'updated', body: 4, guidance: (line) => line === CHANGED_SENTENCE }],
  ['Instructions removed: ', { kind: 'removed', body: 3, guidance: (line) => line === REMOVED_SENTENCE }],
]

/**
 * The host-naming suffix DSH appends to a heading path while the model can switch execution
 * hosts (0.3.0): `AGENTS.md on host "local"`. `source.changes[].path` always carries the
 * plain display path, so the suffix is presentation: left on, the path never matches the
 * change list and every injection silently falls back to a full send. Instruction files carry
 * fixed names (AGENTS.md, CLAUDE.md) and Windows forbids a double quote in a path, so a
 * trailing ` on host "<json string>"` is this decoration and not a file name; and even a
 * pathological POSIX name could only cost a whole send, never a wrong diff - the host digest
 * still has to prove the body before anything is diffed.
 */
const HOST_SUFFIX = / on host "(?:[^"\\]|\\.)*"$/

/** The head a line announces, or null when it is body text. */
function headOf(line) {
  for (const [prefix, shape] of HEADS) {
    if (line.startsWith(prefix)) return { path: line.slice(prefix.length).replace(HOST_SUFFIX, ''), shape }
  }
  return null
}

/** Characters, not UTF-16 units or bytes: CJK text must not weigh double. */
const chars = (text) => [...text].length

/** The identity the host writes into `source.changes[].digest`: sha1 of the file's text. */
const sha1 = (text) => createHash('sha1').update(text, 'utf8').digest('hex')

/** A body as the host hashed it: the frame escaping undone, nothing else touched. */
const unescapeFrameBody = (body) => body.replaceAll(ESCAPED_CLOSE, FRAME_CLOSE)

/**
 * Whether a section's body is, byte for byte, the file the host rendered.
 *
 * Shape cannot answer this, and shape is all a parser has: a line inside some other
 * file's body can look exactly like a section head, and a body that was cut short or ran
 * into the next section still looks like a body. The host does answer it - it writes
 * sha1 of the rendered file into `source.changes[].digest` - so the answer is taken from
 * there and nowhere else. A body that does not hash to it is never diffed and never kept
 * as a snapshot; the message goes out as the host wrote it.
 *
 * The only thing between the two is presentation: the frame escapes `</system-reminder>`
 * inside a body, and the blank lines the join leaves after it are the newlines the file
 * itself ended with. Both are put back before hashing, which leaves a handful of
 * candidates at most - the same digest test, run over the plausible tails and, because a
 * file may genuinely contain `<\/system-reminder>` as written, over the body as it came.
 *
 * @param section - one parsed section.
 * @param digest - the digest the source gives for that path, if any.
 */
function bodyProven(section, digest) {
  if (typeof digest !== 'string') return false
  for (const body of [unescapeFrameBody(section.body), section.body]) {
    for (let extra = 0; extra <= section.trailing; extra++) {
      if (sha1(body + '\n'.repeat(extra)) === digest) return true
    }
  }
  return false
}

/**
 * Cut a rendered injection into its sections, exactly.
 *
 * Returns \`{ ok: false, reason }\` for anything this cannot read with certainty - an
 * unframed text, a budget marker, a head whose following lines are not the shape that
 * head has. The caller hands such a message over unchanged; a wrong cut would show the
 * model a body fragment as if it were the whole file.
 *
 * Trailing blank lines are dropped from a body: the host joins sections with a blank
 * line, so a file that ends in blank lines is indistinguishable from the join. Leading
 * blanks are kept - they are unambiguous, and dropping them would shift every
 * subsequent line number in the diff.
 *
 * @param text - one text block of an instruction message.
 * @returns the sections with their body spans, or why the text was refused.
 */
export function splitSections(text) {
  if (typeof text !== 'string' || text.length === 0) return { ok: false, reason: 'not-text' }
  if (!text.startsWith(FRAME_OPEN) || !text.endsWith(FRAME_CLOSE)) return { ok: false, reason: 'not-framed' }
  if (text.includes(BUDGET_MARK)) return { ok: false, reason: 'budgeted' }
  const lines = text.split('\n')
  const close = lines.length - 1
  // Where the host put its section heads, read strictly: a head sits at the top of the
  // frame or right after a blank line, and never inside a code block. Anything else that
  // is head-shaped is body text quoting this very format (see the note above).
  const fenced = fencedLines(lines, true)
  const heads = new Array(close).fill(null)
  for (let index = 1; index < close; index++) {
    if (fenced[index] === 1) continue
    if (index !== 1 && lines[index - 1] !== '') continue
    heads[index] = headOf(lines[index])
  }
  const sections = []
  const seen = new Set()
  for (let index = 1; index < close; index++) {
    const head = heads[index]
    if (head === null) continue
    const { shape } = head
    if (head.path.length === 0) return { ok: false, reason: 'shape' }
    // The host renders one section per file per block; a path twice means a body line was
    // read as a head - most likely the file explaining this very format. Hands off.
    if (seen.has(head.path)) return { ok: false, reason: 'duplicate' }
    seen.add(head.path)
    if (lines[index + 1] !== '') return { ok: false, reason: 'shape' }
    if (shape.guidance !== null) {
      if (index + 2 >= close) return { ok: false, reason: 'shape' }
      if (!shape.guidance(lines[index + 2])) return { ok: false, reason: 'shape' }
    }
    const bodyStart = index + shape.body
    if (bodyStart > close) return { ok: false, reason: 'shape' }
    if (shape.kind === 'removed') {
      sections.push({ kind: shape.kind, path: head.path, bodyStart: index + 3, bodyEnd: index + 3, trailing: 0, body: '' })
      continue
    }
    if (lines[bodyStart - 1] !== '') return { ok: false, reason: 'shape' }
    let bodyEnd = close
    for (let scan = bodyStart; scan < close; scan++) {
      if (heads[scan] !== null) {
        bodyEnd = scan
        break
      }
    }
    const untrimmed = bodyEnd
    while (bodyEnd > bodyStart && lines[bodyEnd - 1] === '') bodyEnd--
    sections.push({
      kind: shape.kind,
      path: head.path,
      bodyStart,
      bodyEnd,
      // How many blank lines the join and the frame left after the body: they are the
      // newlines the file itself ended with, and the digest check has to put them back.
      trailing: untrimmed - bodyEnd,
      body: lines.slice(bodyStart, bodyEnd).join('\n'),
    })
  }
  if (sections.length === 0) return { ok: false, reason: 'no-sections' }
  return { ok: true, sections }
}

/** A hunk header range, written the way git writes it: \`,1\` is never printed. */
function range(start, count) {
  return count === 1 ? String(start) : String(start) + ',' + String(count)
}

/**
 * Which lines sit inside a fenced code block, fence lines included.
 *
 * Both readers of a frame need this. A heading inside a fence names nothing (a shell
 * snippet's `# install` is not a place in the file), and a section head inside a fence is
 * a document quoting the format, not a section.
 *
 * @param closedOnly - count only fences that are closed. A file with an odd number of
 *   fences is malformed, and letting its last fence run on would swallow everything after
 *   it - sections included. The parser asks for this; the heading search does not, since a
 *   heading it skips costs nothing but a shorter hunk header.
 */
function fencedLines(lines, closedOnly = false) {
  const fenced = new Uint8Array(lines.length)
  let open = -1
  let mark = null
  for (let index = 0; index < lines.length; index++) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[index])
    if (open >= 0) {
      const closes = fence !== null && fence[1][0] === mark[0] && fence[1].length >= mark.length
      if (!closes) {
        if (!closedOnly) fenced[index] = 1
        continue
      }
      for (let inside = open; inside <= index; inside++) fenced[inside] = 1
      open = -1
      mark = null
      continue
    }
    if (fence === null) continue
    open = index
    mark = fence[1]
    if (!closedOnly) fenced[index] = 1
  }
  return fenced
}

/**
 * The heading a hunk belongs to, so a diff tells the model where in the file it is.
 *
 * The search starts at the hunk's own first line rather than above it: git names the
 * heading before the hunk, which for a hunk that begins with a heading names the
 * *previous* section - not the one the change is in.
 */
function locate(lines, fenced, start) {
  for (let index = start - 1; index >= 0; index--) {
    if (fenced[index] === 1) continue
    const line = lines[index]
    if (!/^#{1,6}\s+\S/.test(line)) continue
    const trimmed = line.replace(/\s+$/, '').replace(/#+$/, '').trim()
    return trimmed.length > 60 ? trimmed.slice(0, 60) + '…' : trimmed
  }
  return ''
}

/** Longest common subsequence of two line runs, as a keep/delete/insert script. */
function script(a, b) {
  const n = a.length
  const m = b.length
  const width = m + 1
  const lengths = new Int32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lengths[i * width + j] = a[i] === b[j]
        ? lengths[(i + 1) * width + j + 1] + 1
        : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1])
    }
  }
  const ops = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ op: 'keep', text: a[i] })
      i++
      j++
    } else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) {
      ops.push({ op: 'del', text: a[i] })
      i++
    } else {
      ops.push({ op: 'ins', text: b[j] })
      j++
    }
  }
  while (i < n) ops.push({ op: 'del', text: a[i++] })
  while (j < m) ops.push({ op: 'ins', text: b[j++] })
  return ops
}

/**
 * A line diff of the two bodies, in unified form.
 *
 * Head and tail are trimmed first, so the quadratic part only ever sees the window that
 * actually changed - an edit to one line of a five-hundred-line file costs one cell, not
 * a quarter of a million. The window is capped above which no diff is produced at all,
 * and the caller then sends the body whole.
 *
 * @returns the diff text with its added/removed counts, or null when there is no diff
 *          worth having: identical bodies, or a change too large to compute.
 */
export function unifiedDiff(before, after, context = CONTEXT) {
  if (typeof before !== 'string' || typeof after !== 'string') return null
  const a = before === '' ? [] : before.split('\n')
  const b = after === '' ? [] : after.split('\n')
  if (a.length > MAX_LINES || b.length > MAX_LINES) return null
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const middleA = a.slice(head, a.length - tail)
  const middleB = b.slice(head, b.length - tail)
  if (middleA.length === 0 && middleB.length === 0) return null
  if (middleA.length * middleB.length > MAX_CELLS) return null

  // The whole file, as one script: the trimmed spans are keeps on both ends.
  const entries = []
  for (let index = 0; index < head; index++) entries.push({ op: 'keep', text: a[index], aLine: index + 1, bLine: index + 1 })
  let aLine = head + 1
  let bLine = head + 1
  for (const step of script(middleA, middleB)) {
    if (step.op === 'keep') entries.push({ op: 'keep', text: step.text, aLine: aLine++, bLine: bLine++ })
    else if (step.op === 'del') entries.push({ op: 'del', text: step.text, aLine: aLine++, bLine: bLine })
    else entries.push({ op: 'ins', text: step.text, aLine, bLine: bLine++ })
  }
  for (let index = a.length - tail; index < a.length; index++) {
    entries.push({ op: 'keep', text: a[index], aLine: index + 1, bLine: bLine++ })
  }

  // Group the changes, each with its context, merging groups that touch.
  const groups = []
  for (let index = 0; index < entries.length; index++) {
    if (entries[index].op === 'keep') continue
    const from = Math.max(0, index - context)
    const to = Math.min(entries.length - 1, index + context)
    const last = groups[groups.length - 1]
    if (last !== undefined && from <= last.to + 1) last.to = Math.max(last.to, to)
    else groups.push({ from, to })
  }
  if (groups.length === 0) return null

  const fenced = fencedLines(b)
  const out = []
  let added = 0
  let removed = 0
  for (const group of groups) {
    const slice = entries.slice(group.from, group.to + 1)
    let aStart = 0
    let aCount = 0
    let bStart = 0
    let bCount = 0
    for (const entry of slice) {
      if (entry.op !== 'ins') {
        if (aCount === 0) aStart = entry.aLine
        aCount++
      }
      if (entry.op !== 'del') {
        if (bCount === 0) bStart = entry.bLine
        bCount++
      }
    }
    // A pure insertion has no line of its own on the left: git says \`-<line>,0\`.
    if (aCount === 0) aStart = group.from === 0 ? 0 : entries[group.from - 1].aLine
    if (bCount === 0) bStart = group.from === 0 ? 0 : entries[group.from - 1].bLine
    const where = locate(b, fenced, bStart)
    out.push('@@ -' + range(aStart, aCount) + ' +' + range(bStart, bCount) + ' @@' + (where === '' ? '' : ' ' + where))
    for (const entry of slice) {
      if (entry.op === 'keep') out.push(' ' + entry.text)
      else if (entry.op === 'del') {
        out.push('-' + entry.text)
        removed++
      } else {
        out.push('+' + entry.text)
        added++
      }
    }
  }
  return { text: out.join('\n'), added, removed }
}

/**
 * The diff plugin state: what each session was shown, per file, plus the seq bookkeeping
 * that lets a fold invalidate the right entries.
 *
 * Everything is memory of this process. A restart keeps no snapshot, which costs exactly
 * one whole-body send per file - the same thing the host does today.
 *
 * @param options.cfg - the live config view (\`instructionDiff\`, \`instructionResyncEvery\`).
 * @param options.log - the plugin's debug sink; never fails a step.
 */
export function createInstructionDiff({ cfg, log }) {
  const sessions = new WeakMap()

  const stateOf = (session) => {
    let state = sessions.get(session)
    if (state === undefined) {
      state = {
        bodies: new Map(),
        chains: new Map(),
        pending: new Map(),
        pendingChains: new Map(),
        seqs: new Map(),
        refused: undefined,
        announced: false,
      }
      sessions.set(session, state)
    }
    return state
  }

  const settings = () => ({
    on: !cfg || cfg.enabled !== false,
    diff: !cfg || cfg.instructionDiff !== false,
    resyncEvery: Number(cfg && cfg.instructionResyncEvery) || 0,
  })

  /**
   * The body this session is held to have for a file.
   *
   * Two levels. `bodies` is what the session's own log proved the model was shown; \`pending\`
   * is what this step has decided to send. Inside a step the second wins - one message can
   * carry a baseline and the change to the same file - but it only becomes the first once
   * the platform says the message landed (see `follow`). A step the user aborted appends
   * nothing, and a snapshot that advanced anyway would turn the next diff into an edit of
   * text the model never received.
   */
  const heldBody = (state, path) => (state.pending.has(path) ? state.pending.get(path) : state.bodies.get(path))
  const heldChain = (state, path) => (state.pendingChains.has(path) ? state.pendingChains.get(path) : state.chains.get(path))

  /** Record what this step means to send. A whole body also breaks the chain of diffs. */
  const hold = (state, path, body, chain) => {
    state.pending.set(path, body)
    state.pendingChains.set(path, chain)
  }

  /** This file's copy is not ours to trust any more: send the body whole next time. */
  const forget = (state, paths) => {
    for (const path of paths) {
      state.pending.delete(path)
      state.pendingChains.delete(path)
      state.bodies.delete(path)
      state.chains.delete(path)
    }
  }

  /** What the log confirmed is now what the session holds: the one place a snapshot moves. */
  const promote = (state) => {
    for (const [path, body] of state.pending) state.bodies.set(path, body)
    for (const [path, chain] of state.pendingChains) state.chains.set(path, chain)
    state.pending.clear()
    state.pendingChains.clear()
  }

  /**
   * This step begins from `bodies` alone: whatever the last step decided is set aside.
   *
   * It either landed - and `follow` has already promoted it, so setting it aside costs
   * nothing - or it did not, and a body the model never read must not become the base of
   * the next diff.
   */
  const drop = (state) => {
    state.pending.clear()
    state.pendingChains.clear()
  }

  /**
   * The diff for one changed section, against the body the model was last shown.
   *
   * Always holds the new body - diff or not - so a fallback costs one whole send and the
   * next change diffs again from the right base.
   *
   * @returns the diff text to put in place of the body, or null to leave the body whole.
   */
  const diffFor = (state, section, resyncEvery) => {
    const previous = heldBody(state, section.path)
    const chain = heldChain(state, section.path) || 0
    if (previous === undefined || (resyncEvery > 0 && chain >= resyncEvery)) {
      hold(state, section.path, section.body, 0)
      return null
    }
    const diff = unifiedDiff(previous, section.body)
    // A diff that is half the body or more is not worth the reading it costs.
    if (diff === null || chars(diff.text) * 2 >= chars(section.body)) {
      hold(state, section.path, section.body, 0)
      return null
    }
    hold(state, section.path, section.body, chain + 1)
    return diff.text
  }

  /**
   * Rewrite one text block: every section that is a change to a file we hold a snapshot
   * for becomes a diff, and everything else - the frame, the intro, the budget marker,
   * removals, additions, the first sight of a file - is emitted exactly as it came.
   */
  const rewriteFrame = (text, changes, state, options) => {
    const split = splitSections(text)
    if (!split.ok) return { refused: split.reason }
    for (const section of split.sections) {
      if (!changes.has(section.path)) return { refused: 'unknown-path' }
      // Shape says this body is a body; only the host's digest says whose. Without it a
      // head read out of some other file's text would cut a body short, and the short body
      // diffed looks like a deletion of rules that are still in force.
      if (section.kind !== 'removed' && !bodyProven(section, changes.get(section.path))) return { refused: 'body' }
    }
    const lines = text.split('\n')
    const out = []
    let cursor = 0
    let replaced = 0
    let saved = 0
    for (const section of split.sections) {
      for (let index = cursor; index < section.bodyStart; index++) out.push(lines[index])
      if (section.kind === 'removed') {
        forget(state, [section.path])
      } else {
        const diff = section.kind === 'updated' && options.diff ? diffFor(state, section, options.resyncEvery) : null
        if (diff === null) {
          // A body sent whole - first sight, switch off, a diff that would not pay for
          // itself - is the new base and breaks the chain of diffs.
          hold(state, section.path, section.body, 0)
          for (let index = section.bodyStart; index < section.bodyEnd; index++) out.push(lines[index])
        } else {
          // The head and its blank are already out; the sentence after them and its blank
          // are the two lines being swapped for the one that says what a diff is.
          out.length -= 2
          out.push(DIFF_SENTENCE, '')
          for (const line of diff.split('\n')) out.push(line)
          replaced++
          saved += chars(section.body) - chars(diff)
        }
      }
      cursor = section.bodyEnd
    }
    for (let index = cursor; index < lines.length; index++) out.push(lines[index])
    if (replaced === 0) return { text: null }
    const next = out.join('\n')
    // One frame, closed once, at the end: an escape or a cut body that broke this shape
    // would put our own sentence outside the frame the host owns. The whole body goes out
    // instead, and the bodies held above are right for that too.
    if (!next.endsWith(FRAME_CLOSE) || next.indexOf(FRAME_CLOSE) !== next.length - FRAME_CLOSE.length) return { text: null }
    return { text: next, saved }
  }

  /**
   * The rewrite itself: the \`agent/pre-step\` decision, in, a decision with the changed
   * bodies diffed, out.
   *
   * @param payload - the pre-step payload; the live agent carries the session.
   * @param decision - what the inner listeners returned; never mutated, only copied.
   */
  const rewrite = (payload, decision) => {
    try {
      return rewriteStep(payload, decision)
    } catch (error) {
      // A rewritten message is worth less than a step that runs: if the rewriting itself
      // goes wrong the whole body goes out, which is exactly what the host would have sent.
      log('instruction diff skipped: ' + (error && error.message ? error.message : error))
      return decision
    }
  }

  const rewriteStep = (payload, decision) => {
    if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
    const session = payload && payload.agent ? payload.agent.session : undefined
    if (!session) return decision
    const { on, diff, resyncEvery } = settings()
    // Switched off, the plugin still keeps the ledger: every body goes out whole and is
    // recorded as the new base, so switching back on diffs against what the session
    // actually received rather than against a copy from before the pause.
    const state = stateOf(session)
    // Last step's decision is settled one way or the other by now: either the log confirmed
    // the message and `follow` promoted it, or the step never landed and the model still
    // holds what it held. A decision is never a base on its own say-so - only the log is -
    // because a diff against a body the model was never shown reads as "everything not
    // shown still stands" about text it has never had.
    drop(state)
    let total = 0
    let saved = 0
    const messages = decision.messages.map((message) => {
      const changes = instructionChanges(message)
      if (changes === null) return message
      let touched = false
      const content = message.content.map((block) => {
        const result = rewriteFrame(block.text, changes, state, { diff: on && diff, resyncEvery })
        if (result.refused !== undefined) {
          // A message we could not read is one whose bodies we cannot vouch for: the next
          // change to those files goes out whole rather than as a diff of a copy the model
          // may never have been shown.
          forget(state, changes.keys())
          if (state.refused !== result.refused) {
            state.refused = result.refused
            log('instruction diff: ' + result.refused + ' - these messages are left whole')
          }
          return block
        }
        if (result.text === null) return block
        touched = true
        total++
        saved += result.saved
        return { ...block, text: result.text }
      })
      return touched ? { ...message, content } : message
    })
    if (total === 0) return decision
    if (!state.announced) {
      state.announced = true
      log('instruction diff: a changed instruction file is sent as a diff from now on')
    }
    log('instruction diff: ' + total + ' section(s) diffed, ' + saved + ' characters not re-sent')
    return { ...decision, messages }
  }

  /**
   * Follow the session so a fold can take a snapshot back.
   *
   * A replacement carries \`sourceEventSeqs\`: the platform requires it to list every
   * surface node it shadows, densely, and refuses the event otherwise. So a seq of ours
   * that turns up there has been folded away, and the file it described must be sent
   * whole next time. Ranges are never intersected and nothing is assumed about which
   * fold ran - the list is the fold's own account of what it took.
   *
   * @param subject - the session the event belongs to.
   * @param event - one \`session/event\` payload.
   */
  const observe = (subject, event) => {
    try {
      follow(subject, event)
    } catch {
      // Bookkeeping never breaks the log it is reading.
    }
  }

  /** The bookkeeping behind observe: which seq carries which paths, and which are gone. */
  const follow = (subject, event) => {
    if (!subject || !event) return
    const state = sessions.get(subject)
    if (state === undefined) return
    // A replacement is itself a user message, so the shadowing is read first: the seqs it
    // took are dead whatever else the event carries.
    if (event.surfaceOp !== undefined && event.surfaceOp !== 'append' && Array.isArray(event.sourceEventSeqs)) {
      for (const seq of event.sourceEventSeqs) {
        const paths = state.seqs.get(seq)
        if (paths === undefined) continue
        state.seqs.delete(seq)
        for (const path of paths) {
          state.bodies.delete(path)
          state.chains.delete(path)
        }
      }
    }
    if (event.type !== 'user/message' || !Number.isSafeInteger(event.seq)) return
    const source = event.data && event.data.source
    if (!source || source.kind !== INSTRUCTION_KIND) return
    // The message landed: this is the one event that turns a decision into a fact, and the
    // only thing in here that moves the snapshot forward.
    promote(state)
    const paths = changedPaths(source)
    if (paths.length === 0) return
    // A file's newest injection is the one the model holds, so the seqs that carried it
    // before are history - and leaving them mapped would let a fold of an old copy take the
    // fresh snapshot with it. Only those paths come off: an entry that also carried a file
    // this message says nothing about is still that file's only record, and deleting the
    // whole entry would leave a fold of it unable to take the file back.
    for (const [seq, earlier] of state.seqs) {
      const rest = earlier.filter((path) => !paths.includes(path))
      if (rest.length === 0) state.seqs.delete(seq)
      else state.seqs.set(seq, rest)
    }
    state.seqs.set(event.seq, paths)
  }

  return { rewrite, observe }
}

/** The paths a source accounts for, or an empty list when it is not ours to read. */
function changedPaths(source) {
  const changes = Array.isArray(source.changes) ? source.changes : []
  const paths = []
  for (const change of changes) {
    if (change && typeof change.path === 'string' && !paths.includes(change.path)) paths.push(change.path)
  }
  return paths
}

/**
 * What an instruction message accounts for - each path with the digest the host gives it
 * - or null when the message is not one we may rewrite.
 *
 * Two checks ride on this map. Membership is the parser's second pair of eyes: a body line
 * that looked like a section head would name a path no change mentions, and the message
 * then passes through untouched. The digest is the first pair: only a body that hashes to
 * the file the host rendered may be diffed. The count is deliberately not compared - a
 * source also carries removals for scopes that appear in no section.
 */
function instructionChanges(message) {
  const source = message && message.source
  if (!source || source.kind !== INSTRUCTION_KIND || source.form !== INSTRUCTION_FORM) return null
  const content = message.content
  if (!Array.isArray(content) || content.length === 0) return null
  for (const block of content) {
    if (!block || block.type !== 'text' || typeof block.text !== 'string') return null
  }
  const changes = new Map()
  for (const change of Array.isArray(source.changes) ? source.changes : []) {
    if (!change || typeof change.path !== 'string') continue
    // One path, one digest: a batch that mentions the same file twice keeps the first
    // digest it was given rather than dropping a proof it already holds.
    if (changes.has(change.path) && changes.get(change.path) !== undefined) continue
    changes.set(change.path, typeof change.digest === 'string' ? change.digest : undefined)
  }
  return changes.size === 0 ? null : changes
}

export { DIFF_SENTENCE, CHANGED_SENTENCE, FRAME_CLOSE, BUDGET_MARK, INSTRUCTION_KIND, INSTRUCTION_FORM }
