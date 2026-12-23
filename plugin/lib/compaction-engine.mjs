/**
 * The official compaction seam (`ctx.compaction`) as a thin adapter over this
 * plugin's one fold path.
 *
 * The platform contract (@deepseek-ai/dsh-compaction) asks a backend when to
 * fold, how to name a transaction, and how to fail an explicit request. This
 * file answers those questions and nothing else: every fold it drives runs the
 * exact fold door (`lib/fold-door.mjs`) the `fold` tool and the fold commands run, so the
 * log four-tuple (R1), the failure ordering (I15), the archive and the ledger
 * are one implementation whichever door opened the fold. There is no second
 * fold here to keep in sync.
 *
 * The seam package is optional: where it cannot be resolved, or the context
 * cannot host a service, the plugin stays exactly what it was - six tools,
 * two hooks, no takeover - and `apply` logs one line saying so.
 */

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { eventAt } from './session-log.mjs'

/**
 * Where to look for the seam package, after the bare specifier fails.
 *
 * The bare `@deepseek-ai/dsh-compaction` resolves wherever this package sits
 * inside a tree that carries the host (a dev checkout under the DSH tree, an
 * install under the host's node_modules, and the package's own devDependency
 * during tests). The anchored candidates cover the layouts where it does not:
 * the global npm install of DSH, and a harness that names the host modules
 * through the environment (bench convention).
 *
 * Class identity assumption: the host classifies manual failures with
 * `instanceof ManualCompactionError`, so the copy loaded here should be the
 * host's own. Under the global npm layout every candidate resolves to that
 * same tree (Node dedupes ESM by realpath); a host running from somewhere
 * else while an anchored candidate hits a second copy would split the class,
 * and its /compact would degrade to a raw error. Prefer the bare specifier
 * (the host's tree) whenever it resolves.
 */
function seamCandidateFiles() {
  const roots = []
  if (process.env.DSH_HOST_MODULES) roots.push(process.env.DSH_HOST_MODULES)
  if (process.env.DSH_TEST_NODE_MODULES) roots.push(process.env.DSH_TEST_NODE_MODULES)
  if (process.env.APPDATA) roots.push(join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules'))
  const home = process.env.DSH_HOME || (() => { try { return join(homedir(), '.dsh') } catch { return '' } })()
  if (home) roots.push(join(home, 'node_modules'))
  return roots
    .map((root) => join(root, '@deepseek-ai', 'dsh-compaction', 'lib', 'index.js'))
    .filter((file) => existsSync(file))
}

/** The seam module, or null when this deployment cannot host the engine. */
export async function loadCompactionSeam() {
  try {
    return await import('@deepseek-ai/dsh-compaction')
  } catch {
    // not resolvable from here; try the anchored candidates
  }
  for (const file of seamCandidateFiles()) {
    try {
      return await import(pathToFileURL(file).href)
    } catch {
      // next candidate
    }
  }
  return null
}

/**
 * Build the engine and register it as `ctx.compaction` (the Service base does
 * the registration). Throws when the context cannot host a service - the
 * caller decides what a missing engine means and logs it.
 *
 * deps: { cfg, log, meter(), llm(), measure(session), foldOnce(session, options) }
 * where foldOnce is this plugin's fold door with the engine's extra options.
 */
export function createCompactionEngine(seam, ctx, deps) {
  const { CompactionEngine, ManualCompactionError, toolPairingBalancedBefore, toolPairingBalancedAfter } = seam
  const { cfg, log, meter, llm, measure, foldOnce } = deps

  /** The routed model's window and reserved output, from the route or the meter. */
  async function resolveRoute(agent) {
    const service = llm()
    const options = agent && agent.options
    if (service && typeof service.resolveModelInfo === 'function' && options && options.provider && options.model) {
      try {
        const info = await service.resolveModelInfo(options.provider, options.model)
        const window = info && info.context ? Number(info.context.contextWindow) : NaN
        if (Number.isFinite(window) && window > 0) {
          const reserved = Number(info.defaultMaxTokens) || 0
          return { contextWindow: Math.floor(window), maxTokens: reserved }
        }
      } catch {
        // fall through to the meter's own view of the window
      }
    }
    const serviceMeter = meter()
    if (serviceMeter && typeof serviceMeter.contextPressure === 'function' && agent && agent.session) {
      try {
        const window = Number(serviceMeter.contextPressure(agent.session).contextWindow)
        if (Number.isFinite(window) && window > 0) return { contextWindow: Math.floor(window), maxTokens: 0 }
      } catch {
        // nothing more to ask
      }
    }
    throw new Error('no context window is known for this route, so the compaction thresholds cannot be resolved')
  }

  /** The transaction record the contract demands, from a landed foldSpan result. */
  function toResult(result, sourceCommandId) {
    if (!Number.isInteger(result.endSeq)) {
      // The replacement landed but the closing marker could not be read: the
      // transaction has no durable end, which the contract will not accept.
      const error = new Error('the fold landed - start, summary and the replacement are in the log - but its closing compaction/end could not be read back')
      error.foldStage = 'commit'
      throw error
    }
    return {
      compactionId: result.compactionId,
      ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
      startSeq: result.startSeq,
      summarySeq: result.summarySeq,
      endSeq: result.endSeq,
      summary: result.summary,
      shadowedRange: result.shadowedRange,
      shadowedSeqs: result.shadowedSeqs,
      shadowedTokenCount: result.shadowedTokenCount,
    }
  }

  /** A foldSpan failure, named in the failure classes the contract accepts. */
  function classify(error) {
    const stage = error && error.foldStage
    const text = error && error.message ? String(error.message) : String(error)
    if (stage === 'changed') return new ManualCompactionError('changed', text, { cause: error })
    if (stage === 'summary' || stage === 'shrink') return new ManualCompactionError('summary', text, { cause: error })
    if (stage === 'archive' || stage === 'commit') return new ManualCompactionError('commit', text, { cause: error })
    return error
  }

  class AdgCompactionEngine extends CompactionEngine {
    /**
     * The budgets this engine acts on. Exposed (underscored, like the sibling
     * backends') so a harness can align its own budget to this engine's before
     * any request is made.
     */
    async _resolveSpec(agent) {
      const route = await resolveRoute(agent)
      const messageBudget = route.contextWindow - route.maxTokens
      const thresholdTokens = Math.floor(route.contextWindow * cfg.thresholdRatio)
      const retainTokens = Math.floor(messageBudget * cfg.retainRatio)
      if (!(thresholdTokens > 0) || !(retainTokens > 0) || retainTokens >= thresholdTokens) {
        throw new Error('compaction budgets are inconsistent: retain ' + retainTokens + ' must be below threshold ' + thresholdTokens + ' for a ' + route.contextWindow + '-token window')
      }
      return { contextWindow: route.contextWindow, thresholdTokens, retainTokens }
    }

    async compactIfNeeded(agent, trigger, signal) {
      const session = agent && agent.session
      if (!cfg.enabled || !session) return null
      if (signal && signal.aborted) return null
      const dangling = findDanglingStart(session)
      if (dangling !== undefined) {
        throw new Error('this session still holds an open compaction/start (seq ' + dangling + '); the log must be repaired before it can be folded again')
      }
      const spec = await this._resolveSpec(agent)
      // Overflow is the provider saying the window is already full: fold even
      // below the pressure threshold, and drop the soft window while doing it.
      const overflow = trigger === 'context-overflow'
      if (!overflow && measure(session) < spec.thresholdTokens) return null
      let last = null
      // Bounded: one fold per attempt, at most two. A single fold that does not
      // bring the session under the threshold merges the fresh note into the
      // next fold; a session that stays above after two is left to the next
      // trigger rather than fought to the last token here.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = await foldOnce(session, { signal, relax: overflow })
        // Another door holds the session's fold lock: the fold in flight is about to
        // relieve the window, so this attempt is a skip rather than a failure.
        if (result.status !== 'folded') return last
        last = result
        if (measure(session) < spec.thresholdTokens) break
        log('compaction engine: still above the ' + spec.thresholdTokens + '-token threshold after folding; the next trigger folds again')
      }
      return last === null ? null : toResult(last)
    }

    async compactNow(agent, signal, sourceCommandId) {
      if (signal && signal.aborted) signal.throwIfAborted()
      if (!agent || typeof agent.runMaintenance !== 'function') {
        throw new ManualCompactionError('busy', 'manual compaction needs an agent that can serialize maintenance against its turns')
      }
      let task
      try {
        task = agent.runMaintenance(async (agentSignal) => {
          const operationSignal = mergeSignals(agentSignal, signal)
          try {
            operationSignal.throwIfAborted()
            const dangling = findDanglingStart(agent.session)
            if (dangling !== undefined) {
              throw new ManualCompactionError('busy', 'a compaction is already active in this session (an unmatched compaction/start at seq ' + dangling + ')')
            }
            const result = await foldOnce(agent.session, { signal: operationSignal, sourceCommandId })
            if (result.status === 'busy') throw new ManualCompactionError('busy', 'a fold is already running in this session')
            // No safe useful range is a null answer, not a failure - the same
            // no-op semantics as the pressure path, and nothing was written.
            if (result.status !== 'folded') return null
            await checkpoint(this.ctx, agent.session, ManualCompactionError)
            return toResult(result, sourceCommandId)
          } catch (error) {
            if (agentSignal && agentSignal.aborted) {
              throw new ManualCompactionError('cancelled', 'manual compaction was cancelled', { cause: error })
            }
            operationSignal.throwIfAborted()
            throw classify(error)
          }
        })
      } catch (error) {
        // runMaintenance throws synchronously when the agent is already active.
        if (error instanceof ManualCompactionError) throw error
        throw new ManualCompactionError('busy', 'manual compaction requires an idle agent with no waking queued work', { cause: error })
      }
      return task
    }

    async compactRegion(start, end, agent, signal) {
      const session = agent && agent.session
      if (!session) throw new Error('compactRegion needs a live session')
      // Order is by surface POSITION, not numeric seq: a landed replacement
      // leaves a fresh high-seq note at an older position, so start may
      // legitimately be greater than end. foldSpan refuses a positionally
      // reversed range; nothing here may pre-judge the numbers.
      if (!Number.isInteger(start) || !Number.isInteger(end)) {
        throw new Error('the compaction range is malformed; nothing was replaced')
      }
      const dangling = findDanglingStart(session)
      if (dangling !== undefined) {
        throw new Error('this session still holds an open compaction/start (seq ' + dangling + '); the log must be repaired before it can be folded again')
      }
      if (typeof toolPairingBalancedBefore === 'function' && typeof toolPairingBalancedAfter === 'function') {
        if (!toolPairingBalancedBefore(session, start) || !toolPairingBalancedAfter(session, end)) {
          throw new Error('the compaction range would split a tool call from its result; nothing was replaced')
        }
      }
      const result = await foldOnce(session, { signal, range: { start, end } })
      if (result.status === 'busy') throw new Error('a fold is already running in this session; nothing was replaced')
      if (result.status !== 'folded') {
        throw new Error('the requested range could not be folded: ' + (result.detail || result.reason || 'no reason given'))
      }
      return toResult(result)
    }
  }

  return new AdgCompactionEngine(ctx)
}

/**
 * The seq of an unmatched `compaction/start`, or undefined when the log holds
 * no open compaction. The platform reads such a start as the compaction lock,
 * so every door asserts this before it appends another one. A session that
 * cannot be walked is not proven locked - it is passed through.
 */
function findDanglingStart(session) {
  if (!session || typeof session.eventAt !== 'function' || typeof session.seq !== 'number') return undefined
  const open = new Map()
  for (let seq = 0; seq < session.seq; seq += 1) {
    const event = eventAt(session, seq)
    if (!event) continue
    if (event.type === 'compaction/start') open.set(event.data && event.data.compactionId, seq)
    else if (event.type === 'compaction/end') open.delete(event.data && event.data.compactionId)
  }
  if (open.size === 0) return undefined
  return Math.min(...open.values())
}

/** The request's signal merged into the agent's own, when both exist. */
function mergeSignals(agentSignal, requestSignal) {
  if (!requestSignal) return agentSignal
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([agentSignal, requestSignal])
  // A runtime without AbortSignal.any keeps the agent's signal; the request's
  // is honoured at entry (compactNow already threw on a pre-aborted signal).
  return agentSignal
}

/**
 * The optional durability checkpoint: the fold has landed in the log, and the
 * command should not resolve before the log is durable. A flush that fails is
 * a persistence failure of an otherwise real fold - said as such.
 */
async function checkpoint(ctx, session, ManualCompactionError) {
  // Never touch ctx.sessions as a property: cordis throws on an un.injected
  // service property, and the sessions service is optional here. ctx.get is
  // the guarded lookup on both a cordis context and a test double.
  let sessions
  try {
    sessions = ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
  } catch {
    sessions = undefined
  }
  if (!sessions || typeof sessions.flush !== 'function') return
  try {
    await sessions.flush(session)
  } catch (error) {
    throw new ManualCompactionError('persistence', 'the fold landed, but the session could not be flushed to durable storage', { cause: error })
  }
}
