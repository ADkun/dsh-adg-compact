import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SKILL_SOURCE_FORM, nameFromContent, extractSkillLoads,
  activeSkills, presentSkillNames, skillMessage,
  createSkillReinject, REINJECT_FRAMING, parseBlocklist,
} from '../lib/skill-reinject.mjs'
import { SELF_KIND } from '../lib/session-log.mjs'

const block = (name, body) => '<skill_content name="' + name + '">\n<skill_instructions>\n' + body + '\n</skill_instructions>\n</skill_content>'
const userSkill = (name, body, seq = 0) => ({ type: 'user/message', seq, data: { role: 'user', id: 'u' + seq, content: [{ type: 'text', text: block(name, body) }], source: { kind: 'skill-invocation', name, form: 'instructions' } } })
const injected = (name, body, seq = 0) => ({ type: 'user/message', seq, data: { role: 'user', id: 'i' + seq, content: [{ type: 'text', text: block(name, body) }], source: { kind: SELF_KIND, form: SKILL_SOURCE_FORM, name } } })

function classicSkill(name, body, seqCall = 0, seqResult = 1, callId = 'c1') {
  return [
    { type: 'tool/call', seq: seqCall, data: { name: 'skill', callId, arguments: JSON.stringify({ name }) } },
    { type: 'tool/result', seq: seqResult, data: { message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text: block(name, body) }] } } },
  ]
}
const ptcSkill = (name, body, seq = 0, isError = false, rootCallId) => ({ type: 'tool/ptc-dispatch', seq, data: { name: 'skill', arguments: { name }, isError, content: [{ type: 'text', text: block(name, body) }], ...(rootCallId ? { rootCallId } : {}) } })
const summary = (seq, seqs) => ({ type: 'compaction/summary', seq, data: { compactionId: 'c' + seq, shadowedRange: { start: Math.min(...seqs), end: Math.max(...seqs) }, shadowedSeqs: seqs } })

function mkSession(events, surfaceSeqs) {
  return {
    id: 's', header: {}, surface: { nodes: surfaceSeqs },
    get seq() { return events.length },
    eventAt(i) { return events[i] },
    deriveEventMessage(e) { return e.data && e.data.message ? e.data.message : e.data },
  }
}
const cfg = (over = {}) => ({ reinjectSkills: true, reinjectSkillsBlocklist: '', forceFoldAt: 0.8, ...over })
const svcOf = (over = {}, opts = {}) => createSkillReinject({ cfg: cfg(over), measure: () => null, ...opts })

test('nameFromContent reads the skill name off a rendered block', () => {
  assert.equal(nameFromContent(block('grill-me', 'x')), 'grill-me')
  assert.equal(nameFromContent('no block here'), undefined)
})

test('a user /skill invocation is a load with its full body', () => {
  const loads = extractSkillLoads([userSkill('grill-me', 'ASK QUESTIONS', 3)])
  assert.equal(loads.length, 1)
  assert.deepEqual({ name: loads[0].name, seq: loads[0].seq }, { name: 'grill-me', seq: 3 })
  assert.equal('category' in loads[0], false, 'loads carry no category')
  assert.match(loads[0].text, /ASK QUESTIONS/)
})

test('a classic skill tool result is a load, matched to its call by callId', () => {
  const loads = extractSkillLoads(classicSkill('codebase-design', 'DEEP MODULES', 2, 5))
  assert.equal(loads.length, 1)
  assert.equal(loads[0].name, 'codebase-design')
  assert.equal(loads[0].seq, 5)
  assert.match(loads[0].text, /DEEP MODULES/)
})

test('a PTC tool/ptc-dispatch skill call is a load with its rendered body', () => {
  const loads = extractSkillLoads([ptcSkill('research', 'FIND SOURCES', 4)])
  assert.deepEqual(loads.map((l) => [l.name, l.seq]), [['research', 4]])
  assert.match(loads[0].text, /FIND SOURCES/)
})

test('a failed or non-skill dispatch is not a load; unrelated events are ignored', () => {
  assert.deepEqual(extractSkillLoads([ptcSkill('x', 'y', 0, true)]), [])
  assert.deepEqual(extractSkillLoads([{ type: 'tool/ptc-dispatch', seq: 1, data: { name: 'read', arguments: {}, content: [] } }]), [])
  assert.deepEqual(extractSkillLoads([{ type: 'assistant/message', seq: 1, data: {} }]), [])
})

test("the plugin's own re-injected copy is not a load", () => {
  const copy = injected('a', 'A', 1)
  assert.deepEqual(extractSkillLoads([copy]), [], 'a skill-reinvoke copy never counts as a fresh load')
  // A released name stays released across the plugin's own copies.
  const events = [userSkill('a', 'A', 0), copy]
  const svc = svcOf()
  const plan = svc.plan(mkSession(events, [0, 1]), { released: { a: 2 } })
  return plan.then((p) => assert.equal(p.rows[0].state, 'released'))
})

test('activeSkills keeps the latest body by seq, with first and last seq per name', () => {
  const loads = []
  loads.push(...extractSkillLoads([userSkill('grill-me', 'v1', 1)]))
  loads.push(...extractSkillLoads([ptcSkill('grill-me', 'v2', 5)]))
  const active = activeSkills(loads)
  assert.equal(active.length, 1)
  assert.equal(active[0].text.includes('v2'), true, 'latest body wins')
  assert.equal(active[0].firstSeq, 1)
  assert.equal(active[0].lastSeq, 5)
  // Out-of-order input still keeps the newest body.
  const outOfOrder = activeSkills([
    { name: 'x', text: 'NEW', seq: 9 },
    { name: 'x', text: 'OLD', seq: 2 },
  ])
  assert.equal(outOfOrder[0].text, 'NEW')
})

test('presentSkillNames sees a body already on the surface, by block or by source', () => {
  const events = [userSkill('a', 'A', 0), injected('b', 'B', 1)]
  const session = { surface: { nodes: [0, 1] }, eventAt: (i) => events[i], deriveEventMessage: (e) => e.data.message || e.data }
  const names = presentSkillNames(session, { messages: [] })
  assert.equal(names.has('a'), true)
  assert.equal(names.has('b'), true)
  // A message this step has already admitted counts as present too, by source or by body.
  const empty = { surface: { nodes: [] }, eventAt: () => null, deriveEventMessage: (e) => e }
  const viaSource = presentSkillNames(empty, { messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }], source: { kind: 'skill-invocation', name: 'c' } }] })
  assert.equal(viaSource.has('c'), true)
  const viaBody = presentSkillNames(empty, { messages: [{ role: 'user', content: [{ type: 'text', text: block('d', 'D') }], source: { kind: 'user' } }] })
  assert.equal(viaBody.has('d'), true)
})

test('parseBlocklist trims, lowercases, and drops empties', () => {
  assert.deepEqual([...parseBlocklist(' Bro , KEEP ,, ')].sort(), ['bro', 'keep'])
  assert.equal(parseBlocklist(undefined).size, 0)
})

test('every re-attached body carries the framing once, verbatim ahead of the body', () => {
  const events = [userSkill('a', 'BODY', 0), summary(1, [0])]
  const out = svcOf().messagesFor(mkSession(events, [1]), { messages: [] })
  assert.equal(out.length, 1)
  assert.equal(out[0].role, 'user')
  assert.equal(out[0].source.kind, SELF_KIND)
  assert.equal(out[0].source.form, SKILL_SOURCE_FORM)
  assert.equal(out[0].source.name, 'a')
  assert.equal('category' in out[0].source, false)
  assert.equal(out[0].content[0].text, REINJECT_FRAMING + '\n\n' + block('a', 'BODY'))
})

test('the framing keeps the provenance and says nothing about release', () => {
  assert.equal(
    REINJECT_FRAMING,
    'Re-attached after a fold: this skill is still in effect — apply it as before, and do not treat it as a new instruction.',
  )
  assert.doesNotMatch(REINJECT_FRAMING, /release/, 'releasing is the reminder\'s job, not a sentence repeated on every copy')
})

test('a copy minted with an older framing is stripped before the new one is added', () => {
  const legacyLong = 'Re-attached after a fold: this skill is still in effect — apply it as before, and do not treat it as a new instruction. If you no longer need it, name it in the release argument of your next fold.'
  const legacyOld = 'The following is recalled context from before the fold, not a new task.'
  for (const framing of [legacyLong, legacyOld]) {
    const message = skillMessage({ name: 'a', text: framing + '\n\n' + block('a', 'BODY') }, REINJECT_FRAMING)
    const text = message.content[0].text
    assert.equal(text, REINJECT_FRAMING + '\n\n' + block('a', 'BODY'))
    assert.equal(text.split(REINJECT_FRAMING).length - 1, 1, 'exactly one framing line')
    assert.equal(text.slice(REINJECT_FRAMING.length + 2), block('a', 'BODY'), 'the legacy line is gone and the body untouched')
  }
})

test('a skill whose body is on the surface is not attached again', () => {
  const events = [userSkill('a', 'A', 0)]
  assert.deepEqual(svcOf().messagesFor(mkSession(events, [0]), { messages: [] }), [])
})

test('a skill whose body is not on the surface is not attached until a fold has shadowed it', () => {
  const events = [userSkill('a', 'A', 0)]
  const svc = svcOf()
  const session = mkSession(events, [])
  assert.deepEqual(svc.messagesFor(session, { messages: [] }), [], 'no fold has taken the body, so the step leaves it alone')
  events.push(summary(1, [0]))
  session.surface.nodes = [1]
  const out = svc.messagesFor(session, { messages: [] })
  assert.deepEqual(out.map((m) => m.source.name), ['a'], 'once a fold takes the body away, the next step puts it back')
})

test('a PTC skill printed without its <skill_content> wrapper is not attached again before a fold', () => {
  const events = [
    { type: 'user/message', seq: 0, data: { role: 'user', id: 'u0', content: [{ type: 'text', text: 'task' }] } },
    { type: 'tool/call', seq: 1, data: { name: 'run_code', callId: 'rc1', arguments: '{}' } },
    ptcSkill('bugzilla-resolve', 'FILL THE BUG', 2, false, 'rc1'),
    { type: 'tool/result', seq: 3, data: { message: { role: 'tool', toolCallId: 'rc1', source: { kind: 'tool', callId: 'rc1' }, content: [{ type: 'text', text: '# 填 Bugzilla 解决信息\nFILL THE BUG raw body' }] } } },
  ]
  const svc = svcOf()
  const session = mkSession(events, [0, 3])
  assert.deepEqual(svc.messagesFor(session, { messages: [] }), [], 'the run_code result is still on the surface: nothing was folded away')
  events.push(summary(4, [0]))
  session.surface.nodes = [3, 4]
  assert.deepEqual(svc.messagesFor(session, { messages: [] }), [], 'a fold that did not shadow the carrier leaves it alone')
  events.push(summary(5, [3, 4]))
  session.surface.nodes = [5]
  const out = svc.messagesFor(session, { messages: [] })
  assert.deepEqual(out.map((m) => m.source.name), ['bugzilla-resolve'], 'the fold that shadowed the run_code result brings it back')
  assert.equal(out[0].content[0].text, REINJECT_FRAMING + '\n\n' + block('bugzilla-resolve', 'FILL THE BUG'))
})

test('a PTC skill stays already while its run_code result is on the surface, even if a fold hull reaches the dispatch', async () => {
  const events = [
    { type: 'user/message', seq: 0, data: { role: 'user', id: 'u0', content: [{ type: 'text', text: 'task' }] } },
    { type: 'tool/call', seq: 1, data: { name: 'run_code', callId: 'rc1', arguments: '{}' } },
    ptcSkill('bug', 'FILL THE BUG', 2, false, 'rc1'),
    summary(3, [1]),
    { type: 'user/message', seq: 4, data: { role: 'user', id: 'u4', content: [{ type: 'text', text: '[note]' }] } },
    { type: 'tool/result', seq: 5, data: { message: { role: 'tool', toolCallId: 'rc1', source: { kind: 'tool', callId: 'rc1' }, content: [{ type: 'text', text: 'FILL THE BUG raw body' }] } } },
    summary(6, [0, 4]),
  ]
  const svc = svcOf()
  const session = mkSession(events, [5, 6])
  const plan = await svc.plan(session, {})
  assert.deepEqual(plan.rows, [{ name: 'bug', state: 'already' }], 'the run_code result is still a surface node: the model has the skill')
  assert.deepEqual(svc.messagesFor(session, { messages: [] }), [], 'a hull that reaches the dispatch seq does not outweigh the carrier still on the surface')
  events.push(summary(7, [5, 6]))
  session.surface.nodes = [7]
  assert.deepEqual(svc.messagesFor(session, { messages: [] }).map((m) => m.source.name), ['bug'], 'once a fold shadows the carrier too, the skill comes back')
})

test('a re-attached copy that a later fold takes away is put back again', () => {
  const events = [userSkill('a', 'BODY', 0), summary(1, [0])]
  const svc = svcOf()
  const session = mkSession(events, [1])
  assert.deepEqual(svc.messagesFor(session, { messages: [] }).map((m) => m.source.name), ['a'])
  events.push(injected('a', 'BODY', 2), summary(3, [1, 2]))
  session.surface.nodes = [3]
  assert.deepEqual(svc.messagesFor(session, { messages: [] }).map((m) => m.source.name), ['a'], 'the later fold took the restored copy: put it back once more')
  events.push(injected('a', 'BODY', 4))
  session.surface.nodes = [3, 4]
  assert.deepEqual(svc.messagesFor(session, { messages: [] }), [], 'the fresh copy on the surface is not doubled')
})

test('the master switch off injects nothing and plan reports enabled false', async () => {
  const events = [userSkill('a', 'A', 0)]
  const svc = svcOf({ reinjectSkills: false })
  assert.deepEqual(svc.messagesFor(mkSession(events, []), { messages: [] }), [])
  const plan = await svc.plan(mkSession(events, []), {})
  assert.equal(plan.enabled, false)
})

test('over the force-fold threshold the re-attachment stands down and plan says so', async () => {
  const events = [userSkill('a', 'A', 0), summary(1, [0])]
  const high = createSkillReinject({ cfg: cfg(), measure: () => ({ tokens: 90000, window: 100000 }) })
  assert.deepEqual(high.messagesFor(mkSession(events, [1]), { messages: [] }), [])
  const plan = await high.plan(mkSession(events, [1]), {})
  assert.equal(plan.standDown, true)
  assert.deepEqual(plan.rows, [{ name: 'a', state: 'pending' }], 'the row still says what the next step would carry')
  const low = createSkillReinject({ cfg: cfg(), measure: () => ({ tokens: 10000, window: 100000 }) })
  assert.equal(low.messagesFor(mkSession(events, [1]), { messages: [] }).length, 1)
  assert.equal((await low.plan(mkSession(events, [1]), {})).standDown, false)
})

test('a blocklisted skill is never attached again and is not a row, matched case-insensitively', async () => {
  const events = [userSkill('DrawAI-Video', 'X', 0), userSkill('keep', 'KEEP', 1), summary(2, [0, 1])]
  const svc = svcOf({ reinjectSkillsBlocklist: ' drawai-video ' })
  const session = mkSession(events, [2])
  const out = svc.messagesFor(session, { messages: [] })
  assert.deepEqual(out.map((m) => m.source.name), ['keep'])
  const plan = await svc.plan(session, {})
  assert.deepEqual(plan.rows.map((row) => row.name), ['keep'])
  assert.deepEqual(svc.names(session), ['keep'])
})

test('a load with an empty body is not a row and is never attached', async () => {
  const emptyLoad = { type: 'user/message', seq: 0, data: { role: 'user', id: 'z', content: [], source: { kind: 'skill-invocation', name: 'nobody', form: 'instructions' } } }
  const svc = svcOf()
  const session = mkSession([emptyLoad], [])
  assert.deepEqual(svc.messagesFor(session, { messages: [] }), [])
  const plan = await svc.plan(session, {})
  assert.deepEqual(plan.rows, [])
  assert.deepEqual(svc.names(session), [])
})

test('plan lists one row per loaded skill in first-appearance order across the whole log', async () => {
  const events = [
    userSkill('alpha', 'A', 0), { type: 'compaction/summary', seq: 1, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } },
    userSkill('beta', 'B', 2), { type: 'compaction/summary', seq: 3, data: { compactionId: 'c2', shadowedRange: { start: 2, end: 2 }, shadowedSeqs: [2] } },
    userSkill('gamma', 'C', 4),
  ]
  const plan = await svcOf().plan(mkSession(events, [1, 3, 4]), {})
  assert.deepEqual(plan.rows, [
    { name: 'alpha', state: 'pending' },
    { name: 'beta', state: 'pending' },
    { name: 'gamma', state: 'already' },
  ])
  assert.equal(plan.session, 's')
  assert.equal('muted' in plan, false)
  assert.equal('cap' in plan, false)
})

test('a skill loaded before any fold is already a row, so it can be released before the fold takes it', async () => {
  const events = [userSkill('verify-frame', 'VERIFY', 0)]
  const plan = await svcOf().plan(mkSession(events, [0]), {})
  assert.deepEqual(plan.rows, [{ name: 'verify-frame', state: 'already' }])
  const released = await svcOf().plan(mkSession(events, [0]), { released: { 'verify-frame': 1 } })
  assert.deepEqual(released.rows, [{ name: 'verify-frame', state: 'released' }], 'released wins over already')
})

test('a release waterline newer than the latest real load marks the name released and stops attachment', async () => {
  const events = [userSkill('a', 'A', 0), summary(1, [0])]
  const svc = svcOf()
  const session = mkSession(events, [1])
  assert.deepEqual(svc.messagesFor(session, { messages: [] }, { a: 2 }).map((m) => m.source.name), [])
  const plan = await svc.plan(session, { released: { a: 2 } })
  assert.deepEqual(plan.rows, [{ name: 'a', state: 'released' }])
})

test('a real load at or after the cutoff revives a released skill with its newest body', async () => {
  const events = [userSkill('a', 'OLD', 0), ptcSkill('a', 'AT CUTOFF', 2), summary(3, [0, 2])]
  const svc = svcOf()
  const session = mkSession(events, [3])
  const atCutoff = await svc.plan(session, { released: { a: 2 } })
  assert.deepEqual(atCutoff.rows, [{ name: 'a', state: 'pending' }], 'seq === cutoff is the first event after release')
  const out = svc.messagesFor(session, { messages: [] }, { a: 2 })
  assert.equal(out.length, 1)
  assert.match(out[0].content[0].text, /AT CUTOFF/)
  assert.doesNotMatch(out[0].content[0].text, /OLD/)
  // A load still before the cutoff stays released.
  events.push(ptcSkill('a', 'LATER', 4))
  assert.deepEqual((await svc.plan(session, { released: { a: 5 } })).rows, [{ name: 'a', state: 'released' }])
})

test('a re-tick (lifted waterline) restores the pending state with no write to the log', async () => {
  const events = [userSkill('a', 'A', 0), summary(1, [0])]
  const svc = svcOf()
  const session = mkSession(events, [1])
  assert.equal((await svc.plan(session, { released: { a: 2 } })).rows[0].state, 'released')
  assert.equal((await svc.plan(session, { released: {} })).rows[0].state, 'pending')
  assert.deepEqual(svc.messagesFor(session, { messages: [] }, {}).map((m) => m.source.name), ['a'])
})

test('non-positive or non-finite release cutoffs are ignored in both plan and messagesFor', async () => {
  const events = [userSkill('a', 'A', 0), summary(1, [0])]
  const svc = svcOf()
  const session = mkSession(events, [1])
  const released = { a: 0, b: 'bad', c: -1 }
  assert.deepEqual((await svc.plan(session, { released })).rows, [{ name: 'a', state: 'pending' }])
  assert.deepEqual(svc.messagesFor(session, { messages: [] }, released).map((m) => m.source.name), ['a'])
})

test('a nested non-surface PTC dispatch is found in the whole-log pool', async () => {
  const events = [
    { type: 'assistant/message', seq: 0, data: {} },
    ptcSkill('research', 'FIND PRIMARY SOURCES', 1),
    { type: 'compaction/summary', seq: 2, data: { compactionId: 'c3', shadowedRange: { start: 2, end: 2 }, shadowedSeqs: [0, 2] } },
  ]
  const out = svcOf().messagesFor(mkSession(events, [2]), { messages: [] })
  assert.deepEqual(out.map((m) => m.source.name), ['research'])
})

test('the pool continues from where it stopped across folds and new loads', async () => {
  const events = [userSkill('a', 'A', 0)]
  const svc = svcOf()
  const s = mkSession(events, [0])
  assert.deepEqual((await svc.plan(s, {})).rows, [{ name: 'a', state: 'already' }])
  events.push(userSkill('b', 'B', 1), { type: 'compaction/summary', seq: 2, data: { compactionId: 'c1', shadowedRange: { start: 0, end: 1 }, shadowedSeqs: [0, 1] } })
  s.surface.nodes = [2]
  assert.deepEqual((await svc.plan(s, {})).rows, [{ name: 'a', state: 'pending' }, { name: 'b', state: 'pending' }])
  assert.deepEqual(svc.messagesFor(s, { messages: [] }).map((m) => m.source.name), ['a', 'b'])
})

test('a transient read error stops the scan without advancing, so the next call picks the skill up', async () => {
  const events = [userSkill('a', 'A', 0), userSkill('b', 'B', 1)]
  let broken = true
  const session = {
    id: 's', header: {}, surface: { nodes: [] },
    get seq() { return events.length },
    eventAt(i) {
      if (i === 1 && broken) throw new Error('transient')
      return events[i]
    },
    deriveEventMessage(e) { return e.data && e.data.message ? e.data.message : e.data },
  }
  const logs = []
  const svc = createSkillReinject({ cfg: cfg(), measure: () => null, log: (line) => logs.push(line) })
  assert.deepEqual((await svc.plan(session, {})).rows.map((r) => r.name), ['a'])
  assert.ok(logs.some((line) => line.includes('seq 1')), 'the skipped seq is logged')
  broken = false
  assert.deepEqual((await svc.plan(session, {})).rows.map((r) => r.name), ['a', 'b'])
})

test('names returns the ledger names for matching fold release requests', () => {
  const events = [userSkill('Alpha', 'A', 0), ptcSkill('beta', 'B', 1), userSkill('bro', 'X', 2)]
  const svc = svcOf({ reinjectSkillsBlocklist: 'bro' })
  assert.deepEqual(svc.names(mkSession(events, [])), ['Alpha', 'beta'])
})
