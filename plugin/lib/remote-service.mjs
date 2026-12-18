/**
 * The one shape every Remote service in this plugin is built from.
 *
 * A Remote service here is small and uniform: an instance that carries a frozen
 * `typertRemote`, a hand-written `@deepseek-ai/dsh-typert-protocol/remote-methods`
 * descriptor on its prototype (the Gateway reads it to build the src-json
 * receiver without a decorator compiler), and a `register(ctx, opts)` that
 * provides it to the Host, reports whether that landed, and hands back a
 * disposer. That shape used to be copied by hand into every service file; this is
 * the one copy. A service file keeps only its class and a `defineRemoteService`
 * call, so the parts that must be identical cannot drift from one another.
 */

const REMOTE_METHODS = '@deepseek-ai/dsh-typert-protocol/remote-methods'

const defaultMessage = (error) => (error instanceof Error ? error.message : String(error))

/**
 * Build a `register(ctx, opts)` for one service.
 *
 * @param {object} spec
 * @param {string} spec.key        the ctx.provide key; also the typertRemote serviceKey/namespace
 * @param {string} spec.label      the log prefix: `'news'` yields "news service not registered: ..."
 * @param {string[]} spec.methods  the method names the Gateway mounts, in call order
 * @param {(opts: object, ctx: object) => object} spec.build  construct the service instance
 * @param {(error: unknown) => string} [spec.message]  read an error's text; defaults to Error.message
 * @returns {(ctx: object, opts?: object) => Function}  a register function; it returns a disposer
 */
export function defineRemoteService({ key, label, methods, build, message = defaultMessage }) {
  // One frozen descriptor shared by every call: the Gateway reads it, nothing writes it.
  const descriptor = Object.freeze({
    version: 1,
    methods: Object.freeze(methods.map((method) => Object.freeze({ method, invocation: Object.freeze({ kind: 'direct' }) }))),
  })

  return function register(ctx, opts = {}) {
    const report = typeof opts.onResult === 'function' ? opts.onResult : () => {}
    if (typeof ctx.provide !== 'function') { report(false, 'ctx.provide: absent'); return () => {} }
    const service = build(opts, ctx)
    service.typertRemote = Object.freeze({ service, serviceKey: key, namespace: key })
    Object.defineProperty(Object.getPrototypeOf(service), REMOTE_METHODS, { configurable: true, value: descriptor })
    try {
      const dispose = ctx.provide(key, service)
      report(true)
      return dispose
    } catch (error) {
      const text = message(error)
      if (typeof opts.log === 'function') opts.log(label + ' service not registered: ' + text)
      report(false, text)
      return () => {}
    }
  }
}
