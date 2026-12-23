import { createHash } from 'node:crypto'
import { planWire, foldVerdict } from '../plugin/lib/plan.mjs'
import { slimRequest, slimDecode } from '../plugin/lib/slim-protocol.mjs'

/**
 * One fixture through the real kernel: the plan verdict and the slim ledger, in the
 * stable shape a golden file stores. Shared by the test (which replays) and the bake
 * script (which freezes), so both read the same numbers from the same code.
 */
export async function runFixture(fixture, kernel, { plan = true, slim = true } = {}) {
  const out = {}
  const cfg = fixture.cfg
  if (plan) {
    const req = planWire(cfg, fixture.plan.nodes, { openTurn: fixture.plan.openTurn })
    const planned = await kernel.call('plan', req.fields, req.payload)
    out.plan = normalizeVerdict(foldVerdict(planned.body || {}, cfg))
  }
  if (slim) out.slim = await runSlim(fixture, kernel)
  return out
}

function normalizeVerdict(v) {
  return v.ok
    ? { ok: true, lower: v.lower, upper: v.upper, tokens: v.tokens, messages: v.messages }
    : { ok: false, reason: v.reason, foldable: v.foldable, messages: v.messages, need: v.need }
}

async function runSlim(fixture, kernel) {
  const units = (fixture.slim || []).map((u) => u.text)
  if (units.length === 0) return []
  const req = slimRequest(units, {})
  const res = await kernel.call('slim', { items: req.items, threshold_tokens: fixture.cfg.slimThresholdTokens }, req.payload)
  const body = res.body || {}
  if (!(Number(body.after) < Number(body.before))) {
    return [{ id: '(none)', mode: 'none', before: Number(body.before) || 0, after: Number(body.after) || 0, charCut: false, blockId: null, textSha256: null }]
  }
  const outcomes = slimDecode(body, res.payload, units.length)
  const ledger = []
  for (let i = 0; i < outcomes.length; i += 1) {
    const o = outcomes[i]
    let blockId = null
    if (o.mode === 'lossy') {
      try {
        const put = await kernel.call('spill.put', { session: 'replay-' + fixture.name }, Buffer.from(units[i], 'utf8'))
        blockId = put && put.body && put.body.block_id ? String(put.body.block_id) : null
      } catch { /* a fixture with no archive still records the cut */ }
    }
    ledger.push({
      id: (fixture.slim[i] && fixture.slim[i].id) || ('u' + i),
      mode: o.mode, before: o.before, after: o.after, charCut: o.char_cut === true,
      blockId, textSha256: o.text ? sha256(o.text) : null,
    })
  }
  return ledger
}

function sha256(s) { return createHash('sha256').update(s, 'utf8').digest('hex') }
