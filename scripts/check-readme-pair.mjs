#!/usr/bin/env node
// Two READMEs, one document: the Chinese one is what every visitor lands on, the English
// one is its translation, and neither may drift from the other.
//
//   node scripts/check-readme-pair.mjs     # exit 1 the moment the pair stops matching
//
// "Matching" is shape, not wording. A translation may reword every sentence; it may not
// lose a heading, a bullet, a table row, a link or an inline command. So this compares the
// heading ladder (every level in order, so a ### section that only one file grew is caught),
// the per-section bullet and table-row counts, the relative links, and the inline code with
// no Chinese in it - the last one because a command that survives only in the Chinese file
// is a command an English reader cannot run. Chinese left in the English file outside its
// language switcher is a half-finished section, and is reported as such. It compares counts
// and structure, never emphasis: dropping every ** passes, and so does rewording a heading.
// The images are the mark scripts/gen-icon.mjs writes and the shields.io badges under it:
// both files carry the same vector and the same badges, and no local image other than the
// mark may appear - a second copy of it would drift from the table.
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const PATH_ZH = join(root, 'README.md')
const PATH_EN = join(root, 'README.en.md')
const MARK = './package/assets/icon.svg'
// The switcher is the one pair of links that must differ: each file points at the other.
const SWITCHER = new Set(['./README.md', './README.en.md'])

const problems = []
const notes = []
const hasHan = (s) => /[\u4e00-\u9fff]/.test(s)

for (const path of [PATH_ZH, PATH_EN]) {
  if (!existsSync(path)) problems.push(path + ' is missing - the pair is the pair')
}
if (problems.length) {
  for (const p of problems) console.error('FAIL ' + p)
  process.exit(1)
}

const zh = readFileSync(PATH_ZH, 'utf8')
const en = readFileSync(PATH_EN, 'utf8')

// The mark first, the same one in both files, the one the table writes; after it the badges,
// which must come from shields.io and read the same way in both languages.
function images(text) {
  return [...text.matchAll(/<img\b[^>]*>/gi)].map((m) => /src="([^"]+)"/.exec(m[0])?.[1] ?? '')
}
const BADGE = 'https://img.shields.io/'
const imgsZh = images(zh)
const imgsEn = images(en)
for (const [name, list] of [['README.md', imgsZh], ['README.en.md', imgsEn]]) {
  if (list.length === 0) problems.push(name + ' shows no image; the mark belongs at its top')
  else if (list[0] !== MARK) problems.push(name + ' points its first image at ' + list[0] + ', not at ' + MARK)
  for (const src of list.slice(1)) {
    if (!src.startsWith(BADGE)) problems.push(name + ' shows ' + src + '; only the mark is a local image, the rest are badges')
  }
}
if (imgsZh.length !== imgsEn.length) {
  problems.push('badges: ' + (imgsZh.length - 1) + ' in README.md, ' + (imgsEn.length - 1) + ' in README.en.md')
} else if (imgsZh.slice(1).join(' ') !== imgsEn.slice(1).join(' ')) {
  problems.push('the badges differ: README.md ' + imgsZh.slice(1).join(' ') + ' | README.en.md ' + imgsEn.slice(1).join(' '))
}

// The title is a name, not prose: both files carry the same one.
const title = (text) => (text.match(/^# (.+)$/m) || [, ''])[1].trim()
if (title(zh) !== title(en)) problems.push('titles differ: "' + title(zh) + '" vs "' + title(en) + '"')

// The heading ladder: every heading level in document order, fenced blocks skipped. Levels
// only - the text is translated, so only the shape can be compared.
function headingLadder(text) {
  const levels = []
  let fence = false
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue }
    if (fence) continue
    const m = /^(#{1,6})\s+/.exec(line)
    if (m) levels.push(m[1].length)
  }
  return levels
}
const zhLadder = headingLadder(zh)
const enLadder = headingLadder(en)
if (zhLadder.join(',') !== enLadder.join(',')) {
  const at = zhLadder.findIndex((level, i) => level !== enLadder[i])
  const show = (list) => list.join(' ') || '(none)'
  problems.push('heading ladder differs at heading ' + (at + 1) + ': README.md ' + show(zhLadder) + ' | README.en.md ' + show(enLadder))
}

// Sections, in order, compared by shape.
function sections(text) {
  const out = []
  let current = { heading: '', bullets: 0, subBullets: 0, tableRows: 0, lines: [] }
  for (const line of text.split(/\r?\n/)) {
    if (/^## /.test(line)) {
      out.push(current)
      current = { heading: line.replace(/^## /, ''), bullets: 0, subBullets: 0, tableRows: 0, lines: [] }
      continue
    }
    if (/^- /.test(line)) current.bullets += 1
    else if (/^ {2}- /.test(line)) current.subBullets += 1
    else if (/^\|/.test(line) && !/^\|\s*-/.test(line)) current.tableRows += 1
    current.lines.push(line)
  }
  out.push(current)
  return out.slice(1)
}
const zhSections = sections(zh)
const enSections = sections(en)
if (zhSections.length !== enSections.length) {
  problems.push('sections: ' + zhSections.length + ' in README.md, ' + enSections.length + ' in README.en.md')
} else {
  zhSections.forEach((a, i) => {
    const b = enSections[i]
    const at = 'section ' + (i + 1) + ' (' + a.heading + ' / ' + b.heading + ')'
    if (a.bullets !== b.bullets) problems.push(at + ': ' + a.bullets + ' bullets vs ' + b.bullets)
    if (a.subBullets !== b.subBullets) problems.push(at + ': ' + a.subBullets + ' sub-bullets vs ' + b.subBullets)
    if (a.tableRows !== b.tableRows) problems.push(at + ': ' + a.tableRows + ' table rows vs ' + b.tableRows)
  })
}

// Links: every document the Chinese file points at, the English one points at too.
function links(text) {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((u) => !/^[a-z][a-z0-9+.-]*:/i.test(u) && !u.startsWith('#'))
}
const zhLinks = new Set(links(zh))
const enLinks = new Set(links(en))
for (const link of zhLinks) if (!enLinks.has(link) && !SWITCHER.has(link)) problems.push('README.en.md is missing the link to ' + link)
for (const link of enLinks) if (!zhLinks.has(link) && !SWITCHER.has(link)) notes.push('link only in README.en.md: ' + link)

// Inline code without Chinese: the commands, paths and flags both readers must be able to run.
const code = (text) => new Set([...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).filter((s) => !hasHan(s)))
const zhCode = code(zh)
const enCode = code(en)
for (const token of zhCode) if (!enCode.has(token)) problems.push('English lost an inline command: ' + token)
for (const token of enCode) if (!zhCode.has(token)) notes.push('inline code only in README.en.md: ' + token)

// No Chinese left in the English file except inside the switcher links themselves. Strip
// those links (text and target) from the line, then look: an English line that happens to
// link back to the Chinese README still may not carry a Chinese sentence beside it.
const switcherLink = /\[[^\]]*\]\((?:[^)\s]*\/)?README(?:\.en)?\.md\)/g
en.split(/\r?\n/).forEach((line, i) => {
  if (hasHan(line.replace(switcherLink, ''))) {
    problems.push('README.en.md line ' + (i + 1) + ' still has Chinese: ' + line.trim().slice(0, 60))
  }
})

const counts = (s) => s.reduce((n, x) => n + x.bullets, 0) + '/' + s.reduce((n, x) => n + x.subBullets, 0) + ' bullets, ' + s.reduce((n, x) => n + x.tableRows, 0) + ' table rows'
console.log('README.md:     ' + zhSections.length + ' sections, ' + counts(zhSections) + ', ' + zhCode.size + ' inline commands, ' + zhLinks.size + ' links, ' + (imgsZh.length - 1) + ' badges')
console.log('README.en.md:  ' + enSections.length + ' sections, ' + counts(enSections) + ', ' + enCode.size + ' inline commands, ' + enLinks.size + ' links, ' + (imgsEn.length - 1) + ' badges')
for (const note of notes) console.log('note ' + note)
if (problems.length) {
  for (const problem of problems) console.error('FAIL ' + problem)
  console.error('readme pair out of sync - fix README.en.md, then run this again')
  process.exit(1)
}
console.log('readme pair in sync')
