import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import { apply } from '../index.js'
import {
  BUDGET_MARK,
  CHANGED_SENTENCE,
  DIFF_SENTENCE,
  createInstructionDiff,
  splitSections,
  unifiedDiff,
} from '../lib/instruction-diff.mjs'

const FRAME_OPEN = '<system-reminder>'
const FRAME_CLOSE = '</system-reminder>'
const REMOVED_SENTENCE = 'The previously loaded instructions from this file no longer apply.'
const ADDED_SENTENCE = 'These instructions apply to work under src/. '
const frame = (body) => [FRAME_OPEN, body, FRAME_CLOSE].join('\n')

// The four shapes the host renders, written the way dsh-agent-instructions renders them -
// the plugin is tested against the text the model is actually handed.
//
// A builder also records the file it rendered, because the host writes sha1 of that file
// into `source.changes[].digest` and the plugin only diffs a body that hashes to it. The
// registry is what makes every case below carry a real proof instead of a self-serving one.
const contents = new Map()
const sha1 = (text) => createHash('sha1').update(text, 'utf8').digest('hex')
const rendered = (path, content) => {
  contents.set(path, content)
  return content
}
const baseline = (path, content) => 'Instructions from: ' + path + '\n\n' + rendered(path, content)
const added = (path, content) => 'Additional instructions from: ' + path + '\n\n' + ADDED_SENTENCE + '\n\n' + rendered(path, content)
const changed = (path, content) => 'Updated instructions from: ' + path + '\n\n' + CHANGED_SENTENCE + '\n\n' + rendered(path, content)
// As 0.3.0 renders while the model can switch execution hosts: the heading names the host,
// but the source still keys the change by the plain display path - so the digest it carries
// is the file's, recorded here under the plain path the change list uses.
const hostBaseline = (path, content) => 'Instructions from: ' + path + ' on host "local"\n\n' + rendered(path, content)
const hostChanged = (path, content) => 'Updated instructions from: ' + path + ' on host "local"\n\n' + CHANGED_SENTENCE + '\n\n' + rendered(path, content)
// A removal carries no content, and the host gives it no digest either.
const removed = (path) => {
  contents.delete(path)
  return 'Instructions removed: ' + path + '\n\n' + REMOVED_SENTENCE
}
const join = (...sections) => frame(sections.join('\n\n'))

/** A governance-shaped file: enough body that a diff is genuinely smaller than it. */
function doc(edit) {
  const body = ['# 治理域入口', '']
  for (let section = 0; section < 6; section++) {
    body.push('## 第 ' + section + ' 节', '')
    for (let line = 0; line < 12; line++) body.push('第 ' + section + ' 节的第 ' + line + ' 行：一句正常长度的说明文字，讲一件事。')
    body.push('')
  }
  if (edit !== undefined) edit(body)
  return body.join('\n')
}

/** The message an instruction injection arrives as, source and all. */
function injection(text, changes) {
  return {
    id: 'm1',
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: 'agent-instructions',
      form: 'instructions',
      changes: changes.map((path) => ({
        action: 'replace',
        path,
        scope: 'instruction:' + path,
        ...contents.has(path) ? { digest: sha1(contents.get(path)) } : {},
      })),
    },
  }
}

function mountDiff(config = {}) {
  const cfg = { instructionDiff: true, instructionResyncEvery: 0, ...config }
  const lines = []
  const diff = createInstructionDiff({ cfg, log: (line) => lines.push(line) })
  contents.clear()
  seq = 0
  return { diff, lines, cfg }
}

/** The seq the platform gives the next appended message; one per step that lands. */
let seq = 0

/** What a step decides, before anything is appended. */
function decide(diff, session, text, paths) {
  const message = injection(text, paths)
  const decision = { kind: 'enter', messages: [message], prompt: 'unchanged' }
  return diff.rewrite({ agent: { session } }, decision).messages[0].content[0].text
}

/**
 * One injection through the rewrite, as a step that ran to the end: the decision, and then
 * the message the platform appends. The log is what makes the decision a fact, so a base
 * only ever becomes real through here - never through the step's own say-so.
 */
function step(diff, session, text, paths) {
  const shown = decide(diff, session, text, paths)
  diff.observe(session, { type: 'user/message', seq: ++seq, data: injection(shown, paths) })
  return shown
}

/** The same, for a step the user stopped: the decision is made and nothing is appended. */
function aborted(diff, session, text, paths) {
  return decide(diff, session, text, paths)
}
// ---------------------------------------------------------------- the parser

test('a baseline section carries no guidance line, and its body is what follows', () => {
  const split = splitSections(frame(baseline('AGENTS.md', '# 标题\n\n正文')))
  assert.equal(split.ok, true)
  assert.deepEqual(split.sections.map((s) => [s.kind, s.path, s.body]), [['baseline', 'AGENTS.md', '# 标题\n\n正文']])
})

test('a section whose shape is not exactly the host shape is refused, never guessed', () => {
  const wrong = frame('Updated instructions from: AGENTS.md\n\nSome other sentence entirely.\n\nbody')
  assert.deepEqual(splitSections(wrong), { ok: false, reason: 'shape' })
  const tight = frame('Instructions from: AGENTS.md\nbody with no blank line')
  assert.deepEqual(splitSections(tight), { ok: false, reason: 'shape' })
  assert.deepEqual(splitSections('no frame at all'), { ok: false, reason: 'not-framed' })
})

test('the budget marker turns the whole text off: a cut body is not a body', () => {
  const text = frame(baseline('AGENTS.md', 'body') + '\n\n' + BUDGET_MARK + '2 files omitted')
  assert.deepEqual(splitSections(text), { ok: false, reason: 'budgeted' })
})

test('one file named twice in a frame is not a shape the host writes, so it is refused', () => {
  // A body explaining this very format quotes a header; read as a head it would split the
  // message in two and leave a fragment as the snapshot for that file.
  const forged = join(baseline('AGENTS.md', 'a'), changed('AGENTS.md', 'b'))
  assert.deepEqual(splitSections(forged), { ok: false, reason: 'duplicate' })
})

test('a section head quoted inside a code block is body text, not a section', () => {
  // The shape a document would use to explain this format: a head, its sentence, its body.
  const quoted = ['示例：', '', '```', 'Updated instructions from: AGENTS.md', '', CHANGED_SENTENCE, '', '正文', '```', '', '上面是宿主的格式。'].join('\n')
  const split = splitSections(frame(changed('AGENTS.md', quoted)))
  assert.equal(split.ok, true)
  assert.deepEqual(split.sections.map((s) => [s.kind, s.path, s.body]), [['updated', 'AGENTS.md', quoted]])
})

test('a bare line that looks like a head is body text when no blank line precedes it', () => {
  const body = ['前一行', 'Instructions from: OTHER.md', '后一行'].join('\n')
  const split = splitSections(frame(changed('AGENTS.md', body)))
  assert.equal(split.ok, true)
  assert.deepEqual(split.sections.map((s) => s.body), [body])
})

test('a file with an odd number of fences does not swallow the section after it', () => {
  const unclosed = ['正文', '', '```sh', 'ls'].join('\n')
  const split = splitSections(join(changed('A.md', unclosed), changed('B.md', 'b')))
  assert.equal(split.ok, true)
  assert.deepEqual(split.sections.map((s) => s.path), ['A.md', 'B.md'])
})

test('blank lines at the end of a body belong to the join, not to the body', () => {
  const split = splitSections(join(baseline('A.md', 'x\n\n\n'), baseline('B.md', 'y')))
  assert.equal(split.sections[0].body, 'x')
  assert.equal(split.sections[1].path, 'B.md')
})

test('a heading that names the execution host is still that file: the host suffix is presentation', () => {
  // 0.3.0 appends ` on host "<id>"` to a heading while the model can switch hosts, but
  // source.changes[].path stays the plain display path. The parser must meet it there, or
  // every injection reads as an unknown path and silently falls back to a full send.
  const split = splitSections(join(hostBaseline('AGENTS.md', 'x'), hostChanged('docs/CLAUDE.md', 'y')))
  assert.equal(split.ok, true)
  assert.deepEqual(
    split.sections.map((s) => [s.kind, s.path]),
    [['baseline', 'AGENTS.md'], ['updated', 'docs/CLAUDE.md']],
  )
})

// ---------------------------------------------------------------- the diff

test('one changed line becomes one hunk with three lines of context and its section', () => {
  const before = ['# 标题', '', '## 命令', '', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].join('\n')
  const after = ['# 标题', '', '## 命令', '', 'a', 'b', 'c', 'd', 'E', 'f', 'g', 'h'].join('\n')
  const diff = unifiedDiff(before, after)
  const lines = diff.text.split('\n')
  assert.equal(lines[0], '@@ -6,7 +6,7 @@ ## 命令')
  assert.deepEqual(lines.slice(1), [' b', ' c', ' d', '-e', '+E', ' f', ' g', ' h'])
  assert.deepEqual([diff.added, diff.removed], [1, 1])
})

test('an identical body and an unwieldy one both come back as no diff at all', () => {
  assert.equal(unifiedDiff('a\nb', 'a\nb'), null)
  const huge = Array.from({ length: 5001 }, (_, index) => 'line ' + index).join('\n')
  assert.equal(unifiedDiff(huge, huge + '\nlast'), null)
})

test('the hunk names the heading the change is under, not the one before it', () => {
  // The hunk opens on the heading itself: naming the section above it (as git would)
  // would name the wrong section, so the search starts at the hunk's own first line.
  const before = ['## 第一节', 'a', 'b', 'c', 'd', 'e', 'f'].join('\n')
  const after = ['## 第一节', 'a', 'b', 'C', 'd', 'e', 'f'].join('\n')
  assert.equal(unifiedDiff(before, after).text.split('\n')[0], '@@ -1,7 +1,7 @@ ## 第一节')
})

test('a heading inside a fenced block names nothing: the hunk points at the real section', () => {
  // A shell snippet's `# install` is not a place in the file, and naming it would send the
  // model looking for a section it cannot edit.
  const body = ['## 命令', '正文', '```sh', '# 这不是标题', 'npm i', '```', '改这一行']
  const after = body.slice()
  after[6] = '改成了这一行'
  assert.equal(unifiedDiff(body.join('\n'), after.join('\n')).text.split('\n')[0], '@@ -4,4 +4,4 @@ ## 命令')
})

test('a run of added lines at the very top opens at line zero of the left side', () => {
  assert.equal(unifiedDiff('', 'x\ny').text, '@@ -0,0 +1,2 @@\n+x\n+y')
})

// ---------------------------------------------------------------- the rewrite

test('the first send of a file is whole, and the next change to it is a diff', () => {
  const { diff } = mountDiff()
  const session = {}
  const v1 = doc()
  const v2 = doc((body) => { body[10] = '这一行改了。' })
  assert.equal(step(diff, session, frame(baseline('AGENTS.md', v1)), ['AGENTS.md']), frame(baseline('AGENTS.md', v1)))
  const shown = step(diff, session, frame(changed('AGENTS.md', v2)), ['AGENTS.md'])
  assert.ok(shown.includes(DIFF_SENTENCE), 'the second sentence says what the diff is')
  assert.ok(!shown.includes(CHANGED_SENTENCE), 'the whole-body sentence is gone')
  assert.ok(shown.includes('-第 0 节的第 6 行'), 'the replaced line is shown as removed')
  assert.ok(shown.includes('+这一行改了。'), 'and the new one as added')
  assert.ok(shown.includes('@@ '), 'a hunk header places it')
  assert.ok(shown.length * 2 < v2.length, 'and the send is smaller than the body')
})

test('a host-qualified change is still sent as a diff, never silently spread whole', () => {
  const { diff } = mountDiff()
  const session = {}
  const v1 = doc()
  const v2 = doc((body) => { body[10] = '这一行改了。' })
  assert.equal(step(diff, session, frame(hostBaseline('AGENTS.md', v1)), ['AGENTS.md']), frame(hostBaseline('AGENTS.md', v1)), 'the first sight of the file is whole')
  const shown = step(diff, session, frame(hostChanged('AGENTS.md', v2)), ['AGENTS.md'])
  assert.ok(shown.includes(DIFF_SENTENCE), 'the change goes out as a diff')
  assert.ok(shown.includes('-第 0 节的第 6 行'), 'the replaced line is shown as removed')
  assert.ok(shown.includes('+这一行改了。'), 'and the new one as added')
  assert.ok(shown.includes('Updated instructions from: AGENTS.md on host "local"'), 'the host-named heading is left exactly as the host wrote it')
})

test('a diff never pays for itself on a small file: the body goes whole', () => {
  const { diff } = mountDiff()
  const session = {}
  step(diff, session, frame(baseline('AGENTS.md', 'a\nb\nc')), ['AGENTS.md'])
  assert.equal(step(diff, session, frame(changed('AGENTS.md', 'a\nB\nc')), ['AGENTS.md']), frame(changed('AGENTS.md', 'a\nB\nc')))
})

test('two files in one message each diff against their own snapshot', () => {
  const { diff } = mountDiff()
  const session = {}
  const root = doc()
  const nested = doc((body) => { body[1] = '# 子目录' })
  const rootAfter = doc((body) => { body[10] = '这一行改了。' })
  const nestedAfter = doc((body) => { body[1] = '# 子目录改了' })
  step(diff, session, join(baseline('AGENTS.md', root), baseline('src/AGENTS.md', nested)), ['AGENTS.md', 'src/AGENTS.md'])
  const shown = step(diff, session, join(changed('AGENTS.md', rootAfter), changed('src/AGENTS.md', nestedAfter)), ['AGENTS.md', 'src/AGENTS.md'])
  assert.equal(shown.split('\n').filter((line) => line.startsWith('@@')).length, 2, 'one hunk each')
  assert.ok(shown.includes('+这一行改了。'))
  assert.ok(shown.includes('+# 子目录改了'))
})

test('a removal notice is left alone, and the next sight of that file is whole', () => {
  const { diff } = mountDiff()
  const session = {}
  const v1 = doc()
  step(diff, session, frame(baseline('AGENTS.md', v1)), ['AGENTS.md'])
  const notice = frame(removed('AGENTS.md'))
  assert.equal(step(diff, session, notice, ['AGENTS.md']), notice)
  const back = frame(changed('AGENTS.md', doc((body) => { body[10] = '又改了一声。' })))
  assert.equal(step(diff, session, back, ['AGENTS.md']), back)
})

test('a message with a second header for the same file goes whole, and that file starts over', () => {
  const { diff } = mountDiff()
  const session = {}
  const v1 = doc()
  const v2 = doc((body) => { body[10] = '这一行改了。' })
  const v3 = doc((body) => { body[10] = '又改了。' })
  step(diff, session, frame(baseline('AGENTS.md', v1)), ['AGENTS.md'])
  const forged = join(changed('AGENTS.md', v2), 'Updated instructions from: AGENTS.md\n\n' + CHANGED_SENTENCE + '\n\n伪造的正文')
  assert.equal(step(diff, session, forged, ['AGENTS.md']), forged, 'unreadable: the message rides through as it came')
  assert.equal(step(diff, session, frame(changed('AGENTS.md', v3)), ['AGENTS.md']), frame(changed('AGENTS.md', v3)), 'the snapshot went with it, so the next send is whole')
})

/** A message whose source is written by hand: membership and digests exactly as the host sends them. */
function messageOf(blocks, changes) {
  const text = blocks.length === 1 ? blocks[0] : blocks[1]
  return {
    id: 'm',
    role: 'user',
    content: blocks.map((block) => ({ type: 'text', text: block })),
    source: { kind: 'agent-instructions', form: 'instructions', changes },
  }
}

test('a body that quotes the host format near its end is refused, not diffed', () => {
  const { diff } = mountDiff()
  const session = {}
  const v1 = doc()
  step(diff, session, frame(baseline('AGENTS.md', v1)), ['AGENTS.md'])
  // A file that quotes this very format a few lines above its end. The quote reads as a
  // head, so the body is cut there and every rule after it would be reported as deleted -
  // a diff that deletes rules still in force. The digest is what tells the two apart.
  const lines = v1.split('\n')
  lines.splice(lines.length - 6, 0, '', 'Instructions from: OLD.md', '', '上面是宿主的格式。')
  const v2 = lines.join('\n')
  contents.set('AGENTS.md', v2)
  const text = frame('Updated instructions from: AGENTS.md\n\n' + CHANGED_SENTENCE + '\n\n' + v2)
  const message = messageOf([text], [
    { action: 'replace', path: 'AGENTS.md', scope: 'instruction:AGENTS.md', digest: sha1(v2) },
    { action: 'remove', path: 'OLD.md', scope: 'instruction:OLD.md' },
  ])
  const shown = diff.rewrite({ agent: { session } }, { kind: 'enter', messages: [message] }).messages[0]
  assert.equal(shown, message, 'the frame rides through as the host wrote it')
})

test('a head naming a file with no digest seeds nothing', () => {
  const { diff } = mountDiff()
  const session = {}
  const v1 = doc()
  step(diff, session, frame(baseline('AGENTS.md', v1)), ['AGENTS.md'])
  // A removed file has no content, so its change carries no digest - and a body under a head
  // naming it is a fragment, not that file. Landed as the snapshot, it would make the next
  // real change to that file a diff against a fragment.
  const fragment = frame(['Instructions from: OLD.md', '', doc().split('\n').slice(0, 88).join('\n')].join('\n'))
  assert.equal(step(diff, session, fragment, ['OLD.md']), fragment)
  const real = frame(changed('OLD.md', doc()))
  assert.equal(step(diff, session, real, ['OLD.md']), real, 'the next real change is whole')
})

test('one message with two blocks: each block is judged on its own body', () => {
  const { diff } = mountDiff()
  const session = {}
  const b1 = doc((body) => { body[10] = 'B 的第一版。' })
  const b2 = doc((body) => { body[10] = 'B 的第二版。' })
  step(diff, session, frame(baseline('src/AGENTS.md', b1)), ['src/AGENTS.md'])
  // A baseline replay and a change batch in one message, which is what the host composes
  // when a baseline is re-established: one block, one section, each read on its own.
  const first = frame(baseline('AGENTS.md', doc()))
  const second = frame(changed('src/AGENTS.md', b2))
  const message = {
    id: 'm',
    role: 'user',
    content: [{ type: 'text', text: first }, { type: 'text', text: second }],
    source: injection(frame(changed('src/AGENTS.md', b2)), ['AGENTS.md', 'src/AGENTS.md']).source,
  }
  const out = diff.rewrite({ agent: { session } }, { kind: 'enter', messages: [message] }).messages[0].content
  assert.equal(out[0].text, first, 'the baseline block rides through as it came')
  assert.ok(out[1].text.includes('@@ '), 'the change block diffs against the snapshot the session proved')
  assert.ok(!out[0].text.includes('@@ '))
})

test('an unbalanced fence in one body cannot be closed by the next section', () => {
  const { diff } = mountDiff()
  const session = {}
  const a = doc((body) => { body.push('```sh', 'npm i') })
  const b = ['# B 的规矩', '', '```', 'B rule', '```'].join('\n')
  step(diff, session, join(baseline('A.md', a), baseline('B.md', b)), ['A.md', 'B.md'])
  // A is left with an open fence, so B's own fence closes it and B's section head would be
  // read as A's body: the two files become one body that is neither of them.
  const a2 = a + '\n又加了一行'
  const text = join(changed('A.md', a2), changed('B.md', b))
  assert.equal(step(diff, session, text, ['A.md', 'B.md']), text, 'a body that is not this file is never diffed')
})

test('an addition notice is left alone and seeds the snapshot it describes', () => {
  const { diff } = mountDiff()
  const session = {}
  const nested = doc((body) => { body[1] = '# 子目录' })
  const first = frame(added('src/AGENTS.md', nested))
  assert.equal(step(diff, session, first, ['src/AGENTS.md']), first)
  const next = step(diff, session, frame(changed('src/AGENTS.md', doc((body) => { body[1] = '# 子目录改了' }))), ['src/AGENTS.md'])
  assert.ok(next.includes('@@ '), 'the added body was the base, so the change diffs')
})
test('a file the change list does not mention is never rewritten', () => {
  const { diff } = mountDiff()
  const session = {}
  step(diff, session, frame(baseline('AGENTS.md', doc())), ['AGENTS.md'])
  const text = frame(changed('AGENTS.md', doc((body) => { body[10] = '这一行改了。' })))
  assert.equal(step(diff, session, text, ['CLAUDE.md']), text)
})

test('a fold that swallowed the injection invalidates that file', () => {
  const { diff } = mountDiff()
  const session = {}
  step(diff, session, join(baseline('AGENTS.md', doc()), baseline('CLAUDE.md', doc())), ['AGENTS.md', 'CLAUDE.md'])
  // The injection that carried both files landed at seq 7; a fold then shadowed it.
  diff.observe(session, { type: 'user/message', seq: 7, data: injection('t', ['AGENTS.md', 'CLAUDE.md']) })
  diff.observe(session, {
    type: 'user/message',
    seq: 9,
    surfaceOp: { op: 'replace', startSeq: 7, endSeq: 7 },
    sourceEventSeqs: [7],
    data: {},
  })
  const text = frame(changed('AGENTS.md', doc((body) => { body[10] = '这一行改了。' })))
  assert.equal(step(diff, session, text, ['AGENTS.md']), text, 'the model lost its copy: the body goes whole')
})

test('a fold of somebody else message leaves every snapshot in place', () => {
  const { diff } = mountDiff()
  const session = {}
  step(diff, session, frame(baseline('AGENTS.md', doc())), ['AGENTS.md'])
  diff.observe(session, { type: 'user/message', seq: 7, data: injection('t', ['AGENTS.md']) })
  diff.observe(session, { type: 'user/message', seq: 8, surfaceOp: { op: 'replace', startSeq: 4, endSeq: 5 }, sourceEventSeqs: [4, 5], data: {} })
  assert.ok(step(diff, session, frame(changed('AGENTS.md', doc((body) => { body[10] = '这一行改了。' }))), ['AGENTS.md']).includes('@@ '))
})

test('a session with no snapshot yet is not watched, and watching costs nothing', () => {
  const { diff } = mountDiff()
  assert.equal(diff.observe({}, { type: 'user/message', seq: 1, data: injection('t', ['A.md']) }), undefined)
  assert.equal(diff.observe(null, null), undefined)
})

test('a switch read live: off hands the text over untouched, and what went out whole is the base', () => {
  for (const key of ['instructionDiff', 'enabled']) {
    const { diff, cfg } = mountDiff()
    const session = {}
    const paused = frame(baseline('AGENTS.md', doc()))
    assert.equal(step(diff, session, paused, ['AGENTS.md']), paused)
    cfg[key] = false
    const whileOff = frame(changed('AGENTS.md', doc((body) => { body[10] = '关着的时候改了一次。' })))
    assert.equal(step(diff, session, whileOff, ['AGENTS.md']), whileOff, key + ': the text rides through as it came')
    cfg[key] = true
    const after = frame(changed('AGENTS.md', doc((body) => { body[10] = '打开以后又改了。' })))
    assert.ok(step(diff, session, after, ['AGENTS.md']).includes('@@ '), key + ': back on, diffed against the body this session was really shown')
  }
})

test('a resync setting sends the whole body every so often, so drift cannot accumulate', () => {
  const { diff } = mountDiff({ instructionResyncEvery: 2 })
  const session = {}
  const version = (mark) => frame(changed('AGENTS.md', doc((body) => { body[10] = '第 ' + mark + ' 次改动。' })))
  step(diff, session, frame(baseline('AGENTS.md', doc())), ['AGENTS.md'])
  assert.ok(step(diff, session, version(1), ['AGENTS.md']).includes('@@ '), 'first change: a diff')
  assert.ok(step(diff, session, version(2), ['AGENTS.md']).includes('@@ '), 'second change: a diff')
  assert.ok(!step(diff, session, version(3), ['AGENTS.md']).includes('@@ '), 'third change: the body whole')
  assert.ok(step(diff, session, version(4), ['AGENTS.md']).includes('@@ '), 'and the count starts again')
})

test('a body that went out whole for another reason restarts the count of diffs', () => {
  const { diff } = mountDiff({ instructionResyncEvery: 2 })
  const session = {}
  step(diff, session, frame(baseline('AGENTS.md', doc())), ['AGENTS.md'])
  assert.ok(step(diff, session, frame(changed('AGENTS.md', doc((body) => { body[10] = '改了一行。' }))), ['AGENTS.md']).includes('@@ '), 'one diff: the chain is at one')
  // Everything rewritten, so the diff would be longer than the body and the body goes whole.
  const rebuilt = Array.from({ length: 40 }, (_, index) => '第 ' + index + ' 行是新的，讲另一件事。').join('\n')
  const whole = step(diff, session, frame(changed('AGENTS.md', rebuilt)), ['AGENTS.md'])
  assert.ok(whole.includes(CHANGED_SENTENCE), 'the body went out whole')
  const again = rebuilt.replace('第 0 行是新的', '第 0 行改了一点')
  const next = step(diff, session, frame(changed('AGENTS.md', again)), ['AGENTS.md'])
  assert.ok(next.includes('@@ '), 'a whole body restarts the chain, so the limit of two is not reached')
})

test('a step that never landed leaves the snapshot where the log left it', () => {
  const { diff } = mountDiff()
  const session = {}
  const v1 = doc()
  const v2 = doc((body) => { body[10] = '第二次改的。' })
  const v3 = doc((body) => { body[10] = '第三次改的。' })
  step(diff, session, frame(baseline('AGENTS.md', v1)), ['AGENTS.md'])
  assert.ok(aborted(diff, session, frame(changed('AGENTS.md', v2)), ['AGENTS.md']).includes('+第二次改的。'))
  // That step was stopped: nothing was appended, so the model never read that body.
  const shown = step(diff, session, frame(changed('AGENTS.md', v3)), ['AGENTS.md'])
  assert.ok(shown.includes('+第三次改的。'), 'the new change is diffed')
  assert.ok(!shown.includes('第二次改的'), 'against the body the log holds, not the one that was abandoned')
})

test('a step that never landed is no base: with nothing proved, the body goes out whole', () => {
  const { diff } = mountDiff()
  const session = {}
  const v2 = doc((body) => { body[10] = '第一次被改的。' })
  const v3 = doc((body) => { body[10] = '第二次改的。' })
  // Nothing this session was ever handed landed, so its log has shown the model no body at
  // all. There is nothing a diff could be an edit of, and the host's own text stands.
  aborted(diff, session, frame(baseline('AGENTS.md', doc())), ['AGENTS.md'])
  aborted(diff, session, frame(changed('AGENTS.md', v2)), ['AGENTS.md'])
  const shown = decide(diff, session, frame(changed('AGENTS.md', v3)), ['AGENTS.md'])
  assert.equal(shown, frame(changed('AGENTS.md', v3)))
})

test('the source is never touched, and the rest of the decision rides through', () => {
  const { diff } = mountDiff()
  const session = {}
  step(diff, session, frame(baseline('AGENTS.md', doc())), ['AGENTS.md'])
  const message = injection(frame(changed('AGENTS.md', doc((body) => { body[10] = '改了。' }))), ['AGENTS.md'])
  const source = JSON.stringify(message.source)
  const decision = { kind: 'enter', messages: [message], prompt: 'p' }
  const next = diff.rewrite({ agent: { session } }, decision)
  assert.equal(JSON.stringify(next.messages[0].source), source)
  assert.equal(next.prompt, 'p')
  assert.equal(next.kind, 'enter')
  assert.notEqual(next.messages[0], message, 'a new message object, never a mutation')
  assert.ok(message.content[0].text.includes(CHANGED_SENTENCE), 'the original message is left as it was')
})

test('a body holding the frame closer stays inside the frame, closed once', () => {
  const { diff } = mountDiff()
  const session = {}
  // The file itself contains the frame's closer. The host escapes it on the way into the
  // frame and hashes the file as it is on disk, so the escape has to be undone for the
  // proof and left alone in the diff: a diff that carried the raw closer would close the
  // host's frame early.
  const escapeBody = (text) => text.replaceAll(FRAME_CLOSE, '<\\/system-reminder>')
  const v1 = doc((body) => { body[10] = '这里提到 ' + FRAME_CLOSE + ' 这个标记。' })
  const v2 = doc((body) => { body[10] = '这里提到 ' + FRAME_CLOSE + ' 这个标记，改了。' })
  contents.set('AGENTS.md', v1)
  step(diff, session, frame('Instructions from: AGENTS.md\n\n' + escapeBody(v1)), ['AGENTS.md'])
  contents.set('AGENTS.md', v2)
  const shown = step(diff, session, frame('Updated instructions from: AGENTS.md\n\n' + CHANGED_SENTENCE + '\n\n' + escapeBody(v2)), ['AGENTS.md'])
  assert.ok(shown.includes(DIFF_SENTENCE), 'it really is a diff')
  assert.equal(shown.split(FRAME_CLOSE).length - 1, 1, 'the closer the file held never reaches the frame raw')
  assert.ok(shown.endsWith(FRAME_CLOSE))
})

test('a fold of a two-file injection still takes back the file a later change did not mention', () => {
  const { diff } = mountDiff()
  const session = {}
  // One injection carries both files, then a narrower one mentions only the second: the
  // first injection is still AGENTS.md's only record, so a fold of it must take that file back.
  step(diff, session, join(baseline('AGENTS.md', doc()), baseline('docs/AGENTS.md', doc())), ['AGENTS.md', 'docs/AGENTS.md'])
  step(diff, session, frame(changed('docs/AGENTS.md', doc((body) => { body[10] = 'docs 改了。' }))), ['docs/AGENTS.md'])
  diff.observe(session, { type: 'user/message', seq: 900, surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 }, sourceEventSeqs: [1], data: {} })
  const text = frame(changed('AGENTS.md', doc((body) => { body[10] = '这一行改了。' })))
  assert.equal(step(diff, session, text, ['AGENTS.md']), text, 'the model lost that body: the whole file goes out')
})

test('a message with a non-text block, a foreign source or no changes is left alone', () => {
  const { diff } = mountDiff()
  const session = {}
  step(diff, session, frame(baseline('AGENTS.md', doc())), ['AGENTS.md'])
  const text = frame(changed('AGENTS.md', doc((body) => { body[10] = '这一行改了。' })))
  const mixed = { id: 'm', role: 'user', content: [{ type: 'text', text }, { type: 'image', data: 'x' }], source: injection(text, ['AGENTS.md']).source }
  assert.equal(diff.rewrite({ agent: { session } }, { kind: 'enter', messages: [mixed] }).messages[0], mixed)
  const foreign = { id: 'm', role: 'user', content: [{ type: 'text', text }], source: { kind: 'skill-catalog', form: 'instructions', changes: [{ path: 'AGENTS.md' }] } }
  assert.equal(diff.rewrite({ agent: { session } }, { kind: 'enter', messages: [foreign] }).messages[0], foreign)
  const bare = { id: 'm', role: 'user', content: [{ type: 'text', text }], source: { kind: 'agent-instructions', form: 'instructions', changes: [] } }
  assert.equal(diff.rewrite({ agent: { session } }, { kind: 'enter', messages: [bare] }).messages[0], bare)
})

test('a decision that is not an entry, and a step with no agent, ride through untouched', () => {
  const { diff } = mountDiff()
  const skip = { kind: 'skip', messages: [] }
  assert.equal(diff.rewrite({ agent: { session: {} } }, skip), skip)
  assert.equal(diff.rewrite({}, { kind: 'enter', messages: [] }).kind, 'enter')
})
// ---------------------------------------------------------------- the wiring

/**
 * A context double whose on keeps every listener and honours prepend, as cordis does:
 * the array is the chain, and the first listener asked is the outermost one.
 */
function fakeContext(services = {}) {
  const listeners = new Map()
  const tools = new Map()
  const disposers = []
  const ctx = {
    logger: { debug() {} },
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
    on(event, handler, options) {
      const list = listeners.get(event) || []
      if (options === true || (options && options.prepend === true)) list.unshift(handler)
      else list.push(handler)
      listeners.set(event, list)
    },
    get(key) {
      return services[key]
    },
    provide() {
      return () => {}
    },
    inject() {},
  }
  return { ctx, listeners, tools, disposers }
}

/** Run a chain the way the host runs it: outermost first, each handing on to the next. */
function waterfall(list, payload, inner) {
  let index = -1
  const next = async () => {
    index++
    if (index < list.length) return list[index](payload, next)
    return inner()
  }
  return next()
}

test('the diff hook is outermost, so it sees the message the host injected this step', async () => {
  const { ctx, listeners, disposers } = fakeContext()
  // The host listener, registered long before this plugin is mounted, splices the
  // injection into the decision on the way back out: the plugin only ever sees it if it
  // sits outside. This is the order the plugin depends on, and why it prepends.
  const host = async (payload, next) => {
    const decision = await next()
    const text = frame(changed('AGENTS.md', doc((body) => { body[10] = '这一行改了。' })))
    return { ...decision, messages: [...decision.messages, injection(text, ['AGENTS.md'])] }
  }
  ctx.on('agent/pre-step', host)
  apply(ctx, { archive: './_never_used' })
  try {
    const chain = listeners.get('agent/pre-step')
    assert.notEqual(chain[0], host, 'the plugin listener is ahead of the host listener')
    assert.ok(chain.includes(host), 'and the host listener is still in the chain')
    const session = {}
    // One step, two listeners: the baseline comes from the inner one, the change from the
    // host on the way back out. The baseline seeds the snapshot, so the change in the same
    // array already has something to diff against.
    const first = await waterfall(chain, { agent: { session }, signal: new AbortController().signal }, async () => ({
      kind: 'enter',
      messages: [injection(frame(baseline('AGENTS.md', doc())), ['AGENTS.md'])],
    }))
    assert.equal(first.messages[0].content[0].text, frame(baseline('AGENTS.md', doc())), 'the baseline seeds and is left whole')
    assert.ok(first.messages[1].content[0].text.includes(DIFF_SENTENCE), 'the message the host spliced in on this very step is diffed')
  } finally {
    for (const dispose of disposers.reverse()) dispose()
  }
})

test('the session hook is registered to watch folds', () => {
  const { ctx, listeners, disposers } = fakeContext()
  apply(ctx, { archive: './_never_used' })
  try {
    assert.equal(typeof listeners.get('session/event')[0], 'function')
  } finally {
    for (const dispose of disposers.reverse()) dispose()
  }
})
