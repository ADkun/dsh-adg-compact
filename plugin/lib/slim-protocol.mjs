/**
 * The slim wire seam: how JS and the kernel agree on the bytes of a slim call.
 *
 * A slim request sends one item per text unit in the header (id, byte length, flags)
 * and the units' bytes, joined in order, in the payload; the kernel walks that payload
 * by the lengths and hands back one outcome per item plus the rebuilt bytes of the
 * units it shortened, again in order. That contract - order, "len is a byte count",
 * "a none outcome takes no bytes" - used to live implicitly, half in slimUnits and
 * half in server.rs slim_call, with no test at the seam. It lives here now, in two pure
 * functions a test drives without a kernel or a session:
 *
 *   slimRequest(units, { exitCode, recall }) -> { items, payload }
 *   slimDecode(body, payload, count) -> [{ mode, before, after, char_cut, text }]
 *     text is the rebuilt string for a cut unit, null for "none" (keep the original).
 *
 * The recovery policy (spill, hints, keep-whole) stays in index.js: the kernel decides
 * where to cut and whether it was a char cut; this module only carries bytes.
 */
export function slimRequest(units, { exitCode, recall } = {}) {
  const items = units.map((text, index) => ({ id: String(index), len: Buffer.byteLength(text, 'utf8') }))
  for (const item of items) {
    if (typeof exitCode === 'number') item.exit_code = exitCode
    if (recall) item.is_recall = true
  }
  return { items, payload: Buffer.from(units.join(''), 'utf8') }
}

export function slimDecode(body, payload, count) {
  const outcomes = body && Array.isArray(body.items) ? body.items : []
  if (outcomes.length !== count) {
    throw new Error('slim reply has ' + outcomes.length + ' outcomes for ' + count + ' units')
  }
  let offset = 0
  const results = []
  for (let index = 0; index < count; index += 1) {
    const outcome = outcomes[index] || {}
    // The kernel echoes the request id only so this seam can prove the reply still lines
    // up with the request order; both sides decode by position, never by id.
    if (outcome.id !== String(index)) {
      throw new Error('slim reply is out of order at unit ' + index + ' (id ' + String(outcome.id) + ')')
    }
    const mode = outcome.mode
    if (mode === 'none') {
      results.push({ mode: 'none', before: Number(outcome.before) || 0, after: Number(outcome.after) || 0, char_cut: false, text: null })
      continue
    }
    if (mode !== 'lossless' && mode !== 'lossy') {
      throw new Error('slim reply gave unit ' + index + ' an unknown mode: ' + String(mode))
    }
    const length = Number(outcome.len) || 0
    const end = offset + length
    if (end > payload.length) {
      throw new Error('slim reply len runs past the payload at unit ' + index)
    }
    const text = payload.subarray(offset, end).toString('utf8')
    offset = end
    results.push({ mode, before: Number(outcome.before) || 0, after: Number(outcome.after) || 0, char_cut: outcome.char_cut === true, text })
  }
  if (offset !== payload.length) {
    throw new Error('slim reply used ' + offset + ' of ' + payload.length + ' payload bytes')
  }
  return results
}
