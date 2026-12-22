/**
 * The client half of the kernel protocol.
 *
 * One long-lived child process, one request at a time, frames of
 *   [u32be total][u16be headerLen][header json][payload]
 * in both directions, where total counts everything after its own four bytes.
 * Bytes travel as bytes: a 40 KB span is never base64'd,
 * never JSON-escaped, and never re-encoded on the way.
 *
 * Four rules earn their keep here:
 * - Every request carries its own id, and the pending table belongs to the
 *   process that is alive now. A dying child rejects its own requests and can
 *   never reject the requests of the child that replaced it.
 * - Requests queue: the kernel is single-threaded, so overlapping calls would
 *   only make latency worse.
 * - A timeout or an abort kills the child instead of leaving it wedged. The next
 *   call spawns a fresh one, which costs a few milliseconds.
 * - A failure keeps the kernel's own code (unknown_block, empty_query, ...) so a
 *   caller can act on the kind of failure rather than parse a sentence.
 */

import { spawn } from 'node:child_process'

/** The kernel refuses frames larger than this (crates/adgc-core/src/frame.rs). */
const MAX_FRAME = 512 * 1024 * 1024

/** How long a replaced child gets to exit before its file is written over anyway. */
const REAP_MS = 2000

export class KernelError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'KernelError'
    this.code = code
  }
}

export class Kernel {
  constructor({ binary, archive, log, timeoutMs = 120000, args }) {
    // A string, or a resolver called at each spawn: a binary that appears (or is
    // rebuilt) mid-session is picked up by the next call instead of a restart.
    this.binary = binary
    this.archive = archive
    this.log = log || (() => {})
    this.timeoutMs = timeoutMs
    // Overridable only so a test can put a stand-in in front of the real kernel.
    this.args = args || ['serve', '--archive', archive]
    this.child = undefined
    this.pending = new Map()
    this.buffer = Buffer.alloc(0)
    this.nextId = 1
    this.chain = Promise.resolve()
    this.disposed = false
  }

  /** Queue one call; resolves with { body, payload }. */
  call(method, fields, payload, signal) {
    const run = () => this.#call(method, fields, payload, signal)
    const queued = this.chain.then(run, run)
    this.chain = queued.then(() => undefined, () => undefined)
    return queued
  }

  dispose() {
    this.disposed = true
    this.#kill('KernelError: EXITED: the kernel was stopped')
  }

  /**
   * Drop the running child so the next call starts whatever is resolved then - the
   * only way a replaced kernel binary takes over without restarting the host.
   *
   * A replaced kernel is not a closed door: `disposed` stays false on purpose,
   * because this child has a successor. Requests still in flight fail with EXITED,
   * the same answer a killed child has always given (and the fold that issued one
   * is already contracted to fail softly, see docs/design.md R14).
   *
   * @returns a promise that settles once the child is gone, so a caller about to
   *   write over the file it runs from can wait. It never outlives `REAP_MS`.
   */
  restart() {
    const child = this.child
    const gone = new Promise((resolve) => {
      if (child === undefined) {
        resolve()
        return
      }
      const settle = () => resolve()
      child.once('exit', settle)
      child.once('error', settle)
      // A child that will not die must not hold the caller: whoever asked is about
      // to spend seconds downloading anyway.
      setTimeout(settle, REAP_MS).unref()
    })
    this.#kill('KernelError: EXITED: the kernel is being replaced')
    return gone
  }

  async #call(method, fields, payload, signal) {
    if (this.disposed) throw new KernelError('EXITED', 'the kernel was stopped')
    if (signal && signal.aborted) throw new KernelError('ABORTED', 'cancelled before the call started')
    const child = this.#ensure()
    const id = this.nextId++
    const body = Buffer.from(JSON.stringify({ id, method, ...(fields || {}) }), 'utf8')
    const data = payload === undefined || payload === null ? Buffer.alloc(0) : toBuffer(payload)
    const head = Buffer.alloc(6)
    head.writeUInt32BE(2 + body.length + data.length, 0)
    head.writeUInt16BE(body.length, 4)

    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new KernelError('TIMEOUT', method + ' did not answer within ' + this.timeoutMs + ' ms'))
        this.#kill('KernelError: TIMEOUT: ' + method + ' stopped answering')
      }, this.timeoutMs)
      const onAbort = () => {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new KernelError('ABORTED', 'cancelled'))
        this.#kill('KernelError: ABORTED: the caller cancelled ' + method)
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          if (signal) signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          if (signal) signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      })
    })

    try {
      child.stdin.write(Buffer.concat([head, body, data]))
    } catch (error) {
      this.pending.delete(id)
      this.#kill('KernelError: EXITED: writing to the kernel failed')
      throw new KernelError('EXITED', 'could not hand the request to the kernel: ' + error.message)
    }
    return result
  }

  #ensure() {
    // A killed child has not been reaped yet, so exitCode is still null for a
    // moment: without the `killed` check the next call would write into a dying
    // pipe and report EXITED instead of simply starting a new kernel.
    if (this.child && (this.child.killed || this.child.exitCode !== null || this.child.signalCode !== null)) {
      this.child = undefined
      this.buffer = Buffer.alloc(0)
    }
    if (this.child) return this.child
    const binary = typeof this.binary === 'function' ? this.binary() : this.binary
    let child
    try {
      child = spawn(binary, this.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      throw new KernelError('SPAWN_FAILED', 'could not start ' + binary + ': ' + error.message)
    }
    child.on('error', (error) => {
      this.#fail(child, 'KernelError: SPAWN_FAILED: ' + error.message)
    })
    child.stdout.on('data', (chunk) => {
      if (this.child !== child) return
      this.buffer = Buffer.concat([this.buffer, chunk])
      this.#drain(child)
    })
    // The kernel explains itself on stderr ("create <dir>: access denied"), and
    // that sentence is the whole diagnosis when a spawn looks healthy and dies.
    child.stderrTail = []
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim()
      if (!text) return
      this.log('kernel: ' + text)
      child.stderrTail.push(text)
      if (child.stderrTail.length > 4) child.stderrTail.shift()
    })
    // A replacement child must not inherit the previous one's pending table.
    const lost = () => this.#fail(child, 'KernelError: EXITED: the kernel exited')
    child.on('exit', lost)
    child.on('close', lost)
    this.child = child
    return child
  }

  #drain(child) {
    while (this.buffer.length >= 6) {
      const total = this.buffer.readUInt32BE(0)
      if (total < 2 || total > MAX_FRAME) {
        this.#kill('KernelError: BAD_FRAME: frame length ' + total + ' is out of range')
        return
      }
      const end = 4 + total
      if (this.buffer.length < end) return
      const headerLen = this.buffer.readUInt16BE(4)
      if (headerLen > total - 2) {
        this.#kill('KernelError: BAD_FRAME: header length exceeds the frame body')
        return
      }
      const raw = this.buffer.subarray(6, 6 + headerLen)
      const payload = this.buffer.subarray(6 + headerLen, end)
      this.buffer = this.buffer.subarray(end)
      if (this.child !== child) return
      let body
      try {
        body = JSON.parse(raw.toString('utf8'))
      } catch (error) {
        this.#kill('KernelError: BAD_FRAME: ' + error.message)
        return
      }
      const entry = body && this.pending.get(body.id)
      if (!entry) continue
      this.pending.delete(body.id)
      if (body.ok === true) {
        const { id, ok, ...rest } = body
        entry.resolve({ body: rest, payload: Buffer.from(payload) })
      } else {
        entry.reject(new KernelError(String(body.code || 'FAILED'), String(body.message || 'the kernel reported a failure')))
      }
    }
  }

  /** Only this child's requests fail; the next child starts with an empty table. */
  #fail(child, message) {
    if (child && this.child !== child) return
    if (this.child === child || child === undefined) {
      this.child = undefined
      this.buffer = Buffer.alloc(0)
    }
    const said = child && Array.isArray(child.stderrTail) ? child.stderrTail.join(' | ') : ''
    const [code, detail] = splitMessage(said ? message + ': ' + said : message)
    const entries = [...this.pending.values()]
    this.pending.clear()
    for (const entry of entries) entry.reject(new KernelError(code, detail))
  }

  #kill(message) {
    const child = this.child
    this.child = undefined
    this.#fail(undefined, message)
    if (child) {
      try {
        child.kill()
      } catch {
        // already gone
      }
    }
  }
}

function splitMessage(text) {
  const match = /^KernelError:\s+([A-Z_]+):\s*(.*)$/.exec(String(text))
  return match ? [match[1], match[2] || text] : ['EXITED', String(text)]
}

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array) return Buffer.from(value)
  return Buffer.from(String(value), 'utf8')
}

/**
 * One kernel call, with a failure given a stable, human-readable shape.
 *
 * The protocol keeps the kernel's own code (unknown_block, empty_query, ...) so a
 * caller can branch on the kind of failure; this only adds the sentence a person
 * needs for the failures that have a known cause and a known way out. It sits beside
 * the protocol so every caller - the plugin, the plan request - gets the same words.
 */
export async function callKernel(kernel, method, fields, payload, signal) {
  try {
    return await kernel.call(method, fields, payload, signal)
  } catch (error) {
    if (error instanceof KernelError) {
      const friendly = {
        SPAWN_FAILED: 'the adgc binary could not be started - build it with cargo build --release, or set an absolute path in the plugin settings',
        EXITED: 'the adgc process exited',
        TIMEOUT: 'the adgc process stopped answering',
        BAD_FRAME: 'the adgc process sent a frame this client could not read',
        ABORTED: 'cancelled',
      }[error.code]
      const denied = error.code === 'EXITED' && /denied|拒绝访问|EACCES|EPERM/i.test(error.message)
      const hint = denied
        ? ' - the archive directory is outside what this session may write, so set "archive" in the plugin settings to a writable directory'
        : ''
      const wrapped = new Error((friendly ? error.code + ': ' + friendly + ' (' + error.message + ')' : error.message) + hint)
      // Callers branch on the kernel's own code (unknown_block, empty_query, ...).
      wrapped.code = error.code
      throw wrapped
    }
    throw error
  }
}

