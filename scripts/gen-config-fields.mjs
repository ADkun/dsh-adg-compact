// Generate (or check) the client.js GROUPS/FIELDS block from the single config
// descriptor plugin/lib/config.mjs. Run after adding or changing a config key.
//
//   node scripts/gen-config-fields.mjs          # rewrite the managed block
//   node scripts/gen-config-fields.mjs --check   # exit 1 if the block drifted
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { clientBlockSource } from '../plugin/lib/config.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const clientPath = join(root, 'plugin', 'client.js')
const BEGIN = '    // <config-fields:begin>'
const END = '    // <config-fields:end>'

const file = readFileSync(clientPath, 'utf8')
const beginIdx = file.indexOf(BEGIN)
const endIdx = file.indexOf(END)
if (beginIdx < 0 || endIdx < 0 || endIdx < beginIdx) {
  console.error('config-fields markers not found in plugin/client.js')
  process.exit(2)
}
const blockStart = beginIdx + BEGIN.length + 1 // the newline right after the begin marker
const blockEnd = endIdx - 1 // the newline right before the end marker
const current = file.slice(blockStart, blockEnd)
const source = clientBlockSource()

if (process.argv.includes('--check')) {
  if (current !== source) {
    console.error('config fields drift: plugin/client.js block != plugin/lib/config.mjs. Run: node scripts/gen-config-fields.mjs')
    process.exit(1)
  }
  console.log('config fields in sync')
  process.exit(0)
}
if (current === source) {
  console.log('config fields already in sync')
  process.exit(0)
}
writeFileSync(clientPath, file.slice(0, blockStart) + source + file.slice(blockEnd), 'utf8')
console.log('config fields written to plugin/client.js')
