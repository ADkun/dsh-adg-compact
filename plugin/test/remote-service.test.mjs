import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { defineRemoteService, REMOTE_METHODS_PROPERTY } from '../lib/remote-service.mjs'
import { NEWS_SERVICE_KEY, createFoldNews, registerNewsService } from '../lib/news-service.mjs'
import { STATS_SERVICE_KEY, createSessionStats, registerStatsService } from '../lib/stats-service.mjs'
import { CLEANUP_SERVICE_KEY, registerCleanupService } from '../lib/cleanup-service.mjs'
import { SKILLS_SERVICE_KEY, registerSkillsService } from '../lib/skills-service.mjs'
import { IDLE_SERVICE_KEY, createIdleWarnings, registerIdleService } from '../lib/idle-warning.mjs'
import { SKILL_MUTE_SERVICE_KEY, registerSkillMuteService } from '../lib/skill-mute.mjs'
import { UPDATE_SERVICE_KEY, registerUpdateService } from '../lib/update-service.mjs'
import { HEALTH_SERVICE_KEY } from '../lib/health.mjs'
import { registerHealthService } from '../lib/health-service.mjs'

const descriptorOf = (service) => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(service), REMOTE_METHODS_PROPERTY)?.value

test('defineRemoteService owns the descriptor and the typertRemote marker', () => {
  class FakeService { latest() { return { ok: true } } }
  const register = defineRemoteService({ key: 'adgcFake', Service: FakeService, methods: ['latest'] })
  const provided = {}
  const reports = []
  const dispose = register({
    provide(key, value) { provided[key] = value; return () => {} },
  }, { onResult: (ok, error) => reports.push([ok, error]) })
  assert.equal(typeof dispose, 'function')
  const service = provided.adgcFake
  assert.equal(service instanceof FakeService, true)
  assert.deepEqual(reports, [[true, undefined]])
  assert.equal(service.typertRemote.serviceKey, 'adgcFake')
  assert.equal(service.typertRemote.namespace, 'adgcFake')
  assert.deepEqual(descriptorOf(service).methods.map((entry) => entry.method), ['latest'])
  assert.equal(descriptorOf(service).methods[0].invocation.kind, 'direct')
})

test('defineRemoteService reports an absent Gateway without throwing', () => {
  class FakeService {}
  const register = defineRemoteService({ key: 'adgcFake', Service: FakeService, methods: ['latest'] })
  const reports = []
  const dispose = register({}, { onResult: (ok, error) => reports.push([ok, error]) })
  assert.equal(typeof dispose, 'function')
  assert.deepEqual(reports, [[false, 'ctx.provide: absent']])
})

test('defineRemoteService reports a failed provide once, with the label and the cause', () => {
  class FakeService {}
  const register = defineRemoteService({ key: 'adgcFake', Service: FakeService, methods: ['latest'] })
  const reports = []
  const logs = []
  const dispose = register({
    provide() { throw new Error('boom') },
  }, { onResult: (ok, error) => reports.push([ok, error]), log: (line) => logs.push(line) })
  assert.equal(typeof dispose, 'function')
  assert.deepEqual(reports, [[false, 'boom']])
  assert.deepEqual(logs, ['fake service not registered: boom'])
})

test('defineRemoteService builds with the caller context and options', () => {
  class FakeService { constructor(value) { this.value = value } }
  const ctx = { provide() { return () => {} } }
  let seen
  const register = defineRemoteService({
    key: 'adgcFake',
    Service: FakeService,
    methods: ['latest'],
    build: (options, received) => {
      seen = [options, received]
      return new FakeService(options.value)
    },
  })
  register(ctx, { value: 7, log: () => {} })
  assert.equal(seen[0].value, 7)
  assert.equal(seen[1], ctx)
})

test('every converted service registers the wire methods the client mounts', () => {
  const cases = [
    { name: 'update', register: registerUpdateService, key: UPDATE_SERVICE_KEY, methods: ['status', 'checkUpdate', 'downloadCore', 'installUpdate'], options: { packageDir: process.cwd(), binDir: process.cwd(), binary: () => ({ path: '' }), restartKernel: () => {} } },
    { name: 'news', register: registerNewsService, key: NEWS_SERVICE_KEY, methods: ['latest'], options: { news: createFoldNews() } },
    { name: 'stats', register: registerStatsService, key: STATS_SERVICE_KEY, methods: ['latest'], options: { stats: createSessionStats({}) } },
    { name: 'cleanup', register: registerCleanupService, key: CLEANUP_SERVICE_KEY, methods: ['run'], options: { cleanup: { run: async () => ({}) } } },
    { name: 'health', register: registerHealthService, key: HEALTH_SERVICE_KEY, methods: ['snapshot', 'refresh'], options: { health: {}, packageDir: process.cwd(), reportPath: '' } },
    { name: 'idle', register: registerIdleService, key: IDLE_SERVICE_KEY, methods: ['latest', 'dismiss'], options: { warnings: createIdleWarnings() } },
    { name: 'skills', register: registerSkillsService, key: SKILLS_SERVICE_KEY, methods: ['list'], options: { read: async () => ({ skills: [] }) } },
    { name: 'skill-mute', register: registerSkillMuteService, key: SKILL_MUTE_SERVICE_KEY, methods: ['plan', 'mute', 'clear', 'drop', 'undrop'], options: { sessions: new Map(), mutes: { rules: async () => ({ muted: new Set(), dropped: new Map() }), set: async () => {}, clear: async () => {} }, plan: async () => ({ rows: [] }) } },
  ]
  for (const item of cases) {
    const provided = {}
    item.register({ provide(key, service) { provided[key] = service; return () => {} } }, Object.assign({ log: () => {} }, item.options))
    const service = provided[item.key]
    assert.ok(service, item.name + ' must publish its service')
    assert.deepEqual(descriptorOf(service).methods.map((entry) => entry.method), item.methods, item.name + ' wire methods')
    assert.equal(service.typertRemote.serviceKey, item.key, item.name + ' typertRemote')
  }
})

test('defineRemoteService reports a throwing or empty build instead of letting it escape', () => {
  class FakeService {}
  const reports = []
  const logs = []
  const options = { onResult: (ok, error) => reports.push([ok, error]), log: (line) => logs.push(line) }
  const throwing = defineRemoteService({ key: 'adgcFake', Service: FakeService, methods: ['latest'], build() { throw new Error('no service') } })
  throwing({ provide() { return () => {} } }, options)
  const empty = defineRemoteService({ key: 'adgcFake', Service: FakeService, methods: ['latest'], build() { return undefined } })
  empty({ provide() { return () => {} } }, options)
  assert.deepEqual(reports, [[false, 'no service'], [false, 'defineRemoteService: build returned no service']])
  assert.deepEqual(logs, ['fake service not registered: no service', 'fake service not registered: defineRemoteService: build returned no service'])
})

test('every Remote service module is written through the one seam', () => {
  const files = [
    'health-service.mjs', 'update-service.mjs', 'news-service.mjs', 'stats-service.mjs',
    'cleanup-service.mjs', 'skills-service.mjs', 'idle-warning.mjs', 'skill-mute.mjs',
  ]
  for (const file of files) {
    const source = readFileSync(new URL('../lib/' + file, import.meta.url), 'utf8')
    assert.match(source, /defineRemoteService\(/, file + ' must use the seam')
    assert.doesNotMatch(source, /@deepseek-ai\/dsh-typert-protocol\/remote-methods/, file + ' must not write the wire descriptor')
    assert.doesNotMatch(source, /this\.typertRemote\s*=/, file + ' must not write the typertRemote marker')
  }
})