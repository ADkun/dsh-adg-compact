/**
 * dsh-adg-compact - five tools, two fold commands, and two hooks over a Rust kernel.
 *
 * fold      fold a settled span of the conversation into one note, archive the
 *           original, leave the cached prompt prefix alone.
 * unfold    read an archived span back, whole or by line range.
 * recall    full-text search across every archived span, with context lines.
 * budget    how full the context is, what the archive holds, what fold protects.
 * /hotfold  the same fold as a human command, reusing the warm session prefix:
 *           type it, optionally with a focus.
 * /coldfold the same fold as a human command through the cold shape - rules as the
 *           system prompt, the span and nothing else, no cached prefix to reuse.
 *
 * Plus three automatic behaviours: a growth notice when the context has grown by a
 * configured step without a fold, an interactive soft reminder the model steers with
 * `delay`, and shape-aware slimming of oversized tool results before they ever enter
 * the context.
 *
 * All the byte work - frames, compression, line offsets, search, the fold plan,
 * the summarising instruction - lives in the adgc binary. This file owns policy:
 * when to act, what to say, and how to fail. That split is what lets a second
 * client reuse the same kernel without re-deriving any of it.
 */

import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { Kernel, KernelError } from './lib/kernel.mjs'
import { detectLanguage, delayText, describeReason, formatStamp, idleMinutes, newCompactionId, planNodes, planPayload, planTail, readSurface, renderGrowthNotice, renderSoftNotice, renderNote, spanText, turnState } from './lib/fold.mjs'
import { binaryCandidates, chooseKernel } from './lib/binary.mjs'
import { stageBinary } from './lib/stage.mjs'
import { registerUpdateService } from './lib/update-service.mjs'
import { createFoldNews, registerNewsService } from './lib/news-service.mjs'
import { createSessionStats, createSlotGate, registerStatsService } from './lib/stats-service.mjs'
import { createCleanupService, registerCleanupService, scanLiveSessionIds } from './lib/cleanup-service.mjs'
import { createCompactionEngine, loadCompactionSeam } from './lib/compaction-engine.mjs'

export const name = 'dsh-adg-compact'
export const inject = ['tools']

const NS = 'dsh-adg-compact'
const TOOLS = ['fold', 'unfold', 'recall', 'budget', 'delay']
const SCHEMA_SPECIFIER = '@deepseek-ai/schemastery'

const DEFAULTS = {
  enabled: true,
  protectMessages: 0,
  growthRatio: 0.5,
  growthCeiling: 500000,
  noticeStep: 0,
  softEnabled: true,
  softGrowthRatio: 0.1,
  softGrowthCeiling: 100000,
  forceFoldAt: 0.8,
  thresholdRatio: 0.8,
  retainRatio: 0.16,
  coldCompactAfterMinutes: 0,
  minFoldTokens: 8000,
  slimThresholdTokens: 4096,
  slimSpillSkipTools: 'read, glob',
  contextLines: 5,
  summaryModel: '',
  summaryEffort: '',
  summaryBudgetPercent: 50,
  noteLanguage: '',
  binary: '',
  archive: '',
}

/**
 * Thinking effort, least to greatest. The names are ours and fixed: a model
 * publishes its own vocabulary ("highest", "budget-8"), so a configured name is
 * resolved to the nearest published one - the lower of two equally near - and a
 * route that publishes none is left alone.
 */
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const EFFORTS = new Set(EFFORT_ORDER)

// ---------------------------------------------------------------- configuration

function safeHomedir() {
  try {
    return homedir()
  } catch {
    return ''
  }
}

function schemaBases() {
  const bases = [import.meta.url]
  const home = process.env.DSH_HOME || safeHomedir()
  const dirs = []
  if (process.env.DSH_PROFILE_DIR) dirs.push(process.env.DSH_PROFILE_DIR)
  if (home && process.env.DSH_PROFILE) dirs.push(join(home, 'profiles', process.env.DSH_PROFILE))
  if (home) {
    try {
      for (const entry of readdirSync(join(home, 'profiles'))) {
        const dir = join(home, 'profiles', entry)
        try {
          if (statSync(join(dir, 'package.json')).isFile()) dirs.push(dir)
        } catch {
          // not a profile directory
        }
      }
    } catch {
      // no profiles directory
    }
  }
  if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh'))
  for (const dir of dirs) {
    try {
      bases.push(pathToFileURL(join(dir, 'package.json')).href)
    } catch {
      // unusable base
    }
  }
  return bases
}

/**
 * The settings form is generated from this descriptor. A deployment that cannot
 * resolve schemastery simply loses the form - never the plugin.
 */
function loadSchema() {
  for (const base of schemaBases()) {
    try {
      const require = createRequire(base)
      const z = require(SCHEMA_SPECIFIER)
      if (typeof z?.object !== 'function') continue
      return z.object({
        enabled: z.boolean().default(DEFAULTS.enabled).volatile(),
        protectMessages: z.number().min(0).default(DEFAULTS.protectMessages).volatile(),
        growthRatio: z.number().min(0.01).max(1).default(DEFAULTS.growthRatio).volatile(),
        growthCeiling: z.number().min(1000).default(DEFAULTS.growthCeiling).volatile(),
        noticeStep: z.number().min(0).default(DEFAULTS.noticeStep).volatile(),
        softEnabled: z.boolean().default(DEFAULTS.softEnabled).volatile(),
        softGrowthRatio: z.number().min(0.01).max(1).default(DEFAULTS.softGrowthRatio).volatile(),
        softGrowthCeiling: z.number().min(1000).default(DEFAULTS.softGrowthCeiling).volatile(),
        forceFoldAt: z.number().min(0.01).max(1).default(DEFAULTS.forceFoldAt).volatile(),
        thresholdRatio: z.number().min(0.01).max(1).default(DEFAULTS.thresholdRatio).volatile(),
        retainRatio: z.number().min(0.01).max(1).default(DEFAULTS.retainRatio).volatile(),
        coldCompactAfterMinutes: z.number().min(0).default(DEFAULTS.coldCompactAfterMinutes).volatile(),
        minFoldTokens: z.number().min(100).default(DEFAULTS.minFoldTokens).volatile(),
        slimThresholdTokens: z.number().min(200).default(DEFAULTS.slimThresholdTokens).volatile(),
        slimSpillSkipTools: z.string().default(DEFAULTS.slimSpillSkipTools).volatile(),
        contextLines: z.number().min(0).default(DEFAULTS.contextLines).volatile(),
        summaryModel: z.string().default(DEFAULTS.summaryModel).volatile(),
        summaryEffort: z.string().default(DEFAULTS.summaryEffort).volatile(),
        summaryBudgetPercent: z.number().min(1).default(DEFAULTS.summaryBudgetPercent).volatile(),
        noteLanguage: z.string().default(DEFAULTS.noteLanguage).volatile(),
        binary: z.string().default(DEFAULTS.binary).volatile(),
        archive: z.string().default(DEFAULTS.archive).volatile(),
      })
    } catch {
      // try the next base
    }
  }
  return undefined
}

export const Config = loadSchema()

/**
 * One config value, however the host hands it over.
 *
 * A schema marked `.volatile()` is live: the host passes a reactive accessor
 * (dsh-bash-local reads `config.timeoutMs.get()` the same way) rather than a
 * plain value, and a plain object reaches this code only from tests.
 */
function valueOf(entry) {
  if (entry && typeof entry.get === 'function') {
    try {
      return entry.get()
    } catch {
      return undefined
    }
  }
  return entry
}

/**
 * A live view of the config, not a snapshot.
 *
 * The schema marks every key `.volatile()`, so saving the settings form swaps the
 * value behind the accessor without re-applying the plugin. Reading through
 * getters means the next tool call or the next step already sees the new number -
 * no reload, no lost session. The two exceptions are structural: `binary` and
 * `archive` are read once when the kernel process starts.
 */
function resolveConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const pick = (name) => valueOf(source[name])
  const text = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim() : fallback)
  const count = (value, fallback, min) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= min ? Math.floor(parsed) : fallback
  }
  // A share of the window: strictly between nothing and everything.
  const ratio = (value, fallback) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed > 0 && parsed <= 1 ? parsed : fallback
  }
  const live = (read) => ({ enumerable: true, get: read })
  return Object.defineProperties({}, {
    enabled: live(() => (typeof pick('enabled') === 'boolean' ? pick('enabled') : DEFAULTS.enabled)),
    protectMessages: live(() => count(pick('protectMessages'), DEFAULTS.protectMessages, 0)),
    growthRatio: live(() => ratio(pick('growthRatio'), DEFAULTS.growthRatio)),
    growthCeiling: live(() => count(pick('growthCeiling'), DEFAULTS.growthCeiling, 1000)),
    noticeStep: live(() => count(pick('noticeStep'), DEFAULTS.noticeStep, 0)),
    softEnabled: live(() => (typeof pick('softEnabled') === 'boolean' ? pick('softEnabled') : DEFAULTS.softEnabled)),
    softGrowthRatio: live(() => ratio(pick('softGrowthRatio'), DEFAULTS.softGrowthRatio)),
    softGrowthCeiling: live(() => count(pick('softGrowthCeiling'), DEFAULTS.softGrowthCeiling, 1000)),
    forceFoldAt: live(() => ratio(pick('forceFoldAt'), DEFAULTS.forceFoldAt)),
    thresholdRatio: live(() => ratio(pick('thresholdRatio'), DEFAULTS.thresholdRatio)),
    retainRatio: live(() => ratio(pick('retainRatio'), DEFAULTS.retainRatio)),
    coldCompactAfterMinutes: live(() => count(pick('coldCompactAfterMinutes'), DEFAULTS.coldCompactAfterMinutes, 0)),
    minFoldTokens: live(() => count(pick('minFoldTokens'), DEFAULTS.minFoldTokens, 100)),
    slimThresholdTokens: live(() => count(pick('slimThresholdTokens'), DEFAULTS.slimThresholdTokens, 200)),
    slimSpillSkipTools: live(() => (typeof pick('slimSpillSkipTools') === 'string' ? pick('slimSpillSkipTools') : DEFAULTS.slimSpillSkipTools)),
    contextLines: live(() => count(pick('contextLines'), DEFAULTS.contextLines, 0)),
    summaryModel: live(() => text(pick('summaryModel'), '')),
    summaryEffort: live(() => text(pick('summaryEffort'), '').toLowerCase()),
    summaryBudgetPercent: live(() => count(pick('summaryBudgetPercent'), DEFAULTS.summaryBudgetPercent, 1)),
    noteLanguage: live(() => text(pick('noteLanguage'), '')),
    binary: live(() => text(pick('binary'), '')),
    archive: live(() => text(pick('archive'), '')),
  })
}

/** How long one summarising request may take before the fold gives up. */
const SUMMARISE_TIMEOUT_MS = 120_000

/**
 * The sentence that lets a span start with the model and still be a legal
 * conversation. It says nothing about the task; it only names the seam.
 */
const MID_TURN_OPENER =
  'The recording you are reading starts mid-turn. Every message after this one is the session itself, in order.'

/**
 * The kinds of user message that carry something a note has to remember.
 *
 * Not "everything that is not noise": the harness also speaks in its own voice
 * to deliver substance — a background subagent's closing report, a finished job
 * with its exit code, the pictures a PTC step was looking at. Dropping those
 * made notes quietly forget that a subagent had reported anything at all.
 *
 * Matched on the part before the slash: the platform writes both `skill-catalog`
 * and `skill-catalog/catalog` depending on the form.
 */
const CARRIED_USER_KINDS = new Set([
  'user',
  // A task that arrived through a chat channel is still the task. Measured over
  // 1,091 real logs: `bot` 511 messages, `goal` 15 (the user answering a goal
  // question), `user-question-reply` 13, `schedule` 35 (a timed task firing),
  // `skill-invocation` 93, `insert-context` 658 (text the user pasted in). All of
  // them were being dropped as harness noise, and a note would then describe work
  // with no idea what it was for.
  'bot',
  'goal',
  'user-question-reply',
  'schedule',
  'skill-invocation',
  'insert-context',
  'agent-message',
  'user-approval',
  'agent-instructions',
  'compact-checkpoint',
  'subagent-settled',
  'tool-jobs',
  'ptc-mode',
])

/**
 * Keep model turns and tool output whatever their source says, and drop only
 * injected *user* messages.
 *
 * Narrow on purpose. An allowlist over every kind would silently drop an
 * assistant turn whose source the platform renames, and a dropped assistant turn
 * leaves its tool results behind with nothing that called them — a request many
 * providers refuse outright.
 */
function wantedInReplay(message) {
  if (!message || message.role !== 'user') return true
  const source = message.source ? String(message.source.kind || '') : ''
  if (!source) return true
  return CARRIED_USER_KINDS.has(source.split('/')[0])
}

/**
 * What the summariser is allowed to read of one message.
 *
 * Reasoning blocks are the previous model's private draft — a median 36% of the
 * replayed text in a measured sweep of 754 folds. They are not what the session
 * did, they cost real money on every fold, and sending one vendor's reasoning to
 * another vendor (the summary model can be set anywhere) is not a thing to do
 * silently. The archive still holds them verbatim for `unfold`.
 */
function withoutReasoning(message) {
  const content = Array.isArray(message.content) ? message.content.filter((block) => block && block.type !== 'reasoning') : []
  return { ...message, content }
}

/**
 * One node as the cold request will carry it, or undefined when it is dropped.
 *
 * One predicate, two readers: the request that is sent and the sentence that tells
 * the model where the span is. Counting in one place and sending from another is how
 * a guide ends up promising seven messages over a request that holds three.
 */
function replayMessage(node) {
  if (!node || !node.message) return undefined
  if (!wantedInReplay(node.message)) return undefined
  const trimmed = withoutReasoning(node.message)
  const content = Array.isArray(trimmed.content) ? trimmed.content : []
  // An assistant message that held nothing but reasoning has nothing left to say
  // once the draft is stripped, and an empty message is a request several providers
  // refuse. Measured: 56 of 45,774 assistant messages in real logs are reasoning-only.
  if (content.length === 0) return undefined
  return trimmed
}

/**
 * The archive block a checkpoint note names, so a merged note can list where each
 * earlier note's original still lives. New notes carry it on their source; an older
 * note only says it in its text ("block …" / "区块 …"), read here as a fallback. Every
 * child block stays in the archive, so unfold reaches it either way.
 */
function blockOfNode(node) {
  const source = node && node.message && node.message.source
  if (source && typeof source.block === 'string' && source.block) return source.block
  const content = node && node.message && Array.isArray(node.message.content) ? node.message.content : []
  const text = content.map((block) => (block && typeof block.text === 'string' ? block.text : '')).join('\n')
  const match = /(?:block|区块)\s+([A-Za-z0-9_-]+)/.exec(text)
  return match ? match[1] : undefined
}

function message(error) {
  return error && error.message ? String(error.message) : String(error)
}

function dshHome() {
  if (process.env.DSH_HOME) return process.env.DSH_HOME
  const home = safeHomedir()
  return home ? join(home, '.dsh') : '.'
}

// ------------------------------------------------------------------- the plugin

export async function apply(ctx, config) {
  const cfg = resolveConfig(config)
  // fileURLToPath, not .pathname: an install path with a space or a Chinese
  // character arrives percent-encoded through a URL and would never resolve.
  const packageDir = fileURLToPath(new URL('.', import.meta.url))
  const archiveDir = cfg.archive || join(dshHome(), 'state', NS, 'archive')
  const log = (entry) => {
    if (process.env.ADGC_DEBUG) console.error('[adgc] ' + entry)
    try {
      ctx.logger?.debug?.(NS + ': ' + entry)
    } catch {
      // logging never breaks a call
    }
  }

  if (process.env.ADGC_DEBUG) console.error('[adgc] raw config: ' + JSON.stringify(config) + ' resolved: ' + JSON.stringify(cfg))

  // A key the schema does not know is not an error to the platform: it is passed
  // through untouched, and the settings page can neither show nor delete it. That
  // is how a renamed knob keeps a number the user set under the old name and
  // silently falls back to the default - say so once, out loud.
  const stale = Object.keys(config && typeof config === 'object' ? config : {})
    .filter((key) => !(key in DEFAULTS))
  if (stale.length > 0) log('ignoring unknown config keys: ' + stale.join(', '))

  const binDir = join(dshHome(), 'state', NS, 'bin')

  /**
   * The binary can change under us (a download, a rebuild), so resolve per use.
   *
   * One resolver for both the spawn path and the settings card: a card that
   * answered from its own walk of the candidates could report a kernel that is
   * not the one running, which is the very confusion this resolver exists to end.
   */
  const chosenKernel = () => chooseKernel(binaryCandidates(cfg.binary, packageDir, binDir), { log })

  // Run the kernel from a staged copy: a binary inside the session workspace is
  // launched with the workspace's sandbox token and cannot write the archive.
  const kernel = new Kernel({
    binary: () => stageBinary(chosenKernel().path, { binDir, log }),
    archive: archiveDir,
    log,
  })
  ctx.effect(() => () => kernel.dispose(), NS + ': stop the kernel')

  // The settings page's update card talks to this service. An install with no
  // binary can download one, and an install whose kernel fell behind can download
  // a current one - the card reports the version, this service replaces the file,
  // and restarting the kernel is what makes the new one the one that runs.
  ctx.effect(
    () => registerUpdateService(ctx, {
      packageDir,
      binDir,
      log,
      binary: chosenKernel,
      restartKernel: () => kernel.restart(),
    }),
    NS + ': update service',
  )

  // What a fold is doing, for the banner above the input box. Memory only, one
  // record per Session, gone with the plugin fiber like everything else here.
  const news = createFoldNews()
  ctx.effect(() => registerNewsService(ctx, { news, log }), NS + ': news service')

  // The composer's ledger: per Session, how many folds landed and how much the
  // folds and trims have taken out. Persistent (the archive holds it), unlike the
  // news above. loadAll runs on the first read only, so an idle Composer pays
  // nothing and a Session with no turn yet still shows its old counters.
  const stats = createSessionStats({ loadAll: () => loadAllStats({ kernel, log }) })
  ctx.effect(() => registerStatsService(ctx, { stats, log }), NS + ': stats service')

  // The cleanup panel. One action does two jobs: it drops tool-output spill older
  // than N days, and it purges the whole archive of a session that no longer
  // exists on this machine (a third-party plugin can delete a session's local log;
  // its blocks, ledger, state and spills are then dead weight). The live set is
  // read from disk here, so the kernel never has to know the Host's layout.
  const cleanup = createCleanupService({
    run: async (days) => {
      const live = scanLiveSessionIds(dshHome())
      const payload = Buffer.from([...live.ids].join('\n'), 'utf8')
      const result = await call(kernel, 'cleanup', { days, orphans: live.scanned }, payload)
      return Object.assign({}, result.body, { orphansSkipped: !live.scanned })
    },
  })
  ctx.effect(() => registerCleanupService(ctx, { cleanup, log }), NS + ': cleanup service')

  const meter = () => ctx.get('tokenMeter')
  const llm = () => ctx.get('llm')

  // The growth baseline is a hot cache here; the truth lives in the archive
  // (`session_state`), so a restart or a plugin reload resumes the same baseline
  // instead of starting from zero. See ensureGrowthState / saveGrowthState.
  const baselines = new WeakMap()

  const foldDeps = { cfg, kernel, meter, llm, log, baselines, news, stats }
  ctx.effect(() => registerTool(ctx, foldTool(foldDeps)), NS + ': register fold')
  ctx.effect(() => registerTool(ctx, unfoldTool({ kernel })), NS + ': register unfold')
  ctx.effect(() => registerTool(ctx, recallTool({ cfg, kernel })), NS + ': register recall')
  ctx.effect(() => registerTool(ctx, budgetTool({ cfg, kernel, meter })), NS + ': register budget')
  ctx.effect(() => registerTool(ctx, delayTool(foldDeps)), NS + ': register delay')
  // The human-driven doors onto the same fold: `/hotfold` (warm prefix) and `/coldfold`
  // (cold request, no cache reuse), each optionally with a focus. They ride in only
  // where a command registry is composed, so a host without one still gets the four
  // tools and the automatic behaviours and nothing breaks.
  ctx.inject(['commands'], (scope) => {
    for (const command of foldCommands(foldDeps)) {
      scope.effect(() => scope.commands.register(command), NS + ': register the /' + command.name + ' command')
    }
  })

  const slimmer = createSlimmer({ cfg, kernel, log, stats, meter })
  ctx.on('tools/post-execute', (exec, result, next) => slimmer(exec, result, next))

  const forceFold = createForcedFold({ cfg, kernel, meter, llm, baselines, log, news, stats })
  const coldFold = createColdFolder({ cfg, kernel, meter, llm, baselines, log, news, stats })

  // A notice rides the step it was computed for: appending after the inner
  // listener lets every other context source settle first.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind !== 'enter' || !payload || !payload.agent) return decision
    const session = payload.agent.session
    // A session that has been silent past the cache's lifetime folds cold first:
    // nothing is cached to reuse, so the cheap model is the right one and the
    // pressure guard below has less to do.
    const cooled = await coldFold(session, payload)
    // Before the request that would carry a full window, not after it.
    if (!cooled) await forceFold(session, payload.signal)
    let notice
    let soft = false
    try {
      await ensureGrowthState({ cfg, kernel, meter: meter(), baselines, log }, session)
      // The two hard notices own the stage whenever they fire; only when neither
      // does the interactive soft reminder get to speak.
      notice = growthText({ cfg, meter: meter(), baselines }, session)
      if (notice) {
        muteSoft(baselines, session)
      } else {
        notice = softText({ cfg, meter: meter(), baselines }, session)
        soft = notice !== undefined
        if (soft && process.env.ADGC_DEBUG) {
          log('soft reminder fired')
          try { console.error('[adgc] soft reminder fired') } catch { /* debug only */ }
        }
      }
    } catch (error) {
      log('growth notice skipped: ' + message(error))
      return decision
    }
    if (!notice) return decision
    try {
      await saveGrowthState({ kernel, meter: meter(), baselines, log }, session)
    } catch (error) {
      log('growth state write skipped: ' + message(error))
    }
    const source = soft
      ? { kind: NS, form: 'soft-notice', summary: notice.slice(0, 120) }
      : { kind: NS, form: 'notice', summary: notice.slice(0, 120) }
    return {
      ...decision,
      messages: [...decision.messages, userMessage({ text: notice, source })],
    }
  })

  // The official compaction seam, last and optional: a thin adapter that puts
  // this same fold path behind ctx.compaction, so the host and external
  // harnesses can drive folding at the platform's own cadence. Where the seam
  // package cannot be resolved, or the context cannot host a service, the
  // plugin stays exactly what it was: five tools, two hooks, no takeover.
  try {
    const seam = await loadCompactionSeam()
    if (!seam) {
      log('the @deepseek-ai/dsh-compaction seam is not resolvable here; ctx.compaction stays unimplemented')
    } else {
      createCompactionEngine(seam, ctx, {
        cfg,
        log,
        meter,
        llm,
        measure: (session) => currentTokens(meter(), session),
        foldOnce: (session, options) => runFold(foldDeps, session, options.focus, options.signal, options),
      })
      log('the compaction engine is registered as ctx.compaction; its folds run the same path as the fold tool')
    }
  } catch (error) {
    log('the compaction engine was not registered: ' + message(error))
  }
}

// ------------------------------------------------------------- shared plumbing

/** One kernel call, with the archive given a stable, human-readable failure. */
async function call(kernel, method, fields, payload, signal) {
  try {
    return await kernel.call(method, fields, payload, signal)
  } catch (error) {
    if (error instanceof KernelError) {
      const friendly = {
        SPAWN_FAILED: 'the adgc binary could not be started - build it with cargo build --release, or set an absolute path in the plugin settings',
        EXITED: 'the adgc process exited',
        TIMEOUT: 'the adgc process stopped answering',
        BAD_FRAME: 'the adgc process sent a frame this client could not read',
        ABORTED: 'cancelled',
      }[error.code]
      const denied = error.code === 'EXITED' && /denied|拒绝访问|EACCES|EPERM/i.test(error.message)
      const hint = denied
        ? ' - the archive directory is outside what this session may write, so set "archive" in the plugin settings to a writable directory'
        : ''
      const wrapped = new Error((friendly ? error.code + ': ' + friendly + ' (' + error.message + ')' : error.message) + hint)
      // Callers branch on the kernel's own code (unknown_block, empty_query, ...).
      wrapped.code = error.code
      throw wrapped
    }
    throw error
  }
}

function sessionOf(exec) {
  const session = exec && exec.agent ? exec.agent.session : undefined
  if (!session) throw new Error('this tool needs a live session')
  return session
}

/** The one message shape this plugin mints: identity plus a producer source. */
function userMessage({ text, source }) {
  return { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source }
}

function allText(blocks) {
  return Array.isArray(blocks) && blocks.every((block) => block && block.type === 'text')
}

function compactNumber(value) {
  return Number(value || 0).toLocaleString('en-US')
}

function currentTokens(meter, session) {
  if (!meter || typeof meter.measure !== 'function') return 0
  try {
    const measurement = meter.measure(session)
    return Number(measurement.totalTokens) || 0
  } catch {
    return 0
  }
}

// ------------------------------------------------------------------ fold tool

/** The one line a fold prints, whoever ran it: the tool or a fold command. */
function foldText(value) {
  if (!value || value.status !== 'folded') {
    return 'nothing folded: ' + (value && value.detail ? value.detail : 'no reason given')
  }
  const turns = value.from_turn === value.to_turn
    ? 'turn ' + value.from_turn
    : 'turns ' + value.from_turn + '\u2013' + value.to_turn
  return 'folded ' + value.messages + ' messages (' + turns + '): ' +
    compactNumber(value.before) + ' \u2192 ' + compactNumber(value.after) + ' tokens, original in ' + value.block
}

/**
 * The tool boundary, and the one place a tool's declared output schema is enforced.
 *
 * Every tool declares `output.schema` with `additionalProperties: false`, and the host
 * validates each result against it: a returned key the schema does not name fails the
 * whole call. The fold tool once handed the model its internal transaction record
 * (compactionId, the *Seq fields, shadowedRange/shadowedSeqs/shadowedTokenCount,
 * summary) and the host rejected an otherwise-landed fold as "invalid output". Rather
 * than trust every execute() to hand out only declared keys, this projection runs at the
 * boundary for all tools and follows the declared shape: an object keeps exactly the keys
 * its schema's properties name (undefined ones dropped, so an optional field is simply
 * absent), an array maps each item through its items schema, and it recurses wherever the
 * schema closes a nested shape. A key a tool returns but its schema does not declare - at
 * any depth - never reaches the model. One mechanism, every tool.
 */
export function projectDeclared(schema, value) {
  if (!schema || typeof schema !== 'object') return value
  if (Array.isArray(value)) {
    return schema.items ? value.map((item) => projectDeclared(schema.items, item)) : value
  }
  if (value && typeof value === 'object') {
    const properties = schema.properties
    if (!properties) return value
    const crossed = {}
    for (const key of Object.keys(properties)) {
      if (value[key] !== undefined) crossed[key] = projectDeclared(properties[key], value[key])
    }
    return crossed
  }
  return value
}

/** Register a tool with its output contract enforced at the boundary (see projectDeclared). */
function registerTool(ctx, tool) {
  const schema = tool && tool.output && tool.output.schema
  if (!schema || !schema.properties) return ctx.tools.register(tool)
  const execute = tool.execute
  return ctx.tools.register({
    ...tool,
    async execute(args, exec) {
      return projectDeclared(schema, await execute.call(tool, args, exec))
    },
  })
}

/**
 * One fold, shared by the tool and the fold commands: fold the span, and on a real
 * fold reset the growth baseline so the next notice counts from here. Returns the
 * raw foldSpan result, still carrying the internal `foldable` diagnostic.
 *
 * The settle reads `measure().totalTokens` the instant the fold lands, when the
 * token meter is still anchored to the request that preceded it: totalTokens mixes
 * that provider sample with a heuristic delta for the folded span, so after a large
 * fold it overstates the small remainder (a provider/heuristic gap, tens of
 * thousands of tokens, survives the delta). Persisting that inflated number would
 * delay the next reminder by the same margin. We do not try to guess the true
 * remainder here - no fresh provider sample exists yet. The baseline is allowed to
 * read high for this one write, and ensureGrowthState re-anchors it down on the
 * first step whose measurement proves lower (see the downward re-anchor there). A
 * resume from the stale archive self-heals the same way.
 */
async function runFold(deps, session, focus, signal, extra) {
  const { cfg, kernel, meter, llm, log, baselines, news, stats } = deps
  const result = await foldSpan({ session, kernel, meter: meter(), llm: llm(), cfg, focus, signal, log, news, stats, ...(extra || {}) })
  if (result.status === 'folded') {
    const settled = currentTokens(meter(), session)
    baselines.set(session, { tokens: settled, noticeTokens: settled, notices: 0 })
    await saveGrowthState({ kernel, meter: meter(), baselines, log }, session)
  }
  return result
}

function foldTool(deps) {
  return {
    name: 'fold',
    description:
      'Fold a settled span of this conversation into one note, keeping the original in the local archive. ' +
      'The range is chosen for you: the stretch before the newest user message, or - when that is too small - ' +
      'the settled work after it, never across a tool call and its result, never over a note, never over the ' +
      'newest user message. Nothing outside the span changes. Refuses with a reason when nothing is ' +
      'safely foldable, and the reason says what is in the way. The newest messages are ' +
      'off-limits and the window slides forward as work continues, so a refusal now is not a ' +
      'promise about later - but do not retry, do more work and fold again. ' +
      'Pass focus to name something that must survive; call recall instead when you only need one detail.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        focus: { type: 'string', description: 'What the note must not lose, in your own words. Optional.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', description: 'folded or deferred' },
          block: { type: 'string', description: 'Archive block holding the original span.' },
          from_turn: { type: 'integer' },
          to_turn: { type: 'integer' },
          messages: { type: 'integer', description: 'How many surface messages the note replaced.' },
          before: { type: 'integer', description: 'Tokens the span held.' },
          after: { type: 'integer', description: 'Tokens the note costs.' },
          reason: { type: 'string', description: 'Why nothing was folded.' },
          detail: { type: 'string', description: 'One sentence explaining the refusal.' },
        },
        required: ['status'],
      },
      render(_args, value) {
        return [{ type: 'text', text: foldText(value) }]
      },
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const session = sessionOf(exec)
      const focus = args && typeof args.focus === 'string' ? args.focus : undefined
      // The boundary (registerTool → projectDeclared) keeps the internal transaction
      // record foldSpan returns for the compaction engine out of the tool's value.
      return runFold(deps, session, focus, exec.signal)
    },
  }
}

/**
 * `/hotfold` and `/coldfold` - the fold tool's behaviour behind human commands, so a
 * person can fold on demand instead of waiting for the model or a threshold.
 * `hotfold` takes the warm path the tool does (reuses the session's cached prefix);
 * `coldfold` forces the cold shape - rules as the system prompt, the span and nothing
 * else, no cache to reuse - the same request the idle cold folder makes, but started
 * by hand rather than by an idle timer. The text after either command is the same
 * `focus`. A refusal (nothing foldable) is a success carrying the reason, the way
 * `/compact` reports an empty history; a fold that throws is an error. No second code
 * path: both run the exact `runFold` the tool does, `coldfold` only adds `{ cold: true }`.
 */
function foldCommands(deps) {
  // One fold at a time per session, shared by both commands: they bypass the tool
  // scheduler (commands go straight through the registry), so without this a fast
  // double invocation - hot then cold - would pay for two model summaries and hand
  // the loser a misleading "conversation changed" error.
  const folding = new Set()
  const make = (name, description, cold) => ({
    name,
    description,
    input: { hint: '[focus - what the note must not lose]' },
    async handler(invocation) {
      const session = invocation.agent && invocation.agent.session
      if (!session) return { kind: 'error', text: 'This command needs a live session.' }
      if (folding.has(session)) return { kind: 'error', text: 'A fold is already running in this session.' }
      const focus = typeof invocation.rawInput === 'string' ? invocation.rawInput.trim() : ''
      folding.add(session)
      try {
        const result = await runFold(deps, session, focus.length > 0 ? focus : undefined, invocation.signal, cold ? { cold: true } : undefined)
        return { kind: 'success', text: foldText(result) }
      } catch (error) {
        if (invocation.signal && invocation.signal.aborted) return { kind: 'error', text: 'Fold cancelled.' }
        return { kind: 'error', text: message(error) }
      } finally {
        folding.delete(session)
      }
    },
  })
  return [
    make('hotfold', 'Fold older conversation history into one note, reusing the warm session prefix when reachable - falling back to a cold request otherwise (optional focus)', false),
    make('coldfold', 'Fold older conversation history into one note through a cold request, without reusing any cached prefix (optional focus)', true),
  ]
}

/**
 * The whole fold: plan, summarise, archive, append.
 *
 * Every step is ordered so that a failure leaves the conversation untouched and
 * unpaid: the model is asked first (a refusal costs nothing), the archive is
 * written once a note exists (no orphan blocks from failed summaries), and the
 * only irreversible act - the append - comes last, after the note is known to be
 * smaller than what it replaces.
 */
async function foldSpan({ session, kernel, meter, llm, cfg, focus, relax = false, cold = false, range = null, sourceCommandId, signal, log, news = null, stats = null }) {
  const nodes = readSurface(session, meter)
  // An empty surface is not a kernel error: it is the ordinary answer for a
  // session that has barely started, and saying so beats a failed round trip.
  if (nodes.length === 0) {
    return { status: 'deferred', reason: 'nothing_foldable', foldable: 0, messages: 0, detail: describeReason('nothing_foldable', 0, { messages: cfg.protectMessages }, { advice: true }) }
  }
  const window = { messages: cfg.protectMessages }
  let span
  if (range) {
    // compactRegion: the caller named a surface span, so the planner does not
    // choose. The edges are the caller's responsibility (the engine checks
    // tool-pairing balance before it gets here); a span that is no longer on
    // the surface, or names its ends in the wrong order, is refused untouched.
    const from = nodes.findIndex((node) => node.seq === range.start)
    const to = nodes.findIndex((node) => node.seq === range.end)
    if (from < 0 || to < 0) {
      throw stageError(new Error('the requested range is no longer on the surface; nothing was replaced'), 'changed')
    }
    if (to < from) {
      throw stageError(new Error('the requested range is reversed; nothing was replaced'), 'changed')
    }
    span = nodes.slice(from, to + 1)
  } else {
    // The note zone: every checkpoint note already on the surface, by token. Any note
    // present is folded in with the next fold, so a stale older note can never sit
    // beside a newer summary. The planner still refuses a merge that would have to eat
    // the live goal (a note on the far side of it), falling back to a plain fold.
    const noteZone = nodes.reduce((total, node) => total + (node.checkpoint ? node.tokens : 0), 0)
    const mergeNotes = nodes.some((node) => node.checkpoint)
    const planned = await call(kernel, 'plan', {
      protect_messages: cfg.protectMessages,
      min_fold_tokens: cfg.minFoldTokens,
      relax,
      merge_notes: mergeNotes,
      ...planTail(session),
    }, planPayload(planNodes(nodes)), signal)

    const plan = planned.body
    // When a fold refuses on a session that looks huge, the question is always the
    // same: what did the planner actually see? One line answers it.
    log(
      'plan: ' + nodes.length + ' messages, ' + nodes.reduce((total, node) => total + node.tokens, 0) +
      ' tokens, protect ' + cfg.protectMessages + ', floor ' + cfg.minFoldTokens +
      (mergeNotes ? ', notes ' + noteZone + ' (merge)' : '') + ' -> ' +
      (plan.reason ? String(plan.reason) : 'fold ' + String(plan.lower) + '..' + String(plan.upper) + ' (' + String(plan.tokens) + ' tokens)'),
    )
    if (plan.reason) {
      const need = plan.reason === 'too_small' ? Math.max(0, cfg.minFoldTokens - (Number(plan.tokens) || 0)) : 0
      return {
        status: 'deferred',
        reason: String(plan.reason),
        // The two numbers behind the verdict, so an unattended fold can be explained
        // from the log afterwards instead of re-run.
        foldable: Number(plan.tokens) || 0,
        messages: Number(plan.upper) - Number(plan.lower) || 0,
        detail: describeReason(plan.reason, need, window, { advice: true }),
      }
    }

    span = nodes.slice(plan.lower, plan.upper)
    if (span.length === 0) {
      return { status: 'deferred', reason: 'nothing_foldable', foldable: 0, messages: 0, detail: describeReason('nothing_foldable', 0, window, { advice: true }) }
    }
  }

  // 1. Summarise against the conversation's own prefix, so the span is a cache hit.
  const original = Buffer.from(spanText(span), 'utf8')
  const before = span.reduce((total, node) => total + node.tokens, 0)
  const shadowedHeuristic = span.reduce((total, node) => total + (node.heuristic || node.tokens), 0)
  // The fold output cap: a configurable share of the span (default 50%), with no
  // floor and no ceiling. It is a guard against a summariser looping into endless
  // output, not an aim - the model writes what is true and stops.
  const budget = Math.round((before * cfg.summaryBudgetPercent) / 100)
  const language = noteLanguageName(cfg.noteLanguage) || detectLanguage(original.toString('utf8'))
  // Which shape this request will really take, decided once: the guide sentence has
  // to describe that request, not the one the caller asked for. A warm fold that
  // cannot be built (no route, no readable surface) falls back to the cold shape,
  // and a guide counted for the warm shape would then be wrong by exactly the
  // messages the cold filter drops.
  const prefix = cold ? null : warmShape(session, span) || null
  const shapeCold = !prefix
  // A cold request drops the harness's own injections, and a stretch made only of
  // them leaves no conversation to fold: the model would get the rules and the ask
  // and nothing in between. Rare, cheap to refuse, and the archive keeps the text.
  if (shapeCold && !span.some((node) => replayMessage(node))) {
    return { status: 'deferred', reason: 'nothing_replayable', detail: describeReason('nothing_replayable', 0, window, { advice: true }) }
  }
  const rendered = await call(kernel, 'prompt.fold', {
    language,
    // Which shape this request takes, and where in it the span sits: a warm
    // request carries the whole session, so the ask has to say which part is
    // being folded or the model folds the opening.
    cold: shapeCold,
    span: guideSpan(span, shapeCold),
    ...(focus ? { focus } : {}),
  }, undefined, signal)
  const rules = String(rendered.body.rules)
  const directive = String(rendered.body.directive)
  const frame = language === 'Chinese' ? 'zh' : 'en'
  // Past this point the user is waiting on one model call - the only part of a
  // fold that takes real time. Everything above answers in milliseconds and
  // never reaches anyone, so it is not news. See lib/news-service.mjs.
  const compactionId = newCompactionId()
  if (news) news.begin(session, { id: compactionId, messages: span.length, before })
  try {
    let summary
    try {
      summary = await summarise({
        session,
        span,
        llm,
        rules,
        directive,
        maxTokens: budget,
        model: cfg.summaryModel,
        effort: cfg.summaryEffort,
        // The shape the prompt was rendered for, and the prefix that decision was made
        // on: deciding again inside summarise would let the guide and the request drift
        // apart in the one direction this guard does not cover, and it walks the whole
        // surface a second time for nothing.
        cold: shapeCold,
        prefix,
        signal,
        log,
      })
    } catch (error) {
      // Which stage a failure belongs to is what the compaction engine names it
      // by; the fold itself does not branch on it.
      throw stageError(error, 'summary')
    }
    // Whether the prefix was reused is the whole economics of a warm fold, and it
    // is invisible unless it is said out loud.
    log('summary on ' + summary.provider + '/' + summary.model + ' (' + (summary.warm ? 'warm' : 'cold') + '): ' +
      describeUsage(summary.usage))
    const note = summary.text.trim()
    if (!note) throw stageError(new Error('the summariser returned nothing; the conversation was not changed'), 'summary')

    // 2. Archive, once the note is known to exist. Doing it earlier would leave an
    // orphan block behind every refused or truncated summary.
    let put
    try {
      put = await call(kernel, 'archive.put', { session: String(session.id), kind: 'fold' }, original, signal)
    } catch (error) {
      throw stageError(error, 'archive')
    }
    const block = String(put.body.block_id)

    // 3. Append the pricing record and the replacement adjacently.
    // Every earlier note the span swallowed keeps its own archived block; the merged
    // note names them, so unfold still reaches each original through its child.
    const mergedBlocks = span.filter((node) => node.checkpoint).map(blockOfNode).filter(Boolean)
    const noteMessage = userMessage({
      text: renderNote(note, {
        language: frame,
        at: formatStamp(Date.now()),
        block,
        lines: Number(put.body.lines) || 1,
        messages: span.length,
        fromTurn: span[0].turn,
        toTurn: span[span.length - 1].turn,
        ...(mergedBlocks.length ? { merged: mergedBlocks } : {}),
      }),
      source: { kind: 'compact-checkpoint', compactionId, block, ...(sourceCommandId !== undefined ? { sourceCommandId } : {}) },
    })

    let after = 0
    if (meter && typeof meter.estimateMessage === 'function') {
      try {
        after = Number(meter.estimateMessage(noteMessage)) || 0
      } catch {
        after = 0
      }
    }
    if (after === 0) after = Math.max(1, Math.round(noteMessage.content[0].text.length / 3.6))

    // A note that is not smaller is a note that costs money for nothing.
    if (after >= before) {
      throw stageError(new Error('the note would not be smaller than the span (' + after + ' >= ' + before + ' tokens); the conversation was not changed'), 'shrink')
    }

    // The note exists, the block exists, and the note is smaller: this fold lands
    // unless the surface moves under it, so the numbers are worth reporting now.
    if (news) {
      news.prepared(session, {
        after, block,
        model: summary.provider + '/' + summary.model,
        warm: summary.warm,
        usage: summary.usage,
        turns: [span[0].turn, span[span.length - 1].turn],
      })
    }

    const firstSeq = span[0].seq
    const lastSeq = span[span.length - 1].seq
    const shadowedSeqs = span.map((node) => node.seq)

    // Every append must land on the surface this plan was made for. Anything else
    // (a compaction, a rewind) means the range no longer means what it did.
    const live = new Set(session.surface.nodes)
    if (!shadowedSeqs.every((seq) => live.has(seq))) {
      throw stageError(new Error('the conversation changed while it was being folded; nothing was replaced'), 'changed')
    }

    // The durable bracket. The platform reads an unmatched `compaction/start` as the
    // compaction lock, and a `compaction/summary` with no start before it makes the
    // whole session log unloadable - a fold that looks fine today and a session that
    // will not open tomorrow.
    //
    // The start and end also name the turn the compaction is enclosed by. Inside a
    // turn that is the open one; a settled fold (/hotfold or /coldfold after the last turn/end) runs
    // outside every turn and must name none - the platform refuses a start whose
    // `turn` is not the open one, so the fallback is `null`, never the last turn.
    const state = turnState(session)
    const lifecycle = {
      compactionId,
      turn: state.openTurn !== undefined ? state.openTurn : null,
      ...(sourceCommandId !== undefined ? { sourceCommandId } : {}),
    }
    const startEvent = session.append('compaction/start', lifecycle)
    let summarySeq
    let endSeq
    try {
      const summaryEvent = session.append('compaction/summary', {
        compactionId,
        ...(sourceCommandId !== undefined ? { sourceCommandId } : {}),
        summary: [{ type: 'text', text: note }],
        shadowedRange: { start: firstSeq, end: lastSeq },
        shadowedSeqs,
        // The platform subtracts this from its own heuristic total, so it must be
        // the same estimator's price - not the routed one the model was billed.
        shadowedTokenCount: shadowedHeuristic,
        provider: summary.provider,
        model: summary.model,
        maxTokens: summary.maxTokens,
        // The platform's own field for this request's cost. Without it the fold's
        // tokens are invisible in the UI and absent from the host's usage projection.
        ...(summary.usage ? { usage: summary.usage } : {}),
        rawOutput: [{ type: 'text', text: note }],
        llmStreamCall: true,
      })
      summarySeq = summaryEvent.seq
      session.append('user/message', noteMessage, {
        surfaceOp: { op: 'replace', startSeq: firstSeq, endSeq: lastSeq },
        sourceEventSeqs: [summaryEvent.seq, ...shadowedSeqs],
      })
    } catch (error) {
      // One closing attempt: a dangling start would block every later compaction.
      try {
        session.append('compaction/end', { ...lifecycle, error: message(error) })
      } catch {
        // the log refused every write; nothing left to say
      }
      throw stageError(error, 'commit')
    }
    try {
      endSeq = session.append('compaction/end', lifecycle).seq
    } catch (error) {
      // The replacement already landed: the fold is real even if the closing
      // marker is missing, so this is reported and not thrown.
      log('folded, but the closing compaction/end could not be written: ' + message(error))
    }

    if (news) news.landed(session)
    // The fold is real, so the ledger takes it: one fold, and the tokens it took
    // out - priced by the platform meter, like the banner and the trim side. A
    // host with no meter still gets the fold counted, but its price is unknown,
    // so it books 0 rather than a second ruler's guess (I38). Awaited (a few
    // milliseconds) so a reload right after cannot lose it; the helper swallows
    // its own failures, so this can never refuse the fold.
    const priced = !!(meter && typeof meter.estimateMessage === 'function')
    await recordFoldStat({ kernel, stats, log }, session, priced ? before - after : 0)

    log('folded ' + span.length + ' messages into ' + block + ' (' + before + ' -> ' + after + ' tokens, ' +
      (summary.warm ? 'warm prompt: the session prefix was reused' : 'cold prompt: rules, span and ask only') + ')')
    return {
      status: 'folded',
      block,
      from_turn: span[0].turn,
      to_turn: span[span.length - 1].turn,
      messages: span.length,
      before,
      after,
      // The transaction record, for callers that must name the fold the way the
      // platform does (the compaction engine). The tool and the fold commands ignore it.
      compactionId,
      startSeq: startEvent ? startEvent.seq : undefined,
      summarySeq,
      endSeq,
      shadowedRange: { start: firstSeq, end: lastSeq },
      shadowedSeqs,
      shadowedTokenCount: shadowedHeuristic,
      summary: [{ type: 'text', text: note }],
    }
  } catch (error) {
    // It waited, then did not land: the conversation is exactly as it was.
    if (news) news.refused(session, message(error))
    throw error
  }
}

/** Tag which stage of the fold an error belongs to, without changing its shape. */
function stageError(error, stage) {
  if (error && typeof error === 'object') error.foldStage = stage
  return error
}

/** What a fold attempt did, with the number that explains a refusal. */
function describeFold(result) {
  if (result.status === 'folded') return 'folded ' + result.messages + ' messages'
  const why = 'nothing folded (' + result.reason
  return why + (result.foldable !== undefined ? ', the biggest stretch is ' + Number(result.foldable).toLocaleString('en-US') + ' tokens' : '') + ')'
}

/** A finish reason a person can act on: "error" alone says nothing. */
function describeFinish(reason) {
  const kind = String(reason.kind || 'unknown')
  const failure = reason.failure
  if (!failure) return kind
  const code = failure.code || failure.name
  // Transport errors carry a paragraph of advice to the person debugging fetch;
  // in a tool result that is noise the model has to read every turn.
  const detail = String(failure.message || failure.reason || '').split(' (')[0].replace(/\s+/g, ' ').trim().slice(0, 160)
  return [kind, code, detail].filter(Boolean).join(': ')
}

/** A config value in the names the kernel puts into its instruction. */
function noteLanguageName(value) {
  if (!value) return undefined
  if (value === 'zh') return 'Chinese'
  if (value === 'en') return 'English'
  return value
}

/** An explicit provider/model wins; otherwise the session's routed pair. */
function pickTarget(configured, session) {
  if (configured) {
    const slash = configured.indexOf('/')
    if (slash <= 0 || slash === configured.length - 1) {
      // Half a setting is worse than none: the model would quietly come from the
      // session while the effort came from this one, and the bill follows the
      // effort. Say so instead of half-applying it.
      throw new Error('summaryModel "' + configured + '" needs the shape provider/model, such as magpie/auto/agnes-3.0-flash; the conversation was not changed')
    }
    return { provider: configured.slice(0, slash), model: configured.slice(slash + 1) }
  }
  const header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined
  if (header && header.config && header.config.provider && header.config.model) {
    return { provider: header.config.provider, model: header.config.model }
  }
  return undefined
}

/**
 * The route a cold summary will use.
 *
 * The configured model is an override kept for the bill, not the identity of the
 * fold. When the provider no longer offers it - a removed or renamed id, which
 * is what a settings value outlives - sending it anyway fails the whole wake-fold
 * with a bare UNKNOWN_MODEL from deep inside the transport, and nothing tells the
 * reader which setting to fix. A model the catalog no longer lists is treated
 * exactly like no override: follow the session's own route, which is what an
 * empty setting already means. Only that one case - `UNKNOWN_MODEL` - is caught;
 * a bad credential, a broken adapter or an invalid config is a real failure and
 * surfaces as itself rather than being papered over by a fallback. The switch is
 * said out loud through `log`.
 */
async function coldTarget({ llm, model, session, log }) {
  const configured = pickTarget(model, session)
  // Empty setting, or a session with no route: nothing to override.
  if (!configured || !model) return { target: configured, follow: true }
  // No way to ask the provider what it offers; trust the setting as written.
  if (typeof llm.resolveModelInfo !== 'function') return { target: configured, follow: false }
  try {
    await llm.resolveModelInfo(configured.provider, configured.model)
    return { target: configured, follow: false }
  } catch (error) {
    // A stale setting is the model no longer being offered, nothing else. Route
    // on the code (or the same words, when an adapter ships no code); everything
    // else - credential, config, adapter - must surface as itself.
    const stale = Boolean(error) && (error.code === 'UNKNOWN_MODEL' || /no configured model|UNKNOWN_MODEL/i.test(message(error)))
    if (!stale) throw error
    const fallback = pickTarget('', session)
    if (!fallback) throw error
    log('summary model ' + configured.provider + '/' + configured.model + ' is not available (' + message(error) + '); following the session route ' + fallback.provider + '/' + fallback.model)
    return { target: fallback, follow: true }
  }
}

/** The effort the conversation itself is running at, for "follow the session". */
function sessionEffort(header) {
  const value = header && header.config ? header.config.reasoningEffort : undefined
  return typeof value === 'string' ? value.toLowerCase() : undefined
}

/** Where one published effort id sits on our seven-step scale. */
function effortRank(id, ids) {
  const known = EFFORT_ORDER.indexOf(id)
  if (known >= 0) return known
  const at = ids.indexOf(id)
  if (at < 0 || ids.length < 2) return 0
  return (at / (ids.length - 1)) * (EFFORT_ORDER.length - 1)
}

/**
 * The published effort nearest a configured name.
 *
 * Models publish their own vocabulary, ordered least to greatest. Two equally
 * near candidates keep the lower one: thinking harder on a summary costs money
 * and is the wrong direction to round. A route that publishes nothing gets no
 * effort at all rather than an invented one.
 */
async function nearestEffort(llm, provider, model, wanted) {
  if (!wanted || !EFFORTS.has(wanted)) return undefined
  if (typeof llm.resolveModelInfo !== 'function') return wanted
  let info
  try {
    info = await llm.resolveModelInfo(provider, model)
  } catch {
    return wanted
  }
  const published = info && info.reasoning && Array.isArray(info.reasoning.efforts) ? info.reasoning.efforts : []
  const ids = published.map((entry) => String(entry && entry.id)).filter(Boolean)
  if (ids.length === 0) return undefined
  if (ids.includes(wanted)) return wanted
  const target = EFFORT_ORDER.indexOf(wanted)
  let best
  let cost = Infinity
  for (const id of ids) {
    const distance = Math.abs(effortRank(id, ids) - target)
    if (distance < cost) {
      cost = distance
      best = id
    }
  }
  return best
}

/** One line of a message, short enough to quote and long enough to recognise. */
function snippet(node) {
  const message = node && node.message ? node.message : {}
  const blocks = Array.isArray(message.content) ? message.content : []
  const said = blocks
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/[\u201c\u201d"]/g, '')
    .trim()
  let body = said
  if (!body) {
    const calls = blocks.filter((block) => block && block.type === 'tool-call' && block.name).map((block) => String(block.name))
    if (calls.length > 0) body = 'calls ' + calls.join(', ')
    else if (typeof message.toolCallId === 'string') body = 'the result of a tool call'
    else body = '(no text)'
  }
  return body.length > 90 ? body.slice(0, 90).trimEnd() + '\u2026' : body
}

/**
 * How to point at the span inside a conversation the model can also read.
 *
 * A warm request carries the whole session; without this the model has no way to
 * tell the stretch from the history in front of it and folds whatever it finds
 * interesting, usually the opening. Roles, opening words and turns are enough to
 * locate a boundary in either direction of reading.
 */
/**
 * Whether this fold can ride the session's own prefix, decided before the prompt is
 * rendered: the guide has to count what the request will carry, and which shape the
 * request takes is this function's answer, not a wish of the caller.
 */
export function warmShape(session, span) {
  const header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined
  const route = header && header.config ? header.config : undefined
  if (!route || !route.provider || !route.model) return undefined
  const prefix = warmPrefix(session, span)
  return prefix && prefix.length > 0 ? prefix : undefined
}

export function guideSpan(span, cold) {
  // The guide must count what the model will actually read. A warm request carries
  // every message of the span; a cold one drops the injected user messages first,
  // so counting the raw span there promised twelve and delivered three. The quotes
  // located the boundary either way, but a count that lies teaches the model to
  // distrust it.
  // No falling back to the raw span: if the filter emptied it there is no request to
  // describe, and foldSpan refuses that fold by name (`nothing_replayable`).
  return spanGuide(cold ? span.filter((node) => replayMessage(node)) : span)
}

function spanGuide(span) {
  const first = span[0] || {}
  const last = span[span.length - 1] || {}
  return {
    messages: span.length,
    from_turn: Number(first.turn) || 0,
    to_turn: Number(last.turn) || 0,
    first_role: String(first.role || 'unknown'),
    first_text: snippet(first),
    last_role: String(last.role || 'unknown'),
    last_text: snippet(last),
    notes: span.filter((node) => node && node.checkpoint).length,
  }
}

/**
 * The session's own messages, from the first one through the end of the span.
 *
 * This is a prefix of the request the session itself sends, which is the whole
 * point: the provider already holds it in its cache, so re-reading it costs the
 * cached rate instead of the full one. Nothing here filters or rewrites - one
 * dropped message and the prefix stops matching anywhere after it.
 *
 * The one addition is structural: a cut that leaves an assistant message asking
 * for tools with no answers behind it is a request several providers refuse, so
 * the answers travel too even when they sit just past the span.
 */
function warmPrefix(session, span) {
  const nodes = session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : []
  const lastSeq = span.length > 0 ? span[span.length - 1].seq : undefined
  if (lastSeq === undefined || typeof session.eventAt !== 'function' || typeof session.deriveEventMessage !== 'function') return undefined
  const messages = []
  const waiting = new Set()
  let reached = false
  for (const seq of nodes) {
    let event
    try {
      event = session.eventAt(seq)
    } catch {
      continue
    }
    const message = event ? session.deriveEventMessage(event) : undefined
    if (!message) continue
    messages.push(message)
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block && block.type === 'tool-call' && typeof block.id === 'string') waiting.add(block.id)
      }
    }
    if (typeof message.toolCallId === 'string') waiting.delete(message.toolCallId)
    if (seq === lastSeq) reached = true
    if (reached && waiting.size === 0) return messages
  }
  // Running out of nodes with calls still unanswered means the answers are not in
  // the surface, and a request that ends on a tool call is one most providers
  // refuse. No prefix is better than a rejected one: the caller falls back to the
  // cold shape, which is always a legal conversation.
  return undefined
}

/** What one summary request cost, in the currency that matters here. */
function describeUsage(usage) {
  if (!usage || typeof usage !== 'object') return 'no usage reported'
  const number = (value) => Math.round(Number(value) || 0).toLocaleString('en-US')
  const cached = Number(usage.cacheReadTokens) || 0
  return number(usage.inputTokens) + ' new input tokens, ' + number(cached) + ' reused from cache, ' + number(usage.outputTokens) + ' out'
}

/** The rules and the ask as one trailing message: the head is the session's. */
function trailingAsk(rules, directive) {
  return { role: 'user', content: [{ type: 'text', text: rules + '\n\n' + directive }] }
}

/**
 * One summarising request, in one of two shapes.
 *
 * A warm fold reuses everything the session already sends: the same provider,
 * model, effort and sampling, the same tool declarations, and the same messages
 * up to the end of the span. The rules and the ask ride one trailing user message
 * so the head stays byte-identical to the request the provider has cached. The
 * note is paid for once at the cached rate instead of once per fold at full price.
 *
 * A cold fold has no cache to reuse - the provider forgot the prefix while the
 * session sat still - so it travels light: the rules as the system prompt, the
 * span and nothing else, on whatever model the settings name. Paying full price
 * for a span is cheaper than paying full price for a prefix nobody cached.
 *
 * A warm fold falls back to a cold one when the session has no route or no
 * readable surface. That costs money, not correctness.
 */
export async function summarise({ session, span, llm, rules, directive, maxTokens, model, effort, cold = false, prefix, signal, timeoutMs = SUMMARISE_TIMEOUT_MS, log = () => {} }) {
  if (!llm || typeof llm.stream !== 'function') {
    throw new Error('no LLM service is mounted, so this session cannot summarise a fold')
  }

  // A stream that stalls must not hold the tool forever. The failure that
  // prompted this: a transcript ran 4m57s with no bytes, until the transport
  // itself gave up with ECONNRESET, and the model spent all of it waiting.
  const gate = new AbortController()
  let timer
  if (signal) {
    if (signal.aborted) gate.abort()
    else signal.addEventListener('abort', () => gate.abort(), { once: true })
  }

  const header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined
  const route = header && header.config ? header.config : undefined
  let options
  let warm = false

  if (!cold) {
    // `prefix === null` is the caller's verdict ("no warm request can be built"), and
    // it is final. `undefined` means nobody decided, so it is worked out here.
    const usable = prefix === null ? undefined : prefix || warmShape(session, span)
    if (usable) {
      // Spread the whole config: provider, model, effort, temperature. Anything
      // that shapes the request header is part of the cache key, so restating it
      // from our own settings would defeat the fold.
      options = {
        ...route,
        messages: [...usable, trailingAsk(rules, directive)],
        // Ours, not the session's: this call has to leave room for the note.
        maxTokens,
        sessionId: session.id,
        purpose: 'compaction',
        signal: gate.signal,
      }
      // A stop sequence from the session would cut the note mid-sentence.
      delete options.stop
      if (typeof session.toolHistory === 'function') {
        const history = session.toolHistory()
        if (history !== undefined) options.toolHistory = history
      }
      if (header.tools) options.tools = header.tools
      warm = true
    }
  }

  if (!options) {
    const { target, follow } = await coldTarget({ llm, model, session, log })
    if (!target) throw new Error('no provider/model is routed for this session, so the fold has no model to write the note')
    // A chosen model with no chosen effort starts at the bottom rung rather than
    // inheriting the session's: the cheap model is picked for the bill, and the
    // thinking is often the larger half of it. With no model chosen - or a chosen
    // model the provider no longer offers - "follow the session" means the
    // session's effort.
    const asked = EFFORTS.has(effort) ? effort : follow ? sessionEffort(header) : 'low'
    const reasoningEffort = await nearestEffort(llm, target.provider, target.model, asked)
    const region = span.map(replayMessage).filter(Boolean)
    // Anthropic and Gemini refuse a conversation that does not open with a user
    // message, and a span that starts mid-turn opens with the model. Measured: 41%
    // of real folds start that way (an "after" span, or a span whose first message
    // was an injection this filter removed). One short opener costs about 20 tokens
    // and keeps the summary model free to be any provider.
    const opening = region.length > 0 && region[0].role !== 'user'
      ? [Object.freeze({ role: 'user', content: [{ type: 'text', text: MID_TURN_OPENER }] })]
      : []
    options = {
      provider: target.provider,
      model: target.model,
      messages: [
        Object.freeze({ role: 'system', content: [{ type: 'text', text: rules }] }),
        ...opening,
        ...region,
        Object.freeze({ role: 'user', content: [{ type: 'text', text: directive }] }),
      ],
      // No tools and no tool history: this request is not the session's, and
      // declaring the session's tools only invited the summariser to try one.
      maxTokens,
      sessionId: session.id,
      purpose: 'compaction',
      ...(reasoningEffort ? { reasoningEffort } : {}),
      signal: gate.signal,
    }
  }

  const parts = []
  let usage
  const drain = async () => {
    for await (const chunk of llm.stream(options)) {
      if (!chunk) continue
      // The one number that says whether a warm fold really reused the prefix:
      // cached tokens are billed apart from new input.
      if (chunk.type === 'usage' && chunk.usage) usage = chunk.usage
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') parts.push(chunk.text)
      else if (chunk.type === 'finish' && chunk.reason && chunk.reason.kind && chunk.reason.kind !== 'stop' && chunk.reason.kind !== 'tool-calls') {
        const why = describeFinish(chunk.reason)
        throw new Error('the summariser stopped early (' + why + '); the conversation was not changed')
      }
    }
  }
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('the summariser did not finish within ' + Math.max(1, Math.round(timeoutMs / 1000)) + 's; the conversation was not changed')), timeoutMs)
  })
  try {
    // The race is the guarantee, the abort is the courtesy: a transport that
    // ignores the signal still cannot hold the tool hostage.
    await Promise.race([drain(), expiry])
  } finally {
    clearTimeout(timer)
    gate.abort()
  }
  return {
    text: parts.join(''),
    provider: String(options.provider),
    model: String(options.model),
    maxTokens,
    warm,
    usage,
  }
}
// --------------------------------------------------------------- unfold tool

function unfoldTool({ kernel }) {
  return {
    name: 'unfold',
    description:
      'Read an archived span back verbatim. Use it when a note is too vague on one detail: the original ' +
      'messages are stored locally (recall lists hits oldest-first, newest last). Ask for one line range on a long block ' +
      'rather than the whole thing.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        block: { type: 'string', description: 'Block id, as printed by fold or recall.' },
        from_line: { type: 'integer', minimum: 1, description: 'First line to read, 1-based. Optional.' },
        to_line: { type: 'integer', minimum: 1, description: 'Last line to read, inclusive. Optional.' },
      },
      required: ['block'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          block: { type: 'string' },
          found: { type: 'boolean' },
          text: { type: 'string' },
          lines: { type: 'integer', description: 'Lines returned.' },
          total_lines: { type: 'integer', description: 'Lines the block holds.' },
          from_line: { type: 'integer' },
          to_line: { type: 'integer' },
        },
        required: ['block', 'found', 'text'],
      },
      render(_args, value) {
        if (!value || !value.found) return [{ type: 'text', text: 'no archived block ' + (value ? value.block : '') + ' in this profile' }]
        return [{ type: 'text', text: value.text }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      sessionOf(exec)
      const block = String(args.block)
      const from = Number.isInteger(args.from_line) ? args.from_line : 1
      const to = Number.isInteger(args.to_line) ? args.to_line : 0
      const fields = { block_id: block, mode: 'lines', from }
      if (to >= from) fields.lines = to - from + 1
      let got
      try {
        got = await call(kernel, 'archive.get', fields, undefined, exec.signal)
      } catch (error) {
        if (error.code === 'unknown_block') return { block, found: false, text: '' }
        throw error
      }
      const body = got.body || {}
      const text = got.payload.toString('utf8')
      const count = text.length === 0 ? 0 : text.replace(/\n$/, '').split('\n').length
      const first = Number(body.first_line) || from
      return {
        block,
        found: true,
        text,
        lines: count,
        total_lines: Number(body.total_lines) || count,
        ...(count > 0 ? { from_line: first, to_line: first + count - 1 } : {}),
      }
    },
  }
}

// --------------------------------------------------------------- recall tool

function recallTool({ cfg, kernel }) {
  return {
    name: 'recall',
    description:
      'Full-text search across every archived span in this profile. Use it to find one fact that was folded ' +
      'away without paying for the whole block: hits come back with the surrounding lines, and the block id ' +
      'plus line number you need if you want more.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: 'Words to find; plain text, case-insensitive.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum hits. Defaults to 10.' },
        context_lines: { type: 'integer', minimum: 0, maximum: 10, description: 'Lines shown around each hit.' },
        cursor: { type: 'string', description: 'Where the previous page stopped, to read the next one.' },
      },
      required: ['query'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string' },
          total: { type: 'integer', description: 'Hits returned on this page (has_more says if another page follows).' },
          hits: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                block: { type: 'string' },
                line: { type: 'integer' },
                text: { type: 'string' },
                at: { type: 'string', description: 'When this block was archived, local time.' },
                before: { type: 'array', items: { type: 'string' } },
                after: { type: 'array', items: { type: 'string' } },
              },
              required: ['block', 'line', 'text'],
            },
          },
          has_more: { type: 'boolean', description: 'More hits remain on the next page.' },
          cursor: { type: 'string', description: 'Pass this back to read the next page.' },
          scanned_blocks: { type: 'integer', description: 'Blocks the search walked.' },
        },
        required: ['query', 'total', 'hits'],
      },
      render(_args, value) {
        if (!value || value.total === 0) return [{ type: 'text', text: 'nothing in the archive matches ' + JSON.stringify(value ? value.query : '') }]
        const lines = []
        for (const hit of value.hits) {
          const stamp = hit.at ? '[' + hit.at + '] ' : ''
          lines.push(stamp + hit.block + ':' + hit.line + ': ' + hit.text)
          for (const line of hit.before || []) lines.push('  ' + line)
          for (const line of hit.after || []) lines.push('  ' + line)
        }
        lines.push('(' + value.total + ' hits' + (value.has_more ? ', more on the next page' : '') + '; unfold a block with from_line/to_line for more)')
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      sessionOf(exec)
      const contextLines = Number.isInteger(args.context_lines) ? args.context_lines : cfg.contextLines
      const fields = {
        query: String(args.query),
        max_hits: Number.isInteger(args.limit) ? args.limit : 10,
        context_lines: contextLines,
      }
      if (typeof args.cursor === 'string' && args.cursor.length > 0) fields.cursor = args.cursor
      const result = await call(kernel, 'search', fields, undefined, exec.signal)
      // A page too big for the 16-bit header arrives in the payload with a marker;
      // a small page still rides the header. Either way the model sees one page.
      let body = result.body || {}
      if (body.hits_in_payload) {
        try {
          body = JSON.parse(result.payload.toString('utf8'))
        } catch {
          throw new Error('recall: the kernel sent a search page this client could not decode')
        }
      }
      const hits = Array.isArray(body.hits) ? body.hits : []
      return {
        query: String(args.query),
        total: hits.length,
        hits: hits.map((hit) => ({
          block: String(hit.block_id),
          line: Number(hit.line) || 0,
          text: String(hit.text || ''),
          ...(Number(hit.created_at) > 0 ? { at: formatStamp(Number(hit.created_at) * 1000) } : {}),
          ...(Array.isArray(hit.before) ? { before: hit.before.map(String) } : {}),
          ...(Array.isArray(hit.after) ? { after: hit.after.map(String) } : {}),
        })),
        ...(body.has_more ? { has_more: true } : {}),
        ...(body.cursor ? { cursor: String(body.cursor) } : {}),
        scanned_blocks: Number(body.scanned_blocks) || 0,
      }
    },
  }
}

// --------------------------------------------------------------- budget tool

function budgetTool({ cfg, kernel, meter }) {
  return {
    name: 'budget',
    description:
      'How much context this conversation is using, how much of the archive it is sitting on, and what ' +
      'fold would leave alone. Read-only.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tokens: { type: 'integer', description: 'Tokens the next request will carry.' },
          window: { type: 'integer', description: 'The routed model context window, when known.' },
          percent: { type: 'integer', description: 'Share of the window in use.' },
          blocks: { type: 'integer', description: 'Archived spans held for this profile.' },
          bytes: { type: 'integer', description: 'Archive size on disk.' },
          protect_messages: { type: 'integer', description: 'How many newest messages stay out of the next fold.' },
          min_fold_tokens: { type: 'integer' },
          foldable_tokens: { type: 'integer', description: 'Tokens a fold would take out right now; 0 when nothing is foldable.' },
          foldable_messages: { type: 'integer' },
          foldable_reason: { type: 'string', description: 'Why a fold would take nothing, when it would take nothing.' },
          note: { type: 'string' },
        },
        required: ['tokens'],
      },
      render(_args, value) {
        const share = value.window ? ' (' + value.percent + '% of ' + compactNumber(value.window) + ')' : ''
        const archive = value.blocks ? value.blocks + ' archived spans, ' + bytesLabel(value.bytes) : 'archive empty'
        const tail = []
        if (value.protect_messages) tail.push(value.protect_messages + (value.protect_messages === 1 ? ' message' : ' messages'))
        const protectedTail = tail.length ? 'the newest ' + tail.join(' + ') + ' and the newest user message stay' : 'the newest user message stays'
        const foldable = value.foldable_tokens
          ? 'a fold now would take ' + compactNumber(value.foldable_tokens) + ' tokens (' + value.foldable_messages + ' messages)'
          : 'a fold now would take nothing: ' + (value.foldable_reason || 'nothing to fold')
        return [{
          type: 'text',
          text: compactNumber(value.tokens) + ' tokens in context' + share + '; ' + archive + '; ' +
            protectedTail + '; ' + foldable,
        }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      const session = sessionOf(exec)
      const service = meter()
      const tokens = currentTokens(service, session)
      const pressure = pressureOf(service, session)
      const result = await call(kernel, 'stats', {}, undefined, exec.signal)
      const stats = result.body || {}
      const window = Number(pressure.contextWindow) || 0
      // What the next fold would actually do, so the tool answers the question it
      // is asked instead of naming the knobs that decide it.
      const nodes = readSurface(session, service)
      const planned = await call(kernel, 'plan', {
        protect_messages: cfg.protectMessages,
        min_fold_tokens: cfg.minFoldTokens,
        ...planTail(session),
      }, planPayload(planNodes(nodes)), exec.signal)
      const plan = planned.body || {}
      const foldable = Number(plan.tokens) || 0
      return {
        tokens,
        ...(window ? { window, percent: Math.round((tokens / window) * 100) } : {}),
        blocks: Number(stats.blocks) || 0,
        bytes: Number(stats.stored_bytes) || 0,
        protect_messages: cfg.protectMessages,
        min_fold_tokens: cfg.minFoldTokens,
        foldable_tokens: plan.reason ? 0 : foldable,
        foldable_messages: plan.reason ? 0 : Number(plan.upper) - Number(plan.lower) || 0,
        ...(plan.reason ? { foldable_reason: describeReason(String(plan.reason), plan.reason === 'too_small' ? Math.max(0, cfg.minFoldTokens - foldable) : 0, { messages: cfg.protectMessages }) } : {}),
        note: window && tokens / window > 0.5 ? 'over half full' : 'there is room',
      }
    },
  }
}

/**
 * `delay` - the model's lever on the soft reminder.
 *
 * It reports how far the current big stage has gone; the plugin schedules the next
 * soft reminder at the stage's projected end: grown tokens so far are p percent of
 * the stage, so the whole stage is grown * 100 / p. The estimate rides with the
 * growth baseline (persisted, cleared by any fold). p=0 cannot project (no divide by
 * zero) and p=100 means done - both tell the model what to do instead of scheduling.
 * While a hard notice is muting the soft one, delay can only send it to fold.
 */
function delayTool({ cfg, kernel, meter, baselines, log }) {
  return {
    name: 'delay',
    description:
      'Estimate how far the CURRENT big stage has progressed, so the next soft reminder can land ' +
      'at its projected end. A big stage is one coherent unit of work a request breaks into - for ' +
      'example, in a feature change, modify / test / docs / commit / release / wrap-up are each a ' +
      'big stage. percent = completion of the current big stage, 1-100 (100 = done, call fold instead).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        percent: { type: 'integer', minimum: 0, maximum: 100, description: 'Estimated completion of the current big stage, 0-100. 100 means done (fold instead).' },
      },
      required: ['percent'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          recorded: { type: 'boolean', description: 'Whether a new soft-reminder threshold was scheduled.' },
          percent: { type: 'integer' },
          next_threshold: { type: 'integer', description: 'Tokens grown since the last fold at which the next soft reminder fires.' },
          detail: { type: 'string', description: 'One line for the model.' },
        },
        required: ['recorded', 'detail'],
      },
      render(_args, value) {
        return [{ type: 'text', text: value.detail }]
      },
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const session = sessionOf(exec)
      const raw = Number(args && args.percent)
      if (!Number.isFinite(raw)) throw new Error('percent must be an integer from 0 to 100')
      const p = Math.max(0, Math.min(100, Math.round(raw)))
      if (!cfg.enabled) return { recorded: false, percent: p, detail: 'The plugin is disabled.' }
      if (!cfg.softEnabled) return { recorded: false, percent: p, detail: 'Soft reminders are off - fold when the stage is finished.' }
      await ensureGrowthState({ cfg, kernel, meter: meter(), baselines, log }, session)
      const tokens = currentTokens(meter(), session)
      const state = baselines.get(session)
      if (!state) return { recorded: false, percent: p, detail: 'No growth baseline for this session yet.' }
      const soft = softStateOf(state)
      if (soft.muted) {
        return { recorded: false, percent: p, detail: 'The hard reminder already fired for this cycle - fold now; a soft reminder will not return until after the next fold.' }
      }
      const grown = tokens - Number(state.tokens || 0)
      if (p === 100) return { recorded: false, percent: 100, detail: '100% means the stage is done - call fold now.' }
      if (p === 0) return { recorded: false, percent: 0, detail: '0% cannot project the stage length - give an estimate of 1-100, or fold if the stage is actually done.' }
      if (grown <= 0) return { recorded: false, percent: p, detail: 'Nothing has accumulated since the last fold to project the stage - keep working.' }
      const next = Math.round(grown * 100 / p)
      soft.next = next
      soft.lastGrown = grown
      soft.p = p
      soft.fired = false
      soft.muted = false
      await saveGrowthState({ kernel, meter: meter(), baselines, log }, session)
      return { recorded: true, percent: p, next_threshold: next, detail: delayText({ percent: p, grown, next }) }
    },
  }
}

function bytesLabel(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return value + ' B'
  if (value < 1024 * 1024) return Math.round(value / 1024) + ' KB'
  return (value / 1024 / 1024).toFixed(1) + ' MB'
}

function pressureOf(meter, session) {
  if (!meter || typeof meter.contextPressure !== 'function') return {}
  try {
    return meter.contextPressure(session) || {}
  } catch {
    return {}
  }
}

// ------------------------------------------------------------ growth notices

/**
 * Two numbers that scale with the model instead of with our guess about it: how
 * much growth arms the half-forced notice, and how much arms the next (forced) one
 * while the model has not folded yet.
 *
 * The half-forced threshold is a share of the window (default 50%) with an absolute
 * ceiling (default 500k). The re-remind step is smaller than the threshold by
 * construction - a step that outran the threshold would make the over-limit mode
 * unreachable; unfixed, it is a quarter of the threshold.
 */
function noticeArming(cfg, window) {
  const share = window > 0 ? Math.round(window * cfg.growthRatio) : 0
  const threshold = share > 0 ? Math.min(cfg.growthCeiling, share) : cfg.growthCeiling
  const step = cfg.noticeStep > 0 ? Math.min(cfg.noticeStep, threshold) : Math.max(1, Math.round(threshold / 4))
  return { threshold, step }
}

// --------------------------------------------------- growth state (persisted)
//
// Growth is measured from an absolute baseline: the token count a session counts
// from. It used to live only in the in-memory `baselines` WeakMap, so a restart
// or a plugin reload forgot it and growth silently restarted from zero. It is now
// also kept in the archive, keyed by the session's opaque id; the WeakMap is only
// a hot cache in front of it.
//
// A user branch does not inherit its parent's baseline: the platform hands a
// plugin no parent id for a fork (only subagent sessions carry
// header.parentSession), so a forked session seeds from its own current token.

function decodeSoft(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const next = raw.next === null || raw.next === undefined ? null : Math.max(0, Math.round(Number(raw.next)) || 0)
  return {
    count: Math.max(0, Math.floor(Number(raw.count)) || 0),
    next,
    lastGrown: Math.max(0, Math.round(Number(raw.lastGrown)) || 0),
    p: Math.max(0, Math.min(100, Math.round(Number(raw.p)) || 0)),
    fired: raw.fired === true,
    muted: raw.muted === true,
  }
}

function decodeGrowth(text) {
  try {
    const raw = JSON.parse(text)
    if (!raw || typeof raw !== 'object') return undefined
    const tokens = Math.round(Number(raw.tokens))
    if (!Number.isFinite(tokens) || tokens < 0) return undefined
    const state = {
      tokens,
      noticeTokens: Math.max(0, Math.round(Number(raw.noticeTokens)) || 0),
      notices: Math.max(0, Math.floor(Number(raw.notices)) || 0),
      window: Math.max(0, Math.round(Number(raw.window)) || 0),
    }
    const soft = decodeSoft(raw.soft)
    if (soft) state.soft = soft
    return state
  } catch {
    return undefined
  }
}

function encodeSoft(soft) {
  if (!soft || typeof soft !== 'object') return undefined
  return {
    count: Math.max(0, Math.floor(Number(soft.count)) || 0),
    next: soft.next === null || soft.next === undefined ? null : Math.max(0, Math.round(Number(soft.next)) || 0),
    lastGrown: Math.max(0, Math.round(Number(soft.lastGrown)) || 0),
    p: Math.max(0, Math.min(100, Math.round(Number(soft.p)) || 0)),
    fired: soft.fired === true,
    muted: soft.muted === true,
  }
}

function encodeGrowth(state) {
  const out = {
    tokens: Math.max(0, Math.round(Number(state.tokens)) || 0),
    noticeTokens: Math.max(0, Math.round(Number(state.noticeTokens)) || 0),
    notices: Math.max(0, Math.floor(Number(state.notices)) || 0),
    window: Math.max(0, Math.round(Number(state.window)) || 0),
  }
  const soft = encodeSoft(state.soft)
  if (soft) out.soft = soft
  return JSON.stringify(out)
}

async function readGrowth(kernel, id, log) {
  try {
    const reply = await call(kernel, 'state.get', { session: id })
    const body = reply && reply.body ? reply.body : {}
    if (body.found !== true || typeof body.value !== 'string') return { ok: true, state: undefined }
    // A stored value we cannot decode is treated as absent, not as a crash.
    return { ok: true, state: decodeGrowth(body.value) }
  } catch (error) {
    // A transient read failure must not be mistaken for "no state": the caller
    // keeps an in-memory baseline and never overwrites the archive with it.
    log('growth state read skipped: ' + message(error))
    return { ok: false }
  }
}

async function writeGrowth(kernel, id, state, log) {
  try {
    await call(kernel, 'state.put', { session: id }, Buffer.from(encodeGrowth(state), 'utf8'))
    return true
  } catch (error) {
    log('growth state write skipped: ' + message(error))
    return false
  }
}

function sessionIdOf(session) {
  return session && session.id !== undefined && session.id !== null ? String(session.id) : undefined
}

/**
 * A stored baseline that no longer describes this surface: the window moved under it
 * (a model swap), or the freshly measured count fell below the anchor (the surface
 * shrank under a baseline that overstates it - see runFold). Either way `grown`
 * would be meaningless, so the baseline is re-anchored to the current count.
 */
function baselineStale(state, tokens, window) {
  return (window > 0 && state.window > 0 && state.window !== window) || state.tokens > tokens
}

/** A baseline that counts growth from this measurement, silently (no notice yet). */
function freshBaseline(tokens, window) {
  return { tokens, noticeTokens: tokens, notices: 0, window }
}

/**
 * Load or seed this session's baseline, then cache it. Called once per session
 * per process, before the notice is computed; the cache answers after.
 */
async function ensureGrowthState({ cfg, kernel, meter, baselines, log }, session) {
  if (!cfg.enabled || !session || !meter) return
  const id = sessionIdOf(session)
  const cached = baselines.get(session)
  const window = Number(pressureOf(meter, session).contextWindow) || 0
  if (cached && !cached.pending) {
    // Already settled; never re-read the archive, so a transient write failure cannot
    // reset a baseline this process already holds. But the surface can shrink below
    // the baseline mid-process: a fold (runFold / forced / cold) settles from a
    // provider-anchored total that overstates the small post-fold remainder, so the
    // stored anchor can sit tens of thousands of tokens above the truth. Left alone,
    // growth would count from that inflated anchor and the reminder would fire far too
    // late, or never. The first measurement that proves lower re-anchors it down.
    const now = currentTokens(meter, session)
    if (now > 0 && baselineStale(cached, now, window)) {
      const fresh = freshBaseline(now, window || cached.window)
      baselines.set(session, fresh)
      if (id && !(await writeGrowth(kernel, id, fresh, log))) fresh.dirty = true
      return
    }
    if (cached.dirty && id && (await writeGrowth(kernel, id, cached, log))) delete cached.dirty
    return
  }
  const tokens = currentTokens(meter, session)
  let state
  let pending = false
  if (id) {
    const read = await readGrowth(kernel, id, log)
    if (read.ok) state = read.state
    else { state = cached || { tokens, noticeTokens: tokens, notices: 0, window }; pending = true }
  }
  if (state === undefined) {
    // No persisted baseline (a new session, or a fork we cannot trace): seed from
    // the current token. A user branch does not inherit its parent's growth -- the
    // platform hands a plugin no parent id for a fork (only subagent sessions carry
    // header.parentSession), so growth simply resumes from here.
    state = { tokens, noticeTokens: tokens, notices: 0, window }
  }
  // A swapped model (window changed), or a stored baseline above the current count,
  // makes the number meaningless; re-anchor instead of reporting a negative growth.
  if (baselineStale(state, tokens, window)) state = freshBaseline(tokens, window)
  state.window = window || state.window
  if (pending) state.pending = true
  else delete state.pending
  delete state.dirty
  baselines.set(session, state)
  if (id && !pending && !(await writeGrowth(kernel, id, state, log))) state.dirty = true
}

/** Persist the cached baseline after a notice or a fold. Best effort, never throws. */
async function saveGrowthState({ kernel, meter, baselines, log }, session) {
  const id = sessionIdOf(session)
  const state = baselines.get(session)
  // Never persist a baseline we could not confirm (a pending read failure): that
  // would overwrite a good archived baseline with a guess.
  if (!id || !state || state.pending) return
  const window = meter ? Number(pressureOf(meter, session).contextWindow) || 0 : 0
  if (window > 0) state.window = window
  if (await writeGrowth(kernel, id, state, log)) delete state.dirty
  else state.dirty = true
}

// --------------------------------------------------- session stats (persisted)
//
// The composer's ledger behind the dock: per Session, folds / trims / tokens
// saved. It lives in its own table (`session_stats`), never in the growth
// baseline's row: growth is re-anchored and rewritten during a session, counters
// only go up, and one shared blob would let either write clobber the other (the
// failure SessionStats·I39 forbids outright).
//
// Reads are one bulk call on the first client poll, so a Session opened right
// after a reload shows its old counters before it has seen a turn; writes are one
// best-effort call per counted act and never touch the conversation.

/** Every persisted record, parsed; a row that will not decode is skipped. */
async function loadAllStats({ kernel, log }) {
  try {
    const reply = await call(kernel, 'state.list', { slot: 'stats' })
    const items = reply && reply.body && Array.isArray(reply.body.items) ? reply.body.items : []
    const out = []
    for (const item of items) {
      if (!item || typeof item.session !== 'string' || typeof item.value !== 'string') continue
      let record
      try {
        record = JSON.parse(item.value)
      } catch {
        continue
      }
      out.push({ session: item.session, record })
    }
    return out
  } catch (error) {
    log('stats read skipped: ' + message(error))
    return []
  }
}

async function writeStats(kernel, session, record, log) {
  const id = sessionIdOf(session)
  if (!id) return false
  try {
    await call(kernel, 'state.put', { session: id, slot: 'stats' }, Buffer.from(JSON.stringify(record), 'utf8'))
    return true
  } catch (error) {
    log('stats write skipped: ' + message(error))
    return false
  }
}

/**
 * Whether this kernel knows the ledger's slot - asked once per kernel process.
 *
 * A plugin updated on its own can meet an older core binary whose `state.put`
 * ignores `slot` and writes into the growth baseline. Probe with a read; if the
 * kernel predates `state.list`, the ledger goes quiet instead of corrupting a
 * baseline that the reminder depends on.
 */
const statsSlotByKernel = new WeakMap()
async function statsSlotsReady(kernel, log) {
  let entry = statsSlotByKernel.get(kernel)
  if (!entry) {
    entry = { gate: createSlotGate((method, fields) => call(kernel, method, fields)), said: false }
    statsSlotByKernel.set(kernel, entry)
  }
  const ok = await entry.gate()
  if (!ok && !entry.said) {
    entry.said = true
    log('stats slot not understood by this kernel; the composer ledger stays off')
  }
  return ok
}

/** A landed fold, counted where it landed. Never throws, so it cannot refuse a fold. */
async function recordFoldStat({ kernel, stats, log }, session, saved) {
  if (!stats) return
  try {
    if (!(await statsSlotsReady(kernel, log))) return
    const record = await stats.addFold(session, saved)
    if (record) await writeStats(kernel, session, record, log)
  } catch (error) {
    log('fold stat skipped: ' + message(error))
  }
}

/** A trim that really shortened a result. Never throws, so it cannot block a tool. */
async function recordSlimStat({ kernel, stats, log }, session, delta) {
  if (!stats) return
  try {
    if (!(await statsSlotsReady(kernel, log))) return
    const record = await stats.addSlim(session, delta)
    if (record) await writeStats(kernel, session, record, log)
  } catch (error) {
    log('trim stat skipped: ' + message(error))
  }
}

/** The session a hook was handed, or undefined - quietly, unlike sessionOf. */
function quietSessionOf(exec) {
  try {
    return sessionOf(exec)
  } catch {
    return undefined
  }
}

/**
 * What to say, or nothing.
 *
 * Growth is measured from the last fold, and it keeps growing: once it passes the
 * threshold every further `step` tokens earns another notice, plainer than the one
 * before. Silence comes back only when a fold resets the baseline - the notice is
 * deliberately not satisfied by being read.
 */
function growthText({ cfg, meter, baselines }, session) {
  // "enabled: false" means the plugin does nothing on its own - including this.
  if (!cfg.enabled || !meter || !session) return undefined
  const tokens = currentTokens(meter, session)
  if (tokens <= 0) return undefined
  const state = baselines.get(session)
  if (state === undefined) {
    baselines.set(session, { tokens, noticeTokens: tokens, notices: 0, window: Number(pressureOf(meter, session).contextWindow) || 0 })
    return undefined
  }
  const { threshold, step } = noticeArming(cfg, Number(pressureOf(meter, session).contextWindow) || 0)
  const grown = tokens - state.tokens
  if (grown < threshold) return undefined
  const since = tokens - (Number(state.noticeTokens) || 0)
  if (since < step) return undefined
  state.noticeTokens = tokens
  state.notices = (Number(state.notices) || 0) + 1
  return renderGrowthNotice({
    grown,
    total: tokens,
    window: Number(pressureOf(meter, session).contextWindow) || 0,
    threshold,
    notices: state.notices,
  })
}

// ------------------------------------------------------------ soft reminders
//
// The third voice, and the only one the model steers: a soft reminder asks whether
// the current big stage is finished, and stays quiet once it has asked. When the
// model answers with `delay`, the next one is scheduled at the stage's projected
// end. It is independent of the two hard notices (which keep the stage whenever
// they fire) and is cleared by any fold, along with the growth baseline.

/** The first soft-reminder threshold: a share of the window, a ceiling, and a floor. */
function softFirstThreshold(cfg, window) {
  const share = window > 0 ? Math.round(window * cfg.softGrowthRatio) : 0
  const cap = share > 0 ? Math.min(cfg.softGrowthCeiling, share) : cfg.softGrowthCeiling
  return Math.max(cfg.minFoldTokens, cap)
}

function emptySoft() {
  return { count: 0, next: null, lastGrown: 0, p: 0, fired: false, muted: false }
}

/** The soft-reminder sub-state, created on first touch. */
function softStateOf(state) {
  if (!state.soft || typeof state.soft !== 'object') state.soft = emptySoft()
  return state.soft
}

/**
 * The soft reminder, if it is due this step, or undefined.
 *
 * Fires from grown since the last fold when it reaches the armed threshold (the
 * first threshold, or the one `delay` computed). One-shot per arming: after it
 * fires it stays quiet until `delay` re-arms it or a fold resets it. Muted for the
 * rest of the fold cycle once a hard notice has spoken.
 */
function softText({ cfg, meter, baselines }, session) {
  if (!cfg.enabled || !cfg.softEnabled || !meter || !session) return undefined
  const tokens = currentTokens(meter, session)
  if (tokens <= 0) return undefined
  const state = baselines.get(session)
  if (!state) return undefined
  const soft = softStateOf(state)
  if (soft.muted || soft.fired) return undefined
  const window = Number(pressureOf(meter, session).contextWindow) || 0
  // At or above the forced-fold ceiling the hard mechanism owns the stage; a soft
  // nudge that invites "not done, delay" is exactly wrong there (covers the case
  // where a forced fold fires but cannot fold and the two growth notices stay quiet).
  if (window > 0 && tokens / window >= cfg.forceFoldAt) return undefined
  const grown = tokens - Number(state.tokens || 0)
  const threshold = soft.next === null || soft.next === undefined ? softFirstThreshold(cfg, window) : Number(soft.next)
  if (grown < threshold) return undefined
  soft.fired = true
  soft.count = (Number(soft.count) || 0) + 1
  return renderSoftNotice({ n: soft.count, grown, total: tokens, window })
}

/** A hard notice owns the stage: keep the soft one quiet until the next fold. */
function muteSoft(baselines, session) {
  const state = baselines.get(session)
  if (!state) return
  softStateOf(state).muted = true
}

/**
 * Fold without asking, once the window is this full.
 *
 * The two shipped guards are gone: the archive is written before anything is
 * replaced, so even a forced fold is reversible with `unfold`. A forced fold that
 * fails leaves the conversation untouched and lets the step proceed - an
 * exception here would turn a full window into a stopped session.
 */
function createForcedFold({ cfg, kernel, meter, llm, baselines, log, news, stats }) {
  const running = new WeakSet()
  return async function forceFold(session, signal) {
    if (!cfg.enabled || !session) return undefined
    const service = meter()
    const tokens = currentTokens(service, session)
    const window = Number(pressureOf(service, session).contextWindow) || 0
    if (!window || tokens <= 0) return undefined
    const share = tokens / window
    if (share < cfg.forceFoldAt) return undefined
    if (running.has(session)) return undefined
    running.add(session)
    try {
      // A forced fold drops the soft window: at the ceiling the choice is folding
      // or overflowing, and the newest user message is still protected.
      const result = await foldSpan({ session, kernel, meter: service, llm: llm(), cfg, relax: true, signal, log, news, stats })
      if (result.status === 'folded') {
        const settled = currentTokens(service, session)
        baselines.set(session, { tokens: settled, noticeTokens: settled, notices: 0 })
        await saveGrowthState({ kernel, meter: service, baselines, log }, session)
      }
      log('forced fold at ' + Math.round(share * 100) + '% of the window: ' + describeFold(result))
      return result
    } catch (error) {
      log('forced fold failed at ' + Math.round(share * 100) + '% of the window: ' + message(error))
      return undefined
    } finally {
      running.delete(session)
    }
  }
}

// ------------------------------------------------------------- cold folding

/**
 * Fold once when a session wakes up after a long silence.
 *
 * The provider forgets a cached prefix in minutes. A session that has sat still
 * longer than that has nothing to reuse, and the fold that would have been nearly
 * free is now a full-price read of whatever it sends - so this is the one moment
 * a cheaper model is strictly the right answer, and the one moment to fold a
 * context nobody is watching grow.
 *
 * It fires at the first step of a turn and nowhere else: mid-turn the cache is
 * warm by definition, and the ordinary forced fold owns that decision.
 */
function createColdFolder({ cfg, kernel, meter, llm, baselines, log, news, stats }) {
  const running = new WeakSet()
  return async function coldFold(session, payload) {
    if (!cfg.enabled || !session || !payload) return false
    if (Number(payload.step) !== 1) return false
    const minutes = Number(cfg.coldCompactAfterMinutes) || 0
    if (minutes <= 0) return false
    const idle = idleMinutes(session)
    if (process.env.ADGC_DEBUG) {
      log('cold check at step ' + payload.step + ': idle ' + (idle === undefined ? 'unknown' : Math.round(idle) + ' min') + ', threshold ' + minutes + ' min')
    }
    if (idle === undefined || idle < minutes) return false
    if (running.has(session)) return false
    running.add(session)
    const quiet = Math.round(idle)
    try {
      const service = meter()
      const result = await foldSpan({ session, kernel, meter: service, llm: llm(), cfg, cold: true, signal: payload.signal, log, news, stats })
      if (result.status === 'folded') {
        const settled = currentTokens(service, session)
        baselines.set(session, { tokens: settled, noticeTokens: settled, notices: 0 })
        await saveGrowthState({ kernel, meter: service, baselines, log }, session)
      }
      log('cold fold after ' + quiet + ' min idle: ' + describeFold(result))
      // Only a real fold settles the question; nothing foldable leaves the
      // pressure guard to decide what happens next.
      return result.status === 'folded'
    } catch (error) {
      log('cold fold failed after ' + quiet + ' min idle: ' + message(error))
      return false
    } finally {
      running.delete(session)
    }
  }
}

// -------------------------------------------------------------- tool slimming

/**
 * Shape-aware slimming of oversized tool results.
 *
 * It runs inside the post-execute waterfall, so the canonical value the program
 * produced is untouched - only the text the model reads is shortened, and the
 * shortened text says how to get the rest. A result that fits, a failure, or a
 * result the kernel cannot shape safely is passed through unchanged.
 */
/** Tools whose results the model asked to read: never shortened. */
const RECALL_LIKE = /search|recall|find|grep/i

function createSlimmer({ cfg, kernel, log, stats, meter }) {
  return async function slim(exec, result, next) {
    const decision = await next()
    if (!cfg.enabled || !result || result.isError) return decision
    if (TOOLS.includes(exec.name)) return decision
    const content = decision.kind === 'accept' && Array.isArray(decision.content) ? decision.content : result.content
    if (!allText(content)) return decision

    // PTC mode: a run_code result is `{ logs, result?, sandbox? }`, rendered as one text
    // block: logs.join('\n') + the rendered return (+ any sandbox notice). Every channel
    // is its own unit - each console.log, and the rendered return value - trimmed to the
    // threshold independently; the sandbox notice (if present) rides the tail verbatim.
    // Nothing is cut as one whole blob: if every unit fits, the result is left untouched.
    const rcLogs = String(exec.name || '') === 'run_code' ? runCodeLogs(result, content) : null
    if (rcLogs) {
      const out = await slimRunCode({ cfg, kernel, log, meter, exec, result, contentText: content[0].text, logs: rcLogs })
      if (!out) return decision
      await recordSlimRun({ kernel, stats, log }, exec, out.res)
      return { kind: 'accept', content: [{ type: 'text', text: out.text }] }
    }

    // Standard mode: one tool result, cut in place (each content block is its own unit).
    const res = await slimUnits({
      cfg,
      kernel,
      log,
      meter,
      exec,
      units: content.map((block) => block.text),
      skipThis: skipTools(cfg).has(String(exec.name || '').toLowerCase()),
      exitCode: exitCodeOf(result),
      recall: RECALL_LIKE.test(exec.name),
      alwaysSpill: false,
      keepOriginalWhenUnrecoverable: false,
    })
    if (!res) return decision
    await recordSlimRun({ kernel, stats, log }, exec, res)
    return { kind: 'accept', content: res.rebuilt.map((text) => ({ type: 'text', text })) }
  }
}

/** Record a slim pass's saving for the composer ledger, quietly. Never throws. */
async function recordSlimRun({ kernel, stats, log }, exec, res) {
  if (res.cutSegments <= 0) return
  const sess = quietSessionOf(exec)
  if (sess) await recordSlimStat({ kernel, stats, log }, sess, { saved: res.savedTokens, segments: res.cutSegments, lossy: res.lossySegments })
}

/**
 * Slim a list of text units through the kernel: one item per unit, one payload of
 * them joined; the kernel reports which it shortened. A shortened unit is spilled
 * (so `unfold` hands the original back) and gets a recovery hint; a unit that cannot
 * be archived is handed back whole rather than as an unrecoverable phantom.
 *
 * Returns the rebuilt units and the ledger of what it cut, or null when the kernel
 * shaped nothing (every unit already fits) or could not be reached.
 */
async function slimUnits({ cfg, kernel, log, meter, exec, units, skipThis, exitCode, recall, alwaysSpill, keepOriginalWhenUnrecoverable }) {
  const items = units.map((text, index) => ({ id: String(index), len: Buffer.byteLength(text, 'utf8') }))
  for (const item of items) {
    if (typeof exitCode === 'number') item.exit_code = exitCode
    if (recall) item.is_recall = true
  }

  let out
  try {
    out = await call(kernel, 'slim', { items, threshold_tokens: cfg.slimThresholdTokens }, Buffer.from(units.join(''), 'utf8'), exec.signal)
  } catch (error) {
    log('slim skipped for ' + exec.name + ': ' + message(error))
    return null
  }
  const body = out.body || {}
  const outcomes = Array.isArray(body.items) ? body.items : []
  if (outcomes.length !== units.length) return null
  if (!(Number(body.after) < Number(body.before))) return null

  // The session is fetched lazily: a whole-line elision on a cheap-to-re-read tool
  // never needs it; only a character cut (or a unit that must always be spilled) does.
  let session
  let sessionTried = false
  const getSession = () => {
    if (sessionTried) return session
    sessionTried = true
    try {
      session = sessionOf(exec)
    } catch (error) {
      session = undefined
      log('spill unavailable for ' + exec.name + ' (no session): ' + message(error))
    }
    return session
  }
  // What the rebuilt result really saved, read with the platform's own heuristic -
  // the ruler that draws the context ring and the fold banner; the kernel's
  // before/after only decide WHERE to cut.
  const estimateText = (text) => {
    const service = meter && meter()
    if (!service || typeof service.estimateMessage !== 'function') return null
    const tokens = Number(service.estimateMessage({ role: 'tool', content: [{ type: 'text', text }] }))
    return Number.isFinite(tokens) && tokens >= 0 ? tokens : null
  }

  let savedTokens = 0
  let cutSegments = 0
  let lossySegments = 0
  let offset = 0
  const rebuilt = []
  for (let index = 0; index < units.length; index += 1) {
    const outcome = outcomes[index] || {}
    if (outcome.mode === 'none') {
      rebuilt.push(units[index])
      continue
    }
    const length = Number(outcome.len) || 0
    let text = out.payload.subarray(offset, offset + length).toString('utf8')
    offset += length
    if (outcome.mode === 'lossy') {
      // A character cut inside one line has no narrower read to fall back on: the same
      // read returns the same cut, so it must be archived wherever it happens. A whole-
      // line elision may lean on a narrower re-read only for a tool cheap to re-read.
      const charCut = outcome.char_cut === true
      let blockId = null
      if (alwaysSpill || charCut || !skipThis) {
        const sess = getSession()
        if (sess) {
          try {
            const put = await call(kernel, 'spill.put', { session: String(sess.id) }, Buffer.from(units[index], 'utf8'), exec.signal)
            blockId = put && put.body && put.body.block_id ? String(put.body.block_id) : null
          } catch (error) {
            log('spill skipped for ' + exec.name + ': ' + message(error))
          }
        }
      }
      // Never show text the model cannot get back: hand the unit back whole.
      if (!blockId && (charCut || keepOriginalWhenUnrecoverable)) {
        rebuilt.push(units[index])
        continue
      }
      text += blockId ? (charCut ? charHint(blockId) : spillHint(blockId)) : rereadHint()
    }
    const beforeTokens = estimateText(units[index])
    const afterTokens = estimateText(text)
    rebuilt.push(text)
    savedTokens += beforeTokens === null || afterTokens === null ? 0 : Math.max(0, beforeTokens - afterTokens)
    cutSegments += 1
    if (outcome.mode === 'lossy') lossySegments += 1
  }
  return { rebuilt, savedTokens, cutSegments, lossySegments }
}

/**
 * The log chunks of a PTC run_code result, or null when this is not one.
 *
 * A run_code result is `{ logs: string[], result?, sandbox? }`, rendered as one text
 * block: the joined logs, then the rendered return and any sandbox notice. `logs` (one
 * entry per console.log) is the per-channel boundary the output carries.
 */
function runCodeLogs(result, content) {
  const value = result && result.value
  if (!value || !Array.isArray(value.logs)) return null
  if (!value.logs.every((entry) => typeof entry === 'string')) return null
  if (!Array.isArray(content) || content.length !== 1 || typeof content[0].text !== 'string') return null
  return value.logs
}

/**
 * Slim a run_code result channel by channel: each console.log chunk and the rendered
 * return value are independent units trimmed to the threshold, each spilled so `unfold`
 * hands its own original back; the file sandbox notice (if the tail still carries one)
 * is split off and kept verbatim. Only the model-visible content is rewritten - the
 * program's `value` is never touched (R4). Returns the new text and the ledger, or null
 * when nothing needed shortening (the whole result then passes through untouched).
 */
async function slimRunCode({ cfg, kernel, log, meter, exec, result, contentText, logs }) {
  const joined = logs.join('\n')
  if (!contentText.startsWith(joined)) return null
  let rest = contentText.slice(joined.length)
  // Peel the sandbox notice off the tail so trimming the rendered return cannot eat it.
  let protectedSuffix = ''
  const sandbox = result && result.value && result.value.sandbox
  if (sandbox) {
    const markers = []
    if (sandbox.enforcement === 'partial') markers.push('File sandbox enforcement is partial on this host.')
    if (sandbox.denied) markers.push('The ' + sandbox.mode + ' file sandbox denied an operation.')
    let at = -1
    for (const marker of markers) {
      const index = rest.indexOf('\n' + marker)
      if (index >= 0 && (at < 0 || index < at)) at = index
    }
    if (at >= 0) {
      protectedSuffix = rest.slice(at)
      rest = rest.slice(0, at)
    }
  }
  let lead = ''
  if (rest.startsWith('\n')) { lead = '\n'; rest = rest.slice(1) }
  const units = rest.length > 0 ? logs.concat([rest]) : logs.slice()
  const res = await slimUnits({ cfg, kernel, log, meter, exec, units, skipThis: false, alwaysSpill: true, keepOriginalWhenUnrecoverable: true })
  if (!res) return null
  const trimmedLogs = res.rebuilt.slice(0, logs.length).join('\n')
  const trimmedRest = rest.length > 0 ? res.rebuilt[logs.length] : ''
  return { text: trimmedLogs + lead + trimmedRest + protectedSuffix, res }
}

/** Tools the config calls cheap to recompute: trimmed, never spilled. */
function skipTools(cfg) {
  const raw = String(cfg.slimSpillSkipTools == null ? '' : cfg.slimSpillSkipTools)
  return new Set(raw.split(',').map((name) => name.trim().toLowerCase()).filter(Boolean))
}

function spillHint(blockId) {
  return '\n[use unfold ' + blockId + ' to read the elided content above (with from_line/to_line for a range, or re-run narrower)]'
}

function charHint(blockId) {
  return '\n[use unfold ' + blockId + ' to read the elided content above]'
}

function rereadHint() {
  return '\n[re-read a narrower range (offset/limit or line range) or re-run narrower]'
}

/** A tool result's own exit code, when the tool reports one. */
function exitCodeOf(result) {
  const value = result && result.value
  if (!value || typeof value !== 'object') return undefined
  const code = value.exitCode
  return typeof code === 'number' && Number.isFinite(code) ? code : undefined
}
