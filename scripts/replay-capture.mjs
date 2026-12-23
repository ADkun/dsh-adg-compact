#!/usr/bin/env node
/**
 * Capture one real DSH session into a replay raw file (inputs only, not yet
 * scrubbed). A developer step, run by hand: it reads the on-disk session log and
 * the plugin archive and writes a raw capture under _tmp/. replay-bake turns that
 * into a committed, scrubbed fixture; the raw file is never committed.
 */
import { writeFileSync, mkdirSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

import { inflateEvents, capturePlan, readSpills } from './replay-lib.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const argv = process.argv.slice(2)
const target = argv[0]
if (!target) {
  console.error('usage: node scripts/replay-capture.mjs <session-id | path> [--name n] [--archive path] [--out dir]')
  process.exit(2)
}
function flag(name, fallback) { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const archive = flag('--archive', join(homedir(), '.dsh', 'state', 'dsh-adg-compact', 'archive', 'sessions.sqlite'))
const outDir = flag('--out', join(here, '..', '_tmp', 'replay-capture'))

const file = resolveSession(target)
if (!file) { console.error('no session.v4.jsonl.zstd for ' + target); process.exit(1) }
const events = inflateEvents(file)
const plan = capturePlan(events)
const candidates = sessionCandidates(file, events)
const spills = await readSpills(archive, candidates)
const units = spills.units.filter((u) => u.rawBytes <= 3000000).slice(0, 12)
const name = flag('--name', slug(basename(dirname(file))))
mkdirSync(outDir, { recursive: true })
const out = join(outDir, name + '.raw.json')
writeFileSync(out, JSON.stringify({
  name,
  capturedFrom: { sessionFile: basename(file), sessionId: candidates[0], events: events.length },
  openTurn: plan.openTurn,
  nodes: plan.nodes,
  slimUnits: units,
  slimNote: spills.note,
}, null, 1))
console.log('wrote ' + out)
console.log('  nodes=' + plan.nodes.length + ' openTurn=' + String(plan.openTurn) + ' slimUnits=' + units.length + (spills.note ? (' (' + spills.note + ')') : ''))

function slug(s) { return String(s).replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'session' }

function resolveSession(target) {
  if (existsSync(target)) return target
  const root = join(homedir(), '.dsh', 'sessions')
  if (!existsSync(root)) return null
  for (const ws of readdirSync(root)) {
    const dir = join(root, ws)
    let isDir = false
    try { isDir = statSync(dir).isDirectory() } catch { continue }
    if (!isDir) continue
    for (const sid of readdirSync(dir)) {
      if (sid !== target && !sid.includes(target)) continue
      const f = join(dir, sid, 'session.v4.jsonl.zstd')
      if (existsSync(f)) return f
    }
  }
  return null
}

function sessionCandidates(file, events) {
  const header = events.find((e) => e.type === 'session')
  const uuid = header && header.id
  const dirName = basename(dirname(file))
  const list = [uuid, uuid && 'session-' + uuid, dirName]
  return [...new Set(list.filter(Boolean))]
}
