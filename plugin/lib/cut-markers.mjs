/**
 * The inline retrieval handles a tool result carries where the kernel cut it.
 *
 * The kernel marks each elision with a private-use-delimited descriptor carrying a
 * kind and its fields: L = line range, B = block only, C = char cut, I = items,
 * S = string chars. This rewrites each marker into a short handle that points at the
 * archived block (and the exact line/char range when there is one), or into a
 * "re-read / re-run narrower" hint for a tool that is cheap to re-read. A structured
 * (I/S) document shows ONE document-level handle at its first elision and drops the
 * rest, since the inline "… N more" already says what was omitted where.
 *
 * Pure: it only rewrites a string, so it is unit-tested here rather than through a
 * real kernel cut.
 */

export function renderCutMarkers(text, { blockId, skip }) {
  if (text.indexOf('\uE000') < 0) return text
  let structuredShown = false
  return text.replace(/\uE000([^\uE000\uE001]*)\uE001/g, (whole, descriptor) => {
    const kind = String(descriptor).split(':')[0]
    if (kind === 'I' || kind === 'S') {
      if (structuredShown) return ''
      structuredShown = true
      return structuredClause(descriptor, blockId, skip)
    }
    return cutClause(descriptor, blockId, skip)
  })
}

function structuredClause(descriptor, blockId, skip) {
  if (blockId) return '[unfold ' + blockId + ' from_line 1]'
  return skip ? '[re-read or re-run narrower]' : ''
}

function cutClause(descriptor, blockId, skip) {
  const parts = String(descriptor).split(':')
  const kind = parts[0]
  if (kind === 'L') {
    const first = parts[1]
    const last = parts[2]
    const tokens = parts[3]
    const range = first === last ? 'line ' + first : 'lines ' + first + '–' + last
    if (blockId) return '(~' + tokens + ' tokens)[unfold ' + blockId + ' from_line ' + first + ' to_line ' + last + ']'
    if (skip) return '(~' + tokens + ' tokens)[re-read with offset/limit, ' + range + ']'
    return '(' + range + ', ~' + tokens + ' tokens)'
  }
  if (kind === 'B') {
    const tokens = parts[1]
    if (blockId) return '(~' + tokens + ' tokens)[unfold ' + blockId + ' from_line 1]'
    if (skip) return '(~' + tokens + ' tokens)[re-read with offset/limit or re-run narrower]'
    return '(~' + tokens + ' tokens)[re-run narrower or re-read a narrower range]'
  }
  if (kind === 'C') {
    const line = parts[1]
    const from = parts[2]
    const to = parts[3]
    const total = parts[4]
    return blockId
      ? '(of ' + total + ')[unfold ' + blockId + ' from_line ' + line + ' char_from ' + from + ' char_to ' + to + ']'
      : '(of ' + total + ')'
  }
  // I (items) / S (string chars): handled by structuredClause (deduped, one per document).
  return ''
}
