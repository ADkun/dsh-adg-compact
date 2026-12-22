/**
 * The fold plan: the question both callers ask the kernel, and the one reading of the
 * answer.
 *
 * The kernel decides which span a fold would take, or why it refuses. Two callers
 * read that answer - the fold itself (foldSpan) and the read-only budget view - and
 * both used to assemble the request and translate the reply by hand. Both halves can
 * drift, and the request half already had: budget left out `relax` and `merge_notes`,
 * so with a note on the surface it reported the plain span while the fold merged the
 * note zone in. So the request lives here too:
 *
 *   askPlan({ kernel, cfg, session, nodes, relax, signal }) -> the kernel's plan body
 *   foldVerdict(plan, cfg, { advice }) ->
 *     { ok: true,  lower, upper, tokens, messages }            fold those indices
 *   | { ok: false, reason, foldable, messages, need, detail }   refused, and why
 *
 * `merge_notes` is derived from the nodes here, never passed: whether a note sits on
 * the surface is a fact about the session, not a caller's choice. `relax` is the
 * caller's - only the forced fold drops the soft window. The words themselves stay in
 * fold.mjs (describeReason), the way the reminder module keeps its wording there too:
 * this file decides which numbers and which verdict shape, fold.mjs decides what is
 * said. `advice` belongs to the caller - the fold passes true (it just refused, so say
 * what happens next), budget leaves it false (it runs one step earlier, when "nothing
 * to fold" is a fact about now, not a verdict). That difference is deliberate, not
 * drift.
 */
import { planNodes, planPayload, planTail, describeReason } from './fold.mjs'
import { callKernel } from './kernel.mjs'

/**
 * Ask the kernel what a fold would take, and get the plan body back.
 *
 * One request for both callers: foldSpan and budget now ask the same question, and a
 * field added to the planner's question is added in one place.
 */
export async function askPlan({ kernel, cfg, session, nodes, relax = false, signal }) {
  const mergeNotes = nodes.some((node) => node.checkpoint)
  const planned = await callKernel(kernel, 'plan', {
    protect_messages: cfg.protectMessages,
    min_fold_tokens: cfg.minFoldTokens,
    relax,
    merge_notes: mergeNotes,
    ...planTail(session),
  }, planPayload(planNodes(nodes)), signal)
  return planned.body || {}
}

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
