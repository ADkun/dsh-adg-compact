#!/usr/bin/env node
// One version, three places, one command.
//
// The version lives in Cargo.toml ([workspace.package].version). package.json
// carries a copy because npm needs one, and the git tag carries the same number
// because that is what a release is. This script holds the three together:
//
//   node scripts/check-version.mjs            # compare Cargo.toml and package.json
//   node scripts/check-version.mjs v0.2.0     # ...and the tag CI was woken by
//   node scripts/check-version.mjs --sync     # write package.json from Cargo.toml
//
// Exit code 0 only when every version agrees. CI runs the tag form before it
// builds anything, so a mistyped tag fails in seconds instead of after four
// platform builds.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const sync = args.includes('--sync')
const tagArg = args.find((a) => !a.startsWith('--'))

function fail(message) {
  console.error('check-version: ' + message)
  process.exit(1)
}

const cargoText = readFileSync(join(root, 'Cargo.toml'), 'utf8')
const section = cargoText.match(/\[workspace\.package\]([\s\S]*?)(?:\n\[|$)/)
if (!section) fail('Cargo.toml has no [workspace.package] section')
const versionMatch = section[1].match(/^\s*version\s*=\s*"([^"]+)"/m)
if (!versionMatch) fail('[workspace.package] has no version = "..." line')
const cargoVersion = versionMatch[1]

// Every crate must inherit the workspace version; a hardcoded copy is the one
// way a release can ship two different versions of itself. Walk the directory,
// so a crate added later is covered without editing this list.
const cratesDir = join(root, 'crates')
for (const entry of readdirSync(cratesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const file = join(cratesDir, entry.name, 'Cargo.toml')
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    fail('crates/' + entry.name + '/Cargo.toml is missing; cannot verify its version')
  }
  const line = text.match(/^version.*$/m)
  if (!line || line[0].replace(/\s+/g, ' ').trim() !== 'version.workspace = true') {
    fail('crates/' + entry.name + '/Cargo.toml must use version.workspace = true')
  }
}

const packagePath = join(root, 'package', 'package.json')
const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))

if (sync) {
  if (pkg.version === cargoVersion) {
    console.log('package.json already at ' + cargoVersion + '; nothing to write.')
    process.exit(0)
  }
  const before = pkg.version
  pkg.version = cargoVersion
  writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n')
  console.log('package.json: ' + before + ' -> ' + cargoVersion)
  process.exit(0)
}

const rows = [
  ['Cargo.toml [workspace.package]', cargoVersion],
  ['package/package.json', pkg.version],
]
if (tagArg) rows.push(['git tag', tagArg.replace(/^v/, '')])

let bad = false
for (const [where, value] of rows) {
  const ok = value === cargoVersion
  if (!ok) bad = true
  console.log((ok ? 'ok    ' : 'MISMATCH') + '  ' + where.padEnd(30) + ' ' + value)
}
if (bad) {
  console.error('\nVersions disagree. Fix Cargo.toml, then run: node scripts/check-version.mjs --sync')
  process.exit(1)
}
console.log('\nall ' + rows.length + ' versions read ' + cargoVersion)
