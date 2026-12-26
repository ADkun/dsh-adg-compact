#!/usr/bin/env node
/**
 * Verify dsh-adg-compact against one DSH release on a real host.
 *
 * The temp DSH_HOME is created outside the workspace on purpose: a kernel
 * staged under the workspace runs with the workspace sandbox identity and
 * health reports "adgc version: unreadable" (R6). The script creates a
 * minimal profile, links this plugin, starts the web app, and waits for the
 * health report that the settings page writes after opening 上下文折叠.
 *
 * Usage:
 *   node scripts/verify-dsh-host.mjs --dsh 0.4.0-alpha.2
 *   node scripts/verify-dsh-host.mjs --dsh-root D:/tmp/dsh/node_modules/@deepseek-ai/dsh
 *
 * Exit codes: 0 healthy, 1 report says not healthy, 2 setup failed or timed out.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..')
const pluginDir = resolve(repoRoot, 'plugin')

function usage() {
  console.log(`Usage: node scripts/verify-dsh-host.mjs --dsh <version> [--dsh-root <path>] [--plugin <dir>] [--profile <name>] [--port <n>] [--timeout <ms>] [--keep]`);
}

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf(name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

function fail(message, code = 2) {
  console.error('FAIL ' + message)
  process.exitCode = code
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd || repoRoot,
    env: { ...process.env, ...options.env },
    encoding: 'utf8',
    stdio: options.stdio || ['ignore', 'pipe', 'pipe'],
    timeout: options.timeout || 600000,
    windowsHide: true,
  })
  if (result.error) throw result.error
  return result
}

function inside(parent, child) {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

const dshVersion = arg('--dsh')
const dshRootArg = arg('--dsh-root')
const plugin = resolve(arg('--plugin', pluginDir))
const profile = arg('--profile', 'adgverify')
const port = arg('--port', '0')
const timeoutMs = Number(arg('--timeout', '300000'))
const keep = process.argv.includes('--keep')

if (process.argv.includes('--help') || process.argv.includes('-h')) { usage(); process.exit(0) }
if (!dshVersion && !dshRootArg) { usage(); fail('pass --dsh <version> or --dsh-root <path>'); process.exit(2) }
if (!existsSync(join(plugin, 'package.json'))) { fail('plugin package not found: ' + plugin); process.exit(2) }

const stamp = Date.now().toString(36) + '-' + process.pid
const workRoot = mkdtempSync(join(tmpdir(), 'dsh-adg-compact-verify-'))
const dshHome = join(tmpdir(), 'dsh-adg-compact-verify-home-' + stamp)
const installRoot = join(workRoot, 'dsh-install')
let server = null

function cleanup() {
  if (server && !server.killed) server.kill()
  if (!keep) {
    try { rmSync(workRoot, { recursive: true, force: true, maxRetries: 5 }) } catch {}
    try { rmSync(dshHome, { recursive: true, force: true, maxRetries: 5 }) } catch {}
  }
}
process.on('SIGINT', () => { cleanup(); process.exit(130) })

try {
  if (inside(repoRoot, dshHome)) throw new Error('temp DSH_HOME must be outside the workspace: ' + dshHome)
  let dshRoot = dshRootArg ? resolve(dshRootArg) : ''
  if (!dshRoot) {
    console.log('installing @deepseek-ai/dsh@' + dshVersion + ' into ' + installRoot)
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const install = run(npm, ['install', '--prefix', installRoot, '@deepseek-ai/dsh@' + dshVersion, '--no-save', '--no-audit', '--no-fund'], { shell: true, timeout: 900000 })
    if (install.status !== 0) throw new Error('npm install failed: ' + (install.stderr || install.stdout || ''))
    dshRoot = join(installRoot, 'node_modules', '@deepseek-ai', 'dsh')
  }
  const manifest = JSON.parse(readFileSync(join(dshRoot, 'package.json'), 'utf8'))
  if (!manifest.version) throw new Error('no version in ' + join(dshRoot, 'package.json'))
  if (dshVersion && manifest.version !== dshVersion) throw new Error('dsh version is ' + manifest.version + ', expected ' + dshVersion)
  console.log('DSH ' + manifest.version + ' at ' + dshRoot)
  console.log('DSH_HOME ' + dshHome)
  const bin = join(dshRoot, 'lib', 'bin.js')
  const base = [process.execPath, bin, '--profile', profile]
  const init = run(base[0], base.slice(1).concat(['--from-default-profile', 'web', '--dump-config']), { env: { DSH_HOME: dshHome } })
  if (init.status !== 0) throw new Error('profile preparation failed: ' + ((init.stderr || '') + (init.stdout || '')).slice(-2000))
  const addLink = run(base[0], [bin, 'plugin', '--profile', profile, 'add', 'link:' + plugin], { env: { DSH_HOME: dshHome } })
  if (addLink.status !== 0) throw new Error('dsh plugin add link failed: ' + ((addLink.stderr || '') + (addLink.stdout || '')).slice(-2000))
  const dump = run(base[0], base.slice(1).concat(['--dump-config']), { env: { DSH_HOME: dshHome } })
  const composed = (dump.stdout || '') + (dump.stderr || '')
  if (dump.status !== 0) throw new Error('dump-config failed: ' + composed.slice(-2000))
  if (!composed.includes('- id: dsh-adg-compact')) throw new Error('dsh-adg-compact is not mounted in the composed profile')
  if (/skipping profile bundle .*dsh-adg-compact/i.test(composed)) throw new Error('the host skipped dsh-adg-compact: ' + composed.slice(-2000))
  console.log('profile mounts dsh-adg-compact')
  server = spawn(process.execPath, [bin, '--profile', profile, '--no-open', '--port', String(port)], { env: { ...process.env, DSH_HOME: dshHome }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  const urlPromise = new Promise((resolveUrl, rejectUrl) => {
    const timer = setTimeout(() => rejectUrl(new Error('web did not print a URL in 30s: ' + output)), 30000)
    const onData = (chunk) => {
      output += String(chunk)
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/)
      if (match) { clearTimeout(timer); resolveUrl(match[0]) }
    }
    server.stdout.on('data', onData)
    server.stderr.on('data', onData)
    server.on('exit', (code) => { if (!output.includes('http://')) { clearTimeout(timer); rejectUrl(new Error('web exited ' + code + ': ' + output)) } })
  })
  const url = await urlPromise
  console.log('OPEN ' + url)
  console.log('Open Settings -> 上下文折叠 and wait for the health report.')
  const reportPath = join(dshHome, 'state', 'dsh-adg-compact', 'health-report.md')
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(reportPath)) {
      const report = readFileSync(reportPath, 'utf8')
      const status = (report.match(/总状态：\*\*(.+?)\*\*/) || [])[1] || ''
      console.log('health report: ' + reportPath)
      if (status.startsWith('正常')) { console.log('PASS ' + status); cleanup(); process.exit(0) }
      console.log('FAIL health status: ' + (status || 'unknown'))
      console.log(report.split('\n').filter((line) => /异常|失效|实际：|期望|报告|总状态/.test(line)).slice(0, 20).join('\n'))
      process.exitCode = 1
      process.exit(1)
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 2000))
  }
  throw new Error('timed out waiting for ' + reportPath + '; open the printed URL and Settings -> 上下文折叠')
} catch (error) {
  console.error('FAIL ' + (error && error.message ? error.message : String(error)))
  if (server && !server.killed) server.kill()
  if (!keep) {
    try { rmSync(workRoot, { recursive: true, force: true, maxRetries: 5 }) } catch {}
    try { rmSync(dshHome, { recursive: true, force: true, maxRetries: 5 }) } catch {}
  } else {
    console.error('kept ' + workRoot + ' and ' + dshHome)
  }
  process.exitCode = 2
}
