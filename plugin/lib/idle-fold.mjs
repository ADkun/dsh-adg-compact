/**
 * Idle folding: the timer that pre-warms a quiet session, and the cache check
 * that judges whether the warm fold it starts actually hit the cache.
 *
 * Everything here is pure or takes its clock and timers from the caller, so the
 * timing rules and the arithmetic can be read without a Host, a model, or a
 * real minute passing. index.js owns only the wiring: a session event arrives,
 * a live agent is looked up, and the preheat is started one of two ways: the
 * synthetic message that wakes the session model (the default), or the injected
 * fold itself (`idleFoldWarmTrigger: 'direct'`), which is the fold `/hotfold` runs
 * with no focus.
 */

export const CACHE_DROP_POINTS = 20
export const CACHE_RATE_LOOKBACK = 5
export const MAX_TIMER_MS = 2_147_483_647
const MINUTE_MS = 60_000

function number(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0
}

/** The billed input of one request: the three exclusive usage buckets. */
export function billedInput(usage) {
  if (!usage || typeof usage !== 'object') return 0
  return number(usage.inputTokens) + number(usage.cacheReadTokens) + number(usage.cacheWriteTokens)
}

/** cacheReadTokens as a percentage of the billed input, or null when it cannot be measured. */
export function cacheShare(usage) {
  const billed = billedInput(usage)
  if (!(billed > 0)) return null
  return (number(usage.cacheReadTokens) / billed) * 100
}

/** The cache share that would be expected when the prompt is the whole bill minus the fold ask. */
export function expectedCacheShare(usage, promptTokens) {
  const billed = billedInput(usage)
  const ask = Number(promptTokens)
  if (!(billed > 0) || !Number.isFinite(ask) || ask <= 0 || ask >= billed) return null
  return ((billed - ask) / billed) * 100
}

/**
 * The cache rate of the latest `limit` requests that reported usage before `beforeSeq`.
 * Scans the session log backwards; `beforeSeq` keeps the fold being judged out of
 * its own baseline. Works on any event that carries `data.usage` (assistant and
 * compaction summaries are both API requests). A usage that cannot be measured
 * is skipped, not counted as a zero.
 */
export function recentCacheShares(session, { limit = CACHE_RATE_LOOKBACK, beforeSeq } = {}) {
  const out = []
  if (!session || typeof session.eventAt !== 'function') return out
  let end = Number(beforeSeq)
  if (!Number.isFinite(end)) end = Number(session.seq) || 0
  for (let seq = end - 1; seq >= 0 && out.length < limit; seq -= 1) {
    let event
    try { event = session.eventAt(seq) } catch { continue }
    const usage = event && event.data && event.data.usage
    if (!usage) continue
    const share = cacheShare(usage)
    if (share !== null) out.push(share)
  }
  return out
}

/** Arithmetic mean in percent; NaN for an empty list. */
export function meanShare(shares) {
  if (!Array.isArray(shares) || shares.length === 0) return NaN
  return shares.reduce((sum, value) => sum + number(value), 0) / shares.length
}

/**
 * Judge one warm preheat fold's usage.
 *
 * The expected share is what the request would have read from cache if only the
 * fold's trailing ask had missed (the whole prompt minus that ask). It is
 * compared with the same-session mean of the last five requests. Report only
 * when actual is at least 20 points below both; a mean of 0 means the provider
 * reports no cache hit at all, so it is never judged.
 */
export function judgeWarmFold({ usage, promptTokens, recent } = {}) {
  const actual = cacheShare(usage)
  if (actual === null) return null
  const mean = meanShare(recent)
  if (!(mean > 0)) return null
  const expected = expectedCacheShare(usage, promptTokens)
  const belowMean = actual <= mean - CACHE_DROP_POINTS
  const belowExpected = expected === null ? true : actual <= expected - CACHE_DROP_POINTS
  if (!belowMean || !belowExpected) return null
  return { actual, expected, mean5: mean }
}

/** The last `turn/end` timestamp if the session is idle, or null when a turn is open. */
export function lastTurnEndAt(session) {
  if (!session || typeof session.eventAt !== 'function') return null
  const end = Number(session.seq) || 0
  for (let seq = end - 1; seq >= 0; seq -= 1) {
    let event
    try { event = session.eventAt(seq) } catch { continue }
    if (!event) continue
    if (event.type === 'turn/start') return null
    if (event.type === 'turn/end') return Number.isFinite(Number(event.time)) ? Number(event.time) : null
  }
  return null
}

function isSubagent(session) {
  try { return !!(session && session.header && session.header.origin === 'subagent') } catch { return false }
}

/**
 * The idle-preheat scheduler.
 *
 * It observes turn boundaries (through the session log's own events), arms one
 * timer per idle period, and on expiry starts the preheat. The default launcher
 * wakes the session through agent.followup with one English synthetic user message
 * and the main session model chooses its own focus and calls fold; the `direct`
 * launcher runs that same fold through the `foldNow` dependency and writes no
 * message - one request instead of a foreground turn, at the cost of the focus the
 * model would have chosen.
 *
 * Per session state: the armed timer; whether the next turn is ours (the
 * preheat turn); and the attempt whose usage a successful fold must report back.
 */
export function createIdleFold({ cfg, now = () => Date.now(), setTimer, clearTimer, log = () => {}, tokenCount = () => 0, findAgent = () => undefined, makePreheatMessage, onWarning, foldNow } = {}) {
  const states = new Map()
  const agents = new WeakMap()

  function schedule(fn, ms) {
    if (typeof setTimer === 'function') return setTimer(fn, ms)
    const handle = setTimeout(fn, ms)
    if (handle && typeof handle.unref === 'function') handle.unref()
    return handle
  }
  function cancel(handle) {
    if (handle === undefined || handle === null) return
    if (typeof clearTimer === 'function') clearTimer(handle)
    else clearTimeout(handle)
  }
  function stateOf(session) {
    let state = states.get(session)
    if (!state) {
      state = { timer: null, dueAt: 0, endedAt: 0, pendingPreheatId: null, preheatTurn: null, attempt: null }
      states.set(session, state)
    }
    return state
  }
  function disarm(state) {
    if (state.timer !== null) { cancel(state.timer); state.timer = null }
    state.dueAt = 0
  }
  const mode = () => String(cfg.idleFoldMode || 'off')
  // Who starts the preheat: the session model (default, the original behaviour) or
  // this module folding the session itself, with no focus.
  const trigger = () => String(cfg.idleFoldWarmTrigger || 'session')
  const minutes = () => { const value = Math.floor(Number(cfg.idleFoldAfterMinutes) || 0); return value >= 1 ? value : 0 }
  const enabled = () => cfg.enabled !== false
  const allowed = (session) => cfg.idleFoldIncludeSubagents === true || !isSubagent(session)

  // setTimeout turns any delay above 2^31-1 ms into 1 ms. Wait in the longest
  // chunk the platform can hold, then check the clock again: a very long idle
  // time (over ~24.8 days) still fires at the right moment rather than at once.
  function scheduleExpiry(state, session, dueAt) {
    const delay = dueAt - now()
    const whole = delay <= MAX_TIMER_MS
    return schedule(() => {
      if (!whole) { state.timer = scheduleExpiry(state, session, dueAt); return }
      state.timer = null
      state.dueAt = 0
      return Promise.resolve(expire(session)).catch((error) => log('idle preheat failed: ' + (error && error.message ? error.message : String(error))))
    }, Math.min(Math.max(delay, 1), MAX_TIMER_MS))
  }

  function arm(session, endedAt) {
    const state = stateOf(session)
    disarm(state)
    state.endedAt = endedAt
    if (!enabled() || mode() !== 'warm' || !allowed(session)) return false
    const wait = minutes()
    if (!wait) return false
    const dueAt = endedAt + wait * MINUTE_MS
    const delay = dueAt - now()
    if (delay <= 0) { log('idle preheat skipped: already past the idle time for this session'); return false }
    state.dueAt = dueAt
    state.timer = scheduleExpiry(state, session, dueAt)
    return true
  }

  function learnAgent(agent) {
    if (agent && agent.session) agents.set(agent.session, agent)
  }

  async function expire(session) {
    if (!enabled() || mode() !== 'warm' || !allowed(session)) return
    const state = stateOf(session)
    if (state.preheatTurn !== null) return
    let agent = agents.get(session)
    if (!agent) { try { agent = findAgent(session) } catch { agent = undefined } }
    const direct = trigger() === 'direct'
    if (!agent || (!direct && typeof agent.followup !== 'function')) { log('idle preheat skipped: no live agent to wake'); return }
    if (agent.status === 'running') { log('idle preheat skipped: the session is running'); return }
    const total = Number(tokenCount(session)) || 0
    const floor = Number(cfg.minFoldTokens) || 0
    if (total < floor) { log('idle preheat skipped: below minFoldTokens (' + total + ' < ' + floor + ')'); return }
    const idle = Math.max(1, Math.round((now() - state.endedAt) / MINUTE_MS))
    // The direct launcher: the fold runs here, in the background, and reports itself
    // through afterFold/afterFoldError. A throw, a refusal or a fold already in
    // flight is logged, and the idle period is spent either way.
    if (direct) {
      if (typeof foldNow !== 'function') { log('idle preheat (direct) skipped: no fold path is wired'); return }
      // Set before the fold runs: afterFold/afterFoldError are called from inside it.
      state.attempt = { at: now(), idle, direct: true }
      try {
        const result = await foldNow(session)
        if (result && result.busy) { state.attempt = null; log('idle preheat (direct) skipped: a fold is already running in this session'); return }
        log('idle preheat (direct) ' + String((result && result.status) || 'folded') + (result && result.reason ? ' (' + result.reason + ')' : ''))
      } catch (error) {
        // The wired foldNow reports through afterFoldError (which logs and clears
        // the attempt); only a fold path that skipped that still speaks here.
        if (state.attempt) {
          state.attempt = null
          log('idle preheat (direct) fold failed: ' + (error && error.message ? error.message : String(error)))
        }
      }
      return
    }
    const message = typeof makePreheatMessage === 'function' ? makePreheatMessage() : null
    if (!message || typeof message.id !== 'string' || !message.id) { log('idle preheat skipped: no message builder or id'); return }
    state.pendingPreheatId = message.id
    state.attempt = { at: now(), idle }
    try {
      const result = agent.followup(message)
      if (result && typeof result.catch === 'function') result.catch((error) => log('idle preheat followup failed: ' + (error && error.message ? error.message : String(error))))
    } catch (error) {
      state.pendingPreheatId = null
      state.attempt = null
      log('idle preheat followup failed: ' + (error && error.message ? error.message : String(error)))
    }
  }

  return {
    /** Remember the live Agent attached to this Session (called from pre-step and at startup). */
    learnAgent,
    /** Confirm a turn is the preheat turn from the claimed message id (never from the turn number alone). */
    confirmPreheat(session, turn, messages) {
      const state = states.get(session)
      if (!state || state.pendingPreheatId === null) return false
      const list = Array.isArray(messages) ? messages : []
      if (list.length !== 1) return false
      const only = list[0] || {}
      if (String(only.id || '') !== state.pendingPreheatId) return false
      state.pendingPreheatId = null
      state.preheatTurn = Number(turn) || 0
      return true
    },
    /** True from the moment the message id confirms the turn until its turn/end. */
    isPreheatTurn(session) {
      const state = states.get(session)
      return !!state && state.preheatTurn !== null
    },
    /** A confirmed preheat turn whose fold attempt was spent (success or throw) and still owes no next model call. */
    preheatSpent(session, turn) {
      const state = states.get(session)
      return !!state && state.preheatTurn === (Number(turn) || 0) && state.attempt === null
    },
    /** Re-arm every live idle session from the log's own `turn/end` (plugin reload). */
    reconcile(agentsList = []) {
      for (const agent of agentsList || []) {
        learnAgent(agent)
        const session = agent && agent.session
        if (!session) continue
        const endedAt = lastTurnEndAt(session)
        if (endedAt === null) continue
        if (agent.status === 'running') continue
        arm(session, endedAt)
      }
    },
    /** One session/event. Only turn boundaries move the timer. */
    observe(session, event) {
      if (!session || !event) return
      const state = stateOf(session)
      if (event.type === 'turn/start') {
        disarm(state)
        state.preheatTurn = null
        // A direct fold's attempt lives until its own report (afterFold /
        // afterFoldError): a turn opening while that request is in flight must
        // not throw the verdict away.
        if (state.pendingPreheatId === null && state.attempt && state.attempt.direct !== true) {
          state.attempt = null
        }
        return
      }
      if (event.type === 'turn/end') {
        const turn = Number(event.data && event.data.turn) || 0
        if (state.preheatTurn !== null) {
          if (state.attempt) log('idle preheat turn ended without a fold')
          state.attempt = null
          state.preheatTurn = null
          disarm(state)
          return
        }
        state.pendingPreheatId = null
        if (state.attempt && state.attempt.direct !== true) state.attempt = null
        arm(session, Number(event.time) || now())
      }
    },
    /** A fold landed or was refused through the fold door: judge only the preheat attempt. */
    async afterFold(session, result, fromDirect = false) {
      const state = states.get(session)
      if (!state || !state.attempt) return
      // A fold is judged only when it is this idle period's preheat attempt: the
      // confirmed preheat turn of the session launcher, or the direct fold that the
      // launcher itself ran (fromDirect) - another fold's result must not steal it.
      if (state.preheatTurn === null && !(state.attempt.direct === true && fromDirect === true)) return
      const attempt = state.attempt
      state.attempt = null
      if (result && result.status === 'folded' && result.warm === true && result.usage) {
        const recent = recentCacheShares(session, { beforeSeq: result.summarySeq })
        const verdict = judgeWarmFold({ usage: result.usage, promptTokens: result.promptTokens, recent })
        if (verdict) {
          log('idle preheat cache drop: actual ' + Math.round(verdict.actual) + '% expected ' + (verdict.expected === null ? 'n/a' : Math.round(verdict.expected) + '%') + ' mean ' + Math.round(verdict.mean5) + '%')
          if (typeof onWarning === 'function') await onWarning(session, verdict)
        } else {
          log('idle preheat cache check passed')
        }
      } else if (result && result.status === 'folded') {
        log('idle preheat fold had no warm usage to judge; no cache check')
      } else {
        log('idle preheat fold did not land')
      }
    },
    /** A thrown fold: the preheat attempt is spent, no retry. */
    afterFoldError(session, error, fromDirect = false) {
      const state = states.get(session)
      if (!state || !state.attempt) return
      if (state.preheatTurn === null && !(state.attempt.direct === true && fromDirect === true)) return
      state.attempt = null
      log('idle preheat fold failed: ' + (error && error.message ? error.message : String(error)))
    },
    /** Stop every timer (plugin disposed). */
    dispose() { for (const state of states.values()) disarm(state); states.clear() },
  }
}
