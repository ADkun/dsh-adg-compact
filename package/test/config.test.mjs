import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { CONFIG_KEYS, DEFAULTS, buildSchema, buildConfig, clientBlockSource, clientFields } from '../lib/config.mjs'

const clientPath = fileURLToPath(new URL('../client.js', import.meta.url))

function extractBlock() {
  const file = readFileSync(clientPath, 'utf8')
  const BEGIN = '    // <config-fields:begin>'
  const END = '    // <config-fields:end>'
  const b = file.indexOf(BEGIN)
  const e = file.indexOf(END)
  assert.ok(b >= 0 && e > b, 'config-fields markers present in client.js')
  return file.slice(b + BEGIN.length + 1, e - 1)
}

test('the client form block is generated from the descriptor (no hand drift)', () => {
  // Run: node scripts/gen-config-fields.mjs  after changing a config key.
  assert.equal(extractBlock(), clientBlockSource())
})

test('DEFAULTS is derived one value per key', () => {
  assert.equal(CONFIG_KEYS.length, 22)
  assert.deepEqual(Object.keys(DEFAULTS).sort(), CONFIG_KEYS.map((k) => k.key).sort())
  assert.equal(DEFAULTS.growthRatio, 0.5)
  assert.equal(DEFAULTS.growthCeiling, 500000)
  assert.equal(DEFAULTS.softGrowthRatio, 0.1)
  assert.equal(DEFAULTS.softGrowthCeiling, 100000)
  assert.equal(DEFAULTS.minFoldTokens, 8000)
  assert.equal(DEFAULTS.retainRatio, 0.16)
})

test('buildConfig returns every key at its default, with the right type', () => {
  const cfg = buildConfig({})
  for (const k of CONFIG_KEYS) assert.equal(cfg[k.key], k.default, k.key)
  assert.equal(typeof cfg.enabled, 'boolean')
  assert.equal(typeof cfg.growthRatio, 'number')
  assert.equal(typeof cfg.slimSpillSkipTools, 'string')
})

test('buildConfig clamps and coerces exactly as before', () => {
  assert.equal(buildConfig({ growthCeiling: 500 }).growthCeiling, 500000) // below the floor -> default
  assert.equal(buildConfig({ growthCeiling: 2000.9 }).growthCeiling, 2000) // floored
  assert.equal(buildConfig({ protectMessages: 'x' }).protectMessages, 0) // not a number -> default
  assert.equal(buildConfig({ growthRatio: 1.5 }).growthRatio, 0.5) // share out of range -> default
  assert.equal(buildConfig({ slimSpillSkipTools: '  read  ' }).slimSpillSkipTools, '  read  ') // kept verbatim
  assert.equal(buildConfig({ summaryEffort: 'HIGH' }).summaryEffort, 'high') // lowercased
  assert.equal(buildConfig({ summaryModel: '  m/x ' }).summaryModel, 'm/x') // trimmed
})

test('a live getter entry is read through', () => {
  assert.equal(buildConfig({ growthCeiling: { get: () => 123456 } }).growthCeiling, 123456)
})

test('the schemastery schema mirrors the descriptor bounds', () => {
  const shape = {}
  const mk = (type) => {
    const o = { type }
    o.min = (m) => { o._min = m; return o }
    o.max = (m) => { o._max = m; return o }
    o.default = (d) => { o._def = d; return o }
    o.volatile = () => { o._v = true; return o }
    return o
  }
  const z = { boolean: () => mk('boolean'), number: () => mk('number'), string: () => mk('string'), object: (s) => { Object.assign(shape, s); return { dict: s } } }
  buildSchema(z)
  for (const k of CONFIG_KEYS) {
    const t = shape[k.key]
    assert.ok(t, k.key + ' present in schema')
    const wantType = k.kind === 'bool' ? 'boolean' : k.kind === 'number' || k.kind === 'percent' ? 'number' : 'string'
    assert.equal(t.type, wantType, k.key + ' type')
    assert.equal(t._def, k.default, k.key + ' default')
    if (k.kind === 'number' || k.kind === 'percent') assert.equal(t._min, k.min, k.key + ' min')
    if (k.kind === 'percent') assert.equal(t._max, k.max, k.key + ' max')
  }
})

test('the form field list covers exactly the descriptor keys', () => {
  assert.deepEqual(clientFields().map((f) => f.key).sort(), CONFIG_KEYS.map((k) => k.key).sort())
})
