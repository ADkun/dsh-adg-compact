#!/usr/bin/env node
/**
 * Bake captured raw sessions into committed, scrubbed fixtures, and freeze the
 * golden each one produces under the current code. Developer step, run by hand:
 *   node scripts/replay-capture.mjs <session-id>   (once per real session)
 *   node scripts/replay-bake.mjs                    (scrub + freeze)
 * The scrub keeps length, line breaks, whitespace, punctuation and script class, so
 * the kerns token estimates and the slim cuts come out the same on the scrubbed text.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { runFixture } from './replay-core.mjs'
import { Kernel } from '../plugin/lib/kernel.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = path.resolve(here, '..')
const rawDir = path.join(root, '_tmp', 'replay-capture')
const fixDir = path.join(root, 'plugin', 'test', 'fixtures', 'replay')
const binary = path.join(root, 'target', 'release', process.platform === 'win32' ? 'adgc.exe' : 'adgc')
const cfg = { protectMessages: 0, minFoldTokens: 8000, slimThresholdTokens: 8192 }

const SPECS = [
  { match: '4622b916', name: 'small-no-fold', about: 'A PTC sub-session with no fold: the whole surface is foldable and carries real tool results.', slim: 4 },
  { match: 'a2134b9f', name: 'small-note-merge', about: 'A folded session that kept going: a checkpoint note sits near the top and a foldable span follows, so the planner carries merge_notes true over a real surface.', slim: 3 },
  { match: '207f2bbe', name: 'small-too-small', about: 'A note on the surface but the foldable span is under the threshold: the too_small refusal, on a real surface.', slim: 0 },
  { match: '79aed122', name: 'fully-folded', about: 'A short session folded whole: only the system prompt and the note survive, so nothing is foldable.', slim: 0 },
  { match: '50cf2b7c', name: 'big-multi-turn', about: 'A long multi-turn session with an early note and a lot of surface after it.', slim: 3 },
  { match: 'big-skill', name: 'big-skill', about: 'A long session that ran many folds and carried re-injected skill/stash bodies on its surface.', slim: 2 },
]

fs.mkdirSync(fixDir, { recursive: true })
const scratch = path.join(root, '_tmp', 'replay-bake')
fs.mkdirSync(scratch, { recursive: true })
const archive = fs.mkdtempSync(path.join(scratch, 'arch-'))
const kernel = new Kernel({ binary, archive })
try {
  const raws = fs.readdirSync(rawDir).filter((f) => f.endsWith('.raw.json'))
  const missing = []
  for (const spec of SPECS) {
    const rf = raws.find((f) => f.includes(spec.match))
    if (!rf) { missing.push(spec.name); continue }
    const raw = JSON.parse(fs.readFileSync(path.join(rawDir, rf), 'utf8'))
    raw.nodes.forEach((n, i) => { if (n && typeof n.id === 'string') n.id = 'n' + i })
    const slim = (raw.slimUnits || [])
      .filter((u) => u.rawBytes <= 200000)
      .sort((a, b) => b.rawBytes - a.rawBytes)
      .slice(0, spec.slim)
      .map((u, i) => ({ id: 'u' + i, rawBytes: u.rawBytes, text: scrubText(u.text) }))
    const fixture = { name: spec.name, about: spec.about, cfg, plan: { openTurn: raw.openTurn, nodes: raw.nodes }, slim }
    fs.writeFileSync(path.join(fixDir, spec.name + '.json'), JSON.stringify(fixture, null, 1) + '\n')
    const golden = await runFixture(fixture, kernel)
    fs.writeFileSync(path.join(fixDir, spec.name + '.golden.json'), JSON.stringify(golden, null, 1) + '\n')
    console.log('baked ' + spec.name + ': nodes=' + raw.nodes.length + ' slim=' + slim.length + ' plan=' + JSON.stringify(golden.plan))
  }
  if (missing.length) {
    console.error('bake: missing raw captures for: ' + missing.join(', ') + ' (capture each session first, or REPLAY_UPDATE_GOLDEN=1 to re-derive goldens from the existing fixtures)')
    process.exitCode = 1
  }
} finally {
  kernel.dispose()
}

function scrubText(s) {
  let out = ''
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0)
    if (cp === 0x0a || cp === 0x0d || cp === 0x09) { out += ch; continue }
    if (cp >= 0x30 && cp <= 0x39) { out += '0'; continue }
    if (cp >= 0x41 && cp <= 0x5a) { out += 'A'; continue }
    if (cp >= 0x61 && cp <= 0x7a) { out += 'a'; continue }
    if (cp >= 0x3400 && cp <= 0x4dbf) { out += '中'; continue }
    if (cp >= 0x4e00 && cp <= 0x9fff) { out += '中'; continue }
    out += ch
  }
  return out
}
