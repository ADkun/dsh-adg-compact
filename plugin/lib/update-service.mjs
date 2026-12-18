/**
 * The Remote face of the update card.
 *
 * A settings page in the browser cannot write ~/.dsh or spawn pnpm, so the work
 * runs here, in the Host process. The Gateway discovers a plain service through
 * the same binding a decorated service would publish (see
 * docs/design.md, "The update card"), which is why this file carries no Cordis
 * import: a plugin installed by path must not depend on the Host's module graph.
 */

import { join } from 'node:path'

import { checkUpdate, downloadCore, installUpdate, localStatus } from './update.mjs'
import { defineRemoteService } from './remote-service.mjs'

export const UPDATE_SERVICE_KEY = 'adgcUpdate'

const METHODS = ['status', 'checkUpdate', 'downloadCore', 'installUpdate']

/**
 * A failed action is an answer, not an exception: the card renders the sentence.
 *
 * `reason` is the machine-readable half and travels through when the failure knows
 * one (`kernel-busy`: another process holds the file), because a card can act on a
 * reason and only prints a message.
 */
function failure(error, log) {
  const reason = error && typeof error.reason === 'string' ? error.reason : 'error'
  const message = error instanceof Error ? error.message : String(error)
  // The card says "the host log has the reason", so the host log must actually have
  // it: a promise the UI makes is a promise the log keeps, or it is a lie.
  if (typeof log === 'function') log('update action failed (' + reason + '): ' + message)
  return { ok: false, reason, message }
}

class UpdateService {
  constructor(ctx, options) {
    this.ctx = ctx
    this.options = options
  }

  status() {
    try {
      return localStatus({
        packageDir: this.options.packageDir,
        binDir: this.options.binDir,
        binary: this.options.binary,
      })
    } catch (error) {
      return failure(error)
    }
  }

  async checkUpdate() {
    try {
      return await checkUpdate({ packageDir: this.options.packageDir })
    } catch (error) {
      return failure(error, this.options.log)
    }
  }

  async downloadCore() {
    try {
      return await downloadCore({
        packageDir: this.options.packageDir,
        binDir: this.options.binDir,
        log: this.options.log,
        // The kernel is stopped inside the download, right before the file it is
        // running from is replaced - see update.mjs' downloadCore. The resolver is
        // asked once more afterwards: the card must be able to say whether the file
        // just written is the one that now runs.
        stopKernel: this.options.restartKernel,
        binary: this.options.binary,
      })
    } catch (error) {
      return failure(error, this.options.log)
    }
  }

  async installUpdate() {
    try {
      const source = await this.source()
      return await installUpdate({
        packageDir: this.options.packageDir,
        stateDir: this.options.stateDir,
        source,
        log: this.options.log,
      })
    } catch (error) {
      return failure(error, this.options.log)
    }
  }

  /** How this copy was installed, when the Host's plugin manager can say. */
  async source() {
    return bundleSource(this.ctx)
  }
}

/**
 * Where this bundle was installed from, as the Host's plugin manager reports it
 * (`link:` for a local working copy). Undefined when the manager cannot say.
 * Shared by the update card's refusal rule and the health report's maintainer
 * split so both read the same answer.
 */
export async function bundleSource(ctx) {
  const manager = ctx && typeof ctx.get === 'function' ? ctx.get('pluginManager', false) : undefined
  if (manager === undefined || manager === null || typeof manager.listBundles !== 'function') return undefined
  try {
    const bundles = await manager.listBundles()
    const bundle = Array.isArray(bundles) ? bundles.find((item) => item && item.name === 'dsh-adg-compact') : undefined
    return bundle && typeof bundle.source === 'string' ? bundle.source : undefined
  } catch {
    return undefined
  }
}

/**
 * Register the service on this plugin's context.
 *
 * @returns a disposer; the service leaves with the plugin fiber. `onResult` lets
 * the health probe record whether the provide call landed (and why not).
 */
export const registerUpdateService = defineRemoteService({
  key: UPDATE_SERVICE_KEY,
  label: 'update',
  methods: METHODS,
  build: (options, ctx) => new UpdateService(ctx, Object.assign({ stateDir: join(options.binDir, '..') }, options)),
})
