#!/usr/bin/env node
// The governance docs make two kinds of claim about the tests, and both rot silently.
// A red line shows the test that carries it as 「a title」 - rename the test and the rule
// still reads as verified while its carrier is gone. And AGENTS.md's Quality Gates table
// states how many tests exist - add one and the stated number quietly becomes a lie.
// This checks both against the source.
//
//   node scripts/check-doc-claims.mjs     # exit 1 when a cited test is gone or a count drifts
//
// Cited titles: in AGENTS.md and docs/*.md a node test is cited as 「title」 right after a
// `xxx.test` (or `xxx`) token naming its file. A cited title may be a shortened prefix of the
// real one - a doc may quote only its opening - so a prefix match counts. Rust symbol carriers
// (`adgc` 的 `fn`) are not checked: a cited symbol can be a module path, and telling a module
// from a test function is not mechanical.
//
// Suite sizes: the three numbers in the Quality Gates table (plugin / kernel / selftest) must
// equal what the tree holds - plugin tests counted from plugin/test/*.test.mjs, kernel tests
// from #[test] under crates/, selftest checks from report.check(...) in crates/adgc/src/selftest.rs.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const TEST_DIR = join(root, 'plugin/test')
const problems = []

const unescape = (s) => s.replace(/\\'/g, "'").replace(/\\"/g, '\"').replace(/\\\\/g, '\\').replace(/\\n/g, '\n')
const norm = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase()

const byStem = new Map()
const titleRe = new RegExp("(?:^|[^\\w.])(?:test|it)\\(\\s*(['\"`])((?:\\\\.|(?!\\1)[\\s\\S])*?)\\1", 'g')
for (const file of readdirSync(TEST_DIR)) {
  if (!file.endsWith('.test.mjs')) continue
  const stem = file.slice(0, -'.test.mjs'.length)
  const text = readFileSync(join(TEST_DIR, file), 'utf8')
  const titles = []
  let m
  while ((m = titleRe.exec(text))) titles.push(unescape(m[2]))
  byStem.set(stem, titles)
}
const allTitles = [...byStem.values()].flat().map(norm)
const trimEllipsis = (s) => s.replace(/\s*…+$/, '').replace(/\s*\.\.\.$/, '').trim()
const titleExists = (ref) => { const r = norm(trimEllipsis(ref)); return allTitles.some((t) => t === r || t.startsWith(r) || r.startsWith(t)) }
const isEnglishTitle = (s) => /[A-Za-z]/.test(s) && s.length >= 8 && !/[\u4e00-\u9fff]/.test(s)

const extract = (line) => {
  const out = []
  const tokRe = /`([A-Za-z][\w-]*(?:\.test(?:\.mjs)?)?)`/g
  let m
  while ((m = tokRe.exec(line))) {
    const tok = m[1]
    const isTest = /\.test(\.mjs)?$/.test(tok)
    if (!isTest && !byStem.has(tok)) continue
    let i = tokRe.lastIndex
    while (i < line.length) {
      const ch = line[i]
      if (/[\s的\/、,，]/.test(ch)) { i++; continue }
      if (ch === '「') { const end = line.indexOf('」', i + 1); if (end < 0) break; out.push({ tok, ref: line.slice(i + 1, end) }); i = end + 1; continue }
      break
    }
  }
  return out
}

const docs = ['AGENTS.md', ...readdirSync(join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => 'docs/' + f)]
for (const doc of docs) {
  const lines = readFileSync(join(root, doc), 'utf8').split(/\r?\n/)
  lines.forEach((line, i) => {
    for (const e of extract(line)) {
      if (!isEnglishTitle(e.ref)) continue
      if (!titleExists(e.ref)) problems.push('[MISS] ' + doc + ':' + (i + 1) + ' cites 「' + e.ref + '」 under ' + e.tok + ' - no such test title')
    }
  })
}

const countNode = [...byStem.values()].reduce((a, t) => a + t.length, 0)
const countKernel = (() => {
  let n = 0
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'target' && e.name !== 'node_modules') walk(p) }
      else if (p.endsWith('.rs')) n += (readFileSync(p, 'utf8').match(/#\[test\]/g) || []).length
    }
  }
  walk(join(root, 'crates'))
  return n
})()
const countSelftest = (readFileSync(join(root, 'crates/adgc/src/selftest.rs'), 'utf8').match(/\.check\(/g) || []).length
const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8').split(/\r?\n/)
// Every stated number on a line that names the label. The first line merely containing the
// label is the command block's own comment (no number there), so reading one line finds
// nothing and checks nothing: every line that carries a number is read instead, and the
// label stating none at all is a problem of its own.
const claim = (label) => {
  const stated = agents
    .filter((line) => line.includes(label))
    .map((line) => line.match(/(\d+)\s*通过/))
    .filter((m) => m !== null)
    .map((m) => Number(m[1]))
  return [...new Set(stated)]
}
for (const [label, actual] of [['插件用例', countNode], ['内核用例', countKernel], ['内核自检', countSelftest]]) {
  const stated = claim(label)
  if (stated.length === 0) problems.push('[COUNT] ' + label + ' states no test count')
  else if (stated.length > 1) problems.push('[COUNT] ' + label + ' states ' + stated.join(' and ') + ', which cannot all be right')
  else if (stated[0] !== actual) problems.push('[COUNT] ' + label + ' claims ' + stated[0] + ' but the source holds ' + actual)
}

if (problems.length) {
  for (const p of problems) console.error('FAIL ' + p)
  console.error('doc-claims: ' + problems.length + ' problem(s)')
  process.exit(1)
}
console.log('OK doc-claims: ' + docs.length + ' docs cite only real node tests; suite sizes agree (plugin ' + countNode + ', kernel ' + countKernel + ', selftest ' + countSelftest + ')')
