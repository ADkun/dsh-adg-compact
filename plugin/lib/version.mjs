/**
 * Version arithmetic, in one place.
 *
 * Two readers depend on the same answer: the release comparison in update.mjs
 * ("is the newest release above this install?") and the kernel resolution in
 * binary.mjs ("is the kernel beside this plugin from the same release?"). A second
 * copy of "0.10.0 is above 0.9.0" would drift the day either side changes the
 * rules, and the drift would show up as a kernel that never updates.
 */

/** A semver triple with an optional prerelease, enough for comparing releases. */
export function parseVersion(value) {
  const text = String(value || '').trim().replace(/^v/i, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(text)
  if (!match) return undefined
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] }
}

/** -1, 0 or 1. Build metadata is ignored; a release is above its prereleases. */
export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (a === undefined || b === undefined) throw new Error('cannot compare versions ' + left + ' and ' + right)
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1
  }
  if (a.prerelease === undefined && b.prerelease === undefined) return 0
  if (a.prerelease === undefined) return 1
  if (b.prerelease === undefined) return -1
  const leftParts = a.prerelease.split('.')
  const rightParts = b.prerelease.split('.')
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const one = leftParts[index]
    const two = rightParts[index]
    if (one === undefined) return -1
    if (two === undefined) return 1
    const oneNumber = /^\d+$/.test(one)
    const twoNumber = /^\d+$/.test(two)
    if (oneNumber && twoNumber) {
      if (Number(one) !== Number(two)) return Number(one) < Number(two) ? -1 : 1
    } else if (oneNumber !== twoNumber) {
      return oneNumber ? -1 : 1
    } else if (one !== two) {
      return one < two ? -1 : 1
    }
  }
  return 0
}
