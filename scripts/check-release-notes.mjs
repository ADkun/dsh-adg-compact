#!/usr/bin/env node
/** Release notes are part of the release, not an afterthought. Each tag needs
 * a "## vX.Y.Z" section in CHANGELOG.md with at least one "### 功能 / Bug /
 * 性能 / 维护" style block. The release workflow extracts that section and
 * passes it to gh release create --notes-file. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const tag = process.argv[2]
const writeIndex = process.argv.indexOf('--write')
const out = writeIndex >= 0 ? process.argv[writeIndex + 1] : ''
if (!tag || !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
  console.error('usage: node scripts/check-release-notes.mjs <tag> [--write <file>]  (example: v0.44.1)')
  process.exit(2)
}
const changelog = resolve('CHANGELOG.md')
if (!existsSync(changelog)) {
  console.error('missing CHANGELOG.md')
  process.exit(1)
}
const text = readFileSync(changelog, 'utf8')
const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const heading = new RegExp('^##\\s+' + escaped + '\\s*$', 'm').exec(text)
if (!heading) {
  console.error('missing release section ## ' + tag + ' in CHANGELOG.md')
  process.exit(1)
}
const start = heading.index + heading[0].length
const rest = text.slice(start)
const next = rest.search(/^##\s+v\d/m)
const section = (next >= 0 ? rest.slice(0, next) : rest).trim()
if (!section || !/^###\s+\S+/m.test(section)) {
  console.error('release section ' + tag + ' needs at least one ### category such as 功能 / Bug 修复 / 性能 / 维护')
  process.exit(1)
}
if (out) {
  writeFileSync(out, section + String.fromCharCode(10), 'utf8')
  console.log('wrote release notes: ' + out)
} else {
  console.log('ok release notes: ## ' + tag)
}
