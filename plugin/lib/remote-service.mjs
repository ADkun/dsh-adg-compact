/**
 * One Remote service seam.
 *
 * A Remote is not just a class: every service has to publish the same Gateway
 * contract - a frozen method table on the prototype, a frozen typertRemote
 * marker on the instance, a guarded ctx.provide, and one report back to the
 * health record. Eight services wrote that protocol out by hand, so a change to
 * the wire shape had eight homes. This module owns it once; a service module
 * keeps only its behaviour and its method names.
 *
 * The Service constructor is supplied by the caller. build(options, ctx) may
 * build a service that needs more than its own options (the update service
 * keeps ctx, the health service keeps both). defineRemoteService returns the
 * same register(ctx, options) -> disposer shape every call site already uses.
 */

const REMOTE_METHODS = '@deepseek-ai/dsh-typert-protocol/remote-methods'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** adgcSkillRelease -> "skill release", adgcHealth -> "health"; only for the log line. */
function labelOf(key) {
  return String(key).replace(/^adgc/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
}

function declarationOf(methods) {
  if (!Array.isArray(methods) || methods.length === 0) {
    throw new TypeError('defineRemoteService: methods must be a non-empty array')
  }
  const entries = []
  for (const method of methods) {
    const name = String(method)
    if (!name) throw new TypeError('defineRemoteService: method names must be non-empty')
    entries.push(Object.freeze({ method: name, invocation: Object.freeze({ kind: 'direct' }) }))
  }
  return Object.freeze({ version: 1, methods: Object.freeze(entries) })
}

/**
 * Define one Remote service and return its register function.
 *
 * @param {object} spec
 * @param {string} spec.key        the Gateway service key and namespace
 * @param {Function} spec.Service  the class the register function instantiates
 * @param {string[]} spec.methods  the wire method names, in declaration order
 * @param {Function} [spec.build]  (options, ctx) => service; defaults to new Service(options)
 * @returns {(ctx: object, options?: object) => (() => void)}
 */
export function defineRemoteService({ key, Service, methods, build } = {}) {
  if (typeof key !== 'string' || !key) throw new TypeError('defineRemoteService: key is required')
  if (typeof Service !== 'function') throw new TypeError('defineRemoteService: Service is required')
  const declaration = declarationOf(methods)
  Object.defineProperty(Service.prototype, REMOTE_METHODS, { configurable: true, value: declaration })
  const label = labelOf(key)

  return function register(ctx, options = {}) {
    const opts = options && typeof options === 'object' ? options : {}
    const report = typeof opts.onResult === 'function' ? opts.onResult : () => {}
    const log = typeof opts.log === 'function' ? opts.log : () => {}
    if (typeof ctx.provide !== 'function') {
      report(false, 'ctx.provide: absent')
      return () => {}
    }
    try {
      const service = typeof build === 'function' ? build(opts, ctx) : new Service(opts)
      if (!service || typeof service !== 'object') throw new Error('defineRemoteService: build returned no service')
      if (!service.typertRemote) {
        service.typertRemote = Object.freeze({ service, serviceKey: key, namespace: key })
      }
      const dispose = ctx.provide(key, service)
      report(true)
      return dispose
    } catch (error) {
      const text = messageOf(error)
      log(label + ' service not registered: ' + text)
      report(false, text)
      return () => {}
    }
  }
}

export const REMOTE_METHODS_PROPERTY = REMOTE_METHODS
