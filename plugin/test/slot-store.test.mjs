import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Kernel } from '../lib/kernel.mjs'
import { createSlotStore } from '../lib/slot-store.mjs'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const binary = join(pkg, '..', 'target', 'release', process.platform === 'win32' ? 'adgc.exe' : 'adgc')

function fresh(t) {
  const scratch = join(pkg, '_tmp')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'slot-store-'))
  const kernel = new Kernel({ binary, archive: dir })
  t.after(async () => {
    kernel.dispose()
    await new Promise((resolve) => setTimeout(resolve, 50))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return kernel
}

/** A kernel whose next calls answer with the replies handed in, recording every call. */
function kernelOf(...replies) {
  const calls = []
  return {
    calls,
    async call(method, fields, payload) {
      calls.push({ method, fields, payload })
      const next = replies.shift()
      if (next instanceof Error) throw next
      return next
    },
  }
}

test('one slot store reads the header, the payload and a missing row the same way', async () => {
  const kernel = kernelOf(
    { body: { found: true, value: '{"muted":["a"]}' }, payload: Buffer.alloc(0) },
    { body: { found: true, value_in_payload: true }, payload: Buffer.from('{"text":"a long stash"}') },
    { body: { found: false }, payload: Buffer.alloc(0) },
    { body: { found: true, value: '{not json' }, payload: Buffer.alloc(0) },
  )
  const store = createSlotStore(kernel, 'skills', { clearable: true })

  assert.deepEqual(await store.load('s1'), { muted: ['a'] })
  assert.deepEqual(await store.load({ id: 's1' }), { text: 'a long stash' }, 'a Session object is the same key as its id')
  assert.equal(await store.load('s1'), null, 'a missing row is null, not an empty object')
  assert.equal(await store.load('s1'), null, 'a row that will not decode is null, not a throw')
  assert.deepEqual(kernel.calls.map((call) => call.fields), [
    { session: 's1', slot: 'skills' },
    { session: 's1', slot: 'skills' },
    { session: 's1', slot: 'skills' },
    { session: 's1', slot: 'skills' },
  ])
})

test('the growth slot is raw text, so its bytes are not quoted', async () => {
  const kernel = kernelOf(
    { body: { saved: true }, payload: Buffer.alloc(0) },
    { body: { found: true, value: '{"tokens":100}' }, payload: Buffer.alloc(0) },
    { body: { found: false }, payload: Buffer.alloc(0) },
  )
  const store = createSlotStore(kernel, 'growth', { text: true })

  assert.equal(await store.save('s1', '{"tokens":100}'), true)
  assert.equal(kernel.calls[0].payload.toString('utf8'), '{"tokens":100}', 'text goes to the kernel byte for byte')
  assert.deepEqual(kernel.calls[0].fields, { session: 's1', slot: 'growth' })
  assert.equal(await store.load('s1'), '{"tokens":100}')
  assert.equal(await store.load('s1'), null)
})

test('one list reads every row newest first and skips a row it cannot decode', async () => {
  const kernel = kernelOf({
    body: {
      items: [
        { session: 'new', value: '{"folds":2}' },
        { session: 'bad', value: '{oops' },
        null,
        { session: '', value: '{}' },
        { session: 'old', value: '{"folds":1}' },
      ],
    },
    payload: Buffer.alloc(0),
  })
  const store = createSlotStore(kernel, 'stats')

  assert.deepEqual(await store.loadAll(), [
    { session: 'new', record: { folds: 2 } },
    { session: 'old', record: { folds: 1 } },
  ])
  assert.deepEqual(kernel.calls[0].fields, { slot: 'stats' }, 'one bulk call names the slot once')
})

test('only the stash and skills slots may be cleared, and a clear names the row', async () => {
  const kernel = kernelOf({ body: { deleted: true }, payload: Buffer.alloc(0) })
  const store = createSlotStore(kernel, 'stash', { clearable: true })
  assert.equal(await store.clear({ id: 's1' }), true)
  assert.deepEqual(kernel.calls[0], { method: 'state.delete', fields: { session: 's1', slot: 'stash' }, payload: undefined })

  const stats = createSlotStore(kernelOf(), 'stats')
  await assert.rejects(() => stats.clear('s1'), /the stats slot cannot be deleted/)
  assert.equal(kernel.calls.length, 1, 'a non-deletable slot never reaches the kernel')
})

test('an unnamed session reads and writes nothing, and a kernel failure reaches the caller', async () => {
  const idle = kernelOf()
  const store = createSlotStore(idle, 'idle')
  assert.equal(await store.load(''), null)
  assert.equal(await store.save({}, { at: 1 }), false)
  assert.equal(idle.calls.length, 0, 'no session id means no kernel call')

  const failing = kernelOf(new Error('kernel down'), new Error('kernel down'), new Error('kernel down'))
  const broken = createSlotStore(failing, 'stash', { clearable: true })
  await assert.rejects(() => broken.load('s1'), /kernel down/, 'a load failure is not read as "no row"')
  await assert.rejects(() => broken.loadAll(), /kernel down/)
  await assert.rejects(() => broken.save('s1', { text: 'x' }), /kernel down/)
})

test('the store round-trips every real slot without one clobbering another', async (t) => {
  const kernel = fresh(t)

  const skills = createSlotStore(kernel, 'skills', { clearable: true })
  await skills.save('s1', { muted: ['a'] })
  assert.deepEqual(await skills.load('s1'), { muted: ['a'] })
  await skills.clear('s1')
  assert.equal(await skills.load('s1'), null, 'an emptied mute set leaves no row behind')

  const stash = createSlotStore(kernel, 'stash', { clearable: true })
  const long = 'x'.repeat(40000)
  await stash.save('s1', { text: long })
  assert.equal((await stash.load('s1')).text.length, long.length, 'a long stash comes back through the payload')
  await stash.clear('s1')
  assert.equal(await stash.load('s1'), null)

  const growth = createSlotStore(kernel, 'growth', { text: true })
  await growth.save('s1', '{"tokens":100}')
  assert.equal(await growth.load('s1'), '{"tokens":100}', 'the growth baseline stays raw text')

  const stats = createSlotStore(kernel, 'stats')
  await stats.save('s1', { folds: 2 })
  const idle = createSlotStore(kernel, 'idle')
  await idle.save('s1', { actual: 20 })

  assert.deepEqual((await stats.loadAll()).find((row) => row.session === 's1').record, { folds: 2 })
  assert.deepEqual((await idle.loadAll()).find((row) => row.session === 's1').record, { actual: 20 })
  assert.equal(await growth.load('s1'), '{"tokens":100}', 'writing stats or idle never touches the growth baseline')
  await assert.rejects(() => stats.clear('s1'), /the stats slot cannot be deleted/, 'the kernel only consumes stash and skills')
})
