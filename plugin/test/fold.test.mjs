import test from 'node:test'
import assert from 'node:assert/strict'

import {
  applyImageRefs,
  detectLanguage,
  describeReason,
  idleMinutes,
  newCompactionId,
  planNodes,
  planTail,
  readSurface,
  renderForcedNotice,
  renderHalfForcedNotice,
  renderSoftNotice,
  delayText,
  formatImageList,
  renderNote,
  spanDocument,
  spanText,
} from '../lib/fold.mjs'

test('planTail names the open turn, or says the tail is settled', () => {
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'turn/end', data: {} },
    { type: 'turn/start', data: { turn: 2 } },
  ]
  const open = { seq: events.length, eventAt: (index) => events[index] }
  assert.deepEqual(planTail(open), { open_turn: 2 })
  events.push({ type: 'turn/end', data: {} })
  const settled = { seq: events.length, eventAt: (index) => events[index] }
  assert.deepEqual(planTail(settled), { open_turn: null })
  assert.deepEqual(planTail({ seq: 0, eventAt: () => undefined }), {}, 'no turns at all is unknown')
  assert.deepEqual(planTail({ seq: 0, eventAt: () => { throw new Error('boom') } }), {}, 'an unreadable event is unknown')
})

function message(role, text, source) {
  return { id: role + Math.random(), role, content: [{ type: 'text', text }], source: source || { kind: 'user' } }
}

function session(events) {
  return {
    surface: { nodes: events.map((_, index) => index) },
    eventAt(seq) {
      return events[seq]
    },
    deriveEventMessage(event) {
      return event.data.message
    },
  }
}

const events = [
  { type: 'system/message', data: { turn: 1, message: message('system', 'you are a tool') } },
  { type: 'user/message', data: { turn: 1, message: message('user', 'fix the parser') } },
  {
    type: 'assistant/message',
    data: {
      turn: 1,
      message: {
        id: 'a1',
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'look at the tokenizer' },
          { type: 'tool-call', id: 'c1', name: 'read', arguments: { file_path: 'lib/parser.ts' } },
          { type: 'tool-call', id: 'c2', name: 'bash', arguments: { command: 'ls' } },
        ],
        source: { kind: 'model', provider: 'p', model: 'm' },
      },
    },
  },
  { type: 'tool/result', data: { turn: 1, step: 1, message: { id: 't1', role: 'tool', content: [{ type: 'text', text: 'ok' }], source: { kind: 'tool', toolCallId: 'c1' }, toolCallId: 'c1' } } },
  { type: 'tool/result', data: { turn: 1, step: 1, message: { id: 't2', role: 'tool', content: [{ type: 'text', text: 'ok' }], source: { kind: 'tool', toolCallId: 'c2' }, toolCallId: 'c2' } } },
  { type: 'user/message', data: { turn: 2, message: message('user', 'now the tests') } },
]

test('reads the surface with kinds, turns and sizes', () => {
  const nodes = readSurface(session(events), undefined)
  assert.deepEqual(nodes.map((node) => node.kind), ['system/message', 'user/message', 'assistant/message', 'tool/result', 'tool/result', 'user/message'])
  assert.deepEqual(nodes.map((node) => node.role), ['system', 'user', 'assistant', 'tool', 'tool', 'user'])
  assert.deepEqual(nodes.map((node) => node.turn), [1, 1, 1, 1, 1, 2])
  assert.ok(nodes.every((node) => node.tokens > 0 && node.bytes > 0))
  assert.equal(nodes[5].checkpoint, false)
})

test('a user message belongs to the turn the log says it is in', () => {
  // The loop appends user messages with no turn at all; only turn/start marks one.
  const log = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { message: message('user', 'first ask') } },
    { type: 'assistant/message', data: { turn: 1, message: message('assistant', 'working on it') } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'user/message', data: { message: message('user', 'second ask') } },
    { type: 'assistant/message', data: { turn: 2, message: message('assistant', 'done') } },
  ]
  const nodes = readSurface(session(log), undefined)
  assert.deepEqual(nodes.map((node) => node.turn), [1, 1, 2, 2])
  assert.deepEqual(nodes.map((node) => node.role), ['user', 'assistant', 'user', 'assistant'])
})

test('the planner sees every call of a parallel batch', () => {
  const nodes = readSurface(session(events), undefined)
  assert.deepEqual(nodes[2].toolCalls, ['c1', 'c2'])
  assert.equal(nodes[3].toolResult, 'c1')
  assert.deepEqual(nodes[3].toolCalls, [])
})

test('marks a checkpoint note', () => {
  const withNote = [...events, { type: 'user/message', data: { turn: 2, message: message('user', 'note', { kind: 'compact-checkpoint', compactionId: 'x' }) } }]
  const nodes = readSurface(session(withNote), undefined)
  assert.equal(nodes[nodes.length - 1].checkpoint, true)
})

test('plan nodes carry shape and identity, never message bodies', () => {
  const nodes = readSurface(session(events), undefined)
  const shape = planNodes(nodes)
  assert.deepEqual(Object.keys(shape[0]).sort(), ['bytes', 'id', 'kind', 'role', 'source', 'step', 'tokens', 'turn'])
  // 谁写的这条消息也要过河：plan 靠它认出"真正的最新 user 消息"。
  assert.equal(shape[1].source, 'user')
  assert.equal(shape[2].source, 'model')
  assert.deepEqual(shape[2].tool_calls, ['c1', 'c2'])
  assert.equal(shape[3].tool_result, 'c1')
  assert.equal(shape[5].tool_calls, undefined)
  assert.doesNotMatch(JSON.stringify(shape), /fix the parser/)
})

test('a span becomes a stable transcript with reasoning and calls', () => {
  const nodes = readSurface(session(events), undefined)
  const text = spanText(nodes.slice(1, 4))
  assert.match(text, /### user - turn 1/)
  assert.match(text, /fix the parser/)
  assert.match(text, /\[reasoning\] look at the tokenizer/)
  assert.match(text, /\[call read\] \{"file_path":"lib\/parser.ts"\}/)
})

test('images and files keep their identity and readable path in the archived transcript', () => {
  const sha = 'sha256:' + 'a1'.repeat(32)
  const image = { type: 'image', attachment: { attachmentId: sha, mediaType: 'image/png', bytes: 2048, width: 640, height: 480 } }
  const node = { role: 'user', turn: 2, message: { id: 'u-img', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'look here' }, image] } }
  const path = 'C:\\Users\\x\\.dsh\\attachments\\v1\\objects\\a1\\' + 'a1'.repeat(32)
  const withPath = spanText([node], { imagePath: () => path })
  assert.ok(withPath.includes('[image png 640x480 · ' + sha + ' · path "' + path + '"]'), withPath)
  assert.ok(spanText([node]).includes('[image png 640x480 · attachment ' + sha + ' (no readable path)]'))
  assert.ok(spanText([node], { imagePath: () => { throw new Error('bad ref') } }).includes('(no readable path)'))
  assert.ok(spanText([{ role: 'user', turn: 1, message: { content: [{ type: 'image' }] } }]).includes('[image (unreadable)]'))

  const file = { type: 'file', attachment: { attachmentId: 'sha256:' + 'b2'.repeat(32), name: 'report.pdf', bytes: 1234 } }
  const fileNode = { role: 'user', turn: 1, message: { content: [file] } }
  assert.ok(spanText([fileNode], { filePath: () => 'C:\\f\\report.pdf' }).includes('[file report.pdf (1234 B) · path "C:\\f\\report.pdf"]'))
  assert.ok(spanText([fileNode]).includes('[file report.pdf (1234 B)]'))
  assert.ok(spanText([{ role: 'user', turn: 1, message: { content: [{ type: 'file' }] } }]).includes('[file]'))
})

test('the span document records where each image sits and what it was next to', () => {
  const id = (c) => 'sha256:' + c.repeat(64)
  const image = (c) => ({ type: 'image', attachment: { attachmentId: id(c), mediaType: 'image/png', width: 640, height: 480 } })
  const long = '请看一下这张截图里的按钮是不是偏了，以及下面那段报错文字说明了什么，还有别的问题吗？'
  const nodes = [
    { role: 'user', turn: 2, source: 'user', kind: 'user/message', message: { role: 'user', content: [{ type: 'text', text: '第一行\n' + long }, image('a')] } },
    { role: 'assistant', turn: 2, source: 'model', kind: 'assistant/message', message: { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'read_image', arguments: {} }] } },
    { role: 'tool', turn: 2, source: 'tool', kind: 'tool/result', toolResult: 'c1', message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '读取完成' }, image('b')] } },
    { role: 'user', turn: 3, source: 'ptc-mode', kind: 'user/message', message: { role: 'user', content: [image('c'), { type: 'text', text: '附件内容' }] } },
  ]
  const doc = spanDocument(nodes, { imagePath: (ref) => 'C:\\img\\' + String(ref.attachmentId).slice(-4) })
  const lines = doc.text.split('\n')
  assert.equal(doc.images.length, 3)
  assert.equal(doc.images[0].snippet, '第一行 请看一下这张截图里的按钮是不是偏了，以及下面那段报错文字说明了什么，还有…')
  assert.equal(lines[doc.images[0].line - 1], '[image png 640x480 · ' + id('a') + ' · path "C:\\img\\' + 'a'.repeat(4) + '"]')
  assert.equal(doc.images[1].line, lines.findIndex((line) => line.includes(id('b'))) + 1)
  assert.equal(doc.images[1].toolName, 'read_image')
  assert.equal(doc.images[1].snippet, '读取完成')
  assert.equal(doc.images[2].source, 'ptc-mode')
  assert.equal(doc.images[2].snippet, '附件内容')
  assert.ok(doc.images.every((image) => image.path && image.attachmentId))
})

test('a read_image result names the file it read in the image list', () => {
  const id = 'sha256:' + 'aa'.repeat(32)
  const nodes = [
    { role: 'assistant', turn: 2, source: 'model', kind: 'assistant/message', message: { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'read_image', arguments: { file_path: 'D:\\img\\icon-180.png' } }] } },
    { role: 'tool', turn: 2, source: 'tool', kind: 'tool/result', toolResult: 'c1', message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '<path>D:\\img\\icon-180.png</path>\n<type>image</type>\n<content>\nimage/png image, 180x180 px\n</content>' }, { type: 'image', attachment: { attachmentId: id, mediaType: 'image/png', width: 180, height: 180 } }] } },
  ]
  const doc = spanDocument(nodes, { imagePath: () => 'C:\\img\\icon-180.png' })
  assert.equal(doc.images.length, 1)
  assert.equal(doc.images[0].toolName, 'read_image')
  assert.equal(doc.images[0].snippet, 'icon-180.png')
  const applied = applyImageRefs('看 [image: ' + id + ']', doc.images, { language: 'zh' })
  assert.match(formatImageList(applied.entries, 'zh'), /工具 read_image 结果「icon-180\.png」/)
})

test('two images in one tool result each take their own path file name', () => {
  const idA = 'sha256:' + 'ab'.repeat(32)
  const idB = 'sha256:' + 'cd'.repeat(32)
  const nodes = [
    { role: 'assistant', turn: 2, source: 'model', kind: 'assistant/message', message: { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'read_image', arguments: {} }] } },
    { role: 'tool', turn: 2, source: 'tool', kind: 'tool/result', toolResult: 'c1', message: { role: 'tool', toolCallId: 'c1', content: [
      { type: 'text', text: '<path>C:\\img\\first.png</path>\n<type>image</type>' },
      { type: 'image', attachment: { attachmentId: idA, mediaType: 'image/png', width: 10, height: 10 } },
      { type: 'text', text: '<path>C:\\img\\second.png</path>\n<type>image</type>' },
      { type: 'image', attachment: { attachmentId: idB, mediaType: 'image/png', width: 10, height: 10 } },
    ] } },
  ]
  const doc = spanDocument(nodes, { imagePath: () => 'C:\\img\\a.png' })
  assert.deepEqual(doc.images.map((image) => image.snippet), ['first.png', 'second.png'])
})

test('summary image citations become numbered links and a list, and unknown ones are dropped', () => {
  const idA = 'sha256:' + 'aa'.repeat(32)
  const idB = 'sha256:' + 'bb'.repeat(32)
  const pathA = 'C:\\img\\a.png'
  const images = [
    { attachmentId: idA, line: 42, role: 'user', kind: 'user/message', source: 'user', toolName: undefined, snippet: '截图里这个按钮偏了', path: pathA },
    { attachmentId: idB, line: 57, role: 'tool', kind: 'tool/result', source: 'tool', toolName: 'read_image', snippet: '', path: undefined },
    { attachmentId: idA, line: 60, role: 'tool', kind: 'tool/result', source: 'tool', toolName: 'read_image', snippet: '又看了一次', path: pathA },
  ]
  const note = '按钮修好了（见 [image: ' + idA + ']），又确认了一次（见 [image: ' + 'aa'.repeat(5) + ']）。弹窗也看了（见 [image: ' + 'bb'.repeat(4) + ']）。瞎编的（见 [image: deadbeef]）。'
  const applied = applyImageRefs(note, images, { language: 'zh' })
  assert.equal(applied.text, '按钮修好了（见 [图1]），又确认了一次（见 [图1]）。弹窗也看了（见 [图2]）。瞎编的（见 ）。')
  assert.deepEqual(applied.dropped, ['deadbeef'])
  assert.equal(applied.entries.length, 2)
  assert.equal(applied.entries[0].number, 1)
  assert.equal(applied.entries[0].occurrences.length, 2)
  assert.equal(applied.entries[1].number, 2)
  const zh = formatImageList(applied.entries, 'zh')
  assert.match(zh, /^图片（摘要引用）：\n1\) 归档第 42、60 行 · 用户消息「截图里这个按钮偏了」；工具 read_image 结果「又看了一次」 · path "C:\\img\\a\.png"\n2\) 归档第 57 行 · 工具 read_image 结果（无文字） · sha256:bb/)
  const en = formatImageList(applied.entries, 'en')
  assert.match(en, /^Images the note refers to:\n1\) archive lines 42, 60 · user message "截图里这个按钮偏了"; tool read_image result "又看了一次" · path /)
  assert.match(en, /2\) archive line 57 · tool read_image result \(no text\) · sha256:bb/)
  assert.equal(formatImageList([], 'zh'), '')
})

test('a PTC-injected image is labelled as PTC, not a user message', () => {
  const doc = spanDocument([{ role: 'user', turn: 3, source: 'ptc-mode', kind: 'user/message', message: { role: 'user', content: [{ type: 'image', attachment: { attachmentId: 'sha256:' + 'cc'.repeat(32), mediaType: 'image/png', width: 10, height: 10 } }] } }])
  const applied = applyImageRefs('见 [image: ' + 'cc'.repeat(4) + ']', doc.images, { language: 'zh' })
  assert.match(formatImageList(applied.entries, 'zh'), /PTC 注入（无文字）/)
})

test('a note is framed in its own language', () => {
  const en = renderNote('body', { language: 'en', block: 'abc', lines: 12, messages: 4, fromTurn: 2, toTurn: 3 })
  assert.match(en, /^\[context folded - turns 2-3 - 4 messages became this note\]/)
  assert.match(en, /block abc \(12 lines\)/)
  assert.match(en, /body/)
  const zh = renderNote('正文', { language: 'zh', block: 'abc', lines: 12, messages: 4, fromTurn: 2, toTurn: 3 })
  assert.match(zh, /【已折叠上下文 · 第 2–3 轮 · 4 条消息 → 1 条笔记】/)
})

test('a note tells the reader which tools bring the original back', () => {
  // A folded span is almost always large, so the frame must lead with recall
  // (locate) and only then unfold a line range - never a whole-block unfold.
  const en = renderNote('body', { language: 'en', block: 'abc123', lines: 12000, messages: 4, fromTurn: 2, toTurn: 3 })
  assert.match(en, /recall/)
  assert.match(en, /unfold abc123/)
  assert.match(en, /from_line\/to_line/)
  assert.ok(en.indexOf('recall') < en.indexOf('unfold abc123'), 'recall must come before unfold')
  const zh = renderNote('正文', { language: 'zh', block: 'abc123', lines: 12000, messages: 4, fromTurn: 2, toTurn: 3 })
  assert.match(zh, /recall/)
  assert.match(zh, /unfold abc123/)
  assert.match(zh, /from_line\/to_line/)
  assert.ok(zh.indexOf('recall') < zh.indexOf('unfold abc123'), 'recall must come before unfold')
})

test('a note carries its summary time when one is given', () => {
  const en = renderNote('body', { language: 'en', block: 'abc', lines: 3, messages: 2, fromTurn: 1, toTurn: 2, at: '2025-12-09 18:32:34' })
  assert.match(en, /summarised at 2025-12-09 18:32:34/)
  const zh = renderNote('正文', { language: 'zh', block: 'abc', lines: 3, messages: 2, fromTurn: 1, toTurn: 2, at: '2025-12-09 18:32:34' })
  assert.match(zh, /摘要于 2025-12-09 18:32:34/)
  // No time given -> nothing added (the original frame is unchanged).
  const plain = renderNote('x', { language: 'en', block: 'abc', lines: 3, messages: 2, fromTurn: 1, toTurn: 2 })
  assert.doesNotMatch(plain, /summarised at/)
})

test('refusals read like sentences', () => {
  assert.match(describeReason('too_small', 3200), /3,?200 tokens short/)
  assert.match(describeReason('nothing_foldable'), /nothing is foldable right now/)
  assert.match(describeReason('nothing_foldable', 0, { messages: 3 }), /newest 3 messages\)/)
  assert.doesNotMatch(describeReason('nothing_foldable', 0, { messages: 0 }), /newest 0 messages/)
  // Budget states the fact; only a fold that just refused tells the model to stop.
  assert.doesNotMatch(describeReason('too_small', 3200), /resending/)
  assert.match(describeReason('too_small', 3200, undefined, { advice: true }), /fold again later rather than retrying/)
  assert.doesNotMatch(describeReason('too_small', 3200, undefined, { advice: true }), /resending/)
  assert.doesNotMatch(describeReason('nothing_foldable'), /nothing was folded/)

  assert.match(describeReason('tool_pairing'), /tool call from its result/)
  assert.doesNotMatch(describeReason('too_small', 3200), /pass on its own/)
  assert.match(describeReason('empty'), /nothing old enough/)
  assert.match(describeReason('nothing_replayable'), /all harness injections/)
  assert.match(describeReason('weird_reason'), /weird reason/)
})

test('the escalation notices carry real numbers', () => {
  const half = renderHalfForcedNotice({ n: 2, grown: 40000, total: 400000, window: 1000000, threshold: 40000 })
  assert.match(half, /Reminder 2 \(half-forced\):/)
  assert.match(half, /40,000 tokens/)
  assert.match(half, /40% of 1,000,000/)
  assert.match(half, /do not call delay/)
  const forced = renderForcedNotice({ n: 3, grown: 80000, total: 400000, window: 1000000, threshold: 40000 })
  assert.match(forced, /Reminder 3 \(forced\):/)
  assert.match(forced, /40,000/)
  const noWindow = renderForcedNotice({ n: 3, grown: 40000, total: 400000, window: 0, threshold: 40000 })
  assert.match(noWindow, /40,000 tokens/)
  assert.doesNotMatch(noWindow, /%/)
})

test('the soft reminder and the delay reply carry real numbers', () => {
  const soft = renderSoftNotice({ n: 2, grown: 30000, total: 330000, window: 300000, minPercent: 14 })
  assert.match(soft, /Soft reminder 2:/)
  assert.match(soft, /30,000 tokens/)
  assert.match(soft, /330,000/)
  assert.match(soft, /big stage is finished/)
  assert.match(soft, /14%-99%/)
  const noWindow = renderSoftNotice({ n: 1, grown: 30000, total: 60000, window: 0, minPercent: 1 })
  assert.doesNotMatch(noWindow, /% of/)
  const reply = delayText({ percent: 40, grown: 30000, next: 75000 })
  assert.match(reply, /40%/)
  assert.match(reply, /75,000 tokens grown/)
  assert.match(reply, /30,000/)
})

test('the soft reminder names the share range this cycle accepts', () => {
  const soft = renderSoftNotice({ n: 1, grown: 30000, total: 330000, window: 300000, minPercent: 17 })
  assert.match(soft, /This cycle accepts 17%-99%\./)
  assert.match(soft, /100% means the stage is finished - call fold instead/)
  assert.match(soft, /If that range cannot cover the current big stage, split the task into a smaller stage and call delay\./)
  assert.doesNotMatch(soft, /delay again/, 'the reminder names the range, so the model has not called delay yet')
  assert.doesNotMatch(soft, /1-100%/)
  const none = renderSoftNotice({ n: 1, grown: 30000, total: 330000, window: 300000, minPercent: 0 })
  assert.match(none, /No completion share fits this cycle/)
  assert.match(none, /fold now, or split the task into a smaller stage and call delay\./)
  assert.doesNotMatch(none, /delay again/)
  assert.doesNotMatch(none, /%-99%/)
})

test('a reminder is a checkpoint, never an ending', () => {
  // "Do not start anything new" without an end date is read as "the task is over",
  // and a reminder obeyed as an ending closes turns that should have gone on. Every
  // voice leaves the work open, says so, and keeps the one constraint that stops a
  // model from opening new work before it folds.
  const banned = /open nothing new|do not start anything new|do not wait for the next reminder/
  const voices = [
    ['soft', renderSoftNotice({ n: 1, grown: 30000, total: 40000, window: 300000, minPercent: 1 })],
    ['half', renderHalfForcedNotice({ n: 2, grown: 45000, total: 80000, window: 300000, threshold: 45000 })],
    ['forced', renderForcedNotice({ n: 5, grown: 90000, total: 120000, window: 300000, threshold: 45000 })],
  ]
  for (const [where, text] of voices) {
    assert.doesNotMatch(text, banned, where)
    assert.match(text, /checkpoint, not the end of the task/, where)
    assert.match(text, /unfold and recall/, where)
    assert.match(text, /you may first save important work by calling the stash tool/i, where)
  }
  // Both escalation voices tell the model to fold now, not eventually.
  for (const [where, text] of voices.slice(1)) {
    assert.ok(text.indexOf('call fold immediately') > 0, where + ' says to fold immediately')
  }
  // The soft voice asks for a decision: fold, or delay with an estimate.
  assert.match(voices[0][1], /call fold if the current big stage is finished/)
  assert.match(voices[0][1], /call delay/)
  // The stash offer belongs to folding alone. It is its own sentence after the
  // choice is named, and the soft voice says outright that a delay gets none: a
  // stash saved before a delay sits in the slot until some later fold brings it
  // back verbatim, so the offer must never read as shared by both branches.
  assert.match(voices[0][1], /If you fold, you may first save important work by calling the stash tool, which carries it back after the fold\. Stash is for folding only: never call it before a delay\./)
  assert.match(voices[1][1], /called fold\. You may first save important work by calling the stash tool \(its content is carried back into context after the fold\), then call fold immediately/)
  assert.match(voices[2][1], /not before\. You may first save important work by calling the stash tool — its content is carried back into context after the fold\. Anything you fold/)
  for (const [where, text] of voices) {
    const offer = text.split('. ').find((sentence) => sentence.includes('calling the stash tool'))
    assert.ok(offer, where + ' still offers the stash tool')
    assert.match(offer, /fold/, where + ' binds the stash offer to folding')
    assert.doesNotMatch(offer, /delay/, where + ' never offers the stash next to a delay')
  }
})

test('each notice names the skills in effect and how to release one', () => {
  const clause = "Skills re-injected after a fold: grill-me, unslop. Name any you do not need right now in fold's release. A released skill comes back if it is loaded again."
  const soft = renderSoftNotice({ n: 1, grown: 30000, total: 330000, window: 300000, minPercent: 17, skills: ['grill-me', 'unslop'] })
  const half = renderHalfForcedNotice({ n: 2, grown: 45000, total: 80000, window: 300000, threshold: 45000, skills: ['grill-me', 'unslop'] })
  const forced = renderForcedNotice({ n: 5, grown: 90000, total: 120000, window: 300000, threshold: 45000, skills: ['grill-me', 'unslop'] })
  for (const [where, text] of [['soft', soft], ['half', half], ['forced', forced]]) {
    assert.ok(text.includes(clause), where + ' names the skills in effect')
    assert.doesNotMatch(clause, /delay|stash/, 'the release sentence names no other lever')
  }
  // The release sentence follows the whole stash block, never between the stash
  // offer and the delay guard that belongs to it.
  const at = (text, part) => text.indexOf(part)
  assert.ok(at(soft, 'never call it before a delay.') < at(soft, clause) && at(soft, clause) < at(soft, 'Do not continue without one of these two'))
  assert.ok(at(half, 'carry on with your work.') < at(half, clause) && at(half, clause) < at(half, 'Anything you fold stays retrievable'))
  assert.ok(at(forced, 'carried back into context after the fold.') < at(forced, clause) && at(forced, clause) < at(forced, 'Anything you fold stays retrievable'))
  // No names in effect: the notices read exactly as they did before.
  assert.equal(
    renderSoftNotice({ n: 1, grown: 30000, total: 330000, window: 300000, minPercent: 17, skills: [] }),
    renderSoftNotice({ n: 1, grown: 30000, total: 330000, window: 300000, minPercent: 17 }),
  )
  assert.equal(
    renderHalfForcedNotice({ n: 2, grown: 45000, total: 80000, window: 300000, threshold: 45000, skills: [] }),
    renderHalfForcedNotice({ n: 2, grown: 45000, total: 80000, window: 300000, threshold: 45000 }),
  )
  assert.equal(
    renderForcedNotice({ n: 5, grown: 90000, total: 120000, window: 300000, threshold: 45000, skills: [] }),
    renderForcedNotice({ n: 5, grown: 90000, total: 120000, window: 300000, threshold: 45000 }),
  )
})

test('language follows the text, in the kernel\'s own words', () => {
  assert.equal(detectLanguage('这是一段中文对话，用来测试语言判断是否足够准确，字要够多才判得出来。'.repeat(4)), 'Chinese')
  assert.equal(detectLanguage('this is an English span with plenty of letters in it'.repeat(4)), 'English')
  assert.equal(detectLanguage(''), 'English')
})

test('compaction ids are unique and readable', () => {
  const ids = new Set(Array.from({ length: 50 }, () => newCompactionId()))
  assert.equal(ids.size, 50)
  for (const id of ids) assert.match(id, /^adgc-[0-9a-f]{20}$/)
})

/** A log that ends where a new turn has just opened. */
function idleLog({ closed, opened, extra = [] }) {
  const events = [
    { type: 'turn/start', time: closed - 600000 },
    { type: 'turn/end', time: closed },
    ...extra,
    { type: 'turn/start', time: opened },
  ]
  return {
    get seq() {
      return events.length
    },
    eventAt(seq) {
      return events[seq]
    },
  }
}

test('a silence is measured from the end of the last turn to the start of this one', () => {
  const now = 1_700_000_000_000
  assert.equal(idleMinutes(idleLog({ closed: now - 300000, opened: now })), 5)
  assert.equal(idleMinutes(idleLog({ closed: now - 1800000, opened: now })), 30)
})

test('what the turn claimed after its own start does not hide the silence', () => {
  // A turn opens by claiming the harness's injections, so `turn/start` is never the
  // newest event by the time the first pre-step runs. The silence is still measured
  // from that start, back to whatever came before it.
  const now = 1_700_000_000_000
  const opened = {
    get seq() {
      return 5
    },
    eventAt(seq) {
      return [
        { type: 'turn/end', time: now - 1800000 },
        { type: 'turn/start', time: now },
        { type: 'user/message', time: now + 1 },
        { type: 'user/message', time: now + 2 },
        { type: 'user/message', time: now + 3 },
      ][seq]
    },
  }
  assert.equal(idleMinutes(opened), 30)
})

test('bookkeeping stamped at the wake-up does not count as activity', () => {
  // Real logs: resuming appends `session/end-seed` and `agent/inbox/spliced` with the
  // clock of the wake-up itself, so "the previous event" claims a silence of zero.
  const now = 1_700_000_000_000
  const resumed = {
    get seq() {
      return 5
    },
    eventAt(seq) {
      return [
        { type: 'turn/end', time: now - 3600000 },
        { type: 'session/end-seed', time: now - 1 },
        { type: 'agent/inbox/spliced', time: now - 1 },
        { type: 'turn/start', time: now },
        { type: 'agent/inbox/spliced', time: now },
      ][seq]
    },
  }
  assert.equal(idleMinutes(resumed), 60)
})

test('a turn start further back than the scan reaches answers nothing', () => {
  const now = 1_700_000_000_000
  const buried = {
    get seq() {
      return 60
    },
    eventAt(seq) {
      if (seq === 0) return { type: 'turn/end', time: now - 1800000 }
      return { type: 'user/message', time: now + seq }
    },
  }
  assert.equal(idleMinutes(buried), undefined)
})

test('an interrupted turn is measured from its last activity, not its start', () => {
  // An interrupted turn writes no `turn/end`. Reading the silence from its
  // `turn/start` (or from the turn before it) would call an hour-long turn an hour
  // of silence while it was working five minutes ago, and fire a cold fold on a
  // prefix the provider still holds: full price, and a switched model, to save money.
  const now = 1_700_000_000_000
  const interrupted = {
    get seq() {
      return 5
    },
    eventAt(seq) {
      return [
        { type: 'turn/end', time: now - 7200000 },
        { type: 'turn/start', time: now - 3600000 },
        { type: 'tool/call', time: now - 3599000 },
        { type: 'tool/result', time: now - 300000 },
        { type: 'turn/start', time: now },
      ][seq]
    },
  }
  assert.equal(idleMinutes(interrupted), 5)
  // A turn that opened and recorded nothing says nothing: between its start and now
  // the truth could be anywhere, and a guess in the long direction costs money.
  const empty = {
    get seq() {
      return 3
    },
    eventAt(seq) {
      return [
        { type: 'turn/start', time: now - 3600000 },
        { type: 'turn/start', time: now },
        { type: 'user/message', time: now + 1 },
      ][seq]
    },
  }
  assert.equal(idleMinutes(empty), undefined)
})

test('a load-time stamp inside an interrupted turn is not activity', () => {
  // The denylist version of this only knew two event names. The sweep of 1,091 real
  // logs found eleven kinds sitting between a boundary and its turn/start, so one
  // `sandbox/mode` - stamped at load time, seconds ago - turned four idle hours into
  // one second and the cold fold never fired. Only what someone did counts.
  const now = 1_700_000_000_000
  const stale = {
    get seq() {
      return 6
    },
    eventAt(seq) {
      return [
        { type: 'turn/end', time: now - 4 * 3600000 },
        { type: 'turn/start', time: now - 3.5 * 3600000 },
        { type: 'tool/call', time: now - 3.4 * 3600000 },
        { type: 'sandbox/mode', time: now - 2000 },
        { type: 'approval/policy', time: now - 1500 },
        { type: 'turn/start', time: now },
      ][seq]
    },
  }
  assert.equal(idleMinutes(stale), 204)
})

test('an approval asked inside an interrupted turn is work', () => {
  // The list is built from what really appears inside a turn, not from what the
  // first draft happened to test: a session that sat waiting for an approval for
  // twenty minutes was working right up to the ask, and reading the silence from the
  // ask is the honest answer.
  const now = 1_700_000_000_000
  const waiting = {
    get seq() {
      return 5
    },
    eventAt(seq) {
      return [
        { type: 'turn/end', time: now - 4 * 3600000 },
        { type: 'turn/start', time: now - 3.5 * 3600000 },
        { type: 'tool/ptc-dispatch', time: now - 3.4 * 3600000 },
        { type: 'approval/asked', time: now - 20 * 60000 },
        { type: 'turn/start', time: now },
      ][seq]
    },
  }
  assert.equal(idleMinutes(waiting), 20)
})

test('the empty message a rewind writes is not work', () => {
  // 72 of these sit between a turn boundary and the next start in real logs, all
  // `source.kind: "dsh-rewind"`, all stamped with the moment the session was resumed.
  // Read as work, an interrupted-and-rewound session looks "just active" and never
  // cold folds.
  const now = 1_700_000_000_000
  const rewound = {
    get seq() {
      return 5
    },
    eventAt(seq) {
      return [
        { type: 'turn/end', time: now - 4 * 3600000 },
        { type: 'turn/start', time: now - 3.5 * 3600000 },
        { type: 'tool/call', time: now - 3.4 * 3600000 },
        { type: 'user/message', time: now - 1000, data: { source: { kind: 'dsh-rewind' }, content: [{ type: 'text', text: '(empty message)' }] } },
        { type: 'turn/start', time: now },
      ][seq]
    },
  }
  assert.equal(idleMinutes(rewound), 204)
})

test('an image-only user message inside an interrupted turn is work', () => {
  // A user can send only a picture. If that is the last thing before an
  // interruption, skipping it reads the silence from an earlier tool call and can
  // fire the cold fold too early. Rewind placeholders are still excluded by source.
  const now = 1_700_000_000_000
  const imageOnly = {
    get seq() {
      return 5
    },
    eventAt(seq) {
      return [
        { type: 'turn/end', time: now - 4 * 3600000 },
        { type: 'turn/start', time: now - 3.5 * 3600000 },
        { type: 'tool/call', time: now - 3.4 * 3600000 },
        { type: 'user/message', time: now - 5 * 60000, data: { source: { kind: 'user' }, content: [{ type: 'image', attachment: { attachmentId: 'sha256:' + 'ab'.repeat(32), mediaType: 'image/png', width: 640, height: 480 } }] } },
        { type: 'turn/start', time: now },
      ][seq]
    },
  }
  assert.equal(idleMinutes(imageOnly), 5)
})

test('a file-only user message is work while blank text and rewind stay out', () => {
  const now = 1_700_000_000_000
  const session = (data) => ({
    get seq() {
      return 5
    },
    eventAt(seq) {
      return [
        { type: 'turn/end', time: now - 4 * 3600000 },
        { type: 'turn/start', time: now - 3.5 * 3600000 },
        { type: 'tool/call', time: now - 3.4 * 3600000 },
        { type: 'user/message', time: now - 5 * 60000, data },
        { type: 'turn/start', time: now },
      ][seq]
    },
  })
  assert.equal(idleMinutes(session({ content: [{ type: 'file', attachment: { attachmentId: 'sha256:' + 'cd'.repeat(32), name: 'notes.txt', bytes: 12 } }], source: { kind: 'user' } })), 5)
  assert.equal(idleMinutes(session({ content: [{ type: 'text', text: '   ' }], source: { kind: 'user' } })), 204)
  assert.equal(idleMinutes(session({ content: [{ type: 'image' }], source: { kind: 'dsh-rewind' } })), 204)
  assert.equal(idleMinutes(session({ content: [], source: { kind: 'user' } })), 204)
})

test('the previous turn is found however far behind it ended', () => {
  // The two scans used the same 40-event window, so for a long agentic turn the
  // previous boundary was never reached: 3,574 real turn/start events produced zero
  // interrupted readings and the cold fold was dead code for exactly the sessions
  // that needed it most. Looking back 2,000 events costs nothing by comparison.
  const now = 1_700_000_000_000
  const far = {
    get seq() {
      return 400
    },
    eventAt(seq) {
      if (seq === 300) return { type: 'turn/end', time: now - 6 * 3600000 }
      if (seq === 399) return { type: 'turn/start', time: now }
      return { type: 'session/title', time: now - 600000 }
    },
  }
  assert.equal(idleMinutes(far), 360)
})

test('the wake-up bookkeeping inside an interrupted turn is not activity', () => {
  // Same trap as above, one level deeper: the turn before this one was interrupted,
  // so its "last moment" is searched inside it - and that search met the wake-up's
  // own `session/end-seed` / `agent/inbox/spliced`. Counting them turned four idle
  // hours into three seconds, which is a cold fold that never fires.
  const now = 1_700_000_000_000
  const stale = {
    get seq() {
      return 6
    },
    eventAt(seq) {
      return [
        { type: 'turn/end', time: now - 4 * 3600000 },
        { type: 'turn/start', time: now - 3.5 * 3600000 },
        { type: 'tool/call', time: now - 3.4 * 3600000 },
        { type: 'session/end-seed', time: now - 2000 },
        { type: 'agent/inbox/spliced', time: now - 1500 },
        { type: 'turn/start', time: now },
      ][seq]
    },
  }
  assert.equal(idleMinutes(stale), 204)
})

test('a turn start that has already ended is not this turn', () => {
  // If this turn's own `turn/start` falls outside the scan window, the newest one the
  // scan can see belongs to a turn that already closed. Reading its silence returns
  // the gap between two old turns - long by construction - and a cold fold would fire
  // on a warm prefix. Unknown is the honest answer.
  const now = 1_700_000_000_000
  const ended = {
    get seq() {
      return 60
    },
    eventAt(seq) {
      if (seq === 40) return { type: 'turn/end', time: now - 3600000 }
      if (seq === 50) return { type: 'turn/start', time: now - 1800000 }
      if (seq === 55) return { type: 'turn/end', time: now - 600000 }
      return { type: 'user/message', time: now - seq * 1000 }
    },
  }
  assert.equal(idleMinutes(ended), undefined)
})

test('a log too short to hold a turn, or with no clock, answers nothing', () => {
  assert.equal(idleMinutes({ get seq() { return 1 }, eventAt: () => ({ type: 'turn/start', time: 1 }) }), undefined)
  assert.equal(idleMinutes({ get seq() { return 0 }, eventAt: () => undefined }), undefined)
  assert.equal(idleMinutes({ get seq() { return 2 }, eventAt: (seq) => (seq === 1 ? { type: 'turn/start' } : { type: 'turn/end', time: 1 }) }), undefined)
  assert.equal(idleMinutes(undefined), undefined)
})

test('a merged note names the child blocks it swallowed', () => {
  const text = renderNote('the merged truth', { language: 'en', block: 'bmain', lines: 10, messages: 6, fromTurn: 1, toTurn: 4, merged: ['b1111111111', 'b2222222222'] })
  assert.match(text, /merged 2 earlier notes/)
  assert.match(text, /b1111111111/)
  assert.match(text, /b2222222222/)
  assert.match(text, /recall to locate, then unfold a line range/)
  // A plain note says nothing about merging.
  const plain = renderNote('x', { language: 'en', block: 'bmain', lines: 3, messages: 2, fromTurn: 1, toTurn: 1 })
  assert.doesNotMatch(plain, /merged/)
})
