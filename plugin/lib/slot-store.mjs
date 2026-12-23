/**
 * One session-state slot, one store.
 *
 * The kernel has five session-state slots behind one wire shape: the value is UTF-8
 * text, either in `body.value` (small) or in `payload` (a long stash), and a missing
 * row is `found:false`. Each of the five stores used to decode that on its own and
 * repeat the slot name at every call. This module writes the wire once, so a new slot
 * cannot forget the payload branch, and names the slot once.
 *
 * The value is JSON by default. The growth baseline is the one raw-text slot; `text`
 * keeps it byte-for-byte. Reads that fail at the kernel throw (the caller decides
 * whether a transient failure is "no record" or "try again"); a row that is absent or
 * will not decode reads as null. Only `stash` and `skills` are deletable - the kernel
 * refuses the rest, and `clear()` refuses them here before a call is made.
 */
import { callKernel } from './kernel.mjs'

const idOf = (session) => {
  if (typeof session === 'string') return session
  return session && session.id !== undefined && session.id !== null ? String(session.id) : ''
}

export function createSlotStore(kernel, slot, { text = false, clearable = false } = {}) {
  const fields = { slot }
  const encode = text ? (value) => String(value) : (value) => JSON.stringify(value)
  const decode = (raw) => {
    if (raw === null || raw === undefined) return null
    if (text) return String(raw)
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  }
  const wireValue = (reply) => {
    const body = reply && reply.body ? reply.body : {}
    if (body.value_in_payload && reply.payload) return reply.payload.toString('utf8')
    if (body.found === true && typeof body.value === 'string') return body.value
    return null
  }

  return {
    /** One session's record, or null when the slot has no row (or the row will not decode). */
    async load(session) {
      const id = idOf(session)
      if (!id) return null
      const reply = await callKernel(kernel, 'state.get', { session: id, ...fields })
      return decode(wireValue(reply))
    },
    /** Every stored record, newest first: [{ session, record }]. Bad rows are skipped. */
    async loadAll() {
      const reply = await callKernel(kernel, 'state.list', fields)
      const items = reply && reply.body && Array.isArray(reply.body.items) ? reply.body.items : []
      const out = []
      for (const item of items) {
        if (!item || typeof item.session !== 'string' || !item.session || typeof item.value !== 'string') continue
        const record = decode(item.value)
        if (record === null) continue
        out.push({ session: item.session, record })
      }
      return out
    },
    /** Write one session's record; true once the kernel took it. */
    async save(session, value) {
      const id = idOf(session)
      if (!id) return false
      await callKernel(kernel, 'state.put', { session: id, ...fields }, Buffer.from(encode(value), 'utf8'))
      return true
    },
    /** Delete one session's row. Only the two consumable slots have one. */
    async clear(session) {
      if (!clearable) throw new Error('the ' + slot + ' slot cannot be deleted')
      const id = idOf(session)
      if (!id) return false
      await callKernel(kernel, 'state.delete', { session: id, ...fields })
      return true
    },
  }
}
