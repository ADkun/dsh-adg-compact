import test from 'node:test'
import assert from 'node:assert/strict'
import { warmPrefix } from '../index.js'

const normal = { id: 'u0', role: 'user', content: [{ type: 'text', text: 'the real task' }], source: { kind: 'user' } }
const stashed = { id: 's1', role: 'user', content: [{ type: 'text', text: 'Important info you stashed before the fold:\n\nkeep this wording' }], source: { kind: 'dsh-adg-compact', form: 'stash-reinvoke', id: 'row-1' } }
function sessionWith(events) {
  return { surface: { nodes: events.map((_, i) => i) }, eventAt: (i) => events[i], deriveEventMessage: (e) => e.data.message || e.data }
}
test('the warm prefix carries the re-injected stash verbatim (so the session cache still matches)', () => {
  const session = sessionWith([{ type: 'user/message', seq: 0, data: normal }, { type: 'user/message', seq: 1, data: stashed }])
  const messages = warmPrefix(session, [{ seq: 0 }, { seq: 1 }])
  assert.ok(Array.isArray(messages))
  const found = messages.find((m) => JSON.stringify(m.content).includes('keep this wording'))
  assert.ok(found, 'the stash body is in the warm prefix')
  assert.equal(found.source.form, 'stash-reinvoke')
})
