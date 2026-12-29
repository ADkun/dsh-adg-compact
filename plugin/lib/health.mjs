/**
 * The health check: it asks whether every contract this plugin stands on is still
 * wired in the Host it is running inside, and writes down what is not.
 *
 * Why it exists: the host bundle is versioned and the plugin declares an engines
 * range, so a host outside the range is skipped loudly. Inside the range, though,
 * a renamed event, a renamed service, a moved slot or a changed registration shape
 * fails silently - `ctx.on` on a renamed event simply never fires, a `ctx.get`
 * that returns null only logs. This module turns those silences into one list.
 *
 * What it never does: it does not call the model, does not fetch anything, does not
 * change a config key, and does not look inside the kernel. It answers "is the
 * wiring still there and is the shape still the one we expected", never "does the
 * behaviour work" - that second question belongs to the real-machine cases in
 * docs/testing-guide.md.
 *
 * The checklist in CHECKS / CONTRACTS is the single source: the probe fills in one
 * verdict per id, the report renders those verdicts, the client renders the same
 * ids with its own dictionary, and the tests read the same manifest. Adding a
 * contract means adding it here once.
 *
 * Three tiers of verdict, five item statuses:
 *   ok          the wiring is there
 *   degraded    an optional capability is gone (a command registry, a remote,
 *               a client seat) - the core keeps working
 *   failed      a core capability is gone (the kernel, the six tools)
 *   unknown     the probe could not decide (itself, or the client side did not
 *               report) - never guessed green
 *   unverified  passive observation only: the listener is registered but that
 *               event has not fired since this plugin loaded - not a fault, and
 *               never counted into the overall state
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { compareVersions } from './version.mjs'
import { stageBinary } from './stage.mjs'
import { currentVersion, localStatus, REPO } from './update.mjs'
import { CLEANUP_SERVICE_KEY } from './cleanup-service.mjs'
import { NEWS_SERVICE_KEY } from './news-service.mjs'
import { STATS_SERVICE_KEY } from './stats-service.mjs'
import { IDLE_SERVICE_KEY } from './idle-warning.mjs'
import { UPDATE_SERVICE_KEY } from './update-service.mjs'
import { SKILLS_SERVICE_KEY } from './skills-service.mjs'
import { SKILL_RELEASE_SERVICE_KEY } from './skill-release.mjs'

export const HEALTH_SERVICE_KEY = 'adgcHealth'
export { REPO }

/**
 * The one host release this checklist was written and verified against. A host
 * inside engines.dsh but above this one is not a failure: the checklist has not
 * seen it, so every item that is still green is a fact but the whole list is not
 * a promise - the host version item says exactly that.
 */
export const TESTED_DSH = '0.4.1-alpha.1'

const NS = 'dsh-adg-compact'

/** The contracts the probe expects to find. One list, read by probe and tests. */
export const CONTRACTS = Object.freeze({
  tools: Object.freeze(['fold', 'unfold', 'recall', 'budget', 'delay', 'stash']),
  commands: Object.freeze(['hotfold', 'coldfold']),
  events: Object.freeze(['tools/post-execute', 'agent/pre-step', 'session/event']),
  hostRemotes: Object.freeze([UPDATE_SERVICE_KEY, NEWS_SERVICE_KEY, STATS_SERVICE_KEY, CLEANUP_SERVICE_KEY, IDLE_SERVICE_KEY, SKILLS_SERVICE_KEY, SKILL_RELEASE_SERVICE_KEY]),
  clientRemotes: Object.freeze([UPDATE_SERVICE_KEY, NEWS_SERVICE_KEY, STATS_SERVICE_KEY, CLEANUP_SERVICE_KEY, HEALTH_SERVICE_KEY, IDLE_SERVICE_KEY, SKILLS_SERVICE_KEY, SKILL_RELEASE_SERVICE_KEY]),
  hostServices: Object.freeze([
    Object.freeze({ name: 'tokenMeter', methods: Object.freeze([
      Object.freeze({ name: 'measure', required: true }),
      Object.freeze({ name: 'contextPressure', required: true }),
    ]) }),
    Object.freeze({ name: 'llm', methods: Object.freeze([
      Object.freeze({ name: 'stream', required: true }),
      Object.freeze({ name: 'resolveModelInfo', required: false }),
    ]) }),
    Object.freeze({ name: 'pluginManager', methods: Object.freeze([
      Object.freeze({ name: 'listBundles', required: true }),
    ]) }),
  ]),
  compactionPackage: '@deepseek-ai/dsh-compaction',
  clientSeats: Object.freeze([
    Object.freeze({ slot: 'settings.section', id: NS }),
    Object.freeze({ slot: 'settings.section.icon', id: NS }),
    Object.freeze({ slot: 'plugins.row.config', id: NS + '#' + NS }),
    Object.freeze({ slot: 'plugins.bundle.config', id: NS }),
    Object.freeze({ slot: 'conversation.input.dock', id: 'adgc-kernel' }),
    Object.freeze({ slot: 'conversation.input.dock', id: 'adgc-health' }),
    Object.freeze({ slot: 'conversation.input.dock', id: 'adgc-idle-warning' }),
    Object.freeze({ slot: 'conversation.input.dock', id: 'adgc-fold' }),
    Object.freeze({ slot: 'conversation.composer.dock', id: 'adgc-stats' }),
  ]),
})

/** What the client side records per seat: slot name + the registration's own id/key. */
export function seatKey(seat) {
  return seat.slot + '#' + seat.id
}

/**
 * The expected prose for the host-service item, generated from the same rows the
 * probe walks: a method added, dropped or turned optional shows up in both places
 * at once (the prose used to be a third copy and forgot llm.resolveModelInfo).
 */
export function hostServicesExpect(rows) {
  return rows.map((row) => 'ctx.get("' + row.name + '") 有 ' + row.methods
    .map((method) => method.name + (method.required ? '' : '（可选）')).join(' 与 ')).join('；')
}

/** The expected prose for the client-seat item: seats grouped by the slot they sit in. */
export function clientSeatsExpect(seats) {
  const bySlot = new Map()
  for (const seat of seats) bySlot.set(seat.slot, (bySlot.get(seat.slot) || []).concat(seat.id))
  const parts = [...bySlot].map(([slot, ids]) => slot + ' 有 ' + ids.join(' / '))
  return bySlot.size + ' 个槽位、' + seats.length + ' 个座位都注册成功（' + parts.join('；') + '）'
}

/**
 * The checklist. `side` says who can see the answer: the host half runs inside
 * the Host process, the client half only exists in the browser. `core` marks the
 * two items whose absence makes the overall state failed instead of degraded.
 * expect / loses / fix are the report's Chinese prose; the client UI carries the
 * same meaning in its own dictionaries (the tests keep the two in step by id).
 */
export const CHECKS = Object.freeze([
  Object.freeze({
    id: 'hostVersion',
    side: 'host',
    core: false,
    title: '宿主版本',
    expect: '宿主包 @deepseek-ai/dsh 自报的版本落在 plugin/package.json 的 engines.dsh 区间内，且等于本清单逐项验证过的版本 ' + TESTED_DSH,
    loses: '宿主版本变了以后，事件名、服务名、槽位名都可能跟着变；本清单只对 ' + TESTED_DSH + ' 逐项核过，别的版本即使全绿也不代表没有漏掉的变化。',
    fix: '把本报告的「环境事实」与这一条贴进 GitHub Issue（' + REPO + '），等插件针对这个宿主版本重新验证。',
  }),
  Object.freeze({
    id: 'configSchema',
    side: 'host',
    core: false,
    title: '配置表单与配置键',
    expect: '@deepseek-ai/schemastery 可解析，Config schema 生成成功；apply 收到的每个配置键都在表单里（没有被静默忽略的未知键）',
    loses: 'schema 生成不出来时设置页没有可编辑的表单，配置只能改文件；未知配置键会被静默忽略——你改的值不生效，设置页也看不到它。',
    fix: '未知键：在 profile 的配置文件里删掉它（键名见「实际」一栏）。表单缺失：确认宿主仍提供 @deepseek-ai/schemastery，否则把宿主版本贴进 Issue。',
  }),
  Object.freeze({
    id: 'tools',
    side: 'host',
    core: true,
    title: '六个工具',
    expect: 'ctx.tools.register 接受 ' + CONTRACTS.tools.join(' / ') + '，' + CONTRACTS.tools.length + ' 个注册调用都不抛错（宿主没有枚举工具列表的接口，以注册调用结果为准）',
    loses: '工具没注册上，模型就完全看不到它：折叠、取回原文、检索、预算与 delay 会消失——这是总状态「失效」的一档。',
    fix: '看「实际」里失败工具的错误原文；若是宿主接口改名或换了形状，等插件适配；改完插件要重载（新会话或重启 dsh）再看。',
  }),
  Object.freeze({
    id: 'events',
    side: 'host',
    core: false,
    title: '三个事件钩子',
    expect: 'ctx.on 挂上了 ' + CONTRACTS.events.join('、') + '；本次插件加载以来每个事件都至少触发过一次（被动计数）',
    loses: '事件名被宿主改名时，监听永远不触发也不报错：工具结果减重、提醒阶梯、指令 diff、折叠后的快照作废都会悄悄不干活。',
    fix: '正常用一次会话（发一条消息、调一次工具）后再点「重新检查」；仍是「尚未验证」就说明宿主没发这个名字的事件，把本报告贴进 Issue。',
  }),
  Object.freeze({
    id: 'commands',
    side: 'host',
    core: false,
    title: '折叠命令',
    expect: '宿主提供 commands 注册表（ctx.inject(["commands"]) 的回调跑起来），' + CONTRACTS.commands.map((name) => '/' + name).join(' 与 ') + ' 经 scope.commands.register 注册成功',
    loses: '命令注册不上时 /hotfold 与 /coldfold 打不出来；六工具与自动折叠不受影响。',
    fix: '宿主本来就没有命令注册表的话，这一项缺失不影响其余功能；以前能用的话，把「实际」的错误原文贴进 Issue。',
  }),
  Object.freeze({
    id: 'remotes',
    side: 'host',
    core: false,
    title: 'Remote 服务（宿主提供）',
    expect: 'ctx.provide 注册 ' + CONTRACTS.hostRemotes.length + ' 个 Remote 服务：' + CONTRACTS.hostRemotes.join(' / ') + '（宿主 Gateway 据此提供调用）',
    loses: '服务没提供出去，界面上的更新卡、折叠状态条、会话台账、清理面板与闲置折叠告警就读不到数据。',
    fix: '看「实际」里每个服务的错误；宿主没有 ctx.provide 或 Gateway 换了名字时，等插件适配并把报告贴进 Issue。',
  }),
  Object.freeze({
    id: 'compaction',
    side: 'host',
    core: false,
    title: '压缩引擎接缝',
    expect: CONTRACTS.compactionPackage + ' 可解析，且 ctx.compaction 已登记（createCompactionEngine 成功）',
    loses: '宿主 /compact 与外部压缩引擎驱动的折叠不可用；六工具与自动行为照常。',
    fix: '确认宿主 npm 树里有 ' + CONTRACTS.compactionPackage + '；有但登记失败，把「实际」的错误原文贴进 Issue。',
  }),
  Object.freeze({
    id: 'services',
    side: 'host',
    core: false,
    title: '宿主服务形状',
    expect: hostServicesExpect(CONTRACTS.hostServices),
    loses: '形状变了时：量不到 token 就没有提醒与强制折叠；llm.stream 不在就折不出摘要；pluginManager 不在则设置页认不出 link: 安装。',
    fix: '看「实际」缺的是哪个方法；这是宿主 API 变更，等插件适配或把报告贴进 Issue。',
  }),
  Object.freeze({
    id: 'kernel',
    side: 'host',
    core: true,
    title: '内核',
    expect: '内核文件在本机（按配置 / 包内 / PATH 的顺序解析），自报版本不低于插件版本，adgc selftest 退出码 0；「实际」里的路径就是真正会运行的那一份',
    loses: '内核不可用或自检失败时，折叠与工具结果减重都用不了——这是总状态「失效」的一档。',
    fix: '没有内核或版本过期：在设置页的更新卡点「安装内核」/「更新内核」；自检失败：把「实际」里的内核路径、版本与 sha256 贴进 Issue。',
  }),
  Object.freeze({
    id: 'clientSlots',
    side: 'client',
    core: false,
    title: '客户端槽位',
    expect: clientSeatsExpect(CONTRACTS.clientSeats),
    loses: '槽位注册不上，对应界面就不出现：设置区、导航图标、插件行或包配置页，或输入框上下的四条状态条。',
    fix: '看「实际」缺的是哪个座位；宿主改了槽位名或参数形状的话，把报告贴进 Issue 并等插件适配。',
  }),
  Object.freeze({
    id: 'clientRemotes',
    side: 'client',
    core: false,
    title: '客户端 Remote 接入',
    expect: '浏览器侧挂载 Remote 贡献后，ctx.inject(["remote.<名字>"]) 解析到 ' + CONTRACTS.clientRemotes.length + ' 个命名空间：' + CONTRACTS.clientRemotes.join(' / '),
    loses: '客户端接不上 Remote，界面就永远读不到数据：更新卡、状态条、台账、清理面板与健康检查自己都会空着。',
    fix: '看「实际」缺的是哪个命名空间；宿主 Gateway 协议变了的话，把报告贴进 Issue。',
  }),
  Object.freeze({
    id: 'clientConfigForms',
    side: 'client',
    core: false,
    title: '配置表单接入',
    expect: 'ctx.configForms.get("' + NS + '") 返回配置句柄',
    loses: '拿不到配置句柄，设置页没有可编辑的表单（健康检查与清理面板仍在）。',
    fix: '宿主若改了 configForms 的接口名或形状，把报告贴进 Issue。',
  }),
  Object.freeze({
    id: 'clientLocale',
    side: 'client',
    core: false,
    title: '界面词典',
    expect: 'ctx.locale.register("' + NS + '", { zh, en }) 成功',
    loses: '词典注册失败时界面只能显示键名，设置导航里的标签也会变成键名。',
    fix: '宿主若改了 locale.register 的形状，把报告贴进 Issue。',
  }),
])

/** The Chinese labels the report prints. The client has its own in both languages. */
export const STATUS_LABEL = Object.freeze({ ok: '正常', degraded: '部分降级', failed: '失效', unknown: '无法判定', unverified: '尚未验证' })
export const OVERALL_LABEL = Object.freeze({ ok: '正常', degraded: '部分降级', failed: '失效' })

const CHECK_BY_ID = new Map(CHECKS.map((check) => [check.id, check]))

function message(error) {
  return error && error.message ? String(error.message) : String(error)
}

/** Local wall-clock stamp: the report is read by a person on this machine. */
export function stamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' +
    pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
}

function clock(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
}

// -------------------------------------------------------------- version math

/**
 * Whether a version sits inside an engines-style range: space-separated
 * comparators (>=, <=, >, <, =). returns undefined when the range cannot be read
 * - the caller must then say so rather than guess pass or fail.
 */
export function satisfiesRange(version, range) {
  if (typeof version !== 'string' || version.trim() === '') return undefined
  if (typeof range !== 'string' || range.trim() === '' || range.includes('||')) return undefined
  for (const part of range.trim().split(/\s+/)) {
    const match = /^(>=|<=|>|<|=)?\s*(.+)$/.exec(part)
    if (!match) return undefined
    const op = match[1] || '='
    let order
    try {
      order = compareVersions(version.trim(), match[2].trim())
    } catch {
      return undefined
    }
    const pass = op === '>=' ? order >= 0
      : op === '<=' ? order <= 0
        : op === '>' ? order > 0
          : op === '<' ? order < 0
            : order === 0
    if (!pass) return false
  }
  return true
}

/** The host version verdict, isolated so a test can name both versions. */
export function judgeHostVersion({ host, range, tested = TESTED_DSH } = {}) {
  const version = typeof host === 'string' ? host.trim() : ''
  const span = typeof range === 'string' ? range.trim() : ''
  const parts = []
  if (version) parts.push('host ' + version)
  parts.push('tested ' + tested)
  parts.push(span ? 'engines.dsh ' + span : 'engines.dsh: absent')
  const detail = parts.join(' · ')
  if (!version) return { status: 'unknown', detail: 'host version: unreadable' }
  const inRange = span ? satisfiesRange(version, span) : undefined
  if (inRange === false) return { status: 'degraded', detail }
  if (version === tested) return { status: 'ok', detail }
  // Inside the range (or the range could not be read) but a version this list has
  // never been run against: a hint, not a fault, so it never lowers the overall state.
  return { status: 'unverified', detail }
}

// ------------------------------------------------------------- host version

function manifestNamed(file, name) {
  try {
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    return manifest && manifest.name === name ? manifest : undefined
  } catch {
    return undefined
  }
}

/** Walk up from a file looking for the manifest of the package that owns it. */
function manifestUp(from, name) {
  if (typeof from !== 'string' || from === '') return undefined
  let dir = dirname(from)
  for (let step = 0; step < 10; step += 1) {
    const found = manifestNamed(join(dir, 'package.json'), name)
    if (found) return found
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return undefined
}

/**
 * The running Host's own version, read off the @deepseek-ai/dsh package.json.
 *
 * There is no service that hands it out, so this walks the places the Host can
 * be: the script node started (the global npm install), the profile trees, and
 * the global npm prefix. An unreadable answer stays empty - the checklist says
 * "cannot judge" rather than inventing a version.
 */
export function readHostVersion({ env = process.env, argv = process.argv } = {}) {
  const name = '@deepseek-ai/dsh'
  const entry = argv && argv[1]
  const fromEntry = manifestUp(entry, name)
  if (fromEntry && typeof fromEntry.version === 'string') return fromEntry.version
  const home = env.DSH_HOME || (() => { try { return join(homedir(), '.dsh') } catch { return '' } })()
  if (home) {
    try {
      for (const profile of readdirSync(join(home, 'profiles'))) {
        const found = manifestNamed(join(home, 'profiles', profile, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), name)
        if (found && typeof found.version === 'string') return found.version
      }
    } catch {
      // no profiles directory
    }
  }
  if (env.APPDATA) {
    const found = manifestNamed(join(env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), name)
    if (found && typeof found.version === 'string') return found.version
  }
  if (home) {
    const found = manifestNamed(join(home, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), name)
    if (found && typeof found.version === 'string') return found.version
  }
  return ''
}

function hostRangeOf(packageDir) {
  try {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
    return manifest && manifest.engines && typeof manifest.engines.dsh === 'string' ? manifest.engines.dsh : ''
  } catch {
    return ''
  }
}

// ------------------------------------------------------------------ kernel

function sha256Of(file) {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex')
  } catch {
    return ''
  }
}

/**
 * The argv `adgc selftest` is started with.
 *
 * The archive is handed over explicitly. Without it the kernel derives its
 * scratch root from %TEMP%, the working directory and then the archive; in a
 * real host the first two were both unwritable (measured: two of the fourteen
 * checks failed with "create ...\\Temp\\adgc-selftest-<pid>"), so the whole
 * kernel read as broken. The archive is the one directory this plugin already
 * knows the kernel can write.
 *
 * The executable matters just as much: the selftest must run the staged copy
 * (see runKernelCheck), or a binary inside the workspace is launched with the
 * workspace's sandbox token and cannot reach the archive at all (R6).
 */
export function selftestArgv(archive) {
  return typeof archive === 'string' && archive !== '' ? ['--archive', archive, 'selftest'] : ['selftest']
}

/**
 * `adgc selftest` in the kernel itself. Asynchronous on purpose: it takes about a
 * second, and a host process that freezes for a second freezes every session in
 * it. A failure sentence lives on stdout (`FAIL  <check>: <why>`), so the first
 * FAIL line is kept, then the first line of stderr - a sentence is worth having,
 * a full dump is not.
 */
export function runSelftest(executable, options = {}) {
  const opts = typeof options === 'number' ? { timeoutMs: options } : (options || {})
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 30000
  return new Promise((resolve) => {
    if (typeof executable !== 'string' || executable === '') {
      resolve({ ok: false, code: null, error: 'no kernel path' })
      return
    }
    let child
    try {
      child = spawn(executable, selftestArgv(opts.archive), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, code: null, error: message(error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* already gone */ }
      finish({ ok: false, code: null, error: 'timeout' })
    }, timeoutMs)
    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        if (stdout.length < 2000) stdout += String(chunk)
      })
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 400) stderr += String(chunk)
      })
    }
    child.on('error', (error) => finish({ ok: false, code: null, error: message(error) }))
    child.on('close', (code) => {
      let error = ''
      if (code !== 0) {
        const failed = stdout.split(/\r?\n/).find((line) => /^\s*FAIL\b/.test(line))
        error = (failed ? failed.trim() : '') || (stderr.trim().split(/\r?\n/)[0] || '')
      }
      finish({ ok: code === 0, code, error })
    })
  })
}


// ----------------------------------------------------------------- the probe

/**
 * Collects what the wiring saw and turns it into verdicts.
 *
 * index.js calls the record methods as it registers things (a tool, a command, a
 * remote, a listener hit); the probe reads those records plus a few live shape
 * checks on the Host's services. Every probe runs inside its own try/catch: a
 * broken probe turns that one item into "cannot judge" and never reaches the rest
 * of the plugin.
 */
export function createHealth(options = {}) {
  const packageDir = typeof options.packageDir === 'string' ? options.packageDir : ''
  const binDir = typeof options.binDir === 'string' ? options.binDir : ''
  const archiveDir = typeof options.archiveDir === 'string' ? options.archiveDir : ''
  const reportPath = typeof options.reportPath === 'string' ? options.reportPath : ''
  const binary = typeof options.binary === 'function' ? options.binary : undefined
  const ctx = options.ctx
  const log = typeof options.log === 'function' ? options.log : () => {}
  const readVersion = typeof options.hostVersion === 'function' ? options.hostVersion : () => readHostVersion()
  const selftest = typeof options.selftest === 'function' ? options.selftest : runSelftest
  const kernelStatus = typeof options.localStatus === 'function' ? options.localStatus : localStatus

  const state = {
    config: { schema: false, stale: [] },
    tools: new Map(),
    commands: { seen: false, items: new Map() },
    remotes: new Map(),
    compaction: { seam: null, registered: null, error: '' },
    events: new Map(),
    kernel: null,
  }

  function config(schema, stale) {
    state.config = { schema: schema === true, stale: Array.isArray(stale) ? stale.map(String) : [] }
  }

  function tool(name, error) {
    state.tools.set(String(name), error ? String(error) : '')
  }

  function commandsInjected() {
    state.commands.seen = true
  }

  function command(name, error) {
    state.commands.seen = true
    state.commands.items.set(String(name), error ? String(error) : '')
  }

  function remote(key, error) {
    state.remotes.set(String(key), error ? String(error) : '')
  }

  /** The one report callback a Remote registration needs: errors are evidence, not a second shape. */
  function onProvide(key) {
    return (ok, error) => remote(key, ok ? '' : (error || 'provide failed'))
  }

  function compaction(value) {
    const next = value && typeof value === 'object' ? value : {}
    state.compaction = {
      seam: next.seam === true,
      registered: next.registered === true,
      error: next.error ? String(next.error) : '',
    }
  }

  function touch(event) {
    const prev = state.events.get(String(event)) || { count: 0, lastAt: '' }
    state.events.set(String(event), { count: prev.count + 1, lastAt: clock() })
  }

  function item(id, status, detail) {
    const check = CHECK_BY_ID.get(id)
    return {
      id,
      side: check ? check.side : 'host',
      core: check ? check.core === true : false,
      status,
      detail: String(detail || ''),
    }
  }

  function guards(id, run) {
    try {
      return run()
    } catch (error) {
      log('health probe ' + id + ' failed: ' + message(error))
      return item(id, 'unknown', 'probe error: ' + message(error))
    }
  }

  // ---- the nine host checks --------------------------------------------

  function checkHostVersion(host) {
    const range = hostRangeOf(packageDir)
    const verdict = judgeHostVersion({ host, range })
    return item('hostVersion', verdict.status, verdict.detail)
  }

  function checkConfig() {
    const { schema, stale } = state.config
    const notes = []
    if (!schema) notes.push('@deepseek-ai/schemastery: unresolved')
    else notes.push('schema ok')
    notes.push(stale.length > 0 ? 'unknown keys: ' + stale.join(', ') : 'unknown keys: none')
    const bad = !schema || stale.length > 0
    return item('configSchema', bad ? 'degraded' : 'ok', notes.join(' · '))
  }

  function checkTools() {
    const missing = []
    const failed = []
    for (const name of CONTRACTS.tools) {
      if (!state.tools.has(name)) {
        missing.push(name + ': not registered')
        continue
      }
      const error = state.tools.get(name)
      if (error) failed.push(name + ': ' + error)
    }
    if (missing.length === 0 && failed.length === 0) {
      return item('tools', 'ok', 'ctx.tools.register: ' + CONTRACTS.tools.length + '/' + CONTRACTS.tools.length)
    }
    const registered = CONTRACTS.tools.length - missing.length - failed.length
    const detail = 'ctx.tools.register: ' + registered + '/' + CONTRACTS.tools.length +
      (failed.length ? ' · ' + failed.join(' · ') : '') +
      (missing.length ? ' · ' + missing.join(' · ') : '')
    return item('tools', 'failed', detail)
  }

  function checkEvents() {
    const parts = []
    let allSeen = true
    for (const name of CONTRACTS.events) {
      const seen = state.events.get(name) || { count: 0, lastAt: '' }
      if (seen.count <= 0) allSeen = false
      parts.push(name + ' ×' + seen.count + (seen.lastAt ? ' @' + seen.lastAt : ''))
    }
    return item('events', allSeen ? 'ok' : 'unverified', parts.join(' · '))
  }

  function checkCommands() {
    if (!state.commands.seen) {
      return item('commands', 'degraded', 'ctx.inject(["commands"]): not entered')
    }
    const failed = []
    let registered = 0
    for (const name of CONTRACTS.commands) {
      const error = state.commands.items.get(name)
      if (error === undefined) failed.push(name + ': not registered')
      else if (error) failed.push(name + ': ' + error)
      else registered += 1
    }
    if (failed.length === 0) {
      return item('commands', 'ok', 'scope.commands.register: ' + registered + '/' + CONTRACTS.commands.length)
    }
    return item('commands', 'degraded', 'scope.commands.register: ' + registered + '/' + CONTRACTS.commands.length + ' · ' + failed.join(' · '))
  }

  function checkRemotes() {
    const failed = []
    for (const key of CONTRACTS.hostRemotes) {
      const error = state.remotes.get(key)
      if (error === undefined) failed.push(key + ': not provided')
      else if (error) failed.push(key + ': ' + error)
    }
    if (failed.length === 0) {
      return item('remotes', 'ok', 'ctx.provide: ' + CONTRACTS.hostRemotes.length + '/' + CONTRACTS.hostRemotes.length + ' · ' + CONTRACTS.hostRemotes.join(' / '))
    }
    return item('remotes', 'degraded', 'ctx.provide: ' + failed.join(' · '))
  }

  function checkCompaction() {
    const { seam, registered, error } = state.compaction
    if (seam === null && registered === null) {
      return item('compaction', 'unknown', 'probe: compaction registration never reported')
    }
    if (seam === false) return item('compaction', 'degraded', CONTRACTS.compactionPackage + ': unresolved')
    if (registered === true) return item('compaction', 'ok', CONTRACTS.compactionPackage + ' ok · ctx.compaction: registered')
    return item('compaction', 'degraded', 'ctx.compaction: ' + (error || 'not registered'))
  }

  function checkServices() {
    const get = (name) => {
      try {
        return ctx && typeof ctx.get === 'function' ? ctx.get(name, false) : undefined
      } catch {
        return undefined
      }
    }
    const parts = []
    let bad = false
    for (const row of CONTRACTS.hostServices) {
      const service = get(row.name)
      const said = row.methods.map((method) => {
        const ok = Boolean(service) && typeof service[method.name] === 'function'
        if (!ok && method.required) bad = true
        return method.name + ' ' + (ok ? 'ok' : method.required ? 'missing' : 'optional missing')
      })
      parts.push(row.name + ': ' + said.join(', '))
    }
    return item('services', bad ? 'degraded' : 'ok', parts.join(' · '))
  }

  async function runKernelCheck(stage) {
    if (stage !== 'full') {
      return { item: item('kernel', 'unverified', 'kernel: not probed yet (full check runs on settings open or re-check)'), facts: null }
    }
    if (!binary) return { item: item('kernel', 'unknown', 'kernel resolver: absent'), facts: null }
    try {
      const status = kernelStatus({ packageDir, binDir, binary })
      const kernel = status && status.kernel ? status.kernel : {}
      const present = kernel.present === true
      const expected = kernel.expected || ''
      // The copy the kernel process itself would run: a binary inside the session
      // workspace is launched with the session's sandbox token and cannot write the
      // archive (R6), so a selftest started from the original path fails in a real
      // host while the plugin - which runs the staged copy - works.
      const runPath = present && kernel.path ? stageBinary(kernel.path, { binDir, log }) : ''
      const digest = runPath ? sha256Of(runPath) : ''
      const facts = {
        version: kernel.version || '',
        path: runPath || kernel.path || '',
        source: kernel.source || '',
        state: kernel.state || '',
        expected,
        sha256: digest,
        selftest: '',
      }
      if (!present) {
        const detail = kernel.state === 'unsupported'
          ? 'kernel missing · no prebuilt for ' + (status.target || (process.platform + '-' + process.arch))
          : 'kernel missing · expected ' + (expected || '—')
        return { item: item('kernel', 'failed', detail), facts }
      }
      const shown = runPath || kernel.path
      if (kernel.state === 'unknown' || !kernel.version) {
        return { item: item('kernel', 'failed', 'adgc version: unreadable · ' + shown + ' · expected ' + (expected || '—')), facts }
      }
      if (kernel.state === 'stale') {
        return { item: item('kernel', 'failed', 'adgc ' + kernel.version + ' · expected ' + expected + ' · ' + kernel.source + ' · ' + shown), facts }
      }
      const checked = await selftest(runPath, { archive: archiveDir })
      facts.selftest = checked.ok ? 'ok' : ('exit ' + (checked.code === null ? '—' : checked.code) + (checked.error ? ' · ' + checked.error : ''))
      if (!checked.ok) {
        return { item: item('kernel', 'failed', 'adgc ' + kernel.version + ' · selftest ' + facts.selftest + ' · ' + shown), facts }
      }
      return { item: item('kernel', 'ok', 'adgc ' + kernel.version + ' · expected ' + (expected || '—') + ' · selftest 0 · ' + kernel.source + ' · ' + shown), facts }
    } catch (error) {
      log('health probe kernel failed: ' + message(error))
      return { item: item('kernel', 'unknown', 'probe error: ' + message(error)), facts: null }
    }
  }

  function hostVersionOf() {
    try {
      return String(readVersion() || '')
    } catch {
      return ''
    }
  }

  function baseEnv(stage, generatedAt, hostVersion) {
    let pluginVersion = ''
    try {
      pluginVersion = currentVersion(packageDir)
    } catch {
      pluginVersion = ''
    }
    return {
      stage,
      generatedAt,
      pluginVersion,
      pluginDir: packageDir,
      hostVersion,
      hostRange: hostRangeOf(packageDir),
      tested: TESTED_DSH,
      kernelVersion: state.kernel ? state.kernel.version : '',
      kernelPath: state.kernel ? state.kernel.path : '',
      kernelSha256: state.kernel ? state.kernel.sha256 : '',
      kernelSource: state.kernel ? state.kernel.source : '',
      archiveDir,
      binDir,
      reportPath,
      maintainer: state.maintainer === true,
    }
  }

  // One probe per host-side check. The kernel is not here: it is the only async
  // probe and arrives as the caller's kernelItem. finish() walks CHECKS, so the
  // order and the roster come from the checklist - a host check without a probe
  // reports itself as such instead of vanishing from the list.
  const PROBES = {
    hostVersion: (host) => checkHostVersion(host),
    configSchema: checkConfig,
    tools: checkTools,
    events: checkEvents,
    commands: checkCommands,
    remotes: checkRemotes,
    compaction: checkCompaction,
    services: checkServices,
  }

  function finish(stage, generatedAt, hostVersion, kernelItem) {
    const items = []
    for (const check of CHECKS) {
      if (check.side !== 'host') continue
      if (check.id === 'kernel') { items.push(kernelItem); continue }
      const run = PROBES[check.id]
      items.push(run ? guards(check.id, () => run(hostVersion)) : item(check.id, 'unknown', 'probe: no probe for this check'))
    }
    const summary = summarize(items)
    return {
      stage,
      generatedAt,
      overall: summary.overall,
      counts: summary.counts,
      items,
      env: baseEnv(stage, generatedAt, hostVersion),
    }
  }

  /** The in-memory half: no child process, no file read beyond the manifests. */
  function light() {
    const at = stamp()
    const hostVersion = hostVersionOf()
    const kernelItem = item('kernel', 'unverified', 'kernel: not probed yet (full check runs on settings open or re-check)')
    return finish('light', at, hostVersion, kernelItem)
  }

  /** Everything, including the kernel's own version, sha256 and selftest. */
  async function full() {
    const at = stamp()
    const hostVersion = hostVersionOf()
    const kernel = await runKernelCheck('full')
    state.kernel = kernel.facts
    return finish('full', at, hostVersion, kernel.item)
  }

  return {
    config,
    tool,
    commandsInjected,
    command,
    remote,
    onProvide,
    compaction,
    touch,
    light,
    full,
    setMaintainer(value) { state.maintainer = value === true },
    reportPath,
  }
}

// ------------------------------------------------------------ summaries etc.

export function summarize(items) {
  const counts = { ok: 0, degraded: 0, failed: 0, unknown: 0, unverified: 0 }
  for (const entry of Array.isArray(items) ? items : []) {
    if (entry && Object.prototype.hasOwnProperty.call(counts, entry.status)) counts[entry.status] += 1
  }
  const overall = counts.failed > 0 ? 'failed' : counts.degraded > 0 || counts.unknown > 0 ? 'degraded' : 'ok'
  return { counts, overall }
}

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** The browser's report arrives as JSON; anything else is taken as "did not report". */
export function parseFindings(raw) {
  if (plainObject(raw)) return raw
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  try {
    const value = JSON.parse(raw)
    return plainObject(value) ? value : undefined
  } catch {
    return undefined
  }
}

function clientItem(id, status, detail) {
  const check = CHECK_BY_ID.get(id)
  return {
    id,
    side: 'client',
    core: check ? check.core === true : false,
    status,
    detail,
  }
}

/**
 * The four client-side verdicts, built from what the browser reported. The
 * browser only knows what it can see: whether each slot registration ran, whether
 * each remote namespace resolved, whether the config handle came back. Nothing is
 * guessed: no report at all means "cannot judge", never green.
 */
export function clientItems(findings) {
  const known = plainObject(findings)
  const seats = known ? findings.seats : undefined
  const remotes = known ? findings.remotes : undefined
  const items = []

  if (!plainObject(seats)) {
    items.push(clientItem('clientSlots', 'unknown', known ? 'client findings: incomplete' : 'client findings: absent'))
  } else {
    const errors = plainObject(findings.seatErrors) ? findings.seatErrors : {}
    const missing = []
    const failed = []
    for (const seat of CONTRACTS.clientSeats) {
      const key = seatKey(seat)
      if (seats[key] === true) continue
      missing.push(key)
      const error = errors[key]
      if (typeof error === 'string' && error) failed.push(key + ': ' + error)
    }
    if (missing.length === 0) items.push(clientItem('clientSlots', 'ok', 'seats: ' + CONTRACTS.clientSeats.length + '/' + CONTRACTS.clientSeats.length))
    else items.push(clientItem('clientSlots', 'degraded', 'missing: ' + missing.join(', ') + (failed.length ? ' · ' + failed.join(' · ') : '')))
  }

  if (!plainObject(remotes) || (known && typeof findings.mount !== 'boolean')) {
    items.push(clientItem('clientRemotes', 'unknown', known ? 'client findings: incomplete' : 'client findings: absent'))
  } else if (findings.mount !== true) {
    const error = typeof findings.mountError === 'string' && findings.mountError ? ' · ' + findings.mountError : ''
    items.push(clientItem('clientRemotes', 'degraded', 'remote.$mount: failed' + error))
  } else {
    const missing = CONTRACTS.clientRemotes.filter((name) => remotes[name] !== true)
    if (missing.length === 0) items.push(clientItem('clientRemotes', 'ok', 'remote.$mount ok · namespaces: ' + CONTRACTS.clientRemotes.length + '/' + CONTRACTS.clientRemotes.length))
    else items.push(clientItem('clientRemotes', 'degraded', 'missing: ' + missing.join(', ')))
  }

  if (!known || typeof findings.configForms !== 'boolean') {
    items.push(clientItem('clientConfigForms', 'unknown', known ? 'client findings: incomplete' : 'client findings: absent'))
  } else if (findings.configForms === true) {
    items.push(clientItem('clientConfigForms', 'ok', 'configForms.get("' + NS + '"): ok'))
  } else {
    items.push(clientItem('clientConfigForms', 'degraded', 'configForms.get("' + NS + '"): missing'))
  }

  if (!known || typeof findings.locale !== 'boolean') {
    items.push(clientItem('clientLocale', 'unknown', known ? 'client findings: incomplete' : 'client findings: absent'))
  } else if (findings.locale === true) {
    items.push(clientItem('clientLocale', 'ok', 'locale.register: ok'))
  } else {
    items.push(clientItem('clientLocale', 'degraded', 'locale.register: failed'))
  }

  return items
}

/** Host verdicts plus the browser's own four, in checklist order. */
export function mergedSnapshot(hostSnapshot, findings) {
  const base = hostSnapshot && typeof hostSnapshot === 'object' ? hostSnapshot : {}
  const hostItems = Array.isArray(base.items) ? base.items : []
  const items = hostItems.concat(clientItems(findings))
  const summary = summarize(items)
  return Object.assign({}, base, { items, overall: summary.overall, counts: summary.counts })
}

// ---------------------------------------------------------------- the report

/**
 * The report a person (or an Agent on the same machine) can read and act on.
 *
 * Local absolute paths and interface names on purpose; no conversation content
 * ever reaches this file. Every abnormal item is spelled out (state, expected vs
 * actual, what is lost, what to do); healthy items collapse to one line, and the
 * never-fired passive observations get their own short list because they are not
 * faults.
 */
export function renderReport(snapshot) {
  const data = snapshot && typeof snapshot === 'object' ? snapshot : {}
  const env = data.env && typeof data.env === 'object' ? data.env : {}
  const items = Array.isArray(data.items) ? data.items : []
  const good = items.filter((entry) => entry.status === 'ok')
  const pending = items.filter((entry) => entry.status === 'unverified')
  const bad = items.filter((entry) => entry.status !== 'ok' && entry.status !== 'unverified')
  const summary = summarize(items)
  const overall = data.overall || summary.overall
  const title = (id) => (CHECK_BY_ID.get(id) || { title: id }).title
  const lines = []

  lines.push('# dsh-adg-compact 健康检查报告', '')
  lines.push('总状态：**' + (OVERALL_LABEL[overall] || overall) + '**（异常 ' + bad.length + ' 项 · 正常 ' + good.length + ' 项 · 尚未验证 ' + pending.length + ' 项）')
  lines.push('生成时间：' + (env.generatedAt || data.generatedAt || ''))
  lines.push('')
  lines.push('> 本报告由 dsh-adg-compact 插件在宿主进程内只读检查后写出，每次完整检查覆盖写同一路径；只包含本机路径与环境事实，不包含会话内容。', '')

  lines.push('## 给 Agent 的说明', '')
  lines.push('- 这份文档回答一件事：这台机器上 dsh-adg-compact 依赖的宿主契约与客户端接线，此刻还有没有接通。总状态三档：正常 / 部分降级 / 失效；「尚未验证」不算故障。')
  lines.push('- 每条异常项给出 期望 / 实际 / 你失去了什么 / 怎么办；「实际」里的名字是宿主接口原名（例如 ctx.tools.register、agent/pre-step、settings.section），可以直接到宿主源码或插件源码里核对。')
  lines.push('- 检查是只读的：不下载、不修复、不改配置、不发网络请求、不发起模型调用。某项探针自身出错只会让该项变成「无法判定」，不会影响插件其余功能。')
  lines.push('- 修复后的复核：改了 plugin/index.js 或 plugin/lib/ 需要宿主重新加载插件（新会话或重启 dsh）；改了 plugin/client.js 刷新页面即可；node --test plugin/test/*.test.mjs 应当全绿。')
  if (env.maintainer === true) {
    lines.push('- 安装形态（宿主侧判定）：**维护者**——插件目录的上一级有 .git，或从插件管理器读到的安装来源是 link:。')
    lines.push('- 维护者修复路径：直接在仓库里改，跑 node --test plugin/test/*.test.mjs（改过 Rust 先 cargo build --release），红线见 AGENTS.md，发版流程见 docs/releasing.md。')
  } else {
    lines.push('- 安装形态（宿主侧判定）：**非维护者**——发布包安装。')
    lines.push('- 非维护者修复路径：把本报告贴进 GitHub Issue（https://github.com/' + REPO + '/issues）；或者把它交给在这台机器上运行的 Agent，让它按每条「期望 vs 实际」先在本机排查修好，再把结果贴进 Issue。问题出在插件或内核本身时，按每条「怎么办」更新插件 / 内核后再检查一次。')
  }
  lines.push('')

  lines.push('## 环境事实', '')
  lines.push('- 安装形态：' + (env.maintainer === true ? '维护者' : '非维护者') + (env.maintainer === true ? '（.git 开发克隆或 link: 安装）' : '（发布包安装）'))
  lines.push('- 插件版本：' + (env.pluginVersion || '—') + '（目录：' + (env.pluginDir || '—') + '）')
  lines.push('- 宿主版本：' + (env.hostVersion || '读不出') + '（engines.dsh：' + (env.hostRange || '未声明') + '；本清单验证版本：' + (env.tested || TESTED_DSH) + '）')
  if (data.stage === 'full') {
    const hex = env.kernelSha256 ? String(env.kernelSha256).slice(0, 16) + '…' : '—'
    lines.push('- 内核版本：' + (env.kernelVersion ? 'adgc ' + env.kernelVersion : '未装或读不出') + '（路径：' + (env.kernelPath || '—') + '；来源：' + (env.kernelSource || '—') + '；sha256：' + hex + '）')
  } else {
    lines.push('- 内核版本：本次为启动轻量检查，未探测内核（打开设置页或点「重新检查」会运行完整检查）')
  }
  lines.push('- 归档目录：' + (env.archiveDir || '—'))
  lines.push('- 报告路径：' + (env.reportPath || '—'))
  lines.push('- 本次检查：' + (data.stage === 'full' ? '完整（含内核版本、sha256 与 selftest）' : '启动轻量（仅内存检查）'))
  lines.push('')

  lines.push('## 异常项（' + bad.length + '）', '')
  if (bad.length === 0) {
    lines.push('无。', '')
  } else {
    bad.forEach((entry, index) => {
      const check = CHECK_BY_ID.get(entry.id) || { title: entry.id, expect: '', loses: '', fix: '' }
      lines.push('### ' + (index + 1) + '. [' + (STATUS_LABEL[entry.status] || entry.status) + '] ' + check.title + '（' + entry.id + '）')
      lines.push('- 能力：' + check.title)
      lines.push('- 期望：' + check.expect)
      lines.push('- 实际：' + (entry.detail || '—'))
      lines.push('- 你失去了什么：' + check.loses)
      lines.push('- 怎么办：' + check.fix)
      lines.push('')
    })
  }

  if (pending.length > 0) {
    lines.push('## 尚未验证（' + pending.length + '）', '')
    lines.push('「尚未验证」不是故障：被动计数在本次插件加载以来还没等到该事件触发。它不拉低总状态。', '')
    for (const entry of pending) {
      lines.push('- ' + title(entry.id) + '（' + entry.id + '）：' + (entry.detail || '—'))
    }
    lines.push('')
  }

  lines.push('## 正常项（' + good.length + '）', '')
  lines.push(good.length === 0 ? '无。' : '正常 ' + good.length + ' 项：' + good.map((entry) => title(entry.id)).join('、'), '')

  return lines.join('\n')
}

/** Overwrite the one report path. Returns {ok, path} or {ok:false, error}. */
export function writeReport(file, text) {
  if (typeof file !== 'string' || file === '') return { ok: false, error: 'report path: absent' }
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text, 'utf8')
    return { ok: true, path: file }
  } catch (error) {
    return { ok: false, error: message(error) }
  }
}
