/**
 * The reminder module: one deep module behind the progressive escalation ladder.
 *
 * This module owns the whole "when does this plugin speak, and in which voice"
 * policy: the growth baseline (GrowthState) and its archive persistence, and a
 * single escalating ladder of reminders - soft, then half-forced, then forced -
 * that the model steers with `delay` exactly once per fold cycle.
 *
 * The interface is three intents:
 *
 *   advance(session, { skills }) -> { text, form: 'notice' | 'soft-notice' } | undefined
 *   delay(session, pct)   -> { recorded, percent, next_threshold?, detail }
 *   reset(session)        -> void
 *
 * The ladder (all thresholds are "grown" = current tokens - baseline):
 *   first rung  soft        at T1 = softFirstThreshold(window) when T1 > 0 and
 *                           T1 < T2; a T1 of 0 turns the soft reminder off
 *   first rung  half-forced at T2 = halfForcedRung(window) when T1 is off or not
 *                           earlier than T2 (T2 > 0 is always a rung)
 *   next rung   half-forced at T2 when it did not lead, else the first + step
 *   3rd+        forced      each further + step from the opening rung
 * delay is allowed at most once per cycle, only after a soft reminder (a cycle
 * with no soft reminder has no delay), and its projected landing may not reach
 * past T2 or the forced-fold / engine ceiling; otherwise it is refused. Any fold
 * re-anchors the baseline and clears the ladder.
 *
 * When the window is unknown (measure returns window 0 - some routes do not
 * publish a context size), every ratio falls back to its absolute ceiling:
 * T1 = softGrowthCeiling and step = T1, so the ladder still runs on absolute
 * token growth; forceFoldAt is skipped because occupancy cannot be computed, and
 * a configured halfForcedCeiling alone becomes the second rung.
 *
 * The words themselves stay in fold.mjs - this module decides when to speak and
 * which rung, fold.mjs decides what it says. `skills` is the names still in
 * effect, handed in by the caller: a notice names them so the model can release
 * one, and this module never reads the skill ledger itself.
 */
import { delayRefusal, delayText, renderForcedNotice, renderHalfForcedNotice, renderSoftNotice } from './fold.mjs'

export function createReminder({ cfg, measure, store, log = () => {} }) {
  const cache = new WeakMap()

  const sid = (session) =>
    session && session.id !== undefined && session.id !== null ? String(session.id) : undefined

  const messageOf = (error) => (error && error.message ? error.message : String(error))

  // ---------------------------------------------------------------- GrowthState
  // A persisted value object: the token count a session counts growth from, plus
  // the ladder position (notices fired, the threshold that fired last, the delay
  // target, whether the one delay has been spent). Kept in the archive
  // (session_state.growth_json) so a restart resumes the same baseline and ladder
  // (I29); the WeakMap is only a hot cache in front of it.

  function decodeGrowth(text) {
    try {
      const raw = JSON.parse(text)
      if (!raw || typeof raw !== 'object') return undefined
      const tokens = Math.round(Number(raw.tokens))
      if (!Number.isFinite(tokens) || tokens < 0) return undefined
      return {
        tokens,
        window: Math.max(0, Math.round(Number(raw.window)) || 0),
        notices: Math.max(0, Math.floor(Number(raw.notices)) || 0),
        threshold: Math.max(0, Math.round(Number(raw.threshold)) || 0),
        next: raw.next === null || raw.next === undefined ? null : Math.max(0, Math.round(Number(raw.next)) || 0),
        delayed: raw.delayed === true,
      }
    } catch {
      return undefined
    }
  }

  function encodeGrowth(state) {
    return JSON.stringify({
      tokens: Math.max(0, Math.round(Number(state.tokens)) || 0),
      window: Math.max(0, Math.round(Number(state.window)) || 0),
      notices: Math.max(0, Math.floor(Number(state.notices)) || 0),
      threshold: Math.max(0, Math.round(Number(state.threshold)) || 0),
      next: state.next === null || state.next === undefined ? null : Math.max(0, Math.round(Number(state.next)) || 0),
      delayed: state.delayed === true,
    })
  }

  /**
   * A stored baseline that no longer describes this surface: the window moved under
   * it (a model swap), or the freshly measured count fell below the anchor (the
   * surface shrank under a baseline that overstates it). Either way `grown` would be
   * meaningless, so re-anchor to the current count and reset the ladder (I30).
   */
  function baselineStale(state, tokens, window) {
    return (window > 0 && state.window > 0 && state.window !== window) || state.tokens > tokens
  }

  function freshBaseline(tokens, window) {
    return { tokens, window, notices: 0, threshold: 0, next: null, delayed: false }
  }

  async function readState(id) {
    const text = await store.load(id)
    return text === undefined || text === null ? undefined : decodeGrowth(text)
  }

  async function writeState(id, state) {
    return store.save(id, encodeGrowth(state))
  }

  /**
   * Is this measurement one a baseline may be set from? Only once the request envelope is
   * priced: the tool schemas make totalTokens exceed the bare surface, or the route
   * reported provider usage. Before the first request is logged the surface is empty
   * (total 0), or carries no tool price yet (total === surface); a baseline seeded then
   * would read the whole floor - system prompt plus tool schemas, tens of thousands of
   * tokens - as later growth. A meter that omits surfaceTokens cannot be judged, so it is
   * trusted (older fixtures and any non-replaying meter keep working).
   */
  function measurementReady(m) {
    const tokens = Number(m.tokens) || 0
    if (tokens <= 0) return false
    if (m.kind === 'usage') return true
    if (m.surfaceTokens === undefined || m.surfaceTokens === null) return true
    return tokens > Number(m.surfaceTokens)
  }

  /**
   * Load or seed this session's baseline, then cache it. Called once per session per
   * process, before the notice is computed; the cache answers after. A baseline is only
   * seeded from a *ready* measurement (see measurementReady): the first pre-step of a
   * brand-new session measures nothing yet, so seeding there would pin the baseline at 0
   * and later read the whole floor as growth - instead we defer and seed at the first
   * enveloped step. A stored baseline of 0 (legacy) re-anchors the same way, and a
   * downward re-anchor only trusts a ready reading so a degenerate low sample never
   * clobbers a real baseline. A transient read failure keeps the in-memory baseline and
   * never overwrites the archive with a guess.
   */
  async function ensure(session) {
    if (!cfg.enabled || !session) return
    const m = measure(session)
    if (!m) return
    const id = sid(session)
    const window = Number(m.window) || 0
    const now = Number(m.tokens) || 0
    const ready = measurementReady(m)
    const cached = cache.get(session)
    if (cached && !cached.pending && Number(cached.tokens) > 0) {
      if (now > 0 && ready && baselineStale(cached, now, window)) {
        const fresh = freshBaseline(now, window || cached.window)
        cache.set(session, fresh)
        if (id && !(await writeState(id, fresh))) fresh.dirty = true
        return
      }
      cached.window = window || cached.window
      if (cached.dirty && id && (await writeState(id, cached))) delete cached.dirty
      return
    }
    let state
    let pending = false
    if (id) {
      try {
        state = await readState(id)
      } catch (error) {
        log('growth state read skipped: ' + messageOf(error))
        state = cached && Number(cached.tokens) > 0 ? cached : (ready ? freshBaseline(now, window) : undefined)
        pending = true
      }
    }
    if (state === undefined) {
      if (!ready) return
      state = freshBaseline(now, window)
    } else if (Number(state.tokens) <= 0) {
      // A degenerate 0 baseline (legacy archive, or a placeholder) is not a real floor.
      if (!ready) {
        if (pending) { state.pending = true; cache.set(session, state) }
        return
      }
      state = freshBaseline(now, window)
    } else if (ready && baselineStale(state, now, window)) {
      state = freshBaseline(now, window)
    }
    state.window = window || state.window
    if (pending) state.pending = true
    else delete state.pending
    delete state.dirty
    cache.set(session, state)
    if (id && !pending && !(await writeState(id, state))) state.dirty = true
  }

  /** Persist the cached baseline after a notice or a fold. Best effort, never throws. */
  async function persist(session) {
    const id = sid(session)
    const state = cache.get(session)
    if (!id || !state || state.pending) return
    const m = measure(session)
    const window = m ? Number(m.window) || 0 : 0
    if (window > 0) state.window = window
    if (await writeState(id, state)) delete state.dirty
    else state.dirty = true
  }

  // -------------------------------------------------------------------- ladder
  // Two thresholds and one step. A configured T2 is always a rung: when T1 is on
  // and earlier, the first reminder is soft at T1 and the second is the half-forced
  // T2; otherwise (T1 off or T1 >= T2) the first reminder is already half-forced
  // at T2. After the opening rung, every step of growth fires the next, firmer rung.

  function softFirstThreshold(window) {
    if (!(Number(cfg.softGrowthRatio) > 0)) return 0 // 0 turns the soft reminder off
    const share = window > 0 ? Math.round(window * cfg.softGrowthRatio) : 0
    const cap = share > 0 ? Math.min(cfg.softGrowthCeiling, share) : cfg.softGrowthCeiling
    return Math.max(cfg.minFoldTokens, cap)
  }

  function stepOf(first) {
    return cfg.noticeStep > 0 ? Math.min(cfg.noticeStep, first) : Math.max(1, Math.round(first))
  }

  /**
   * The absolute token ceiling the next reminder must land strictly below: the
   * smaller of the two occupancy shares of the window - the forced fold (forceFoldAt,
   * the pre-step last resort) and the compaction engine's own threshold
   * (thresholdRatio). advance goes silent once tokens/window reaches forceFoldAt and
   * the engine compacts at thresholdRatio, so a reminder scheduled at or past this
   * line would never fire and would waste the cycle's one delay. An unknown window
   * (window 0) leaves the shares uncomputable, so there is no ceiling to apply (I31):
   * the same rule that skips forceFoldAt.
   */
  function delayCeiling(window) {
    if (!(window > 0)) return 0
    const shares = [Number(cfg.forceFoldAt), Number(cfg.thresholdRatio)].filter((s) => Number.isFinite(s) && s > 0)
    if (shares.length === 0) return 0
    return Math.floor(Math.min(...shares) * window)
  }

  /**
   * The smallest integer completion share p in 1..100 with round(grown*100/p) strictly
   * below limitGrown (the growth still available before the ceiling); 0 when none
   * fits. Used only to tell the model the least it can report after a refusal.
   */
  function minShareToFit(grown, limitGrown) {
    if (!(limitGrown > 0)) return 0
    let p = Math.floor((grown * 100) / limitGrown) + 1
    if (p < 1) p = 1
    while (p <= 100 && Math.round((grown * 100) / p) >= limitGrown) p += 1
    return p <= 100 ? p : 0
  }

  /**
   * The configured half-forced threshold in the same "grown" currency as the rest
   * of the ladder. A value > 0 is always a rung: T1 can only come earlier, never
   * push T2 away. The window share and the token ceiling combine as the soft
   * threshold's do: the smaller of the two wins, each 0 = not participating, an
   * unknown window falls back to the absolute ceiling, and the floor is the
   * minimum foldable size.
   */
  function halfForcedRung(window) {
    const ratio = Number(cfg.halfForcedRatio) || 0
    const ceiling = Number(cfg.halfForcedCeiling) || 0
    if (ratio <= 0 && ceiling <= 0) return 0
    const share = ratio > 0 && window > 0 ? Math.round(window * ratio) : 0
    let base = 0
    if (share > 0 && ceiling > 0) base = Math.min(share, ceiling)
    else if (share > 0) base = share
    else if (ceiling > 0) base = ceiling
    return Math.max(1, Math.max(cfg.minFoldTokens, base))
  }

  /**
   * The delay ceiling and everything it is derived from, in one place: the
   * baseline, the configured half-forced rung as an absolute token count
   * (halfTokens, 0 when unset), the binding absolute ceiling (thresholdAbs,
   * 0 when none applies) and the growth left below it (limitGrown, exclusive).
   * delay() refuses against these numbers and the soft reminder names the
   * share range that fits them - one owner, so the two cannot drift.
   */
  function delayLimit(state, window) {
    const baseline = Math.max(0, Number(state.tokens || 0))
    const t2 = halfForcedRung(window)
    const halfTokens = t2 > 0 ? baseline + t2 : 0
    const occupancy = delayCeiling(window)
    let thresholdAbs = halfTokens
    if (occupancy > 0 && (thresholdAbs === 0 || occupancy < thresholdAbs)) thresholdAbs = occupancy
    const limitGrown = thresholdAbs > 0 ? thresholdAbs - baseline : 0
    return { baseline, halfTokens, thresholdAbs, limitGrown }
  }

  /**
   * The rung that opens this cycle and its kind: soft when its threshold is on and
   * earlier, otherwise the configured half-forced rung. undefined = the ladder is
   * off (no soft and no half-forced threshold).
   */
  function firstRung(window) {
    const soft = softFirstThreshold(window)
    const half = halfForcedRung(window)
    if (soft > 0 && (half <= 0 || soft < half)) return { threshold: soft, kind: 'soft' }
    if (half > 0) return { threshold: half, kind: 'half' }
    return undefined
  }

  /** The "grown" value at which the next reminder fires. */
  function nextTarget(state, window) {
    if (state.next !== null && state.next !== undefined) return Number(state.next)
    const opener = firstRung(window)
    if (!opener) return 0
    const step = stepOf(opener.threshold)
    const notices = Number(state.notices) || 0
    if (!notices) return opener.threshold
    if (notices === 1) {
      if (opener.kind === 'soft') {
        const rung = halfForcedRung(window)
        return rung > 0 ? rung : opener.threshold + step
      }
      return opener.threshold + step
    }
    const base = Number(state.threshold) > 0 ? Number(state.threshold) : opener.threshold
    return base + step
  }

  /**
   * Decide what, if anything, this step says. Never throws: a store failure only logs
   * and, if a notice is still computable, the notice is still injected.
   */
  async function advance(session, options = {}) {
    if (!cfg.enabled || !session) return undefined
    const skills = Array.isArray(options.skills) ? options.skills : []
    try {
      await ensure(session)
      const m = measure(session)
      if (!m) return undefined
      const tokens = Number(m.tokens) || 0
      if (tokens <= 0) return undefined
      const window = Number(m.window) || 0
      // Above the forced-fold ceiling the forced fold owns the stage: a nudge to
      // "delay" here is exactly wrong, and the ladder stays silent (covers a
      // forced fold that fired but could not fold). Only when the window is known.
      if (window > 0 && tokens / window >= cfg.forceFoldAt) return undefined
      const state = cache.get(session)
      if (!state) return undefined
      const opener = firstRung(window)
      if (!opener) return undefined
      const grown = tokens - Number(state.tokens || 0)
      const target = nextTarget(state, window)
      if (grown < target) return undefined
      const n = (Number(state.notices) || 0) + 1
      state.notices = n
      state.threshold = target
      state.next = null
      await persist(session)
      if (n === 1 && opener.kind === 'soft') {
        const limit = delayLimit(state, window)
        let minPercent = 1
        if (limit.thresholdAbs > 0) {
          const fit = minShareToFit(grown, limit.limitGrown)
          minPercent = fit >= 1 && fit <= 99 ? fit : 0
        }
        return { text: renderSoftNotice({ n, grown, total: tokens, window, minPercent, skills }), form: 'soft-notice' }
      }
      if (n === 1 || (n === 2 && opener.kind === 'soft')) return { text: renderHalfForcedNotice({ n, grown, total: tokens, window, threshold: target, skills }), form: 'notice' }
      return { text: renderForcedNotice({ n, grown, total: tokens, window, threshold: target, skills }), form: 'notice' }
    } catch (error) {
      log('growth notice skipped: ' + messageOf(error))
      return undefined
    }
  }

  /**
   * The model's lever: report how far the current big stage has gone (percent
   * 1-100) and re-time the half-forced reminder to the projected stage end
   * (grown * 100 / percent). Effective at most once per cycle, only after a soft
   * reminder and before the half-forced one fires; a cycle with no soft reminder
   * has no delay, and afterwards it is refused so the ladder cannot be delayed
   * forever. p=100 means done (fold), p=0 cannot project. A projection
   * that would reach past the reminder ceiling - the configured half-forced rung, or
   * the smaller of the forced-fold and compaction-engine shares of the window - is
   * refused with the completion share that would fit: never silently clamped, so the
   * model learns the ceiling. A landing below the configured rung moves the second
   * reminder there for the cycle.
   */
  async function delay(session, percent) {
    const p = percent
    if (!cfg.enabled) return { recorded: false, percent: p, detail: delayRefusal('disabled') }
    try {
      await ensure(session)
    } catch (error) {
      log('growth notice skipped: ' + messageOf(error))
      return { recorded: false, percent: p, detail: delayRefusal('no-baseline') }
    }
    const state = cache.get(session)
    if (!state) return { recorded: false, percent: p, detail: delayRefusal('no-baseline') }
    if (firstRung(Number(state.window) || 0)?.kind !== 'soft') return { recorded: false, percent: p, detail: delayRefusal('no-soft') }
    if ((Number(state.notices) || 0) >= 2) return { recorded: false, percent: p, detail: delayRefusal('escalated') }
    if (state.delayed) return { recorded: false, percent: p, detail: delayRefusal('once') }
    if (p === 100) return { recorded: false, percent: 100, detail: delayRefusal('done') }
    if (p === 0) return { recorded: false, percent: 0, detail: delayRefusal('zero') }
    if ((Number(state.notices) || 0) < 1) return { recorded: false, percent: p, detail: delayRefusal('too-early') }
    const m = measure(session)
    if (!m) return { recorded: false, percent: p, detail: delayRefusal('no-baseline') }
    const grown = (Number(m.tokens) || 0) - Number(state.tokens || 0)
    if (grown <= 0) return { recorded: false, percent: p, detail: delayRefusal('no-growth') }
    const next = Math.round(grown * 100 / p)
    // The next reminder fires when growth reaches `next`, i.e. at absolute tokens
    // `baseline + next`. That landing must stay strictly below the first ceiling that
    // applies: the configured half-forced rung (baseline + T2) and the occupancy where
    // the forced fold (forceFoldAt) or the compaction engine (thresholdRatio) takes
    // over - the reminder is silent at/after them, so a landing past either would never
    // fire and the cycle's one delay would be spent for nothing. An unknown window
    // leaves the occupancy shares uncomputable, and no configured rung leaves nothing
    // there; with neither there is no ceiling to apply (I31). A refusal never spends
    // the one delay, so a stage that does fit can retry.
    const window = Number(m.window) || 0
    const { baseline, halfTokens, thresholdAbs, limitGrown } = delayLimit(state, window)
    if (thresholdAbs > 0 && next >= limitGrown) {
      const nextGrown = Number(nextTarget(state, window)) || 0
      const nextAbs = baseline + nextGrown
      const common = {
        grown,
        baseline,
        currentAbs: baseline + grown,
        thresholdAbs,
        halfTokens,
        window,
        forcePercent: Math.round((Number(cfg.forceFoldAt) || 0) * 100),
        enginePercent: Math.round((Number(cfg.thresholdRatio) || 0) * 100),
        nextGrown,
        nextAbs,
        diff: baseline + next - nextAbs,
      }
      const minPercent = minShareToFit(grown, limitGrown)
      if (minPercent >= 1 && minPercent <= 99) {
        return { recorded: false, percent: p, detail: delayRefusal('over-ceiling', { ...common, landing: baseline + next, minPercent }) }
      }
      return { recorded: false, percent: p, detail: delayRefusal('over-ceiling-past', common) }
    }
    state.next = next
    state.delayed = true
    await persist(session)
    return { recorded: true, percent: p, next_threshold: next, detail: delayText({ percent: p, grown, next }) }
  }

  /**
   * Any fold re-anchors the baseline to the settled size and drops the ladder, so
   * growth counts from the real post-fold size and the next reminder is a fresh
   * soft rung. The one reset path, called by the fold door for every fold that lands.
   */
  async function reset(session) {
    if (!session) return
    const m = measure(session)
    if (!m) return
    const tokens = Number(m.tokens) || 0
    if (tokens <= 0) return
    const fresh = freshBaseline(tokens, Number(m.window) || 0)
    cache.set(session, fresh)
    await persist(session)
  }

  return { advance, delay, reset }
}
