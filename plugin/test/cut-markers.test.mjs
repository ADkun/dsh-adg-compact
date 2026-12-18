import test from 'node:test'
import assert from 'node:assert/strict'

import { renderCutMarkers } from '../lib/cut-markers.mjs'

const M = (descriptor) => '\uE000' + descriptor + '\uE001'

test('a result with no marker is returned untouched', () => {
  assert.equal(renderCutMarkers('plain text', { blockId: 'b1', skip: false }), 'plain text')
})

test('an L range spilled to a block points at the block with the exact line span', () => {
  assert.equal(
    renderCutMarkers('a' + M('L:10:20:99') + 'b', { blockId: 'blk', skip: false }),
    'a(~99 tokens)[unfold blk from_line 10 to_line 20]b',
  )
})

test('a single-line L range says line, not lines', () => {
  assert.equal(renderCutMarkers(M('L:7:7:5'), { blockId: undefined, skip: false }), '(line 7, ~5 tokens)')
})

test('an L range on a cheap-to-re-read tool asks for offset and limit with the span', () => {
  assert.equal(
    renderCutMarkers(M('L:10:20:99'), { blockId: undefined, skip: true }),
    '(~99 tokens)[re-read with offset/limit, lines 10–20]',
  )
})

test('an L range whose spill failed is a plain range note', () => {
  assert.equal(renderCutMarkers(M('L:10:20:99'), { blockId: undefined, skip: false }), '(lines 10–20, ~99 tokens)')
})

test('a B cut spilled to a block unfolds from line 1', () => {
  assert.equal(renderCutMarkers(M('B:42'), { blockId: 'blk', skip: false }), '(~42 tokens)[unfold blk from_line 1]')
})

test('a B cut on a cheap-to-re-read tool and one whose spill failed each get their own hint', () => {
  assert.equal(renderCutMarkers(M('B:42'), { blockId: undefined, skip: true }), '(~42 tokens)[re-read with offset/limit or re-run narrower]')
  assert.equal(renderCutMarkers(M('B:42'), { blockId: undefined, skip: false }), '(~42 tokens)[re-run narrower or re-read a narrower range]')
})

test('a C char cut spilled to a block carries line and char coordinates', () => {
  assert.equal(
    renderCutMarkers(M('C:3:100:200:5000'), { blockId: 'blk', skip: false }),
    '(of 5000)[unfold blk from_line 3 char_from 100 char_to 200]',
  )
})

test('a C char cut with no block only reports the original size', () => {
  assert.equal(renderCutMarkers(M('C:3:100:200:5000'), { blockId: undefined, skip: false }), '(of 5000)')
})

test('a structured document shows one document-level handle and drops the rest', () => {
  assert.equal(
    renderCutMarkers('x' + M('I:3') + 'y' + M('S:9') + 'z', { blockId: 'blk', skip: false }),
    'x[unfold blk from_line 1]yz',
  )
})

test('a structured cut with no block follows the skip rule, and drops duplicates', () => {
  assert.equal(renderCutMarkers(M('I:2'), { blockId: undefined, skip: true }), '[re-read or re-run narrower]')
  assert.equal(renderCutMarkers(M('I:2'), { blockId: undefined, skip: false }), '')
})

test('an unknown kind is dropped rather than shown raw', () => {
  assert.equal(renderCutMarkers('a' + M('Z:1') + 'b', { blockId: 'blk', skip: false }), 'ab')
})
