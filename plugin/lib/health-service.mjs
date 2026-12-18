/**
 * The Remote face of the health check: `adgcHealth`.
 *
 * Two zero-schema calls, both src-json:
 *   snapshot()        the last conclusion held in memory. One object read, no IO,
 *                     no child process - this is what the dock polls every 30s.
 *   refresh(findings) the full probe (kernel version, sha256, selftest), the
 *                     browser's own four findings merged in, and the Markdown
 *                     report written over one fixed path. Returns the merged
 *                     table the settings card renders.
 *
 * The Host side owns the report file because the browser cannot write one; the
 * browser only knows its own half (slots, remote namespaces, configForms, locale)
 * and hands it over as a JSON string on refresh. Nothing here is persisted
 * beyond that report, and nothing here touches the conversation.
 */

import { existsSync } from 'node:fs'

import { HEALTH_SERVICE_KEY, mergedSnapshot, parseFindings, renderReport, summarize, writeReport } from './health.mjs'
import { bundleSource } from './update-service.mjs'
import { isMaintainerInstall } from './update.mjs'
import { defineRemoteService } from './remote-service.mjs'

function message(error) {
  return error && error.message ? String(error.message) : String(error)
}

/** What snapshot() answers when even the fallback failed: honest, never green. */
function bareSnapshot(health) {
  let reportPath = ''
  try {
    reportPath = health && health.reportPath ? String(health.reportPath) : ''
  } catch {
    reportPath = ''
  }
  const items = []
  return {
    stage: 'light',
    generatedAt: '',
    overall: 'degraded',
    counts: summarize(items).counts,
    items,
    env: { reportPath },
    reportPath,
  }
}

class HealthService {
  constructor({ health, packageDir, reportPath, ctx, log, initial }) {
    this.health = health
    this.packageDir = packageDir
    this.reportPath = reportPath
    this.ctx = ctx
    this.log = log || (() => {})
    this.hostSnapshot = initial && typeof initial === 'object' ? initial : null
    this.findings = undefined
    this.merged = null
  }

  /** The last conclusion held in memory; the dock's 30s poll reads exactly this. */
  snapshot() {
    try {
      if (this.merged) return this.merged
      if (!this.hostSnapshot) this.hostSnapshot = this.health.light()
      return this.hostSnapshot
    } catch (error) {
      this.log('health snapshot failed: ' + message(error))
      return bareSnapshot(this.health)
    }
  }

  /**
   * Run the full probe, merge the browser's half, rewrite the report file.
   *
   * The parameter is named `findings` because the Gateway derives a method's
   * argument names from this signature (see the clean-up service's `run(days)`):
   * a descriptor that says `findings` while the method says `raw` is refused at
   * call time with "unexpected findings".
   */
  async refresh(findings) {
    const parsed = parseFindings(findings)
    let host
    try {
      host = await this.health.full()
    } catch (error) {
      this.log('health full probe failed: ' + message(error))
      host = this.hostSnapshot || bareSnapshot(this.health)
    }
    const maintainer = await this.maintainer()
    try {
      if (this.health && typeof this.health.setMaintainer === 'function') this.health.setMaintainer(maintainer)
    } catch {
      // the flag is a nicety, not a reason to fail the check
    }
    host.env = Object.assign({}, host.env, { maintainer, reportPath: this.reportPath })
    this.hostSnapshot = host
    this.findings = parsed
    const merged = mergedSnapshot(host, parsed)
    merged.reportPath = this.reportPath
    const written = writeReport(this.reportPath, renderReport(merged))
    if (!written.ok) this.log('health report not written: ' + written.error)
    merged.reportWritten = written.ok === true
    this.merged = merged
    return merged
  }

  /** The same rule the update refusal uses: a git clone or a link: install. */
  async maintainer() {
    try {
      if (existsSync(this.packageDir) && typeof this.ctx === 'object' && this.ctx !== null) {
        const source = await bundleSource(this.ctx)
        return isMaintainerInstall({ packageDir: this.packageDir, source })
      }
      return isMaintainerInstall({ packageDir: this.packageDir })
    } catch {
      try {
        return isMaintainerInstall({ packageDir: this.packageDir })
      } catch {
        return false
      }
    }
  }
}

/**
 * Register the service on this plugin's context.
 *
 * @returns a disposer; the service leaves with the plugin fiber. A Host without a
 * Gateway keeps the fold and the checks simply have nobody to answer to.
 */
export const registerHealthService = defineRemoteService({
  key: HEALTH_SERVICE_KEY,
  label: 'health',
  methods: ['snapshot', 'refresh'],
  build: ({ health, packageDir, reportPath, log, initial }, ctx) => new HealthService({ health, packageDir, reportPath, ctx, log, initial }),
  message: (error) => (error && error.message ? String(error.message) : String(error)),
})
