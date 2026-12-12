/**
 * The reminder module: one deep module behind three intents.
 *
 * This module owns the whole "when does this plugin speak, and in which voice"
 * policy - the growth baseline (GrowthState) and its archive persistence, the two
 * hard growth notices, the interactive soft reminder, and the `delay` lever the
 * model uses to push the next soft reminder to the end of the current big stage.
 *
 * The interface is three intents, not a dozen leaf functions:
 *
 *   advance(session)      -> { text, form: 'notice' | 'soft-notice' } | undefined
 *                            the one line to inject this step, or nothing
 *   delay(session, pct)   -> { recorded, percent, next_threshold?, detail }
 *                            schedule (or refuse) the next soft reminder
 *   reset(session)        -> void   re-anchor the baseline after any fold
 *
 * Everything else is implementation: load / seed / re-anchor, encode / decode,
 * threshold arming, and priority (a hard notice mutes the soft one; at forceFoldAt
 * the soft one stays silent). The words themselves stay in fold.mjs - this module
 * decides when to speak and which voice, fold.mjs decides what it says.
 *
 * Dependencies are injected so nothing here touches the kernel or the host:
 *   measure(session) -> { tokens, window }
 *   store.load(id)   -> Promise<string | undefined>
 *   store.save(id, text) -> Promise<boolean>
 *   cfg (a live accessor), log
 * A test injects an in-memory store and a fake measure and drives the same interface
 * a host does.
 */
import { delayRefusal, delayText, renderGrowthNotice, renderSoftNotice } from './fold.mjs'

export function createReminder({ cfg, measure, store, log = () => {} }) {
  const cache = new WeakMap()

  const sid = (session) =>
    session && session.id !== undefined && session.id !== null ? String(session.id) : undefined

  const messageOf = (error) => (error && error.message ? error.message : String(error))

  // ---------------------------------------------------------------- GrowthState
  // A persisted value object: the token count a session counts growth from, plus the
  // hard-notice counters and the nested soft-reminder sub-state. Kept in the archive
  // (session_state.growth_json) so a restart resumes the same baseline (I29); the
  // WeakMap above is only a hot cache in front of it.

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

  /**
   * A stored baseline that no longer describes this surface: the window moved under
   * it (a model swap), or the freshly measured count fell below the anchor (the
   * surface shrank under a baseline that overstates it). Either way `grown` would be
   * meaningless, so re-anchor to the current count (I30).
   */
  function baselineStale(state, tokens, window) {
    return (window > 0 && state.window > 0 && state.window !== window) || state.tokens > tokens
  }

  function freshBaseline(tokens, window) {
    return { tokens, noticeTokens: tokens, notices: 0, window }
  }

  async function readState(id) {
    const text = await store.load(id)
    return text === undefined ? undefined : decodeGrowth(text)
  }

  async function writeState(id, state) {
    return store.save(id, encodeGrowth(state))
  }

  /**
   * Load or seed this session's baseline, then cache it. Called once per session per
   * process, before the notice is computed; the cache answers after. A transient read
   * failure keeps the in-memory baseline and never overwrites the archive with a guess.
   */
  async function ensure(session) {
    if (!cfg.enabled || !session) return
    const m = measure(session)
    if (!m) return
    const id = sid(session)
    const window = Number(m.window) || 0
    const cached = cache.get(session)
    if (cached && !cached.pending) {
      // Already settled; never re-read the archive, so a write failure cannot reset a
      // baseline this process already holds. But the surface can shrink below it
      // mid-process (a fold settles from an inflated provider-anchored total), so the
      // first measurement that proves lower re-anchors it down.
      const now = Number(m.tokens) || 0
      if (now > 0 && baselineStale(cached, now, window)) {
        const fresh = freshBaseline(now, window || cached.window)
        cache.set(session, fresh)
        if (id && !(await writeState(id, fresh))) fresh.dirty = true
        return
      }
      if (cached.dirty && id && (await writeState(id, cached))) delete cached.dirty
      return
    }
    const tokens = Number(m.tokens) || 0
    let state
    let pending = false
    if (id) {
      try {
        state = await readState(id)
      } catch (error) {
        // A transient read failure must not be mistaken for "no state".
        log('growth state read skipped: ' + messageOf(error))
        state = cached || { tokens, noticeTokens: tokens, notices: 0, window }
        pending = true
      }
    }
    if (state === undefined) {
      // No persisted baseline (a new session, or a fork we cannot trace): seed from the
      // current token. A user branch does not inherit its parent's growth (I30).
      state = { tokens, noticeTokens: tokens, notices: 0, window }
    }
    if (baselineStale(state, tokens, window)) state = freshBaseline(tokens, window)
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

  // -------------------------------------------------------------- hard notices
  // Two numbers that scale with the model: how much growth arms the half-forced
  // notice, and how much arms the next (forced) one while the model has not folded.

  function noticeArming(window) {
    const share = window > 0 ? Math.round(window * cfg.growthRatio) : 0
    const threshold = share > 0 ? Math.min(cfg.growthCeiling, share) : cfg.growthCeiling
    const step = cfg.noticeStep > 0 ? Math.min(cfg.noticeStep, threshold) : Math.max(1, Math.round(threshold / 4))
    return { threshold, step }
  }

  /**
   * What the hard notices say, or nothing. Growth is measured from the last fold and
   * keeps growing: once it passes the threshold, every further `step` tokens earns
   * another, plainer notice. Silence returns only when a fold resets the baseline.
   */
  function growthText(session) {
    if (!cfg.enabled || !session) return undefined
    const m = measure(session)
    if (!m) return undefined
    const tokens = Number(m.tokens) || 0
    if (tokens <= 0) return undefined
    const state = cache.get(session)
    if (state === undefined) {
      cache.set(session, { tokens, noticeTokens: tokens, notices: 0, window: Number(m.window) || 0 })
      return undefined
    }
    const window = Number(m.window) || 0
    const { threshold, step } = noticeArming(window)
    const grown = tokens - state.tokens
    if (grown < threshold) return undefined
    const since = tokens - (Number(state.noticeTokens) || 0)
    if (since < step) return undefined
    state.noticeTokens = tokens
    state.notices = (Number(state.notices) || 0) + 1
    return renderGrowthNotice({ grown, total: tokens, window, threshold, notices: state.notices })
  }

  // ---------------------------------------------------------------- soft reminder
  // The third voice, and the only one the model steers. Asks whether the big stage is
  // finished, stays quiet once asked, and is rescheduled by `delay` to the projected
  // stage end. Independent of the hard notices (which own the stage when they fire);
  // cleared by any fold with the baseline.

  function softFirstThreshold(window) {
    const share = window > 0 ? Math.round(window * cfg.softGrowthRatio) : 0
    const cap = share > 0 ? Math.min(cfg.softGrowthCeiling, share) : cfg.softGrowthCeiling
    return Math.max(cfg.minFoldTokens, cap)
  }

  function emptySoft() {
    return { count: 0, next: null, lastGrown: 0, p: 0, fired: false, muted: false }
  }

  function softStateOf(state) {
    if (!state.soft || typeof state.soft !== 'object') state.soft = emptySoft()
    return state.soft
  }

  function softText(session) {
    if (!cfg.enabled || !cfg.softEnabled || !session) return undefined
    const m = measure(session)
    if (!m) return undefined
    const tokens = Number(m.tokens) || 0
    if (tokens <= 0) return undefined
    const state = cache.get(session)
    if (!state) return undefined
    const soft = softStateOf(state)
    if (soft.muted || soft.fired) return undefined
    const window = Number(m.window) || 0
    // At or above the forced-fold ceiling the hard mechanism owns the stage; a soft
    // nudge inviting "not done, delay" is exactly wrong there (covers a forced fold
    // that fired but could not fold, when both hard notices stay quiet).
    if (window > 0 && tokens / window >= cfg.forceFoldAt) return undefined
    const grown = tokens - Number(state.tokens || 0)
    const threshold = soft.next === null || soft.next === undefined ? softFirstThreshold(window) : Number(soft.next)
    if (grown < threshold) return undefined
    soft.fired = true
    soft.count = (Number(soft.count) || 0) + 1
    return renderSoftNotice({ n: soft.count, grown, total: tokens, window })
  }

  /** A hard notice owns the stage: keep the soft one quiet until the next fold (I52). */
  function muteSoft(session) {
    const state = cache.get(session)
    if (!state) return
    softStateOf(state).muted = true
  }

  // ------------------------------------------------------------------- interface

  /**
   * Decide what, if anything, this step says. Never throws: a store failure only logs
   * and, if a notice is still computable, the notice is still injected.
   */
  async function advance(session) {
    if (!cfg.enabled || !session) return undefined
    try {
      await ensure(session)
      const hard = growthText(session)
      if (hard) {
        muteSoft(session)
        await persist(session)
        return { text: hard, form: 'notice' }
      }
      const soft = softText(session)
      if (soft !== undefined) {
        await persist(session)
        return { text: soft, form: 'soft-notice' }
      }
      return undefined
    } catch (error) {
      log('growth notice skipped: ' + messageOf(error))
      return undefined
    }
  }

  /**
   * The model's lever: report how far the current big stage has gone (percent 1-100)
   * and schedule the next soft reminder at the projected end, grown * 100 / percent.
   * Refuses at the two ends and whenever it cannot schedule, each with the right line.
   */
  async function delay(session, percent) {
    const p = percent
    if (!cfg.enabled) return { recorded: false, percent: p, detail: delayRefusal('disabled') }
    if (!cfg.softEnabled) return { recorded: false, percent: p, detail: delayRefusal('off') }
    try {
      await ensure(session)
    } catch (error) {
      log('growth notice skipped: ' + messageOf(error))
      return { recorded: false, percent: p, detail: delayRefusal('no-baseline') }
    }
    const state = cache.get(session)
    if (!state) return { recorded: false, percent: p, detail: delayRefusal('no-baseline') }
    const soft = softStateOf(state)
    if (soft.muted) return { recorded: false, percent: p, detail: delayRefusal('muted') }
    const m = measure(session)
    if (!m) return { recorded: false, percent: p, detail: delayRefusal('no-baseline') }
    const grown = (Number(m.tokens) || 0) - Number(state.tokens || 0)
    if (p === 100) return { recorded: false, percent: 100, detail: delayRefusal('done') }
    if (p === 0) return { recorded: false, percent: 0, detail: delayRefusal('zero') }
    if (grown <= 0) return { recorded: false, percent: p, detail: delayRefusal('no-growth') }
    const next = Math.round(grown * 100 / p)
    soft.next = next
    soft.lastGrown = grown
    soft.p = p
    soft.fired = false
    soft.muted = false
    await persist(session)
    return { recorded: true, percent: p, next_threshold: next, detail: delayText({ percent: p, grown, next }) }
  }

  /**
   * Any fold re-anchors the baseline to the settled size and drops the soft sub-state,
   * so growth counts from the real post-fold size and the next reminder starts fresh
   * (I51). The one reset path for runFold / forcedFold / coldFold.
   */
  async function reset(session) {
    if (!session) return
    const m = measure(session)
    if (!m) return
    const fresh = freshBaseline(Number(m.tokens) || 0, Number(m.window) || 0)
    cache.set(session, fresh)
    await persist(session)
  }

  return { advance, delay, reset }
}
