#!/usr/bin/env node
// 六工具契约快照的生成器。
//
// 把 plugin/index.js 里**实际注册给宿主**的 description / parameters / output.schema 抽出来，
// 写进 plugin/test/plugin.test.mjs 的 BEGIN/END TOOL_CONTRACTS 之间。改了工具定义就重跑一次，
// 用例随即给出逐字 diff——文案与参数界因此不是"改字不报警"的自由文本。
//
//   node scripts/gen-tool-contracts.mjs --write   # 重写快照
//   node scripts/gen-tool-contracts.mjs           # 只比对，不一致则 exit 1
//
// 与 scripts/gen-icon.mjs 同一个套路：一张真源表，产物由脚本重出，人不手改。

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply } from '../plugin/index.js'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const testPath = join(root, 'plugin/test/plugin.test.mjs')
const shouldWrite = process.argv.includes('--write')

function snapshotTools() {
  const scratch = join(root, '_tmp/gen-contracts')
  mkdirSync(scratch, { recursive: true })
  const archive = mkdtempSync(join(scratch, 'archive-'))
  const disposers = []
  const tools = new Map()
  const ctx = {
    logger: { debug() {} },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
    tools: { register(definition) { tools.set(definition.name, definition); return () => tools.delete(definition.name) } },
    on() {},
    get() { return undefined },
    provide() { return () => {} },
    inject() {},
  }
  apply(ctx, { archive })
  const snapshot = {}
  for (const name of ['fold', 'unfold', 'recall', 'budget', 'delay', 'stash']) {
    const tool = tools.get(name)
    if (!tool) throw new Error('no tool registered for ' + name)
    snapshot[name] = { description: tool.description, parameters: tool.parameters, schema: tool.output.schema }
  }
  for (const dispose of disposers.reverse()) dispose()
  setTimeout(() => {}, 0)
  rmSync(archive, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  return snapshot
}

function ser(value, depth) {
  const pad = '  '.repeat(depth)
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    return '[\n' + value.map((item) => pad + '  ' + ser(item, depth + 1)).join(',\n') + '\n' + pad + ']'
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
    if (keys.length === 0) return '{}'
    return '{\n' + keys.map((key) => pad + '  ' + key + ': ' + ser(value[key], depth + 1)).join(',\n') + '\n' + pad + '}'
  }
  if (typeof value === 'string') return value.includes("'") ? JSON.stringify(value) : "'" + value + "'"
  return String(value)
}

const block = [
  '/**',
  ' * 六工具下发给模型的原文与契约：description（路由文案）、parameters、output.schema。',
  ' * 逐字钉住是故意的——改一个字就是一次要人看的改动，不该混在重构里悄悄发生。',
  ' * 由 node scripts/gen-tool-contracts.mjs --write 重出，不要手改。',
  ' */',
  'const TOOL_CONTRACTS = ' + ser(snapshotTools(), 0),
].join('\n')

const text = readFileSync(testPath, 'utf8')
const marked = /\/\/ BEGIN TOOL_CONTRACTS\n[\s\S]*?\n\/\/ END TOOL_CONTRACTS/
if (!marked.test(text)) {
  console.error('gen-tool-contracts: BEGIN/END TOOL_CONTRACTS markers missing in ' + testPath)
  process.exit(1)
}
const next = text.replace(marked, '// BEGIN TOOL_CONTRACTS\n' + block + '\n// END TOOL_CONTRACTS')
if (next === text) {
  console.log('tool contracts in sync')
  process.exit(0)
}
if (!shouldWrite) {
  console.error('gen-tool-contracts: out of sync - run: node scripts/gen-tool-contracts.mjs --write')
  process.exit(1)
}
writeFileSync(testPath, next)
console.log('tool contracts rewritten')
