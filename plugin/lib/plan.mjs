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
 * The plan request, assembled in one place so the fold, the read-only budget view
 * and the replay harness all hand the kernel the same bytes. merge_notes follows
 * the surface (a note on it is a fact, not a caller's choice); openTurn is the open
 * turn's number, null when every turn is settled, or undefined when the caller
 * cannot tell and the safe "protect the newest task" default should stand.
 */
export function planFields(cfg, nodes, { relax = false, openTurn } = {}) {
  const mergeNotes = nodes.some((node) => node.checkpoint)
  const fields = {
    protect_messages: cfg.protectMessages,
    min_fold_tokens: cfg.minFoldTokens,
    relax,
    merge_notes: mergeNotes,
  }
  if (openTurn !== undefined) fields.open_turn = openTurn
  return fields
}

/** The whole request: the fields, plus the surface as the planner's payload. */
export function planWire(cfg, nodes, options = {}) {
  return { fields: planFields(cfg, nodes, options), payload: planPayload(planNodes(nodes)) }
}

export async function askPlan({ kernel, cfg, session, nodes, relax = false, signal }) {
  const tail = planTail(session)
  const { fields, payload } = planWire(cfg, nodes, { relax, openTurn: tail.open_turn })
  const planned = await callKernel(kernel, 'plan', fields, payload, signal)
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
