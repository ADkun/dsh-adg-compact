import test from 'node:test'
import assert from 'node:assert/strict'
import { SKILLS_SERVICE_KEY } from '../lib/skills-service.mjs'
import { SKILL_RELEASE_SERVICE_KEY } from '../lib/skill-release.mjs'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply } from '../index.js'
import {
  CHECKS,
  CONTRACTS,
  TESTED_DSH,
  clientItems,
  clientSeatsExpect,
  createHealth,
  hostServicesExpect,
  judgeHostVersion,
  mergedSnapshot,
  parseFindings,
  renderReport,
  runSelftest,
  satisfiesRange,
  seatKey,
  selftestArgv,
  summarize,
  writeReport,
} from '../lib/health.mjs'
import { HEALTH_SERVICE_KEY } from '../lib/health.mjs'
import { registerHealthService } from '../lib/health-service.mjs'
import { CLEANUP_SERVICE_KEY } from '../lib/cleanup-service.mjs'
import { NEWS_SERVICE_KEY } from '../lib/news-service.mjs'
import { STATS_SERVICE_KEY } from '../lib/stats-service.mjs'
import { IDLE_SERVICE_KEY } from '../lib/idle-warning.mjs'
import { UPDATE_SERVICE_KEY } from '../lib/update-service.mjs'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(pkg, '_tmp')

function scratchDir(t, label) {
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, label))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  return dir
}

/** A host-shaped context: enough for the probe's reads and for one apply. */
function fakeContext(services = {}) {
  const handlers = new Map()
  const provided = {}
  const disposers = []
  const ctx = {
    logger: { debug() {} },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    tools: { register: () => () => {} },
    on(event, handler) {
      handlers.set(event, handler)
    },
    get(key) {
      return services[key]
    },
    provide(key, service) {
      provided[key] = service
      return () => { delete provided[key] }
    },
    inject(deps, callback) {
      const names = Array.isArray(deps) ? deps : Object.keys(deps)
      if (names.some((key) => services[key] === undefined)) return
      callback(ctx)
    },
  }
  return { ctx, provided, handlers, disposeAll: () => { for (const dispose of disposers.splice(0).reverse()) dispose() } }
}

/** A probe with the environment-dependent parts named by the test. */
function probe(options = {}) {
  const health = createHealth(Object.assign({
    packageDir: pkg,
    binDir: join(pkg, '_tmp', 'bin'),
    archiveDir: join(pkg, '_tmp', 'archive'),
    reportPath: join(pkg, '_tmp', 'health-report.md'),
    ctx: fakeContext({ tokenMeter: { measure() {}, contextPressure() {} }, llm: { stream() {}, resolveModelInfo() {} }, pluginManager: { listBundles() {} } }).ctx,
    binary: () => ({ present: true, path: 'C:/bin/adgc.exe', source: 'downloaded' }),
    hostVersion: () => TESTED_DSH,
    selftest: async () => ({ ok: true, code: 0, error: '' }),
    localStatus: () => ({ kernel: { present: true, path: 'C:/bin/adgc.exe', source: 'downloaded', version: '0.24.0', expected: '0.24.0', state: 'ready', fix: 'none' } }),
    log: () => {},
  }, options))
  // The form being there is the normal case; the tests that care say otherwise.
  health.config(true, [])
  return health
}

/** Every record the host side can fill, so a test can leave exactly one item open. */
function seedEverything(health) {
  for (const name of CONTRACTS.tools) health.tool(name, '')
  for (const name of CONTRACTS.events) health.touch(name)
  health.commandsInjected()
  for (const name of CONTRACTS.commands) health.command(name, '')
  for (const key of CONTRACTS.hostRemotes) health.remote(key, '')
  health.compaction({ seam: true, registered: true })
}

function statusOf(snapshot, id) {
  const item = snapshot.items.find((entry) => entry.id === id)
  return item ? item.status : 'missing'
}

function detailOf(snapshot, id) {
  const item = snapshot.items.find((entry) => entry.id === id)
  return item ? item.detail : ''
}

// ------------------------------------------------------------- the manifest

test('the checklist names each contract once, and the service keys are the ones shipped', () => {
  const ids = CHECKS.map((check) => check.id)
  assert.equal(new Set(ids).size, ids.length, 'check ids are unique')
  assert.equal(ids.length, 13)
  for (const check of CHECKS) {
    assert.ok(check.title && check.expect && check.loses && check.fix, check.id + ' needs title / expect / loses / fix')
    assert.ok(check.side === 'host' || check.side === 'client', check.id + ' needs a side')
  }
  // The two core items are the two whose absence stops the plugin working at all.
  assert.deepEqual(CHECKS.filter((check) => check.core).map((check) => check.id), ['tools', 'kernel'])
  // The manifest is the single source: the names it expects are the names the
  // services publish, so a rename on either side is a failing test, not silence.
  assert.deepEqual([...CONTRACTS.hostRemotes], [UPDATE_SERVICE_KEY, NEWS_SERVICE_KEY, STATS_SERVICE_KEY, CLEANUP_SERVICE_KEY, IDLE_SERVICE_KEY, SKILLS_SERVICE_KEY, SKILL_RELEASE_SERVICE_KEY])
  assert.deepEqual([...CONTRACTS.clientRemotes], [UPDATE_SERVICE_KEY, NEWS_SERVICE_KEY, STATS_SERVICE_KEY, CLEANUP_SERVICE_KEY, HEALTH_SERVICE_KEY, IDLE_SERVICE_KEY, SKILLS_SERVICE_KEY, SKILL_RELEASE_SERVICE_KEY])
  assert.equal(CONTRACTS.compactionPackage, '@deepseek-ai/dsh-compaction')
  assert.equal(CONTRACTS.clientSeats.length, 9)
  assert.equal(new Set(CONTRACTS.clientSeats.map(seatKey)).size, 9, 'seat keys are unique')
})

test('the checklist prose is generated from the contracts, so a renamed or dropped name cannot hide', () => {
  const expectOf = (id) => CHECKS.find((check) => check.id === id).expect
  for (const name of CONTRACTS.tools) assert.ok(expectOf('tools').includes(name), 'tools prose names ' + name)
  assert.ok(expectOf('tools').includes(CONTRACTS.tools.length + ' 个注册调用'))
  for (const name of CONTRACTS.events) assert.ok(expectOf('events').includes(name), 'events prose names ' + name)
  for (const name of CONTRACTS.commands) assert.ok(expectOf('commands').includes('/' + name), 'commands prose names /' + name)
  for (const row of CONTRACTS.hostServices) {
    assert.ok(expectOf('services').includes('ctx.get("' + row.name + '")'), 'services prose names ' + row.name)
    for (const method of row.methods) {
      const named = method.name + (method.required ? '' : '（可选）')
      assert.ok(expectOf('services').includes(named), 'services prose names ' + row.name + '.' + named)
    }
  }
  // The optional method the prose used to forget: it is in the row, so it is in the prose.
  assert.match(expectOf('services'), /llm.*resolveModelInfo（可选）/)
  const seats = expectOf('clientSlots')
  assert.ok(seats.includes(new Set(CONTRACTS.clientSeats.map((seat) => seat.slot)).size + ' 个槽位、' + CONTRACTS.clientSeats.length + ' 个座位'))
  for (const seat of CONTRACTS.clientSeats) assert.ok(seats.includes(seat.id), 'clientSlots prose names ' + seat.id)
  // Whole sentences, not only a membership check: an old name left beside the new
  // one would pass includes() and still be a second, stale manifest.
  assert.equal(expectOf('services'), hostServicesExpect(CONTRACTS.hostServices))
  assert.equal(seats, clientSeatsExpect(CONTRACTS.clientSeats))
})

test('one host-service table feeds the probe and its prose, and the probe roster is the checklist', () => {
  const optional = CONTRACTS.hostServices.flatMap((row) => row.methods.filter((method) => !method.required).map((method) => row.name + '.' + method.name))
  assert.deepEqual(optional, ['llm.resolveModelInfo'], 'only resolveModelInfo is optional, and it is declared once')
  const complete = probe().light()
  assert.equal(statusOf(complete, 'services'), 'ok')
  assert.match(detailOf(complete, 'services'), /llm: stream ok, resolveModelInfo ok/)
  // A missing optional method is named in the detail but does not degrade the item.
  const bare = probe({ ctx: fakeContext({ tokenMeter: { measure() {}, contextPressure() {} }, llm: { stream() {} }, pluginManager: { listBundles() {} } }).ctx }).light()
  assert.equal(statusOf(bare, 'services'), 'ok')
  assert.match(detailOf(bare, 'services'), /llm: stream ok, resolveModelInfo optional missing/)
  // Every host item came from a probe, in checklist order: a host check without one says so.
  for (const entry of complete.items) assert.doesNotMatch(entry.detail, /no probe/, entry.id + ' has a probe')
  assert.deepEqual(complete.items.map((entry) => entry.id), CHECKS.filter((check) => check.side === 'host').map((check) => check.id))
})


// ------------------------------------------------------------- version math

test('a host inside engines.dsh but past the tested release is unverified, not a failure', () => {
  const range = '>=0.2.2-rc.1 <0.5.0-0'
  assert.equal(satisfiesRange('0.2.2-rc.5', range), true)
  assert.equal(satisfiesRange('0.2.3', range), true)
  assert.equal(satisfiesRange('0.3.0-rc.1', range), true)
  assert.equal(satisfiesRange('0.4.0-alpha.1', range), true)
  assert.equal(satisfiesRange('0.4.0', range), true)
  assert.equal(satisfiesRange('0.5.0-alpha.1', range), false)
  assert.equal(satisfiesRange('0.2.2-rc.0', range), false)
  assert.equal(satisfiesRange('0.2.2-rc.5', 'not a range'), undefined)

  const escaped = TESTED_DSH.replace(/\./g, '\\.')
  const same = judgeHostVersion({ host: TESTED_DSH, range })
  assert.equal(same.status, 'ok')
  assert.match(same.detail, new RegExp('tested ' + escaped))

  const newer = judgeHostVersion({ host: '0.4.0-beta.1', range })
  assert.equal(newer.status, 'unverified')
  assert.match(newer.detail, new RegExp('host 0\\.4\\.0-beta\\.1 · tested ' + escaped))

  const outside = judgeHostVersion({ host: '0.5.0', range })
  assert.equal(outside.status, 'degraded')

  const unreadable = judgeHostVersion({ host: '', range })
  assert.equal(unreadable.status, 'unknown')
})

// ------------------------------------------------------------- the probe

test('a host where nothing is wired says so item by item, and the tools make it failed', () => {
  const health = probe()
  health.tool('fold', '')
  health.tool('unfold', 'register threw: no such method')
  const snapshot = health.light()
  assert.equal(snapshot.stage, 'light')
  assert.equal(snapshot.items.length, 9)
  assert.equal(statusOf(snapshot, 'tools'), 'failed')
  assert.match(detailOf(snapshot, 'tools'), /ctx\.tools\.register: 1\/6/)
  assert.match(detailOf(snapshot, 'tools'), /unfold: register threw/)
  // The kernel is not measured by the light probe: that is "not verified yet",
  // which never lowers the overall state on its own.
  assert.equal(statusOf(snapshot, 'kernel'), 'unverified')
  assert.equal(snapshot.overall, 'failed')
  assert.equal(snapshot.counts.failed, 1)
})

test('a probe with every record filled is ok, and one unknown record only makes it degraded', () => {
  const health = probe()
  for (const name of CONTRACTS.tools) health.tool(name, '')
  for (const name of CONTRACTS.events) health.touch(name)
  health.commandsInjected()
  for (const name of CONTRACTS.commands) health.command(name, '')
  for (const key of CONTRACTS.hostRemotes) health.remote(key, '')
  health.compaction({ seam: true, registered: true })
  health.config(true, [])
  const snapshot = health.light()
  assert.equal(statusOf(snapshot, 'hostVersion'), 'ok')
  assert.equal(statusOf(snapshot, 'tools'), 'ok')
  assert.equal(statusOf(snapshot, 'events'), 'ok')
  assert.equal(statusOf(snapshot, 'commands'), 'ok')
  assert.equal(statusOf(snapshot, 'remotes'), 'ok')
  assert.equal(statusOf(snapshot, 'compaction'), 'ok')
  assert.equal(statusOf(snapshot, 'services'), 'ok')
  // Only the kernel is pending, so the overall is still normal.
  assert.equal(snapshot.overall, 'ok')
  assert.equal(snapshot.counts.unverified, 1)

  health.config(false, ['protectTurns'])
  health.command('coldfold', 'commands.register refused')
  const degraded = health.light()
  assert.equal(statusOf(degraded, 'configSchema'), 'degraded')
  assert.match(detailOf(degraded, 'configSchema'), /unknown keys: protectTurns/)
  assert.equal(statusOf(degraded, 'commands'), 'degraded')
  assert.equal(degraded.overall, 'degraded')
})

test('an event that never fired is "not verified", never a failure, and never counted', () => {
  const health = probe()
  seedEverything(health)
  // The seed touched all three; clear the record by starting over with one touch.
  const fresh = probe()
  for (const name of CONTRACTS.tools) fresh.tool(name, '')
  fresh.commandsInjected()
  for (const name of CONTRACTS.commands) fresh.command(name, '')
  for (const key of CONTRACTS.hostRemotes) fresh.remote(key, '')
  fresh.compaction({ seam: true, registered: true })
  fresh.touch('tools/post-execute')
  const snapshot = fresh.light()
  assert.equal(statusOf(snapshot, 'events'), 'unverified')
  assert.match(detailOf(snapshot, 'events'), /tools\/post-execute ×1/)
  assert.match(detailOf(snapshot, 'events'), /agent\/pre-step ×0/)
  assert.equal(snapshot.overall, 'ok')
  // And the fully seeded probe is ok too: nothing here lowers it.
  assert.equal(health.light().overall, 'ok')
})

test('a compaction registration nobody reported is "cannot judge", and an unresolved seam is degraded', () => {
  const health = probe()
  assert.equal(statusOf(health.light(), 'compaction'), 'unknown')
  health.compaction({ seam: false })
  const snapshot = health.light()
  assert.equal(statusOf(snapshot, 'compaction'), 'degraded')
  assert.match(detailOf(snapshot, 'compaction'), /unresolved/)
  health.compaction({ seam: true, registered: false, error: 'ctx.compaction: already provided' })
  assert.match(detailOf(health.light(), 'compaction'), /already provided/)
})

test('a host service with a missing method is degraded, and the detail names the method', () => {
  const health = probe({ ctx: fakeContext({ tokenMeter: {}, llm: { stream() {} }, pluginManager: {} }).ctx })
  const snapshot = health.light()
  assert.equal(statusOf(snapshot, 'services'), 'degraded')
  const detail = detailOf(snapshot, 'services')
  assert.match(detail, /tokenMeter: measure missing/)
  assert.match(detail, /tokenMeter: measure missing, contextPressure missing/)
  assert.match(detail, /llm: stream ok/)
  assert.match(detail, /pluginManager: listBundles missing/)
})

test('a detector that cannot answer makes that one item "cannot judge", and the rest still reports', () => {
  const health = probe({
    hostVersion: () => { throw new Error('packaging is broken') },
    localStatus: () => { throw new Error('the resolver itself broke') },
  })
  const snapshot = health.light()
  assert.equal(statusOf(snapshot, 'hostVersion'), 'unknown')
  assert.match(detailOf(snapshot, 'hostVersion'), /host version: unreadable/)
  // The rest of the report is still produced, item for item.
  assert.equal(snapshot.items.length, 9)
  assert.equal(statusOf(snapshot, 'tools'), 'failed')
})

// ------------------------------------------------------------- the kernel

test('the full probe reports the kernel it would run: version, sha256, selftest', async (t) => {
  const dir = scratchDir(t, 'health-kernel-')
  const kernelFile = join(dir, 'adgc.exe')
  writeFileSync(kernelFile, 'kernel bytes', 'utf8')
  // R6: a binary inside the workspace is launched with the session's sandbox
  // token and cannot write the archive. The selftest has to run the staged copy
  // the kernel process itself runs, or a real host reads the kernel as broken.
  const staged = join(dir, 'bin', 'adgc-' + createHash('sha256').update('kernel bytes').digest('hex').slice(0, 12) + '.exe')
  let ran = ''
  const health = probe({
    binDir: join(dir, 'bin'),
    localStatus: () => ({ target: 'x86_64-pc-windows-msvc', kernel: { present: true, path: kernelFile, source: 'downloaded', version: '0.24.0', expected: '0.24.0', state: 'ready', fix: 'none' } }),
    selftest: async (executable) => { ran = executable; return { ok: true, code: 0, error: '' } },
  })
  const snapshot = await health.full()
  assert.equal(snapshot.stage, 'full')
  assert.equal(statusOf(snapshot, 'kernel'), 'ok')
  assert.equal(ran, staged)
  assert.ok(readFileSync(staged).equals(readFileSync(kernelFile)), 'the staged copy is the same bytes')
  assert.match(detailOf(snapshot, 'kernel'), /adgc 0\.24\.0 · expected 0\.24\.0 · selftest 0 · downloaded/)
  assert.equal(snapshot.env.kernelVersion, '0.24.0')
  assert.equal(snapshot.env.kernelPath, staged)
  assert.equal(snapshot.env.kernelSha256, createHash('sha256').update('kernel bytes').digest('hex'))
})

test('a kernel that is missing, stale or fails its selftest is failed - the overall too', async () => {
  const missing = await probe({
    localStatus: () => ({ target: undefined, kernel: { present: false, path: 'C:/bin/adgc.exe', source: 'none', version: '', expected: '0.24.0', state: 'missing', fix: 'download' } }),
  }).full()
  assert.equal(statusOf(missing, 'kernel'), 'failed')
  assert.match(detailOf(missing, 'kernel'), /kernel missing · expected 0\.24\.0/)
  assert.equal(missing.overall, 'failed')

  const stale = await probe({
    localStatus: () => ({ kernel: { present: true, path: 'C:/bin/adgc.exe', source: 'build', version: '0.22.0', expected: '0.24.0', state: 'stale', fix: 'download' } }),
  }).full()
  assert.equal(statusOf(stale, 'kernel'), 'failed')
  assert.match(detailOf(stale, 'kernel'), /adgc 0\.22\.0 · expected 0\.24\.0/)

  const broken = await probe({ selftest: async () => ({ ok: false, code: 3, error: 'archive signature mismatch' }) }).full()
  assert.equal(statusOf(broken, 'kernel'), 'failed')
  assert.match(detailOf(broken, 'kernel'), /selftest exit 3 · archive signature mismatch/)
})

test('the selftest is started with the archive, and its FAIL line becomes the detail', async (t) => {
  // Measured in a real host: without an explicit archive the kernel falls back to
  // %TEMP% and the working directory, both unwritable there, and two checks fail.
  assert.deepEqual(selftestArgv('C:/state/dsh-adg-compact/archive'), ['--archive', 'C:/state/dsh-adg-compact/archive', 'selftest'])
  assert.deepEqual(selftestArgv(''), ['selftest'])
  const broken = await probe({
    selftest: async () => ({ ok: false, code: 1, error: 'FAIL  archive round trip is byte exact: create C:/Temp/adgc-selftest-1' }),
  }).full()
  assert.equal(statusOf(broken, 'kernel'), 'failed')
  assert.match(detailOf(broken, 'kernel'), /selftest exit 1 · FAIL  archive round trip is byte exact/)

  // The real binary, given a writable archive, passes its own fourteen checks.
  const binary = join(pkg, '..', 'target', 'release', process.platform === 'win32' ? 'adgc.exe' : 'adgc')
  if (existsSync(binary)) {
    const dir = scratchDir(t, 'health-selftest-')
    const result = await runSelftest(binary, { archive: dir })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.code, 0)
  }
})

// ------------------------------------------------------------- the client half

test('the client half is graded from what the browser reported, and never guessed green', () => {
  const absent = clientItems(undefined)
  assert.equal(absent.length, 4)
  for (const item of absent) {
    assert.equal(item.status, 'unknown')
    assert.match(item.detail, /client findings: absent/)
  }

  const seats = {}
  for (const seat of CONTRACTS.clientSeats) seats[seatKey(seat)] = true
  const remotes = {}
  for (const name of CONTRACTS.clientRemotes) remotes[name] = true
  const full = clientItems({ seats, remotes, mount: true, configForms: true, locale: true })
  for (const item of full) assert.equal(item.status, 'ok', item.id + ' should be ok')

  const oneShort = Object.assign({}, seats)
  delete oneShort['conversation.composer.dock#adgc-stats']
  const slotsShort = clientItems({ seats: oneShort, remotes, mount: true, configForms: true, locale: true })
  const slots = slotsShort.find((item) => item.id === 'clientSlots')
  assert.equal(slots.status, 'degraded')
  assert.match(slots.detail, /conversation\.composer\.dock#adgc-stats/)

  const notMounted = clientItems({ seats, remotes, mount: false, mountError: 'already registered', configForms: true, locale: true })
  const clientRemotes = notMounted.find((item) => item.id === 'clientRemotes')
  assert.equal(clientRemotes.status, 'degraded')
  assert.match(clientRemotes.detail, /remote\.\$mount: failed · already registered/)
})

test('merging the two halves keeps the checklist order and recomputes the overall state', () => {
  const health = probe()
  for (const name of CONTRACTS.tools) health.tool(name, '')
  for (const name of CONTRACTS.events) health.touch(name)
  health.commandsInjected()
  for (const name of CONTRACTS.commands) health.command(name, '')
  for (const key of CONTRACTS.hostRemotes) health.remote(key, '')
  health.compaction({ seam: true, registered: true })
  const host = health.light()
  const merged = mergedSnapshot(host, undefined)
  assert.equal(merged.items.length, 13)
  assert.deepEqual(merged.items.slice(0, 9).map((item) => item.id), host.items.map((item) => item.id))
  // Four unknown client items: a report that could not look at the browser is
  // degraded, not green.
  assert.equal(merged.overall, 'degraded')

  const remotes = {}
  for (const name of CONTRACTS.clientRemotes) remotes[name] = true
  const seats = {}
  for (const seat of CONTRACTS.clientSeats) seats[seatKey(seat)] = true
  const complete = mergedSnapshot(host, { seats, remotes, mount: true, configForms: true, locale: true })
  assert.equal(complete.overall, 'ok')
})

test('a findings string that is not JSON is taken as "did not report", not as a pass', () => {
  assert.equal(parseFindings('{"v":1}').v, 1)
  assert.equal(parseFindings('not json'), undefined)
  assert.equal(parseFindings(''), undefined)
  assert.equal(parseFindings(undefined), undefined)
  assert.equal(parseFindings({ seats: {} }).seats !== undefined, true)
})

// ------------------------------------------------------------- the report

test('the report spells out the broken items, folds the healthy ones, and splits maintainer from release', () => {
  const health = probe()
  for (const name of CONTRACTS.events) health.touch(name)
  health.tool('fold', '')
  health.tool('delay', 'register threw: unknown tool')
  const host = health.light()
  host.env.maintainer = false
  const remotes = {}
  for (const name of CONTRACTS.clientRemotes) remotes[name] = true
  const seats = {}
  for (const seat of CONTRACTS.clientSeats) seats[seatKey(seat)] = true
  const merged = mergedSnapshot(host, { seats, remotes, mount: true, configForms: true, locale: true })
  const text = renderReport(merged)

  assert.match(text, /^# dsh-adg-compact 健康检查报告/)
  assert.match(text, /总状态：\*\*失效\*\*/)
  assert.match(text, /## 给 Agent 的说明/)
  assert.match(text, /## 环境事实/)
  assert.match(text, /插件版本/)
  assert.match(text, /宿主版本/)
  assert.match(text, /归档目录/)
  assert.match(text, /报告路径/)
  // The broken item: state, ability, expected vs actual, loss and next step.
  assert.match(text, /### 1\. \[失效\] 六个工具/)
  assert.match(text, /- 期望：ctx\.tools\.register/)
  assert.match(text, /- 实际：ctx\.tools\.register: 1\/6 · delay: register threw/)
  assert.match(text, /- 你失去了什么：/)
  assert.match(text, /- 怎么办：/)
  // Healthy items collapse to one line instead of one block each.
  assert.match(text, /## 正常项（\d+）/)
  // A release install points at the Agent-then-Issue path, not at the repo.
  assert.match(text, /- 非维护者修复路径：/)
  assert.match(text, /ADkun\/dsh-adg-compact\/issues/)
  assert.doesNotMatch(text, /^- 维护者修复路径：/m)

  host.env.maintainer = true
  const forMaintainer = renderReport(mergedSnapshot(host, undefined))
  assert.match(forMaintainer, /^- 维护者修复路径：/m)
  assert.doesNotMatch(forMaintainer, /^- 非维护者修复路径：/m)
})

test('an all-clear report still says what it is, and a light one says the kernel was not measured', () => {
  const health = probe()
  for (const name of CONTRACTS.tools) health.tool(name, '')
  for (const name of CONTRACTS.events) health.touch(name)
  health.commandsInjected()
  for (const name of CONTRACTS.commands) health.command(name, '')
  for (const key of CONTRACTS.hostRemotes) health.remote(key, '')
  health.compaction({ seam: true, registered: true })
  const remotes = {}
  for (const name of CONTRACTS.clientRemotes) remotes[name] = true
  const seats = {}
  for (const seat of CONTRACTS.clientSeats) seats[seatKey(seat)] = true
  const text = renderReport(mergedSnapshot(health.light(), { seats, remotes, mount: true, configForms: true, locale: true }))
  assert.match(text, /总状态：\*\*正常\*\*/)
  assert.match(text, /## 异常项（0）\s*\n\s*无。/)
  assert.match(text, /尚未验证/)
  assert.match(text, /本次为启动轻量检查，未探测内核/)
})

test('the report is written over one path, and an unwritable path is reported instead of thrown', (t) => {
  const dir = scratchDir(t, 'health-report-')
  const file = join(dir, 'nested', 'health-report.md')
  const first = writeReport(file, 'one')
  assert.equal(first.ok, true)
  assert.equal(readFileSync(file, 'utf8'), 'one')
  writeReport(file, 'two')
  assert.equal(readFileSync(file, 'utf8'), 'two', 'the same path is overwritten, never appended')
  assert.equal(writeReport('', 'x').ok, false)
})

// ------------------------------------------------------------- the service

function serviceWith(health, ctx, dir) {
  let service
  const host = Object.assign({}, ctx, {
    provide: (key, value) => {
      service = value
      return () => {}
    },
  })
  registerHealthService(host, { health, packageDir: dir, reportPath: join(dir, 'health-report.md'), log: () => {} })
  return service
}

test('the service answers the dock from memory and the panel from a full check that writes the report', async (t) => {
  const dir = scratchDir(t, 'health-service-')
  let fullRuns = 0
  const health = probe()
  const realFull = health.full.bind(health)
  health.full = async () => { fullRuns += 1; return realFull() }
  const ctx = fakeContext({ pluginManager: { listBundles: async () => [{ name: 'dsh-adg-compact', source: 'npm:1.0.0' }] } }).ctx
  const service = serviceWith(health, ctx, dir)

  // Before any check: the light verdict from startup, no client half, no IO.
  const first = service.snapshot()
  assert.equal(first.stage, 'light')
  assert.equal(fullRuns, 0, 'the dock never runs the expensive half')

  const remotes = {}
  for (const name of CONTRACTS.clientRemotes) remotes[name] = true
  const seats = {}
  for (const seat of CONTRACTS.clientSeats) seats[seatKey(seat)] = true
  const merged = await service.refresh(JSON.stringify({ seats, remotes, mount: true, configForms: true, locale: true }))
  assert.equal(fullRuns, 1)
  assert.equal(merged.stage, 'full')
  assert.equal(merged.items.length, 13)
  assert.equal(merged.env.maintainer, false)
  assert.equal(merged.reportWritten, true)
  const written = readFileSync(join(dir, 'health-report.md'), 'utf8')
  assert.match(written, /# dsh-adg-compact 健康检查报告/)
  // The next poll answers from what the check just concluded.
  const cached = service.snapshot()
  assert.equal(cached.stage, 'full')
  assert.equal(fullRuns, 1, 'a snapshot after a check is still a memory read')
})

test('a check whose browser half is garbage still answers, with the client items "cannot judge"', async (t) => {
  const dir = scratchDir(t, 'health-garbage-')
  const service = serviceWith(probe(), fakeContext({}).ctx, dir)
  const merged = await service.refresh('}{')
  const client = merged.items.filter((item) => item.side === 'client')
  assert.equal(client.length, 4)
  for (const item of client) assert.equal(item.status, 'unknown')
  assert.match(readFileSync(join(dir, 'health-report.md'), 'utf8'), /client findings: absent/)
})

test('a host with no Gateway keeps the plugin and answers nothing', () => {
  const ctx = { get() {} }
  const dispose = registerHealthService(ctx, { health: probe(), packageDir: pkg, reportPath: '', log: () => {} })
  assert.equal(typeof dispose, 'function')
})

// ------------------------------------------------------------- the wiring

test('applying the plugin records what it wired and leaves a light verdict to read', async (t) => {
  const archive = scratchDir(t, 'health-archive-')
  const { ctx, provided, disposeAll } = fakeContext({})
  await apply(ctx, { archive })
  t.after(() => disposeAll())
  const service = provided[HEALTH_SERVICE_KEY]
  assert.ok(service, 'the health Remote is provided like the other four')
  const snapshot = service.snapshot()
  assert.equal(snapshot.stage, 'light')
  assert.deepEqual(snapshot.items.map((item) => item.id), CHECKS.filter((check) => check.side === 'host').map((check) => check.id))
  // Six tools registered, three listeners up, four services provided: all green.
  assert.equal(statusOf(snapshot, 'tools'), 'ok')
  assert.equal(statusOf(snapshot, 'remotes'), 'ok')
  assert.equal(statusOf(snapshot, 'events'), 'unverified')
  // This fake Host has no command registry, so the commands item is honest about it.
  assert.equal(statusOf(snapshot, 'commands'), 'degraded')
  assert.equal(snapshot.env.pluginVersion, JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version)
  // The Gateway descriptor is readable off the prototype, with both methods.
  const descriptor = Object.getPrototypeOf(service)['@deepseek-ai/dsh-typert-protocol/remote-methods']
  assert.deepEqual([...descriptor.methods.map((method) => method.method)], ['snapshot', 'refresh'])
})
