import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { CONFIG_KEYS, DEFAULTS, buildSchema, buildConfig, clientBlockSource, clientFields, clientGroups } from '../lib/config.mjs'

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
  assert.equal(CONFIG_KEYS.length, 33)
  assert.deepEqual(Object.keys(DEFAULTS).sort(), CONFIG_KEYS.map((k) => k.key).sort())
  assert.equal(DEFAULTS.softGrowthRatio, 0.3)
  assert.equal(DEFAULTS.softGrowthCeiling, 80000)
  assert.equal(DEFAULTS.minFoldTokens, 8000)
  assert.equal(DEFAULTS.slimThresholdTokens, 8192)
  assert.equal(DEFAULTS.retainRatio, 0.16)
  assert.equal(DEFAULTS.halfForcedRatio, 0.6)
  assert.equal(DEFAULTS.halfForcedCeiling, 300000)
  assert.equal(DEFAULTS.slimSkipTools, '')
  assert.equal(DEFAULTS.idleFoldMode, 'off')
  assert.equal(DEFAULTS.idleFoldAfterMinutes, 0)
  assert.equal(DEFAULTS.idleFoldWarmTrigger, 'session')
  assert.equal(DEFAULTS.idleFoldIncludeSubagents, false)
  assert.equal(DEFAULTS.summaryEffort, 'minimal')
  assert.equal(DEFAULTS.reinjectSkills, true)
  assert.equal(DEFAULTS.reinjectUserSkills, true)
  assert.equal(DEFAULTS.reinjectModelSkills, true)
  assert.equal(DEFAULTS.reinjectSkillsMax, 0)
  assert.equal(DEFAULTS.reinjectSkillsBlocklist, '')
})

test('the knobs nobody touches by default live in the advanced group', () => {
  const groups = Object.fromEntries(clientGroups().map((group) => [group.label, group.fields.map((field) => field.key)]))
  assert.deepEqual(groups.advanced, ['protectMessages', 'noticeStep', 'thresholdRatio', 'retainRatio', 'instructionDiff', 'instructionResyncEvery'])
  // The half-forced rung is a normal folding knob, next to the thresholds it works with.
  assert.deepEqual(groups.folding, ['minFoldTokens', 'softGrowthRatio', 'softGrowthCeiling', 'halfForcedRatio', 'halfForcedCeiling', 'forceFoldAt', 'noteLanguage', 'summaryBudgetPercent'])
  assert.deepEqual(groups.idle, ['idleFoldMode', 'idleFoldAfterMinutes', 'idleFoldWarmTrigger', 'idleFoldIncludeSubagents', 'summaryModel', 'summaryEffort'])
  assert.ok(!groups.folding.includes('noticeStep'), 'the re-remind step left the folding group')
  assert.ok(!groups.folding.includes('retainRatio'), 'the retained tail share left the folding group')
  assert.ok(!groups.folding.includes('thresholdRatio'), 'the compaction-engine threshold moved to advanced')
  // The two exemption lists sit together, and the wider one comes first.
  assert.deepEqual(groups.slimming, ['slimThresholdTokens', 'slimSkipTools', 'slimSpillSkipTools', 'contextLines'])
  // The re-injection block: a master switch, the two categories, and the cap.
  assert.deepEqual(groups.skill, ['reinjectSkills', 'reinjectUserSkills', 'reinjectModelSkills', 'reinjectSkillsMax', 'reinjectSkillsBlocklist'])
})

test('the settings groups read in the order the form shows them', () => {
  // Re-injection sits right after folding - it is what happens to the request after
  // every fold; slimming is a separate mechanism and follows it.
  assert.deepEqual(clientGroups().map((group) => group.label), ['folding', 'skill', 'slimming', 'idle', 'storage', 'advanced'])
})

test('buildConfig returns every key at its default, with the right type', () => {
  const cfg = buildConfig({})
  for (const k of CONFIG_KEYS) assert.equal(cfg[k.key], k.default, k.key)
  assert.equal(typeof cfg.enabled, 'boolean')
  assert.equal(typeof cfg.softGrowthRatio, 'number')
  assert.equal(typeof cfg.slimSpillSkipTools, 'string')
  assert.equal(typeof cfg.slimSkipTools, 'string')
})

test('buildConfig clamps and coerces exactly as before', () => {
  assert.equal(buildConfig({ softGrowthCeiling: 500 }).softGrowthCeiling, 80000) // below the floor -> default
  assert.equal(buildConfig({ softGrowthCeiling: 2000.9 }).softGrowthCeiling, 2000) // floored
  assert.equal(buildConfig({ protectMessages: 'x' }).protectMessages, 0) // not a number -> default
  assert.equal(buildConfig({ softGrowthRatio: 1.5 }).softGrowthRatio, 0.3) // share out of range -> default
  assert.equal(buildConfig({ softGrowthRatio: 0 }).softGrowthRatio, 0) // 0 = soft reminder off
  assert.equal(buildConfig({ slimSpillSkipTools: '  read  ' }).slimSpillSkipTools, '  read  ') // kept verbatim
  assert.equal(buildConfig({ summaryEffort: 'HIGH' }).summaryEffort, 'high') // lowercased
  assert.equal(buildConfig({}).summaryEffort, 'minimal')
  assert.equal(buildConfig({ summaryEffort: '' }).summaryEffort, '', 'an explicit follow-the-session stays empty')
  assert.equal(buildConfig({ summaryModel: '  m/x ' }).summaryModel, 'm/x') // trimmed
  // The old single number is read in place: > 0 means cold mode with those minutes.
  assert.equal(buildConfig({ coldCompactAfterMinutes: 15 }).idleFoldMode, 'cold')
  assert.equal(buildConfig({ coldCompactAfterMinutes: 15 }).idleFoldAfterMinutes, 15)
  assert.equal(buildConfig({ idleFoldMode: 'off', coldCompactAfterMinutes: 15 }).idleFoldMode, 'off')
  assert.equal(buildConfig({ idleFoldMode: 'WARM', idleFoldAfterMinutes: 7 }).idleFoldMode, 'warm')
  assert.equal(buildConfig({ idleFoldMode: 'warm', idleFoldAfterMinutes: 0 }).idleFoldAfterMinutes, 0)
  // The warm fold's launcher: a free-form value is not a launcher, so it falls back
  // to the session launcher (the default) rather than to an empty string.
  assert.equal(buildConfig({}).idleFoldWarmTrigger, 'session')
  assert.equal(buildConfig({ idleFoldWarmTrigger: 'DIRECT' }).idleFoldWarmTrigger, 'direct')
  assert.equal(buildConfig({ idleFoldWarmTrigger: 'plugin' }).idleFoldWarmTrigger, 'session')
})

test('a live getter entry is read through', () => {
  assert.equal(buildConfig({ softGrowthCeiling: { get: () => 123456 } }).softGrowthCeiling, 123456)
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
  const z = { boolean: () => mk('boolean'), number: () => mk('number'), string: () => mk('string'), union: () => mk('union'), object: (s) => { Object.assign(shape, s); return { dict: s } } }
  buildSchema(z)
  for (const k of CONFIG_KEYS) {
    const t = shape[k.key]
    assert.ok(t, k.key + ' present in schema')
    const wantType = k.kind === 'bool' ? 'boolean' : k.kind === 'number' || k.kind === 'percent' ? 'number' : k.kind === 'choice' ? 'union' : 'string'
    assert.equal(t.type, wantType, k.key + ' type')
    if (k.optional || k.noSchemaDefault) assert.equal(t._def, undefined, k.key + ' has no schema default')
    else assert.equal(t._def, k.default, k.key + ' default')
    if (k.kind === 'number' || k.kind === 'percent') assert.equal(t._min, k.min, k.key + ' min')
    if (k.kind === 'percent') assert.equal(t._max, k.max, k.key + ' max')
  }
  // A validated old config must still reach the legacy key: schemastery turns a
  // .default() into a getter reading 'off', which would mask coldCompactAfterMinutes.
  assert.equal(shape.idleFoldMode._def, undefined, 'idleFoldMode is absent from the validated object so the legacy key can decide')
})

test('a schema-validated old config still migrates the legacy cold minutes', () => {
  // The real schemastery (not the fake above) materialises every .default() as a
  // live getter. This is the regression that made a validated old config read off.
  const z = createRequire(new URL('../package.json', import.meta.url))('@deepseek-ai/schemastery')
  const schema = buildSchema(z)
  const old = buildConfig(schema['~standard'].validate({ coldCompactAfterMinutes: 15 }).value)
  assert.equal(old.idleFoldMode, 'cold')
  assert.equal(old.idleFoldAfterMinutes, 15)
  const chosen = buildConfig(schema['~standard'].validate({ coldCompactAfterMinutes: 15, idleFoldMode: 'warm', idleFoldAfterMinutes: 30 }).value)
  assert.equal(chosen.idleFoldMode, 'warm', 'an explicitly chosen mode still wins over the legacy key')
  assert.equal(chosen.idleFoldAfterMinutes, 30)
})

test('the form field list covers exactly the descriptor keys', () => {
  assert.deepEqual(clientFields().map((f) => f.key).sort(), CONFIG_KEYS.filter((k) => !k.legacy).map((k) => k.key).sort())
  // Every field carries its display-unit default: the restore button fills the
  // form with these, so a drifted default would restore the wrong numbers.
  const fields = Object.fromEntries(clientFields().map((f) => [f.key, f]))
  assert.equal(fields.enabled.default, true)
  assert.equal(fields.minFoldTokens.default, '8000')
  assert.equal(fields.retainRatio.default, '16')
  assert.equal(fields.softGrowthRatio.min, 0)
  assert.equal(fields.softGrowthRatio.default, '30')
  assert.equal(fields.halfForcedRatio.default, '60')
  assert.equal(fields.halfForcedCeiling.default, '300000')
  assert.equal(fields.forceFoldAt.default, '80')
  assert.equal(fields.slimSpillSkipTools.default, 'read, glob')
  assert.equal(fields.slimThresholdTokens.default, '8192')
  assert.equal(fields.slimSkipTools.default, '')
  assert.equal(fields.idleFoldWarmTrigger.default, 'session')
  assert.equal(fields.summaryEffort.default, 'minimal')
  for (const f of clientFields()) {
    if (f.optional) { assert.equal(f.default, '', f.key + ' is an empty box, not a zero'); continue }
    if (f.kind === 'percent') assert.match(String(f.default), /^\d+(\.\d{1,2})?$/, f.key + ' shows the stored share in percent, to two decimals at most')
    else if (f.kind === 'bool') assert.equal(typeof f.default, 'boolean', f.key + ' stays boolean')
    else assert.equal(typeof f.default, 'string', f.key + ' arrives as the input would hold it')
  }
  // A default the form itself would refuse is worse than none: restore would fill
  // a box that save then rejects, leaving the user with no way to keep it.
  for (const f of clientFields()) {
    if (f.min === undefined || f.optional) continue
    const shown = Number(f.default)
    const top = f.kind === 'percent' ? 100 : Infinity
    assert.ok(Number.isFinite(shown) && shown >= f.min && shown <= top, f.key + ' default sits inside what the form accepts')
    if (f.kind === 'number') assert.ok(Number.isInteger(shown), f.key + ' default is a whole number')
  }
})
