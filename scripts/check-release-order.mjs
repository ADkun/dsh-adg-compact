#!/usr/bin/env node
// The Release must be created before npm publishes the version.
//
// A tag release does two things that cannot be undone: it puts a version on npm and it
// creates a GitHub Release carrying the kernel. npm cannot take a version back, so if npm
// went first and the Release then failed, every machine that installed that version would
// look for a kernel that does not exist - the download asks /releases/tags/vX and gets
// `no-release`, and nothing but a re-run of the workflow gets those machines out. In the
// other order the same failure only delays what npm and the marketplace can see. This is
// the one check on that order.
//
//   node scripts/check-release-order.mjs            # the real workflow
//   node scripts/check-release-order.mjs <file>     # any copy, to prove the swap is caught
//
// The workflow is read as text: both steps are `- name:` lines in the publish job, and the
// only thing that matters is which one comes first.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = process.argv[2] ?? join(root, '.github', 'workflows', 'release.yml')

function fail(message) {
  console.error('check-release-order: ' + message)
  process.exit(1)
}

let text
try {
  text = readFileSync(file, 'utf8')
} catch {
  fail('cannot read ' + file)
}
const jobAt = text.search(/^ {2}publish:$/m)
if (jobAt < 0) fail('no publish job in ' + file)
const job = text.slice(jobAt)

const release = /^ *- name: Publish the Release for this tag$/m.exec(job)
const npm = /^ *- name: Publish the plugin tarball to npm$/m.exec(job)
if (!release) fail('the publish job has no "Publish the Release for this tag" step')
if (!npm) fail('the publish job has no "Publish the plugin tarball to npm" step')
if (release.index > npm.index) {
  fail('"Publish the plugin tarball to npm" comes before "Publish the Release for this tag": '
    + 'a failed Release would leave a version on npm whose kernel nobody can download (no-release)')
}

console.log('check-release-order: the Release is created before npm publishes')
