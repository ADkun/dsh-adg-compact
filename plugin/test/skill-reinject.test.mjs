import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SKILL_SOURCE_FORM, nameFromContent, extractSkillLoads,
  activeSkills, selectSkills, presentSkillNames, skillMessage,
  createSkillReinject, REINJECT_FRAMING, parseBlocklist,
} from '../lib/skill-reinject.mjs'
import { SELF_KIND, latestSummary, eventsInRange } from '../lib/session-log.mjs'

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
  assert.equal((out[0].content[0].text.split(REINJECT_FRAMING).length - 1), 1, 'exactly one framing line')
})

// --------------------------------------------------- the pool the panel lists

test('plan lists one row per skill a fold took away, across folds, oldest first and newest last', async () => {
  const events = [
    userSkill('alpha', 'A', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } },
    userSkill('beta', 'B', 2), { type: 'compaction/summary', seq: 3, data: { compactionId: 'c2', shadowedRange: { start: 2, end: 2 }, shadowedSeqs: [2] } },
    userSkill('gamma', 'C', 4), { type: 'compaction/summary', seq: 5, data: { compactionId: 'c3', shadowedRange: { start: 4, end: 4 }, shadowedSeqs: [4] } },
  ]
  const plan = await createSkillReinject({ cfg: cfg(), measure: () => null }).plan(mkSession(events, [5]), {})
  assert.deepEqual(plan.rows.map((row) => row.name), ['alpha', 'beta', 'gamma'], 'first-appearance order, newest at the bottom')
  // The newest fold (c3) took only gamma, yet alpha and beta are still rows: the pool is monotone.
  assert.equal(plan.rows[0].state, 'skipped')
  assert.equal(plan.rows[1].state, 'skipped')
  assert.equal(plan.rows[2].state, 'pending')
})

test('a skill loaded before any fold is already a row, so it can be muted before the fold takes it', async () => {
  // The reported case: /verify-frame is in use right now and no fold has touched it.
  // It must be listed BEFORE the fold - afterwards is one fold too late, because the
  // fold has already put the body back by the time the row appears.
  const events = [userSkill('verify-frame', 'VERIFY', 0)]
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  const plan = await svc.plan(mkSession(events, [0]), {})
  assert.deepEqual(plan.rows, [{ name: 'verify-frame', category: 'user', state: 'already' }])
  const muted = await svc.plan(mkSession(events, [0]), { muted: ['verify-frame'] })
  assert.deepEqual(muted.rows, [{ name: 'verify-frame', category: 'user', state: 'blocked' }])
})

test('the ledger is ordered by first appearance across the whole log, folded or not', async () => {
  const events = [
    userSkill('early', 'E', 0),
    { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } },
    userSkill('late', 'L', 2),
  ]
  const plan = await createSkillReinject({ cfg: cfg(), measure: () => null }).plan(mkSession(events, [1, 2]), {})
  assert.deepEqual(plan.rows.map((row) => [row.name, row.state]), [['early', 'pending'], ['late', 'already']],
    'the folded-away body comes next round; the one still on the surface reads as present')
})

test('plan says "already" for a body on the surface, "pending" for what the step carries, "skipped" over the cap or with the switch off', async () => {
  // already: an injected copy sits on the surface, so the fold's body needs no re-send.
  const alreadyEvents = [userSkill('a', 'A', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } }, injected('a', 'A', 'user', 2)]
  let plan = await createSkillReinject({ cfg: cfg(), measure: () => null }).plan(mkSession(alreadyEvents, [2]), {})
  assert.equal(plan.rows.find((row) => row.name === 'a').state, 'already')

  // pending: the next step carries it.
  const pendEvents = [userSkill('b', 'B', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } }]
  plan = await createSkillReinject({ cfg: cfg(), measure: () => null }).plan(mkSession(pendEvents, [1]), {})
  assert.equal(plan.rows.find((row) => row.name === 'b').state, 'pending')

  // over the cap: only the first ordered name is carried, the rest are skipped.
  const capEvents = [userSkill('u1', '1', 0), userSkill('u2', '2', 1), { type: 'compaction/summary', seq: 2, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 1 }, shadowedSeqs: [0, 1] } }]
  plan = await createSkillReinject({ cfg: cfg({ reinjectSkillsMax: 1 }), measure: () => null }).plan(mkSession(capEvents, [2]), {})
  assert.equal(plan.rows.find((row) => row.name === 'u1').state, 'pending')
  assert.equal(plan.rows.find((row) => row.name === 'u2').state, 'skipped')

  // the category switch off: a model load is nothing this round.
  const modelEvents = [ptcSkill('m', 'M', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } }]
  plan = await createSkillReinject({ cfg: cfg({ reinjectModelSkills: false }), measure: () => null }).plan(mkSession(modelEvents, [1]), {})
  assert.equal(plan.rows.find((row) => row.name === 'm').state, 'skipped')
})

test('a muted name is "blocked", and blocked wins over "already"', async () => {
  const events = [userSkill('a', 'A', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } }]
  let plan = await createSkillReinject({ cfg: cfg(), measure: () => null }).plan(mkSession(events, [1]), { muted: ['a'] })
  assert.equal(plan.rows.find((row) => row.name === 'a').state, 'blocked')
  assert.equal(plan.muted, 1)

  // A copy on the surface would read "already", but a mute is the reader's explicit choice: blocked still wins.
  const withSurface = [userSkill('a', 'A', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } }, injected('a', 'A', 'user', 2)]
  plan = await createSkillReinject({ cfg: cfg(), measure: () => null }).plan(mkSession(withSurface, [2]), { muted: ['a'] })
  assert.equal(plan.rows.find((row) => row.name === 'a').state, 'blocked')
})

test('plan drops a blocklisted name and a load with an empty body; a session with no fold is an empty plan that still reports the switch', async () => {
  const emptyLoad = { type: 'user/message', seq: 2, data: { role: 'user', id: 'z', content: [], source: { kind: 'skill-invocation', name: 'nobody', form: 'instructions' } } }
  const events = [userSkill('bro', 'BRO', 0), userSkill('keep', 'KEEP', 1), emptyLoad, { type: 'compaction/summary', seq: 3, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 2 }, shadowedSeqs: [0, 1, 2] } }]
  const plan = await createSkillReinject({ cfg: cfg({ reinjectSkillsBlocklist: ' bro ' }), measure: () => null }).plan(mkSession(events, [3]), {})
  assert.deepEqual(plan.rows.map((row) => row.name), ['keep'], 'bro is blocklisted and nobody has no body: neither is a row')

  const noFold = mkSession([{ type: 'assistant/message', seq: 0, data: {} }], [])
  const plain = await createSkillReinject({ cfg: cfg(), measure: () => null }).plan(noFold, {})
  assert.deepEqual(plain.rows, [])
  assert.equal(plain.enabled, true, 'no fold is not the same as the switch off')
  const off = await createSkillReinject({ cfg: cfg({ reinjectSkills: false }), measure: () => null }).plan(noFold, {})
  assert.deepEqual(off.rows, [])
  assert.equal(off.enabled, false)
})

test('a muted candidate does not consume the cap: the next name takes the slot', async () => {
  const events = [userSkill('u1', '1', 0), userSkill('u2', '2', 1), { type: 'compaction/summary', seq: 2, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 1 }, shadowedSeqs: [0, 1] } }]
  const svc = createSkillReinject({ cfg: cfg({ reinjectSkillsMax: 1 }), measure: () => null })
  const session = mkSession(events, [2])
  const plan = await svc.plan(session, { muted: ['u1'] })
  assert.equal(plan.rows.find((row) => row.name === 'u1').state, 'blocked')
  assert.equal(plan.rows.find((row) => row.name === 'u2').state, 'pending', 'the muted first name leaves the single slot to u2')
  // The step carries exactly the surviving name, not the muted one that would otherwise lead.
  assert.deepEqual(svc.messagesFor(session, { messages: [] }, ['u1']).map((message) => message.source.name), ['u2'])
})

test('messagesFor with the muted argument omitted is byte-for-byte what it always returned', () => {
  // The same session the existing splice case builds: one user skill a fold removed.
  const events = [userSkill('grill-me', 'ASK', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } }]
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  const session = mkSession(events, [1])
  const omitted = svc.messagesFor(session, { messages: [] })
  // Only the message id is random; everything a reader sees is identical to passing no mutes.
  const shape = (out) => out.map((message) => ({ role: message.role, source: message.source, content: message.content }))
  assert.deepEqual(shape(omitted), shape(svc.messagesFor(session, { messages: [] }, [])))
  assert.equal(omitted.length, 1)
  assert.equal(omitted[0].role, 'user')
  assert.equal(omitted[0].source.kind, SELF_KIND)
  assert.equal(omitted[0].source.form, SKILL_SOURCE_FORM)
  assert.equal(omitted[0].source.name, 'grill-me')
  assert.match(omitted[0].content[0].text, /ASK/)
})

test('a summary whose eventAt throws once is rescanned, not lost from the pool', async () => {
  const events = [
    userSkill('a', 'A', 0),
    { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } },
  ]
  let fail = true
  const s = {
    id: 's', header: {}, surface: { nodes: [1] },
    get seq() { return events.length },
    eventAt(i) {
      if (i === 0 && fail) throw new Error('transient read failure')
      return events[i]
    },
    deriveEventMessage(e) { return e.data },
  }
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  const first = await svc.plan(s, {})
  assert.deepEqual(first.rows.map((row) => row.name), [], 'the throw hides the load it could not read')
  fail = false
  const second = await svc.plan(s, {})
  assert.deepEqual(second.rows.map((row) => row.name), ['a'], 'the next read rescans the seq it could not read')
})

test('a later summary that reaches an older seq does not overwrite the newest body', async () => {
  const emptySkill = (name, seq) => ({ type: 'user/message', seq, data: { role: 'user', id: 'e' + seq, content: [], source: { kind: 'skill-invocation', name, form: 'instructions' } } })
  // seq0: an OLD empty body; seq1: the NEW real body. c1 (absorbed first) took the new
  // body; c2 (absorbed later) reaches back over the old empty one with its hull.
  const events = [
    emptySkill('a', 0),
    userSkill('a', 'NEW BODY', 1),
    { type: 'compaction/summary', seq: 2, data: { compactionId: 'c1', shadowedRange: { start: 1, end: 1 }, shadowedSeqs: [1] } },
    { type: 'compaction/summary', seq: 3, data: { compactionId: 'c2', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } },
  ]
  const plan = await createSkillReinject({ cfg: cfg(), measure: () => null }).plan(mkSession(events, [3]), {})
  // The row survives only because the newest (non-empty) body is kept: letting c2's old
  // empty copy win would drop the row as a body-less load.
  assert.deepEqual(plan.rows.map((row) => row.name), ['a'])
})

test('a dropped skill stays out of plan and messagesFor after a later fold shadows its pre-cutoff copies', async () => {
  const events = [
    userSkill('drop-me', 'OLD BODY', 0),
    { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } },
    injected('drop-me', 'OLD BODY', 'user', 2), // plugin's own pre-cutoff copy
    userSkill('keep', 'KEEP', 3),
  ]
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  const s = mkSession(events, [1])
  // Warm the pool before the drop so its pre-drop cache holds both names.
  assert.deepEqual((await svc.plan(s, {})).rows.map((r) => r.name), ['drop-me', 'keep'])

  // Dropped at cutoff seq 5. A LATER fold (seq 6) lands after the cutoff and shadows
  // both the original load (seq 0) and the pre-cutoff re-invoke (seq 2) alongside keep.
  events.push(
    { type: 'assistant/message', seq: 4, data: {} },
    { type: 'assistant/message', seq: 5, data: {} },
    { type: 'compaction/summary', seq: 6, data: { compactionId: 'c2', shadowedRange: { start: 0, end: 3 }, shadowedSeqs: [0, 2, 3] } },
  )
  s.surface.nodes = [6]
  const dropped = new Map([['drop-me', 5]])
  const plan = await svc.plan(s, { dropped })
  assert.deepEqual(plan.rows.map((r) => [r.name, r.state]), [['keep', 'pending']], 'dropped row is absent from rows')
  const out = svc.messagesFor(s, { messages: [] }, undefined, dropped)
  assert.deepEqual(out.map((m) => m.source.name), ['keep'], 'neither the old load nor the pre-cutoff copy resurrects after cutoff')
})

test('only a real load at or after cutoff resurrects a dropped skill, fresh and at the bottom', async () => {
  const events = [
    userSkill('alpha', 'OLD ALPHA', 0),
    userSkill('beta', 'BETA', 1),
    { type: 'compaction/summary', seq: 2, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 1 }, shadowedSeqs: [0, 1] } },
  ]
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  const s = mkSession(events, [2])
  await svc.plan(s, {})
  const dropped = { alpha: 3 }
  assert.deepEqual((await svc.plan(s, { dropped })).rows.map((r) => r.name), ['beta'])

  // cutoff is session.seq at drop time (the NEXT event's seq), so the very first event
  // appended after the drop carries seq === cutoff (3) and MUST resurrect.
  events.push(ptcSkill('alpha', 'AT CUTOFF SEQ', 3))
  const atCutoff = await svc.plan(s, { dropped })
  assert.deepEqual(atCutoff.rows.map((r) => [r.name, r.category]), [['beta', 'user'], ['alpha', 'model']], 'seq === cutoff is the first post-drop event: resurrects fresh (model, not old user) at the bottom')
  assert.notEqual(atCutoff.rows.find((r) => r.name === 'alpha').state, 'blocked', 'resurrected row is not blocked')

  // A later load at seq 4 updates the body while keeping the new row's place and category.
  events.push(ptcSkill('alpha', 'NEW ALPHA', 4))
  const after = await svc.plan(s, { dropped })
  assert.deepEqual(after.rows.map((r) => [r.name, r.category]), [['beta', 'user'], ['alpha', 'model']], 're-entered at the bottom with the new category')
  assert.notEqual(after.rows.find((r) => r.name === 'alpha').state, 'blocked', 'resurrected row is not blocked')

  // Once the next fold takes the new load, messagesFor injects the new body, never the old one.
  events.push({ type: 'compaction/summary', seq: 5, data: { compactionId: 'c2', shadowedRange: { start: 4, end: 4 }, shadowedSeqs: [4] } })
  s.surface.nodes = [5]
  const fresh = (await svc.plan(s, { dropped })).rows.find((r) => r.name === 'alpha')
  assert.equal(fresh.state, 'pending')
  const out = svc.messagesFor(s, { messages: [] }, undefined, dropped)
  assert.deepEqual(out.map((m) => m.source.name), ['alpha'])
  assert.match(out[0].content[0].text, /NEW ALPHA/)
  assert.doesNotMatch(out[0].content[0].text, /OLD ALPHA|AT CUTOFF SEQ/)
})

test('undo of a drop restores original order without a post-cutoff load, and dedups cleanly with one', async () => {
  const events = [
    userSkill('first', 'F1', 0),
    userSkill('mid', 'M1', 1),
    userSkill('last', 'L1', 2),
  ]
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  const s = mkSession(events, [])
  assert.deepEqual((await svc.plan(s, {})).rows.map((r) => r.name), ['first', 'mid', 'last'])

  // Undo with no post-cutoff load in between: original position, order and text return.
  assert.deepEqual((await svc.plan(s, { dropped: { first: 3 } })).rows.map((r) => r.name), ['mid', 'last'])
  assert.deepEqual((await svc.plan(s, { dropped: {} })).rows.map((r) => r.name), ['first', 'mid', 'last'])

  // Undo after a post-cutoff load replaced the cached entry: no crash, deduped by name.
  assert.deepEqual((await svc.plan(s, { dropped: { mid: 3 } })).rows.map((r) => r.name), ['first', 'last'])
  events.push({ type: 'assistant/message', seq: 3, data: {} }, ptcSkill('mid', 'M2 POST', 4))
  assert.deepEqual((await svc.plan(s, { dropped: { mid: 3 } })).rows.map((r) => r.name), ['first', 'last', 'mid'])
  const undone = (await svc.plan(s, { dropped: {} })).rows.map((r) => r.name)
  assert.equal(new Set(undone).size, undone.length, 'no duplicate rows for one name')
  assert.deepEqual(undone.slice().sort(), ['first', 'last', 'mid'])
})

test('undo after a cold pool scan made while dropped still restores the original row and order', async () => {
  const events = [userSkill('alpha', 'A1', 0), userSkill('beta', 'B1', 1), userSkill('gamma', 'G1', 2)]
  // Fresh service = cold WeakMap pool, as after a plugin reload where the drop already persisted.
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  const s = mkSession(events, [])
  assert.deepEqual((await svc.plan(s, { dropped: { alpha: 3 } })).rows.map((r) => r.name), ['beta', 'gamma'])
  assert.deepEqual((await svc.plan(s, { dropped: {} })).rows.map((r) => r.name), ['alpha', 'beta', 'gamma'])
})

test('repeated pre-cutoff loads during a cold scan while dropped do not disturb undo order or category', async () => {
  const events = [userSkill('alpha', 'A-USER', 0), userSkill('beta', 'B1', 1), ptcSkill('alpha', 'A-MODEL-LATER', 2)]
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  const s = mkSession(events, [])
  assert.deepEqual((await svc.plan(s, { dropped: { alpha: 3 } })).rows.map((r) => r.name), ['beta'], 'hidden while dropped')
  const undone = (await svc.plan(s, { dropped: {} })).rows
  assert.deepEqual(undone.map((r) => [r.name, r.category]), [['alpha', 'user'], ['beta', 'user']], 'alpha keeps its first-seen slot and user category, not treated as a post-cutoff replacement')
})

test('non-positive or non-finite dropped cutoffs are ignored in both plan and messagesFor', async () => {
  const events = [
    userSkill('a', 'A', 0),
    { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } },
  ]
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null })
  const s = mkSession(events, [1])
  const dropped = { a: 0, b: 'bad', c: -1 }
  assert.deepEqual((await svc.plan(s, { dropped })).rows.map((r) => r.name), ['a'])
  assert.deepEqual(svc.messagesFor(s, { messages: [] }, undefined, dropped).map((m) => m.source.name), ['a'])
})
