/**
 * The fold-plan verdict: one interpretation of the kernel's plan answer.
 *
 * The kernel decides which span a fold would take, or why it refuses. Two callers
 * read that answer - the fold itself (foldSpan) and the read-only budget view - and
 * both used to translate plan.reason / plan.tokens / (upper - lower) / the too_small
 * shortfall into the same numbers and the same words by hand. That translation is the
 * part that can drift, so it lives here, once:
 *
 *   foldVerdict(plan, cfg, { advice }) ->
 *     { ok: true,  lower, upper, tokens, messages }            fold those indices
 *   | { ok: false, reason, foldable, messages, need, detail }   refused, and why
 *
 * The words themselves stay in fold.mjs (describeReason), the way the reminder module
 * keeps its wording there too: this file decides which numbers and which verdict
 * shape, fold.mjs decides what is said. `advice` belongs to the caller - the fold
 * passes true (it just refused, so say what happens next), budget leaves it false (it
 * runs one step earlier, when "nothing to fold" is a fact about now, not a verdict).
 * That difference is deliberate, not drift.
 */
import { describeReason } from './fold.mjs'

export function foldVerdict(plan, cfg, { advice = false } = {}) {
  const body = plan || {}
  const tokens = Number(body.tokens) || 0
  const messages = Number(body.upper) - Number(body.lower) || 0
  if (body.reason) {
    const reason = String(body.reason)
    const need = reason === 'too_small' ? Math.max(0, cfg.minFoldTokens - tokens) : 0
    return {
      ok: false,
      reason,
      foldable: tokens,
      messages,
      need,
      detail: describeReason(reason, need, { messages: cfg.protectMessages }, { advice }),
    }
  }
  // Keep lower/upper as the planner gave them: foldSpan slices the surface with these
  // exact values, so passing them through untouched keeps the fold bit-for-bit the same.
  return { ok: true, lower: body.lower, upper: body.upper, tokens, messages }
}
