import test from 'node:test'
import assert from 'node:assert/strict'
import { warmPrefix, replayMessage } from '../index.js'

const block = (name, body) => '<skill_content name="' + name + '">\n<skill_instructions>\n' + body + '\n</skill_instructions>\n</skill_content>'
const normal = { id: 'u0', role: 'user', content: [{ type: 'text', text: 'the real task' }], source: { kind: 'user' } }
const injected = { id: 'i1', role: 'user', content: [{ type: 'text', text: block('grill-me', 'ASK QUESTIONS') }], source: { kind: 'dsh-adg-compact', form: 'skill-reinvoke', name: 'grill-me', category: 'user' } }

function sessionWith(events) {
  return { surface: { nodes: events.map((_, i) => i) }, eventAt: (i) => events[i], deriveEventMessage: (e) => e.data.message || e.data }
}
const evNormal = { type: 'user/message', seq: 0, data: normal }
const evInjected = { type: 'user/message', seq: 1, data: injected }

test('the warm prefix carries the re-injected skill verbatim (so the session cache still matches)', () => {
  const session = sessionWith([evNormal, evInjected])
  const span = [{ seq: 0 }, { seq: 1 }]
  const messages = warmPrefix(session, span)
  assert.ok(Array.isArray(messages))
  const found = messages.find((m) => JSON.stringify(m.content).includes('ASK QUESTIONS'))
  assert.ok(found, 'the injected skill body is in the warm prefix')
  assert.equal(found.source.form, 'skill-reinvoke')
})

test('the cold request drops the re-injected skill (no cache to preserve), keeps the real task', () => {
  assert.equal(replayMessage({ message: injected }), undefined, 'cold drops a namespaced skill message')
  const kept = replayMessage({ message: normal })
  assert.ok(kept, 'cold keeps a real user message')
  assert.equal(kept.content[0].text, 'the real task')
})
