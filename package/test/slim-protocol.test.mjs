import test from 'node:test'
import assert from 'node:assert/strict'
import { slimRequest, slimDecode } from '../lib/slim-protocol.mjs'

// slimRequest / slimDecode are the whole JS side of the slim wire seam. The tests drive
// them without a kernel: the contract they lock is order, len-as-byte-count, and "none
// takes no bytes" - the exact things that used to be assumed on both sides of the pipe.

const bytes = (s) => Buffer.byteLength(s, 'utf8')

test('request: one item per unit, len is the utf-8 byte count, payload is the join', () => {
  const { items, payload } = slimRequest(['你', 'ab'])
  assert.deepEqual(items, [{ id: '0', len: 3 }, { id: '1', len: 2 }])
  assert.equal(payload.length, 5)
  assert.equal(payload.toString('utf8'), '你ab')
})

test('request: exit code and recall flags ride on every item only when given', () => {
  const plain = slimRequest(['x'])
  assert.equal('exit_code' in plain.items[0], false)
  assert.equal('is_recall' in plain.items[0], false)
  const flagged = slimRequest(['x', 'y'], { exitCode: 0, recall: true })
  assert.equal(flagged.items[0].exit_code, 0)
  assert.equal(flagged.items[0].is_recall, true)
  assert.equal(flagged.items[1].is_recall, true)
})

test('decode: a none outcome takes no bytes, and cut units are sliced in order', () => {
  const body = { items: [
    { id: '0', mode: 'none', before: 4, after: 4 },
    { id: '1', mode: 'lossless', before: 4, after: 1, len: bytes('B') },
    { id: '2', mode: 'none', before: 2, after: 2 },
  ] }
  const results = slimDecode(body, Buffer.from('B'), 3)
  assert.equal(results[0].text, null)
  assert.equal(results[1].text, 'B')
  assert.equal(results[2].text, null)
})

test('decode: a multi-byte unit is sliced on byte boundaries, not characters', () => {
  const body = { items: [{ id: '0', mode: 'lossless', before: 10, after: 3, len: bytes('你') }] }
  const results = slimDecode(body, Buffer.from('你'), 1)
  assert.equal(results[0].text, '你')
})

test('decode: char_cut is carried straight through', () => {
  const body = { items: [{ id: '0', mode: 'lossy', before: 9, after: 5, char_cut: true, len: bytes('ab') }] }
  assert.equal(slimDecode(body, Buffer.from('ab'), 1)[0].char_cut, true)
})

test('decode: an out-of-order id throws instead of splicing the wrong bytes', () => {
  const body = { items: [{ id: '1', mode: 'lossless', before: 1, after: 1, len: 1 }] }
  assert.throws(() => slimDecode(body, Buffer.from('x'), 1), /out of order/)
})

test('decode: a length that runs past the payload throws', () => {
  const body = { items: [{ id: '0', mode: 'lossless', before: 1, after: 1, len: 99 }] }
  assert.throws(() => slimDecode(body, Buffer.from('x'), 1), /past the payload/)
})

test('decode: a count mismatch or an unknown mode throws', () => {
  assert.throws(() => slimDecode({ items: [] }, Buffer.alloc(0), 2), /outcomes for 2 units/)
  const body = { items: [{ id: '0', mode: 'weird', before: 1, after: 1 }] }
  assert.throws(() => slimDecode(body, Buffer.alloc(0), 1), /unknown mode/)
  // A reply that leaves payload bytes unused is a seam slip too: refuse it rather than
  // silently drop the tail.
  assert.throws(() => slimDecode({ items: [{ id: '0', mode: 'lossless', before: 1, after: 1, len: 1 }] }, Buffer.from('xy'), 1), /used 1 of 2 payload bytes/)
})
