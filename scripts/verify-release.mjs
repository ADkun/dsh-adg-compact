#!/usr/bin/env node
/**
 * Verify a published release (releasing.md steps 5 and 6) end to end.
 *
 *   node scripts/verify-release.mjs <version|tag> [--wait-minutes 8] [--skip-install] [--dsh-bin <lib/bin.js>]
 *
 * Checks: GitHub Release flags and 7 asset names, SHA256SUMS (only versioned tgz +
 * 4 zips), stable-name tgz byte equality, LICENSE and package version in the tgz,
 * Windows zip selftest (on win32), npm registry read-side visibility (fetched as
 * JSON, never via npm.cmd) and registry tarball byte equality, and clean-profile
 * installs via both <name>@<version> and the tarball URL in a temp DSH_HOME outside
 * the workspace. Exit 0 on pass, 1 on failure or timeout, 2 on bad arguments.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runCommand } from './lib/run-cmd.mjs'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..')

export function parseVersionArg(raw) {
  const text = String(raw || '').trim()
  const m = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(text)
  if (!m) throw new Error(`expected version X.Y.Z or tag vX.Y.Z, got: ${raw}`)
  const version = m[1]
  return { version, tag: 'v' + version, prerelease: version.includes('-') }
}

export function expectedAssetNames(version) {
  const prefixes = ['x86_64-pc-windows-msvc', 'x86_64-unknown-linux-gnu', 'x86_64-apple-darwin', 'aarch64-apple-darwin']
  return {
    zips: prefixes.map((p) => `adgc-${version}-${p}.zip`),
    versionTgz: `dsh-adg-compact-${version}.tgz`,
    stableTgz: 'dsh-adg-compact.tgz',
    sums: 'SHA256SUMS.txt',
  }
}

export function tagsMatch(distTags, version, prerelease) {
  if (!distTags || typeof distTags !== 'object') return false
  return prerelease ? distTags.next === version : distTags.latest === version
}

/** Parse GNU sha256sum format lines into a Map of file -> lowercase hex digest. */
export function parseSha256Sums(text) {
  const out = new Map()
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue
    const m = /^([0-9a-fA-F]{64})[\s]+\*?(.+?)\s*$/.exec(line)
    if (!m) throw new Error(`unparseable SHA256SUMS line: ${line}`)
    out.set(m[2], m[1].toLowerCase())
  }
  return out
}

/**
 * Check sums map covers exactly the expected files and every local file hash matches.
 * Returns a Map of file -> verified hex digest.
 */
export function verifySha256Sums(dir, sumsText, expectedFiles) {
  const sums = parseSha256Sums(sumsText)
  const want = [...expectedFiles].slice().sort()
  const got = [...sums.keys()].sort()
  if (JSON.stringify(want) !== JSON.stringify(got)) {
    throw new Error(`SHA256SUMS entries mismatch: expected ${want.join(
)} but got ${got.join(
)}`)
  }
  for (const [file, expected] of sums) {
    const digest = sha256File(join(dir, file))
    if (digest !== expected) throw new Error(`sha256 mismatch for ${file}: expected ${expected}, got ${digest}`)
  }
  return sums
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/** True only when the composed config lists compaction-basic with disabled: true. */
export function compactionBasicDisabled(configText) {
  const lines = String(configText).split(/\r?\n/)
  const start = lines.findIndex((l) => /^- id: compaction-basic\s*$/.test(l))
  if (start < 0) return false
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^(- id: |# ==)/.test(lines[i])) { end = i; break }
  }
  return lines.slice(start + 1, end).some((l) => /^\s+disabled:\s*true\s*$/.test(l))
}

function pkgMeta() {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'plugin', 'package.json'), 'utf8'))
  let repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository && pkg.repository.url
  if (!repoUrl) {
    const cargo = readFileSync(join(repoRoot, 'Cargo.toml'), 'utf8')
    repoUrl = (cargo.match(/^repository\s*=\s*"([^"]+)"/m) || [])[1]
  }
  const m = repoUrl && repoUrl.match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/)
  if (!m) throw new Error(`cannot derive GitHub owner/repo from repository: ${repoUrl}`)
  return { name: pkg.name, ownerRepo: m[1], repoUrl }
}

/** Locate the installed dsh CLI entry (lib/bin.js); --dsh-bin overrides discovery. */
export function findDshCli(explicit) {
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`--dsh-bin not found: ${explicit}`)
    return resolve(explicit)
  }
  const candidates = []
  if (process.env.DSH_HOME) candidates.push(join(process.env.DSH_HOME, '..'))
  const appData = process.env.APPDATA
  if (appData) candidates.push(join(appData, 'npm'))
  candidates.push('/usr/local/lib', '/usr/lib')
  for (const base of candidates) {
    const p = join(base, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    if (existsSync(p)) return p
  }
  throw new Error('cannot find installed @deepseek-ai/dsh/lib/bin.js; pass --dsh-bin <path>')
}

function inside(parent, child) {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return res.json()
}

/** Run a command expected to succeed; throw with output on non-zero exit. */
export function mustRun(command, args, options = {}) {
  const res = runCommand(command, args, options)
  if (res.status !== 0) throw new Error(`${command} failed (exit ${res.status}): ${(res.stderr || res.stdout || '').trim().slice(0, 500)}`)
  return res
}

async function main(argv) {
  const args = argv.slice(2)
  const positionals = []
  const opts = { waitMinutes: 8, skipInstall: false, dshBin: undefined }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--skip-install') opts.skipInstall = true
    else if (args[i] === '--wait-minutes') opts.waitMinutes = Number(args[++i])
    else if (args[i] === '--dsh-bin') opts.dshBin = args[++i]
    else if (args[i] === '--help' || args[i] === '-h') {
      console.log('usage: node scripts/verify-release.mjs <version|tag> [--wait-minutes N] [--skip-install] [--dsh-bin <path>]')
      return 0
    } else positionals.push(args[i])
  }
  if (positionals.length !== 1 || !(opts.waitMinutes > 0)) {
    console.error('usage: node scripts/verify-release.mjs <version|tag> [--wait-minutes N] [--skip-install] [--dsh-bin <path>]')
    return 2
  }
  const { version, tag, prerelease } = parseVersionArg(positionals[0])
  const meta = pkgMeta()
  const names = expectedAssetNames(version)
  const tmp = mkdtempSync(join(tmpdir(), 'adgc-verify-release-'))
  if (inside(repoRoot, tmp)) throw new Error('temp download dir must be outside the workspace: ' + tmp)
  let dshHome = null
  try {
    console.log(`[1/5] Release metadata and assets for ${tag} (repo ${meta.ownerRepo})`)
    const view = mustRun('gh', ['release', 'view', tag, '--repo', meta.ownerRepo, '--json', 'tagName,isPrerelease,isDraft,assets'])
    const rel = JSON.parse(view.stdout)
    if (rel.isDraft) throw new Error(`release ${tag} is still a draft`)
    if (Boolean(rel.isPrerelease) !== prerelease) throw new Error(`isPrerelease=${rel.isPrerelease} but tag ${tag} prerelease=${prerelease}`)
    const wantAssets = [...names.zips, names.versionTgz, names.stableTgz, names.sums].sort()
    const gotAssets = (rel.assets || []).map((a) => a.name).sort()
    if (JSON.stringify(wantAssets) !== JSON.stringify(gotAssets)) throw new Error(`release assets mismatch: ${gotAssets.join(', ')}`)
    mustRun('gh', ['release', 'download', tag, '--repo', meta.ownerRepo, '--dir', tmp])

    console.log('[2/5] SHA256SUMS, byte equality and package contents')
    verifySha256Sums(tmp, readFileSync(join(tmp, names.sums), 'utf8'), [...names.zips, names.versionTgz])
    if (!readFileSync(join(tmp, names.versionTgz)).equals(readFileSync(join(tmp, names.stableTgz)))) throw new Error('stable-name tgz differs from versioned tgz')
    const pkgDir = join(tmp, 'pkg')
    mkdirSync(pkgDir, { recursive: true })
    mustRun('tar', ['-xzf', names.versionTgz, '-C', 'pkg'], { cwd: tmp })
    const tgzPkg = JSON.parse(readFileSync(join(pkgDir, 'package', 'package.json'), 'utf8'))
    if (tgzPkg.version !== version) throw new Error(`tgz package.json version ${tgzPkg.version} != ${version}`)
    if (!existsSync(join(pkgDir, 'package', 'LICENSE'))) throw new Error('tgz is missing LICENSE')
    console.log('  OK 5 sums verified, both tgz byte-identical, LICENSE present, version ' + version)

    if (process.platform === 'win32') {
      console.log('[3/5] Windows release zip binary version and selftest')
      const winExtract = join(tmp, 'winzip')
      mkdirSync(winExtract, { recursive: true })
      const bsdtar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
      mustRun(bsdtar, ['-xf', names.zips[0], '-C', 'winzip'], { cwd: tmp })
      const exe = join(winExtract, `adgc-${version}-x86_64-pc-windows-msvc`, 'adgc.exe')
      if (!existsSync(exe)) throw new Error('unpacked Windows zip has no expected adgc.exe: ' + exe)
      const verOut = mustRun(exe, ['--version']).stdout.trim()
      if (!verOut.includes(version)) throw new Error(`unpacked adgc --version says: ${verOut}`)
      const selftest = mustRun(exe, ['selftest'])
      const passMatch = selftest.stdout.match(/(\d+) passed, 0 failed/)
      if (selftest.status !== 0 || !passMatch) throw new Error(`unpacked selftest failed: ${selftest.stdout} ${selftest.stderr}`)
      console.log('  OK unpacked ' + verOut + ', selftest ' + passMatch[1] + ' passed, 0 failed')
    } else {
      console.log('[3/5] Windows zip execution skipped on non-Windows host (checksums already verified)')
    }

    console.log(`[4/5] npm registry read-side (waiting up to ${opts.waitMinutes} min)`)
    const deadline = Date.now() + opts.waitMinutes * 60000
    const registryUrl = 'https://registry.npmjs.org/' + meta.name
    let doc = null
    for (let attempt = 1; ; attempt++) {
      try {
        const candidate = await fetchJson(registryUrl)
        const entry = candidate.versions && candidate.versions[version]
        if (tagsMatch(candidate["dist-tags"], version, prerelease) && entry) { doc = candidate; break }
        console.log(`  attempt ${attempt}: dist-tags=${JSON.stringify(candidate['dist-tags'])}, version present=${Boolean(entry)}`)
      } catch (error) {
        console.log(`  attempt ${attempt} registry read error: ${error.message}`)
      }
      if (Date.now() >= deadline) throw new Error(`npm read side did not expose ${version} within ${opts.waitMinutes} min`)
      await new Promise((r) => setTimeout(r, 20000))
    }
    const entry = doc.versions[version]
    const repoField = typeof entry.repository === 'string' ? entry.repository : entry.repository && entry.repository.url
    if (!repoField || !repoField.includes(meta.ownerRepo)) throw new Error(`registry repository.url does not point at ${meta.ownerRepo}: ${repoField}`)
    const tarballRes = await fetch(entry.dist.tarball)
    if (!tarballRes.ok) throw new Error(`failed to download registry tarball: HTTP ${tarballRes.status}`)
    const registryBytes = Buffer.from(await tarballRes.arrayBuffer())
    const registrySha = createHash('sha256').update(registryBytes).digest('hex')
    const releaseSha = sha256File(join(tmp, names.versionTgz))
    if (registrySha !== releaseSha) throw new Error(`registry tgz sha256 ${registrySha} != release tgz ${releaseSha}`)
    console.log(`  OK dist-tags ${JSON.stringify(doc["dist-tags"])}, sha256=${registrySha.slice(0, 12)}…, repository=${repoField}`)

    if (!opts.skipInstall) {
      console.log('[5/5] Clean profile installs in temp DSH_HOME (npm version + tarball URL)')
      dshHome = mkdtempSync(join(tmpdir(), 'adgc-verify-home-'))
      const dshBin = findDshCli(opts.dshBin)
      const env = { DSH_HOME: dshHome }
      const npmProfile = 'relnpm'
      const urlProfile = 'relurl'
      const url = prerelease
        ? `https://github.com/${meta.ownerRepo}/releases/download/${tag}/${names.stableTgz}`
        : `https://github.com/${meta.ownerRepo}/releases/latest/download/${names.stableTgz}`
      for (const [profile, spec, label] of [[npmProfile, `${meta.name}@${version}`, 'npm'], [urlProfile, url, 'url']]) {
        mustRun(process.execPath, [dshBin, 'plugin', '--profile', profile, 'add', spec], { env, timeout: 300000 })
        const installed = JSON.parse(readFileSync(join(dshHome, 'profiles', profile, 'node_modules', meta.name, 'package.json'), 'utf8'))
        if (installed.version !== version) throw new Error(`${label} install landed on ${installed.version}, expected ${version}`)
        const dump = mustRun(process.execPath, [dshBin, '--profile', profile, '--dump-config'], { env, timeout: 120000 })
        const text = String(dump.stdout || '') + String(dump.stderr || '')
        if (!text.includes('- id: dsh-adg-compact')) throw new Error(`${label} profile does not mount dsh-adg-compact`)
        if (!compactionBasicDisabled(text)) throw new Error(`${label} profile did not disable compaction-basic`)
        console.log(`  OK ${label} install (${spec}) -> ${installed.version}, mounted and compaction-basic disabled`)
      }
    } else {
      console.log('[5/5] Clean profile installs skipped (--skip-install)')
    }
    console.log(`PASS release ${tag} verified (assets, checksums, selftest, npm and clean profiles)`)
    return 0
  } finally {
    try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }) } catch {}
    if (dshHome) { try { rmSync(dshHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }) } catch {} }
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  main(process.argv).then((code) => { process.exitCode = code }).catch((error) => {
    console.error('FAIL ' + (error && error.message ? error.message : String(error)))
    process.exitCode = 1
  })
}
