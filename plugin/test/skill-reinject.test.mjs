import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SELF_KIND, SKILL_SOURCE_FORM, nameFromContent, loadsOfEvent, extractSkillLoads,
  activeSkills, selectSkills, presentSkillNames, skillMessage, latestSummary, eventsInRange,
  createSkillReinject, REINJECT_FRAMING, parseBlocklist,
} from '../lib/skill-reinject.mjs'

const block = (name, body) => '<skill_content name="' + name + '">\n<skill_instructions>\n' + body + '\n</skill_instructions>\n</skill_content>'
const userSkill = (name, body, seq = 0) => ({ type: 'user/message', seq, data: { role: 'user', id: 'u' + seq, content: [{ type: 'text', text: block(name, body) }], source: { kind: 'skill-invocation', name, form: 'instructions' } } })
const injected = (name, body, category = 'user', seq = 0) => ({ type: 'user/message', seq, data: { role: 'user', id: 'i' + seq, content: [{ type: 'text', text: block(name, body) }], source: { kind: SELF_KIND, form: SKILL_SOURCE_FORM, name, category } } })

function classicSkill(name, body, seqCall = 0, seqResult = 1, callId = 'c1') {
  return [
    { type: 'tool/call', seq: seqCall, data: { name: 'skill', callId, arguments: JSON.stringify({ name }) } },
    { type: 'tool/result', seq: seqResult, data: { message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text: block(name, body) }] } } },
  ]
}
const ptcSkill = (name, body, seq = 0, isError = false) => ({ type: 'tool/ptc-dispatch', seq, data: { name: 'skill', arguments: { name }, isError, content: [{ type: 'text', text: block(name, body) }] } })

test('nameFromContent reads the skill name off a rendered block', () => {
  assert.equal(nameFromContent(block('grill-me', 'x')), 'grill-me')
  assert.equal(nameFromContent('no block here'), undefined)
})

test('a user /skill invocation is a user-category load with its full body', () => {
  const loads = extractSkillLoads([userSkill('grill-me', 'ASK QUESTIONS', 3)])
  assert.equal(loads.length, 1)
  assert.deepEqual({ name: loads[0].name, category: loads[0].category, seq: loads[0].seq }, { name: 'grill-me', category: 'user', seq: 3 })
  assert.match(loads[0].text, /ASK QUESTIONS/)
})

test('a classic skill tool result is a model load, matched to its call by callId', () => {
  const loads = extractSkillLoads(classicSkill('codebase-design', 'DEEP MODULES', 2, 5))
  assert.equal(loads.length, 1)
  assert.equal(loads[0].name, 'codebase-design')
  assert.equal(loads[0].category, 'model')
  assert.equal(loads[0].seq, 5)
  assert.match(loads[0].text, /DEEP MODULES/)
})

test('a PTC tool/ptc-dispatch skill call is a model load with its rendered body', () => {
  const loads = extractSkillLoads([ptcSkill('research', 'FIND SOURCES', 4)])
  assert.deepEqual(loads.map((l) => [l.name, l.category, l.seq]), [['research', 'model', 4]])
  assert.match(loads[0].text, /FIND SOURCES/)
})

test('a failed or non-skill dispatch is not a load; unrelated events are ignored', () => {
  assert.deepEqual(extractSkillLoads([ptcSkill('x', 'y', 0, true)]), [])
  assert.deepEqual(extractSkillLoads([{ type: 'tool/ptc-dispatch', seq: 1, data: { name: 'read', arguments: {}, content: [] } }]), [])
  assert.deepEqual(extractSkillLoads([{ type: 'assistant/message', seq: 1, data: {} }]), [])
})

test('activeSkills keeps the latest body per name and marks a user-loaded skill as user', () => {
  const loads = []
  loads.push(...extractSkillLoads([userSkill('grill-me', 'v1', 1)]))
  loads.push(...extractSkillLoads([ptcSkill('grill-me', 'v2', 5)])) // model reloads newer version
  const active = activeSkills(loads)
  assert.equal(active.length, 1)
  assert.equal(active[0].text.includes('v2'), true, 'latest body wins')
  assert.equal(active[0].category, 'user', 'ever user-invoked stays user')
  assert.equal(active[0].firstSeq, 1)
  assert.equal(active[0].lastSeq, 5)
})

test('selectSkills: user by earliest, then model by latest, capped at max', () => {
  const active = [
    { name: 'u1', category: 'user', firstSeq: 10, lastSeq: 10 },
    { name: 'u2', category: 'user', firstSeq: 3, lastSeq: 3 },
    { name: 'm1', category: 'model', firstSeq: 5, lastSeq: 5 },
    { name: 'm2', category: 'model', firstSeq: 20, lastSeq: 20 },
  ]
  assert.deepEqual(selectSkills(active, { max: 0 }).map((s) => s.name), ['u2', 'u1', 'm2', 'm1'])
  assert.deepEqual(selectSkills(active, { max: 3 }).map((s) => s.name), ['u2', 'u1', 'm2'])
  assert.deepEqual(selectSkills(active, { userSkills: false, max: 0 }).map((s) => s.name), ['m2', 'm1'])
  assert.deepEqual(selectSkills(active, { modelSkills: false, max: 0 }).map((s) => s.name), ['u2', 'u1'])
})

test('presentSkillNames sees a body already on the surface, by block or by injected source', () => {
  const events = [userSkill('a', 'A', 0), injected('b', 'B', 'model', 1)]
  const session = { surface: { nodes: [0, 1] }, eventAt: (i) => events[i], deriveEventMessage: (e) => e.data.message || e.data }
  const names = presentSkillNames(session, { messages: [] })
  assert.equal(names.has('a'), true)
  assert.equal(names.has('b'), true)
})

function mkSession(events, surfaceSeqs) {
  return {
    id: 's', header: {}, surface: { nodes: surfaceSeqs },
    get seq() { return events.length },
    eventAt(i) { return events[i] },
    deriveEventMessage(e) { return e.data && e.data.message ? e.data.message : e.data },
  }
}
const cfg = (over = {}) => ({ reinjectSkills: true, reinjectUserSkills: true, reinjectModelSkills: true, reinjectSkillsMax: 0, forceFoldAt: 0.8, ...over })

test('latestSummary + eventsInRange pick the folded span', () => {
  const events = [userSkill('a', 'A', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 } } }]
  const s = mkSession(events, [1])
  const summary = latestSummary(s)
  assert.equal(summary.compactionId, 'c1')
  assert.deepEqual(eventsInRange(s, 0, 0).map((e) => e.seq), [0])
})

test('a skill below the position-ordered range is still found by the shadowedSeqs hull', () => {
  // A landed replacement leaves a high-seq note at an older position, so a later
  // fold lists shadowedSeqs out of numeric order and shadowedRange does not bound
  // every shadowed seq. A skill under range.start must still be re-injected.
  const events = [
    { type: 'assistant/message', seq: 0, data: {} },
    userSkill('tdd', 'RED GREEN', 1),
    { type: 'assistant/message', seq: 2, data: {} },
    { type: 'assistant/message', seq: 3, data: {} },
    { type: 'assistant/message', seq: 4, data: {} },
    { type: 'assistant/message', seq: 5, data: {} },
    { type: 'compaction/summary', seq: 6, data: { compactionId: 'c1', shadowedRange: { start: 5, end: 6 }, shadowedSeqs: [5, 1, 2, 3, 6] } },
  ]
  const s = mkSession(events, [6])
  const summary = latestSummary(s)
  assert.deepEqual(summary.seqs, [5, 1, 2, 3, 6])
  assert.deepEqual(eventsInRange(s, summary.start, summary.end).map((e) => e.seq), [5, 6]) // position-ordered range misses seq 1
  assert.deepEqual(eventsInRange(s, 1, 6).map((e) => e.seq), [1, 2, 3, 4, 5, 6]) // hull of the seqs covers it
  const out = createSkillReinject({ cfg: cfg(), measure: () => null }).messagesFor(s, { messages: [] })
  assert.deepEqual(out.map((m) => m.source.name), ['tdd'])
})

test('a nested non-surface ptc dispatch is caught only by the hull (not by shadowedSeqs or the range)', () => {
  // tool/ptc-dispatch is not a surface node, so shadowedSeqs omits seq 2 AND the
  // summary's position-ordered range is 3..3; only the hull of the shadowed seqs
  // (0..3) scans seq 2. A regression to a plain range scan would miss it, so this
  // fixture genuinely bites.
  const events = [
    { type: 'assistant/message', seq: 0, data: {} },
    { type: 'assistant/message', seq: 1, data: {} },
    ptcSkill('research', 'FIND PRIMARY SOURCES', 2),
    { type: 'assistant/message', seq: 3, data: {} },
    { type: 'compaction/summary', seq: 4, data: { compactionId: 'c3', shadowedRange: { start: 3, end: 3 }, shadowedSeqs: [0, 1, 3] } },
  ]
  const s = mkSession(events, [4])
  const out = createSkillReinject({ cfg: cfg(), measure: () => null }).messagesFor(s, { messages: [] })
  assert.deepEqual(out.map((m) => m.source.name), ['research'])
})

test('without shadowedSeqs a reversed range scans its numeric hull', () => {
  const events = [
    { type: 'assistant/message', seq: 0, data: {} },
    { type: 'assistant/message', seq: 1, data: {} },
    userSkill('x', 'BODY', 2),
    { type: 'assistant/message', seq: 3, data: {} },
    { type: 'compaction/summary', seq: 4, data: { compactionId: 'c2', shadowedRange: { start: 3, end: 2 } } },
  ]
  const s = mkSession(events, [4])
  const out = createSkillReinject({ cfg: cfg(), measure: () => null }).messagesFor(s, { messages: [] })
  assert.deepEqual(out.map((m) => m.source.name), ['x'])
})

test('messagesFor splices back a folded user skill as a namespaced user message', () => {
  const events = [userSkill('grill-me', 'ASK', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 } } }]
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  const out = svc.messagesFor(mkSession(events, [1]), { kind: 'enter', messages: [] })
  assert.equal(out.length, 1)
  assert.equal(out[0].role, 'user')
  assert.equal(out[0].source.kind, SELF_KIND)
  assert.equal(out[0].source.form, SKILL_SOURCE_FORM)
  assert.equal(out[0].source.name, 'grill-me')
  assert.match(out[0].content[0].text, /ASK/)
})

test('the master switch off injects nothing', () => {
  const events = [userSkill('a', 'A', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 } } }]
  const svc = createSkillReinject({ cfg: cfg({ reinjectSkills: false }), measure: () => null })
  assert.deepEqual(svc.messagesFor(mkSession(events, [1]), { messages: [] }), [])
})

test('a category switch off drops that category', () => {
  const events = [ptcSkill('m', 'M', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 } } }]
  const svc = createSkillReinject({ cfg: cfg({ reinjectModelSkills: false }), measure: () => null })
  assert.deepEqual(svc.messagesFor(mkSession(events, [1]), { messages: [] }), [])
})

test('the cap keeps the first N after ordering', () => {
  const events = [userSkill('u1', '1', 0), userSkill('u2', '2', 1), { type: 'compaction/summary', seq: 2, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 1 } } }]
  const svc = createSkillReinject({ cfg: cfg({ reinjectSkillsMax: 1 }), measure: () => null })
  const out = svc.messagesFor(mkSession(events, [2]), { messages: [] })
  assert.deepEqual(out.map((m) => m.source.name), ['u1'])
})

test('a body already on the surface is not injected again', () => {
  const events = [userSkill('a', 'A', 0), injected('a', 'A', 'user', 1), { type: 'compaction/summary', seq: 2, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 } } }]
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  assert.deepEqual(svc.messagesFor(mkSession(events, [1, 2]), { messages: [] }), [])
})

test('over the force-fold threshold the re-injection stands down', () => {
  const events = [userSkill('a', 'A', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 } } }]
  const svc = createSkillReinject({ cfg: cfg(), measure: () => ({ tokens: 90000, window: 100000 }) })
  assert.deepEqual(svc.messagesFor(mkSession(events, [1]), { messages: [] }), [])
  const svc2 = createSkillReinject({ cfg: cfg(), measure: () => ({ tokens: 10000, window: 100000 }) })
  assert.equal(svc2.messagesFor(mkSession(events, [1]), { messages: [] }).length, 1)
})

test('observe records a newer fold so the next step reads the new span', () => {
  const events = [
    userSkill('a', 'A', 0),
    { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 } } },
    injected('a', 'A', 'user', 2),
    userSkill('b', 'B', 3),
    { type: 'compaction/summary', seq: 4, data: { compactionId: 'c2', shadowedRange: { start: 2, end: 3 } } },
  ]
  const s = mkSession(events, [4])
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  svc.observe(s, events[4])
  const out = svc.messagesFor(s, { messages: [] })
  assert.deepEqual(out.map((m) => m.source.name).sort(), ['a', 'b'])
})
test('parseBlocklist trims, lowercases, and drops empties', () => {
  assert.deepEqual([...parseBlocklist(' Bro , KEEP ,, ') ].sort(), ['bro', 'keep'])
  assert.equal(parseBlocklist(undefined).size, 0)
})

test('a blocked skill is never re-injected and does not consume the cap', () => {
  const events = [userSkill('bro', 'BRO', 0), userSkill('keep', 'KEEP', 1), { type: 'compaction/summary', seq: 2, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 1 } } }]
  const svc = createSkillReinject({ cfg: cfg({ reinjectSkillsBlocklist: ' bro ', reinjectSkillsMax: 1 }), measure: () => null })
  const out = svc.messagesFor(mkSession(events, [2]), { messages: [] })
  assert.deepEqual(out.map((m) => m.source.name), ['keep'], 'bro is blocked; keep takes the single cap slot')
})

test('the blocklist matches case-insensitively', () => {
  const events = [userSkill('DrawAI-Video', 'X', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 } } }]
  const svc = createSkillReinject({ cfg: cfg({ reinjectSkillsBlocklist: 'drawai-video' }), measure: () => null })
  assert.deepEqual(svc.messagesFor(mkSession(events, [1]), { messages: [] }), [])
})

test('every re-injected body carries the recalled-context framing', () => {
  const events = [userSkill('a', 'BODY', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 } } }]
  const out = createSkillReinject({ cfg: cfg(), measure: () => null }).messagesFor(mkSession(events, [1]), { messages: [] })
  assert.equal(out[0].content[0].text, REINJECT_FRAMING + '\n\n' + block('a', 'BODY'), 'the framing precedes the verbatim body')
})
test('a re-injected copy carries exactly one framing line after another fold', () => {
  const framed = REINJECT_FRAMING + '\n\n' + block('a', 'BODY')
  const copy = { type: 'user/message', seq: 0, data: { role: 'user', id: 'i', content: [{ type: 'text', text: framed }], source: { kind: SELF_KIND, form: SKILL_SOURCE_FORM, name: 'a', category: 'user' } } }
  const loads = extractSkillLoads([copy])
  assert.equal(loads[0].text, block('a', 'BODY'), 'the framing is stripped from a re-injected copy')
})

test('two folds in a row keep a single framing line, not two', () => {
  const events = [
    userSkill('a', 'BODY', 0),
    { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 } } },
    { type: 'user/message', seq: 2, data: { role: 'user', id: 'i2', content: [{ type: 'text', text: REINJECT_FRAMING + '\n\n' + block('a', 'BODY') }], source: { kind: SELF_KIND, form: SKILL_SOURCE_FORM, name: 'a', category: 'user' } } },
    { type: 'compaction/summary', seq: 3, data: { compactionId: 'c2', shadowedRange: { start: 2, end: 2 }, shadowedSeqs: [0, 2] } },
  ]
  const out = createSkillReinject({ cfg: cfg(), measure: () => null }).messagesFor(mkSession(events, [3]), { messages: [] })
  assert.equal(out.length, 1)
  assert.equal(out[0].content[0].text, REINJECT_FRAMING + '\n\n' + block('a', 'BODY'), 'the body is the verbatim original, framed once')
  assert.equal((out[0].content[0].text.match(/not a new task/g) || []).length, 1, 'exactly one framing line')
})


