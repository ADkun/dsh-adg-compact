import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Kernel, KernelError } from '../lib/kernel.mjs'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const binary = join(pkg, '..', 'target', 'release', process.platform === 'win32' ? 'adgc.exe' : 'adgc')

// Temporary state stays inside the package: a confined test process may not be
// allowed to write anywhere else.
function fresh(t) {
  const scratch = join(pkg, '_tmp')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'kernel-'))
  const kernel = new Kernel({ binary, archive: dir })
  t.after(async () => {
    kernel.dispose()
    // Windows keeps the child's SQLite handle open for a moment after the kill.
    await new Promise((resolve) => setTimeout(resolve, 50))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return { dir, kernel }
}

const SPAN = '### user - turn 1\nhello there\n\n### assistant - turn 1\nworld\n'

/** A stand-in kernel: answers after header.delay ms, and says how many frames were waiting. */
const STUB = "// A stand-in kernel for the client's timeout and queueing rules: it answers each\n// frame after header.delay ms and reports how many frames were waiting when it\n// replied. A client that queues will never see more than one in flight.\nimport process from 'node:process'\n\nlet buffer = Buffer.alloc(0)\nlet inFlight = 0\n\nprocess.stdin.on('data', (chunk) => {\n  buffer = Buffer.concat([buffer, chunk])\n  for (;;) {\n    if (buffer.length < 6) return\n    const total = buffer.readUInt32BE(0)\n    if (buffer.length < 4 + total) return\n    const headerLen = buffer.readUInt16BE(4)\n    const header = JSON.parse(buffer.subarray(6, 6 + headerLen).toString('utf8'))\n    buffer = buffer.subarray(4 + total)\n    if (header.method === 'silent') continue\n    inFlight += 1\n    setTimeout(() => {\n      const body = Buffer.from(JSON.stringify({ id: header.id, ok: true, seen: header.tag ?? null, inFlight }), 'utf8')\n      const head = Buffer.alloc(6)\n      head.writeUInt32BE(2 + body.length, 0)\n      head.writeUInt16BE(body.length, 4)\n      process.stdout.write(Buffer.concat([head, body]))\n      inFlight -= 1\n    }, header.delay ?? 0)\n  }\n})\n"

/** Run the stub instead of the real kernel; the test owns the argv. */
function withStub(t, { timeoutMs }) {
  const scratch = join(pkg, '_tmp')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'stub-'))
  const stub = join(dir, 'stub.mjs')
  writeFileSync(stub, STUB)
  const kernel = new Kernel({ binary: process.execPath, args: [stub], archive: dir, timeoutMs })
  t.after(async () => {
    kernel.dispose()
    await new Promise((resolve) => setTimeout(resolve, 50))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return kernel
}

test('hello names the protocol and where the archive lives', async (t) => {
  const { dir, kernel } = fresh(t)
  const hello = await kernel.call('hello', {})
  // A prerelease build reports its suffix too (0.25.4-rc.1): lib/binary.mjs reads
  // the kernel's own version string the same way, so the shape stays semver-wide.
  assert.match(hello.body.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  assert.equal(hello.body.proto, 1)
  assert.equal(String(hello.body.schema), '2')
  assert.equal(hello.body.archive.replace(/\\/g, '/'), dir.replace(/\\/g, '/'))
  const ping = await kernel.call('ping', {})
  assert.equal(ping.body.pong, true)
})

test('cleanup purges a deleted session and keeps the live one', async (t) => {
  const { kernel } = fresh(t)
  const liveBlock = await kernel.call('archive.put', { session: 'session-11111111-1111-4111-8111-111111111111', kind: 'fold' }, Buffer.from('live\n'))
  const liveSpill = await kernel.call('spill.put', { session: 'session-11111111-1111-4111-8111-111111111111' }, Buffer.from('live spill\n'))
  const deadBlock = await kernel.call('archive.put', { session: 'session-22222222-2222-4222-8222-222222222222', kind: 'fold' }, Buffer.from('dead\n'))
  const deadSpill = await kernel.call('spill.put', { session: 'session-22222222-2222-4222-8222-222222222222' }, Buffer.from('dead spill\n'))
  const report = await kernel.call('cleanup', { days: 30, orphans: true }, Buffer.from('session-11111111-1111-4111-8111-111111111111'))
  assert.equal(report.body.orphanSessions, 1)
  assert.equal(report.body.blocks, 1)
  assert.equal(report.body.orphanSpills, 1)
  assert.equal((await kernel.call('archive.has', { block_id: liveBlock.body.block_id })).body.present, true)
  assert.equal((await kernel.call('archive.has', { block_id: liveSpill.body.block_id })).body.present, true)
  assert.equal((await kernel.call('archive.has', { block_id: deadBlock.body.block_id })).body.present, false)
  assert.equal((await kernel.call('archive.has', { block_id: deadSpill.body.block_id })).body.present, false)
})

test('persists and replaces a session growth baseline', async (t) => {
  const { kernel } = fresh(t)
  const missing = await kernel.call('state.get', { session: 'sess-a' })
  assert.equal(missing.body.found, false)
  await kernel.call('state.put', { session: 'sess-a' }, Buffer.from('{"tokens":100,"noticeTokens":100,"notices":0,"window":200000}'))
  const got = await kernel.call('state.get', { session: 'sess-a' })
  assert.equal(got.body.found, true)
  assert.equal(got.body.value, '{"tokens":100,"noticeTokens":100,"notices":0,"window":200000}')
  await kernel.call('state.put', { session: 'sess-a' }, Buffer.from('{"tokens":250,"noticeTokens":250,"notices":0,"window":200000}'))
  const again = await kernel.call('state.get', { session: 'sess-a' })
  assert.equal(again.body.value, '{"tokens":250,"noticeTokens":250,"notices":0,"window":200000}')
  assert.equal(again.body.found, true)
})

test('the growth baseline and the ledger are two slots, listed one slot at a time', async (t) => {
  const { kernel } = fresh(t)
  await kernel.call('state.put', { session: 'sess-a' }, Buffer.from('{"tokens":100}'))
  await kernel.call('state.put', { session: 'sess-a', slot: 'stats' }, Buffer.from('{"folds":2,"foldSaved":9000}'))
  await kernel.call('state.put', { session: 'sess-a', slot: 'idle' }, Buffer.from('{"actual":20}'))
  assert.equal((await kernel.call('state.get', { session: 'sess-a', slot: 'idle' })).body.value, '{"actual":20}')
  // No slot still means growth: every archive written before the ledger existed
  // stores growth there, and a caller that never learned about slots keeps working.
  assert.equal((await kernel.call('state.get', { session: 'sess-a' })).body.value, '{"tokens":100}')
  assert.equal((await kernel.call('state.get', { session: 'sess-a', slot: 'stats' })).body.value, '{"folds":2,"foldSaved":9000}')
  // Writing one slot leaves the other alone - the reason the ledger is a second
  // table rather than a field in the baseline (counters only rise, the baseline is
  // re-anchored, and a shared blob would let either write clobber the other).
  await kernel.call('state.put', { session: 'sess-a' }, Buffer.from('{"tokens":250}'))
  assert.equal((await kernel.call('state.get', { session: 'sess-a', slot: 'stats' })).body.value, '{"folds":2,"foldSaved":9000}')
  await kernel.call('state.put', { session: 'sess-b', slot: 'stats' }, Buffer.from('{"folds":1}'))

  // One call hands a fresh process every record of a slot, keyed the way the
  // caller knows the session (its raw id, not the archive's hash).
  const ledger = await kernel.call('state.list', { slot: 'stats' })
  assert.deepEqual(ledger.body.items.map((item) => item.session).sort(), ['sess-a', 'sess-b'])
  assert.equal(ledger.body.items.find((item) => item.session === 'sess-a').value, '{"folds":2,"foldSaved":9000}')
  const growth = await kernel.call('state.list', {})
  assert.deepEqual(growth.body.items.map((item) => item.session), ['sess-a'])
  assert.deepEqual((await kernel.call('state.list', { slot: 'idle' })).body.items.map((item) => item.session), ['sess-a'])

  // An unknown slot is a named refusal, never an empty answer.
  await assert.rejects(() => kernel.call('state.list', { slot: 'everything' }), (error) => error.code === 'bad_request')
  await assert.rejects(() => kernel.call('state.get', { session: 'sess-a', slot: 'everything' }), (error) => error.code === 'bad_request')
})

test('state.delete consumes the stash and skills slots, and nothing else', async (t) => {
  const { kernel } = fresh(t)
  await kernel.call('state.put', { session: 's1', slot: 'stash' }, Buffer.from('{"id":"x","text":"hi"}'))
  assert.equal((await kernel.call('state.get', { session: 's1', slot: 'stash' })).body.value, '{"id":"x","text":"hi"}')
  const removed = await kernel.call('state.delete', { session: 's1', slot: 'stash' })
  assert.equal(removed.body.deleted, true)
  assert.equal((await kernel.call('state.get', { session: 's1', slot: 'stash' })).body.found, false)
  // A second delete finds nothing left to remove.
  assert.equal((await kernel.call('state.delete', { session: 's1', slot: 'stash' })).body.deleted, false)
  // The skills slot is the second consumable one: a mute set that empties must leave
  // no row behind, so the plugin deletes it and the kernel must let that land.
  await kernel.call('state.put', { session: 's1', slot: 'skills' }, Buffer.from('{"muted":["a"]}'))
  assert.equal((await kernel.call('state.get', { session: 's1', slot: 'skills' })).body.value, '{"muted":["a"]}')
  assert.equal((await kernel.call('state.delete', { session: 's1', slot: 'skills' })).body.deleted, true)
  assert.equal((await kernel.call('state.get', { session: 's1', slot: 'skills' })).body.found, false)
  // Growth/stats/idle are mutated in place, never consumed: a stray delete of the
  // default (growth) slot is refused rather than wiping the baseline.
  await assert.rejects(() => kernel.call('state.delete', { session: 's1' }), (error) => error.code === 'bad_request')
})

test('state.get hands a large slot value back through the payload, a small one in the header', async (t) => {
  const { kernel } = fresh(t)
  await kernel.call('state.put', { session: 's1', slot: 'stash' }, Buffer.from('small'))
  const small = await kernel.call('state.get', { session: 's1', slot: 'stash' })
  assert.equal(small.body.value, 'small')
  assert.equal(small.body.value_in_payload, undefined)
  // A value past the 16-bit header would make state.get answer response_too_large if it
  // rode the header; it must travel the payload instead (this is what keeps a large stash
  // from vanishing on the next read after a reload).
  const big = 'X'.repeat(70000)
  await kernel.call('state.put', { session: 's2', slot: 'stash' }, Buffer.from(big))
  const large = await kernel.call('state.get', { session: 's2', slot: 'stash' })
  assert.equal(large.body.found, true)
  assert.equal(large.body.value_in_payload, true)
  assert.equal(large.payload.length, 70000)
  assert.equal(large.payload.toString('utf8'), big)
})

test('stores a span, reads it back by line and by byte', async (t) => {
  const { kernel } = fresh(t)
  const put = await kernel.call('archive.put', { session: 's1', kind: 'fold' }, Buffer.from(SPAN))
  const block = put.body.block_id
  assert.match(block, /^b[0-9a-f]{10}$/)
  assert.equal(put.body.lines, SPAN.split('\n').length - 1)
  assert.ok(put.body.raw_bytes >= SPAN.length)
  assert.ok(put.body.stored_bytes > 0)

  const has = await kernel.call('archive.has', { block_id: block })
  assert.equal(has.body.present, true)

  const whole = await kernel.call('archive.get', { block_id: block, mode: 'all' })
  assert.equal(whole.payload.toString('utf8'), SPAN)
  assert.equal(whole.body.first_line, 1)

  const slice = await kernel.call('archive.get', { block_id: block, mode: 'lines', from: 2, lines: 2 })
  assert.equal(slice.payload.toString('utf8'), 'hello there\n\n')
  assert.equal(slice.body.first_line, 2)
  assert.equal(slice.body.total_lines, whole.body.total_lines)

  // Byte mode: 'from' is a byte offset, 'lines' a byte count.
  const bytes = await kernel.call('archive.get', { block_id: block, mode: 'bytes', from: 0, lines: 5 })
  assert.equal(bytes.payload.toString('utf8'), SPAN.slice(0, 5))
  assert.equal(bytes.body.truncated, true)
})

test('a missing block is a named failure, not an empty answer', async (t) => {
  const { kernel } = fresh(t)
  await assert.rejects(() => kernel.call('archive.get', { block_id: 'ffffffffffffffff' }), (error) => {
    assert.ok(error instanceof KernelError)
    assert.equal(error.code, 'unknown_block')
    return true
  })
})

test('the same bytes are one block, whoever sends them', async (t) => {
  const { kernel } = fresh(t)
  const first = await kernel.call('archive.put', { session: 's1', kind: 'fold' }, Buffer.from(SPAN))
  const second = await kernel.call('archive.put', { session: 's2', kind: 'tool' }, Buffer.from(SPAN))
  assert.equal(first.body.block_id, second.body.block_id)
  const stats = await kernel.call('stats', {})
  assert.equal(stats.body.blocks, 1)
  assert.equal(stats.body.sessions, 2)
})

test('search finds a line with its neighbours and pages', async (t) => {
  const { kernel } = fresh(t)
  const block = (await kernel.call('archive.put', { session: 's1', kind: 'fold' }, Buffer.from(SPAN))).body.block_id
  const page = await kernel.call('search', { query: 'WORLD', context_lines: 1 })
  assert.equal(page.body.hits.length, 1)
  const [hit] = page.body.hits
  assert.equal(hit.block_id, block)
  assert.equal(hit.line, 5)
  assert.deepEqual(hit.before, ['### assistant - turn 1'])
  assert.equal(page.body.has_more, false)
  assert.equal(typeof page.body.scanned_blocks, 'number')

  await assert.rejects(() => kernel.call('search', { query: '   ' }), (error) => {
    assert.equal(error.code, 'empty_query')
    return true
  })
})

test('search puts the current session first, newest block first, and pages within it', async (t) => {
  const { kernel } = fresh(t)
  const put = async (session, body) => (await kernel.call('archive.put', { session, kind: 'fold' }, Buffer.from(body))).body.block_id
  const curA = await put('s1', 'cur-A needle one\ncur-A needle two\ncur-A needle three\n')
  const curB = await put('s1', 'cur-B needle one\ncur-B needle two\n')
  const other = await put('s2', 'other needle one\nother needle two\n')

  const collected = []
  const cursors = []
  let cursor
  for (let i = 0; i < 10; i += 1) {
    const fields = { query: 'NEEDLE', session: 's1', max_hits: 2 }
    if (cursor) fields.cursor = cursor
    const page = await kernel.call('search', fields)
    for (const hit of page.body.hits) collected.push({ block: hit.block_id, line: hit.line })
    assert.equal(page.body.has_more, page.body.hits.length === 2)
    if (!page.body.has_more) break
    cursor = page.body.cursor
    cursors.push(cursor)
  }

  assert.equal(collected.length, 7, 'every matching line across both groups was returned')
  const current = collected.filter((hit) => hit.block === curA || hit.block === curB)
  const others = collected.filter((hit) => hit.block === other)
  assert.equal(current.length, 5)
  assert.equal(others.length, 2)
  assert.deepEqual(collected.slice(0, 5), current, 'current-session hits come before other-session hits')
  assert.deepEqual(collected.slice(5), others)
  const linesOf = (block) => collected.filter((hit) => hit.block === block).map((hit) => hit.line)
  assert.deepEqual(linesOf(curA), [3, 2, 1], 'lines inside a block run descending')
  assert.deepEqual(linesOf(curB), [2, 1])
  assert.deepEqual(linesOf(other), [2, 1])
  // Pages one and two stay inside the current session; page three finishes it
  // and spills into the other session, so its cursor carries the o: phase.
  assert.equal(cursors.length, 3)
  assert.ok(cursors[0].startsWith('c:'), 'the first cursor stays in the current-session phase')
  assert.ok(cursors[1].startsWith('c:'))
  assert.ok(cursors[2].startsWith('o:'), 'the cursor moves to the other-session phase once the current one is exhausted')

  // An old-format block:line cursor is ignored and the search restarts at the top.
  const first = await kernel.call('search', { query: 'NEEDLE', session: 's1', max_hits: 2 })
  const stale = first.body.hits[0].block_id + ':' + first.body.hits[0].line
  const restarted = await kernel.call('search', { query: 'NEEDLE', session: 's1', max_hits: 2, cursor: stale })
  assert.deepEqual(restarted.body.hits.map((hit) => [hit.block_id, hit.line]), first.body.hits.map((hit) => [hit.block_id, hit.line]))
  assert.equal(restarted.body.cursor, first.body.cursor)
})

test('a search page too big for the header rides the payload and the kernel survives', async (t) => {
  const { kernel } = fresh(t)
  const lines = []
  for (let i = 0; i < 80; i += 1) lines.push('line ' + i + ' NEEDLE ' + 'x'.repeat(280))
  await kernel.call('archive.put', { session: 's1', kind: 'fold' }, Buffer.from(lines.join('\n') + '\n'))
  const page = await kernel.call('search', { query: 'NEEDLE', context_lines: 5, max_hits: 50 })
  assert.equal(page.body.hits_in_payload, true, 'the marker points at the payload')
  assert.ok(page.payload.length > 0, 'the page bytes travel in the payload')
  const parsed = JSON.parse(page.payload.toString('utf8'))
  assert.ok(parsed.hits.length >= 1, 'the hits arrive intact')
  assert.ok(parsed.hits[0].text.includes('NEEDLE'))
  // The bug this guards: an oversized page used to kill the whole daemon mid-call.
  const pong = await kernel.call('ping', {})
  assert.equal(pong.body.pong, true)
})

test('a response too big for the header is refused, not fatal: the kernel keeps serving', async (t) => {
  const { kernel } = fresh(t)
  // A value big enough that state.list, which echoes each value in the header,
  // cannot fit the 16-bit header no matter how the envelope is shaped.
  const big = JSON.stringify({ blob: 'x'.repeat(120 * 1024) })
  await kernel.call('state.put', { session: 's1' }, Buffer.from(big))
  await assert.rejects(
    () => kernel.call('state.list', { slot: 'growth' }),
    (error) => {
      assert.equal(error.code, 'response_too_large', 'the backstop names the refusal')
      return true
    },
  )
  // The whole point of the backstop: one oversized answer fails one call, not the daemon.
  const pong = await kernel.call('ping', {})
  assert.equal(pong.body.pong, true)
})

test('a spilled tool result stays out of stats and search', async (t) => {
  const { kernel } = fresh(t)
  const body = 'SPILLONLYNEEDLE ' + 'z'.repeat(80) + '\n'
  const put = await kernel.call('spill.put', { session: 's1' }, Buffer.from(body))
  assert.ok(put.body.block_id, 'the spill is archived under its own id')
  const stats = await kernel.call('stats', {})
  assert.equal(stats.body.blocks, 0, 'a spill never counts as a block')
  const page = await kernel.call('search', { query: 'SPILLONLYNEEDLE' })
  assert.equal(page.body.hits.length, 0, 'search only walks blocks, never spills')
})

test('plans the foldable range and names every refusal', async (t) => {
  const { kernel } = fresh(t)
  const nodes = [
    { id: 'sys', role: 'system', kind: 'system/message', turn: 1, bytes: 80, tokens: 20 },
    { id: 'u1', role: 'user', kind: 'user/message', turn: 1, bytes: 2000, tokens: 500 },
    { id: 'a1', role: 'assistant', kind: 'assistant/message', turn: 1, bytes: 2000, tokens: 500 },
    { id: 'u2', role: 'user', kind: 'user/message', turn: 2, bytes: 80, tokens: 20 },
  ]
  const planned = await kernel.call('plan', { protect_messages: 1, min_fold_tokens: 100, nodes })
  assert.equal(planned.body.lower, 1)
  assert.equal(planned.body.upper, 3)
  assert.equal(planned.body.tokens, 1000)
  assert.equal(planned.body.reason, null)

  const small = await kernel.call('plan', { protect_messages: 1, min_fold_tokens: 5000, nodes })
  assert.equal(small.body.reason, 'too_small')

  const headless = await kernel.call('plan', { protect_messages: 1, min_fold_tokens: 100, nodes: nodes.slice(1) })
  assert.equal(headless.body.reason, null)

  const paired = await kernel.call('plan', {
    protect_messages: 1,

    min_fold_tokens: 10,
    nodes: [
      { id: 'u1', role: 'user', turn: 1, bytes: 100, tokens: 100 },
      { id: 'a1', role: 'assistant', turn: 1, bytes: 100, tokens: 100, tool_calls: ['c1', 'c2'] },
      { id: 't1', role: 'tool', turn: 1, bytes: 100, tokens: 100, tool_result: 'c1' },
      { id: 't2', role: 'tool', turn: 1, bytes: 100, tokens: 100, tool_result: 'c2' },
      { id: 'u2', role: 'user', turn: 2, bytes: 100, tokens: 100 },
    ],
  })
  assert.equal(paired.body.reason, null)

  const split = await kernel.call('plan', {
    protect_messages: 1,

    min_fold_tokens: 10,
    nodes: [
      { id: 'u1', role: 'user', turn: 1, bytes: 100, tokens: 100 },
      { id: 'a1', role: 'assistant', turn: 1, bytes: 100, tokens: 100, tool_calls: ['c1', 'c2'] },
      { id: 't1', role: 'tool', turn: 1, bytes: 100, tokens: 100, tool_result: 'c1' },
      { id: 'u2', role: 'user', turn: 2, bytes: 100, tokens: 100 },
    ],
  })
  // The cut backs off to the last answered call instead of splitting the pair.
  assert.equal(split.body.reason, null)
  assert.equal(split.body.upper, 1)

  const empty = await kernel.call('plan', { protect_messages: 1, min_fold_tokens: 10, nodes: [] })
  assert.equal(empty.body.reason, 'empty')
})

test('open_turn decides whether an answered turn is still protected', async (t) => {
  const { kernel } = fresh(t)
  const nodes = [
    { id: 'u1', role: 'user', turn: 1, bytes: 1000, tokens: 250 },
    { id: 'a1', role: 'assistant', turn: 1, bytes: 1000, tokens: 250 },
  ]
  const base = { protect_messages: 0, min_fold_tokens: 100, nodes }
  const settled = await kernel.call('plan', { ...base, open_turn: null })
  assert.deepEqual([settled.body.lower, settled.body.upper], [0, 2], 'no open turn folds the answered turn')
  const open = await kernel.call('plan', { ...base, open_turn: 1 })
  assert.deepEqual([open.body.lower, open.body.upper], [1, 2], 'the open turn keeps its goal')
  const absent = await kernel.call('plan', base)
  assert.deepEqual([absent.body.lower, absent.body.upper], [1, 2], 'a caller that cannot say keeps the safe default')
})

test('a surface too big for the header still plans', async (t) => {
  const { kernel } = fresh(t)
  // 400 tool pairs: the nodes alone are well past the 16-bit header, and a session
  // too long to plan is a session that can never be folded.
  const nodes = [{ id: 'u0', role: 'user', kind: 'user/message', turn: 1, bytes: 100, tokens: 30, source: 'user' }]
  for (let i = 0; i < 400; i += 1) {
    nodes.push({ id: 'a' + i, role: 'assistant', kind: 'assistant/message', turn: 1, bytes: 200, tokens: 50, tool_calls: ['c' + i] })
    nodes.push({ id: 't' + i, role: 'tool', kind: 'tool/result', turn: 1, bytes: 400, tokens: 100, tool_result: 'c' + i })
  }
  const payload = Buffer.from(nodes.map((node) => JSON.stringify(node)).join('\n') + '\n', 'utf8')
  assert.ok(payload.length > 65535)
  const planned = await kernel.call('plan', { protect_messages: 3, min_fold_tokens: 100 }, payload)
  assert.equal(planned.body.reason, null)
  assert.equal(planned.body.lower, 1)
  assert.ok(planned.body.tokens > 0)
})

test('the fold prompt is written by the kernel: rules apart, focus on the directive', async (t) => {
  const { kernel } = fresh(t)
  const en = await kernel.call('prompt.fold', { language: 'English' })
  assert.doesNotMatch(en.body.rules, /Aim for/)
  assert.doesNotMatch(en.body.directive, /PROTECTED/)
  const zh = await kernel.call('prompt.fold', { language: 'Chinese' })
  assert.match(zh.body.rules, /Write in Chinese/)
  const focused = await kernel.call('prompt.fold', { language: 'English', focus: 'the retry policy' })
  // The rules must not vary with the focus: they are the cached half of the request.
  assert.equal(focused.body.rules, en.body.rules)
  assert.match(focused.body.directive, /the retry policy/)
})

test('slims the wide item, keeps the flags and the small item intact', async (t) => {
  const { kernel } = fresh(t)
  const wide = JSON.stringify({ items: Array.from({ length: 400 }, (_, i) => ({ id: i, name: 'row ' + i })) })
  const small = '{"a":1}'
  const payload = Buffer.from(wide + small, 'utf8')
  const items = [
    { id: '0', len: Buffer.byteLength(wide) },
    { id: '1', len: Buffer.byteLength(small) },
  ]
  const out = await kernel.call('slim', { items, threshold_tokens: 200 }, payload)
  const modes = out.body.items.map((item) => item.mode)
  assert.deepEqual(modes, ['lossy', 'none'])
  assert.ok(out.body.after < out.body.before)
  // Only the changed item travels back, and its reported length is its own.
  assert.equal(out.payload.length, out.body.items[0].len)
  assert.match(out.payload.toString('utf8'), /…|more items|chars/)

  const recall = await kernel.call('slim', {
    items: [{ id: '0', len: Buffer.byteLength(wide), is_recall: true }],
    threshold_tokens: 200,
  }, Buffer.from(wide, 'utf8'))
  assert.equal(recall.body.items[0].mode, 'none')
  assert.equal(recall.payload.length, 0)

  const failed = await kernel.call('slim', {
    items: [{ id: '0', len: Buffer.byteLength(wide), exit_code: 1 }],
    threshold_tokens: 200,
  }, Buffer.from(wide, 'utf8'))
  assert.equal(failed.body.items[0].mode, 'none')
})

test('an unknown method keeps its own code', async (t) => {
  const { kernel } = fresh(t)
  await assert.rejects(() => kernel.call('nope', {}), (error) => {
    assert.ok(error instanceof KernelError)
    assert.equal(error.code, 'unknown_method')
    return true
  })
})

test('the binary is looked up again for each spawn', async (t) => {
  const scratch = join(pkg, '_tmp')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'kernel-'))
  let looked = 0
  // A staged copy can be replaced between calls, so the path must be asked for at
  // each spawn instead of being remembered from the first one.
  const kernel = new Kernel({ binary: () => { looked += 1; return binary }, archive: dir })
  t.after(async () => {
    kernel.dispose()
    await new Promise((resolve) => setTimeout(resolve, 50))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  await kernel.call('ping', {})
  assert.equal(looked, 1)
  kernel.child.kill()
  await kernel.call('ping', {})
  assert.equal(looked, 2)
})

test('a kernel that stops answering is killed, and the next call starts a new one', async (t) => {
  // Room for the stand-in process to boot; it never answers anything anyway.
  const kernel = withStub(t, { timeoutMs: 400 })
  await assert.rejects(() => kernel.call('silent', {}), (error) => {
    assert.ok(error instanceof KernelError)
    assert.equal(error.code, 'TIMEOUT')
    return true
  })
  // The wedge is gone, not merely reported: a fresh kernel answers the next call.
  // Give that healthy call room for a process start on a slow machine - the 400 ms
  // above only exists to make the silent call time out quickly.
  kernel.timeoutMs = 5000
  const again = await kernel.call('ping', { tag: 'after-timeout', delay: 0 })
  assert.equal(again.body.seen, 'after-timeout')
})

test('a restarted kernel is a new process, not a closed door', async (t) => {
  const kernel = withStub(t, { timeoutMs: 5000 })
  const first = await kernel.call('ping', { tag: 'old' })
  assert.equal(first.body.seen, 'old')
  const child = kernel.child
  // The whole point of a kernel update: the replaced binary has to be the one that
  // runs next, without restarting the host.
  await kernel.restart()
  assert.equal(kernel.child, undefined)
  assert.equal(child.exitCode !== null || child.signalCode !== null, true)
  const again = await kernel.call('ping', { tag: 'new' })
  assert.equal(again.body.seen, 'new')
})

test('restarting kills the call that was in flight and leaves the kernel usable', async (t) => {
  const kernel = withStub(t, { timeoutMs: 5000 })
  const inFlight = kernel.call('ping', { tag: 'lost', delay: 400 })
  await new Promise((resolve) => setTimeout(resolve, 100))
  // Settles when the child is gone, so a caller that is about to write over the
  // running file can wait instead of racing Windows for the handle.
  await kernel.restart()
  await assert.rejects(inFlight, (error) => {
    assert.equal(error.code, 'EXITED')
    return true
  })
  const again = await kernel.call('ping', { tag: 'after' })
  assert.equal(again.body.seen, 'after')
})

test('restarting a kernel that is not running is a no-op', async (t) => {
  const kernel = withStub(t, { timeoutMs: 5000 })
  await kernel.restart()
  const answered = await kernel.call('ping', { tag: 'first' })
  assert.equal(answered.body.seen, 'first')
})

test('two calls in flight are queued, not interleaved', async (t) => {
  const kernel = withStub(t, { timeoutMs: 5000 })
  const [first, second] = await Promise.all([
    kernel.call('ping', { tag: 'first', delay: 80 }),
    kernel.call('ping', { tag: 'second', delay: 10 }),
  ])
  assert.equal(first.body.seen, 'first')
  assert.equal(second.body.seen, 'second')
  // The stub counts frames waiting when it replies: a queued client never has two.
  assert.equal(first.body.inFlight, 1)
  assert.equal(second.body.inFlight, 1)
})

test('a dead kernel is replaced by the next call', async (t) => {
  const { kernel } = fresh(t)
  await kernel.call('ping', {})
  kernel.child.kill()
  // No pause on purpose: a killed child is not reaped yet, and the next call must
  // start a new kernel rather than write into the dying pipe.
  const again = await kernel.call('ping', {})
  assert.equal(again.body.pong, true)
})

test('plan merges the notes when merge_notes is set', async (t) => {
  const { kernel } = fresh(t)
  // Two checkpoint notes with real turns between and after them, and a newer goal.
  const nodes = [
    { id: 'c1', role: 'user', turn: 1, tokens: 50, checkpoint: true },
    { id: 'a', role: 'user', turn: 2, tokens: 250 },
    { id: 'b', role: 'assistant', turn: 2, tokens: 250 },
    { id: 'c2', role: 'user', turn: 3, tokens: 50, checkpoint: true },
    { id: 'c', role: 'user', turn: 4, tokens: 250 },
    { id: 'd', role: 'assistant', turn: 4, tokens: 250 },
    { id: 'e', role: 'user', turn: 5, tokens: 250 },
    { id: 'f', role: 'assistant', turn: 5, tokens: 250 },
  ]
  const payload = Buffer.from(nodes.map((node) => JSON.stringify(node)).join('\n') + '\n', 'utf8')
  // Default: the span begins after the last note, as a single fold must.
  const single = await kernel.call('plan', { protect_messages: 1, min_fold_tokens: 100 }, payload)
  assert.deepEqual([single.body.lower, single.body.upper], [4, 6])
  // With merge_notes it begins at the first note and swallows them all.
  const merged = await kernel.call('plan', { protect_messages: 1, min_fold_tokens: 100, merge_notes: true }, payload)
  assert.deepEqual([merged.body.lower, merged.body.upper], [0, 6])
})

test('plan does not fold a lone older note when the goal sits between notes', async (t) => {
  const { kernel } = fresh(t)
  // [c1, u, g, c2, x, y]: goal g sits between two notes, so merge cannot reach c2.
  const nodes = [
    { id: 'c1', role: 'user', turn: 1, tokens: 500, checkpoint: true },
    { id: 'u', role: 'user', turn: 2, tokens: 250 },
    { id: 'g', role: 'user', turn: 3, tokens: 250 },
    { id: 'c2', role: 'user', turn: 3, tokens: 50, checkpoint: true },
    { id: 'x', role: 'assistant', turn: 3, tokens: 250 },
    { id: 'y', role: 'assistant', turn: 3, tokens: 250 },
  ]
  const payload = Buffer.from(nodes.map((node) => JSON.stringify(node)).join('\n') + '\n', 'utf8')
  const merged = await kernel.call('plan', { protect_messages: 0, min_fold_tokens: 100, merge_notes: true }, payload)
  const plain = await kernel.call('plan', { protect_messages: 0, min_fold_tokens: 100 }, payload)
  assert.equal(merged.body.lower, plain.body.lower)
  assert.equal(merged.body.upper, plain.body.upper)
  assert.notEqual(merged.body.lower, 0)
})
