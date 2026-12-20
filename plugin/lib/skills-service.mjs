import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * The settings page's skill directory: every skill this Host can load, for the
 * "never re-inject" picker. Read-only, zero-argument like the news/stats tables.
 *
 * The registry is layered (global bundled/user, project roots for a cwd, preset
 * scopes). The reader is handed a snapshot function resolved by index.js: it uses
 * the live session's cwd so a project skill shows while its workspace is open, and
 * falls back to the global layer alone when there is no session yet. A missing
 * registry is not an error the form must show: the picker still allows manual
 * entry and the stored names stay visible.
 */
export const SKILLS_SERVICE_KEY = 'adgcSkills'

function msg(error) { return error && error.message ? error.message : String(error) }

/**
 * The full catalog the picker shows: the global layer (custom / user / bundled
 * skills) always, plus the live workspace's project skills when a cwd is known.
 * The base snapshot carries no cwd, so a failing project scan can never take the
 * user/bundled skills down with it - that was why user-level skills went missing.
 * The two observations are merged by name. `available` is true only if at least
 * one snapshot answered, so a broken registry is reported, not shown as empty.
 */
export async function collectSkillCatalog(registry, cwd, log = () => {}) {
  if (!registry || typeof registry.snapshot !== 'function') return { skills: [], complete: false, available: false }
  const byName = new Map()
  let ok = false
  let complete = true
  const merge = (snap) => {
    if (!snap) return
    if (snap.complete === false) complete = false
    for (const s of Array.isArray(snap.skills) ? snap.skills : []) {
      const name = String((s && s.name) || '')
      if (!name) continue
      const key = name.toLowerCase()
      if (byName.has(key)) continue
      byName.set(key, {
        name,
        description: String((s && s.description) || ''),
        source: String((s && s.source) || ''),
        modelInvocable: Boolean(s && s.invocation && s.invocation.modelInvocable),
        userInvocable: Boolean(s && s.invocation && s.invocation.userInvocable),
      })
    }
  }
  try { merge(await registry.snapshot()); ok = true } catch (error) { log('skill catalog (global) read skipped: ' + msg(error)) }
  if (cwd) { try { merge(await registry.snapshot({ cwd })); ok = true } catch (error) { log('skill catalog (project) read skipped: ' + msg(error)) } }
  return { skills: [...byName.values()], complete, available: ok }
}

class SkillsService {
  constructor(read) {
    this.read = read
    this.typertRemote = Object.freeze({ service: this, serviceKey: SKILLS_SERVICE_KEY, namespace: SKILLS_SERVICE_KEY })
  }
  // One zero-argument call: the whole catalog, or an empty one. Never throws across
  // the seam - a broken directory is an empty list, not a blanked settings card.
  async list() {
    try {
      return await this.read()
    } catch {
      return { skills: [], complete: false, available: false }
    }
  }
}

Object.defineProperty(SkillsService.prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([Object.freeze({ method: 'list', invocation: Object.freeze({ kind: 'direct' }) })]),
  }),
})

export function registerSkillsService(ctx, { read, log = () => {}, onResult }) {
  const report = typeof onResult === 'function' ? onResult : () => {}
  if (typeof ctx.provide !== 'function') { report(false, 'ctx.provide: absent'); return () => {} }
  try {
    const dispose = ctx.provide(SKILLS_SERVICE_KEY, new SkillsService(read))
    report(true)
    return dispose
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    log('skills service not registered: ' + text)
    report(false, text)
    return () => {}
  }
}
/**
 * Read local SKILL.md frontmatter from the skill roots directly. This is the
 * belt-and-braces path: the SkillRegistry may register the filesystem provider
 * in a scope the settings page (which has no agent) cannot see, so user-only
 * skills like `bro` / `unslop` (disable-model-invocation) would be missing from
 * snapshot() alone. Scanning the roots guarantees they are offered. A name here
 * that never actually loads is harmless: a blocklist entry for it simply never
 * matches, and the field still allows manual entry.
 */
export async function scanFilesystemSkills(roots) {
  const out = []
  for (const root of Array.isArray(roots) ? roots : []) {
    if (!root || !root.dir) continue
    let entries
    try { entries = await readdir(root.dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const dir = join(root.dir, entry.name)
      let text
      let found = false
      for (const fileName of ['SKILL.md', 'skill.md', 'Skill.md']) {
        try { text = await readFile(join(dir, fileName), 'utf8'); found = true; break } catch { /* try next name */ }
      }
      if (!found) continue
      const meta = parseSkillFrontmatter(text)
      const name = String(meta.name || entry.name || '').trim()
      if (!name) continue
      out.push({ name, description: String(meta.description || '').trim(), source: root.source })
    }
  }
  return out
}

/** Parse the small YAML frontmatter we need: `name` and `description`. */
function parseSkillFrontmatter(text) {
  const source = String(text || '')
  if (source.slice(0, 3) !== '---') return {}
  const end = source.indexOf('\n---', 3)
  if (end < 0) return {}
  const meta = {}
  for (const rawLine of source.slice(3, end).split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '')
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (!match) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    meta[match[1]] = value
  }
  return meta
}

/**
 * Merge the registry catalog with the filesystem scan. The registry entry wins a
 * duplicate (it carries the provider's canonical source/description); the scan
 * only fills names the registry did not surface. `available` stays true when
 * either source answered, so a scoped-out registry still lists filesystem skills.
 */
export function mergeSkillCatalog(base, scanned) {
  const byName = new Map()
  for (const skill of (base && base.skills) || []) {
    const name = String((skill && skill.name) || '')
    if (name) byName.set(name.toLowerCase(), skill)
  }
  let fromFs = 0
  const list = Array.isArray(scanned) ? scanned : []
  for (const skill of list) {
    const name = String((skill && skill.name) || '')
    if (!name) continue
    const key = name.toLowerCase()
    if (byName.has(key)) continue
    byName.set(key, skill)
    fromFs += 1
  }
  return {
    skills: [...byName.values()],
    complete: Boolean(base && base.complete),
    available: Boolean(base && base.available) || fromFs > 0 || list.length > 0,
    fromFs,
  }
}