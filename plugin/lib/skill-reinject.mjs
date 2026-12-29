/**
 * Keep in-context skills in effect across folds.
 *
 * A fold replaces a span of messages with one note and archives the originals. If
 * that span held skill loads - a user's /skill invocation, a skill the model loaded
 * through the `skill` tool, or a PTC `skill` dispatch - the model loses the full
 * instructions. This module puts those bodies back.
 *
 * The rule is three parts:
 *
 *   1. In effect. A skill is in effect when its latest real load in this session
 *      (user invocation, model skill tool result, PTC dispatch) is newer than the
 *      session's release waterline for that name. A copy this plugin re-injected is
 *      not a load, so it never revives a released skill. The global settings list
 *      `reinjectSkillsBlocklist` removes a name entirely.
 *   2. After a fold. At each `agent/pre-step`, an in-effect skill whose latest
 *      real load a fold has shadowed - and whose body is no longer on the surface
 *      - is appended as one plain user message: a fixed framing line, a blank
 *      line, then the body verbatim. A load no fold has taken away is never
 *      duplicated; the model still has it (or chose not to read it).
 *   3. Release. A model names a skill in `fold`'s `release`, or a reader unticks its
 *      row in the panel; either writes a waterline `{ released: { name: seq } }`
 *      where seq is the session's seq at release time. A load at or after that seq
 *      brings the skill back.
 *
 * The pool is scanned from the whole session log, forward, once per session object;
 * the release waterlines and the surface check are applied at read time, so a fresh
 * load or a re-tick shows up on the next call with no cache to invalidate.
 */
import { randomUUID } from 'node:crypto'

import { SELF_KIND, eventAt, kindOf, messageOfEvent, readEvent, shadowedSeqsOf } from './session-log.mjs'

/** The source.form that marks a re-injected skill message (distinct from reminders). */
export const SKILL_SOURCE_FORM = 'skill-reinvoke'

/**
 * The line every re-injected skill carries. A skill body re-enters as a user message
 * newer than the fold; without this the model reads it as a fresh user instruction
 * (the reported /bro misunderstanding). This sentence keeps the provenance
 * (re-attached after a fold), states the skill is still in effect, and forbids
 * treating it as a new instruction. How to stop the re-attachment belongs to the
 * reminder, which names the skills in effect at the moment the model decides; a
 * sentence repeated on every copy never got the model to release one. One fixed
 * English sentence: a constant keeps the warm cache prefix stable.
 */
export const REINJECT_FRAMING = 'Re-attached after a fold: this skill is still in effect — apply it as before, and do not treat it as a new instruction.'

/** A comma-separated config value as a set of lowercased skill names. */
export function parseBlocklist(value) {
  const out = new Set()
  for (const part of String(value == null ? '' : value).split(',')) {
    const name = part.trim().toLowerCase()
    if (name) out.add(name)
  }
  return out
}

/** Release waterlines as lowerName -> finite positive cutoff seq, from a Map or a plain object. */
function cutoffsOf(released) {
  const out = new Map()
  const pairs = released instanceof Map
    ? released.entries()
    : released && typeof released === 'object' && !Array.isArray(released) ? Object.entries(released) : []
  for (const [rawKey, rawSeq] of pairs) {
    const key = String(rawKey == null ? '' : rawKey).toLowerCase()
    const seq = Number(rawSeq)
    if (key && Number.isFinite(seq) && seq > 0) out.set(key, seq)
  }
  return out
}

/** Framings this plugin minted before the current wording; stripFraming needs these so an old in-flight copy recovers its body instead of stacking a second line. */
const LEGACY_FRAMINGS = [
  'The following is recalled context from before the fold, not a new task.',
  'Re-attached after a fold: this skill is still in effect — apply it as before, and do not treat it as a new instruction. If you no longer need it, name it in the release argument of your next fold.',
]

/** The body of a re-injected copy, without the framing line it was minted with (current or legacy wording). A pre-framing-era copy has no matching prefix and is returned whole. */
function stripFraming(text) {
  for (const framing of [REINJECT_FRAMING, ...LEGACY_FRAMINGS]) {
    const prefix = framing + '\n\n'
    if (text.indexOf(prefix) === 0) return text.slice(prefix.length)
  }
  return text
}

function textOf(blocks) {
  if (!Array.isArray(blocks)) return ''
  const parts = []
  for (const b of blocks) if (b && b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
  return parts.join('\n')
}

/** The name carried by a rendered <skill_content name="..."> block, if any. */
export function nameFromContent(text) {
  const m = /<skill_content\s+name="([^"]+)"/.exec(String(text || ''))
  return m ? m[1] : undefined
}

/**
 * The skill loads one event records, as `{ name, text, seq, rootCallId? }`. Only
 * real loads count: a user invocation, a model `skill` tool result, or a PTC
 * `skill` dispatch. A PTC load carries the `rootCallId` of the enclosing run_code
 * call, whose tool/result is its surface carrier; absent it, the carrier is unknown.
 * A copy this plugin re-injected (source.kind SELF_KIND, form skill-reinvoke) is
 * not a load and is deliberately ignored here.
 *
 * `callNames` is threaded across a scan so a classic `skill` tool result can be
 * matched to the tool/call that named it (tool/result carries only a callId).
 */
export function loadsOfEvent(event, callNames) {
  if (!event || typeof event !== 'object') return []
  const type = event.type
  const data = event.data || {}
  const seq = Number(event.seq) || 0
  if (type === 'user/message') {
    const src = data.source || {}
    if (kindOf(src) === 'skill-invocation' && src.name) {
      return [{ name: String(src.name), text: textOf(data.content), seq }]
    }
    return []
  }
  if (type === 'tool/ptc-dispatch') {
    if (String(data.name) === 'skill' && !data.isError) {
      const text = textOf(data.content)
      const name = (data.arguments && data.arguments.name) || nameFromContent(text)
      // The enclosing run_code tool/result is this load's carrier on the surface.
      const rootCallId = data.rootCallId != null ? String(data.rootCallId) : undefined
      if (name) return [{ name: String(name), text, seq, rootCallId }]
    }
    return []
  }
  if (type === 'tool/call') {
    if (String(data.name) === 'skill' && data.callId != null) {
      let name
      try {
        const args = typeof data.arguments === 'string' ? JSON.parse(data.arguments) : data.arguments
        name = args && args.name
      } catch {
        name = undefined
      }
      if (callNames) callNames.set(data.callId, name)
    }
    return []
  }
  if (type === 'tool/result') {
    const msg = data.message || {}
    const src = msg.source || {}
    const callId = msg.toolCallId != null ? msg.toolCallId : src.callId
    if (kindOf(src) === 'tool' && callId != null && callNames && callNames.has(callId)) {
      const name = callNames.get(callId)
      const text = textOf(msg.content)
      if (name && /<skill_content\b/.test(text)) return [{ name: String(name), text, seq }]
    }
    return []
  }
  return []
}

/** Every skill load across an ordered event list. */
export function extractSkillLoads(events) {
  const callNames = new Map()
  const out = []
  for (const event of events || []) for (const load of loadsOfEvent(event, callNames)) out.push(load)
  return out
}

/**
 * One active skill per name: the latest loaded body by seq, the earliest seq it
 * appeared at, and the latest seq that carried it.
 */
export function activeSkills(loads) {
  const byName = new Map()
  for (const load of loads || []) {
    if (!load || !load.name) continue
    const seq = Number(load.seq) || 0
    let a = byName.get(load.name)
    if (!a) {
      a = { name: load.name, text: load.text, firstSeq: seq, lastSeq: seq, textSeq: seq, rootCallId: load.rootCallId }
      byName.set(load.name, a)
    } else {
      // The latest version wins by seq, not by input order: a caller that hands the
      // events out of order still keeps the newest body.
      if (seq >= a.textSeq) { a.text = load.text; a.textSeq = seq; a.rootCallId = load.rootCallId }
      a.firstSeq = Math.min(a.firstSeq, seq)
      a.lastSeq = Math.max(a.lastSeq, seq)
    }
  }
  return [...byName.values()]
}

/** The skill names whose body already sits on the session surface (or in the step's admitted messages). */
export function presentSkillNames(session, decision, want) {
  const names = new Set()
  const targets = want instanceof Set ? want : want ? new Set(want) : null
  const complete = () => targets && [...targets].every((n) => names.has(n))
  const collect = (message) => {
    if (!message) return
    const src = message.source || {}
    const kind = kindOf(src)
    if ((kind === SELF_KIND && src.form === SKILL_SOURCE_FORM && src.name) || (kind === 'skill-invocation' && src.name)) {
      names.add(String(src.name))
      return
    }
    const text = textOf(message.content)
    const re = /<skill_content\s+name="([^"]+)"/g
    let m
    while ((m = re.exec(text))) names.add(m[1])
  }
  const nodes = session && session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : []
  for (const seq of nodes) {
    if (complete()) break
    collect(messageOfEvent(session, eventAt(session, seq)))
  }
  const admitted = decision && Array.isArray(decision.messages) ? decision.messages : []
  for (const message of admitted) collect(message)
  return names
}

/** The one message shape a re-injection mints: verbatim body, plugin-namespaced source. */
export function skillMessage(skill, framing) {
  const raw = skill && skill.text != null ? String(skill.text) : ''
  const body = stripFraming(raw)
  const text = framing ? String(framing) + '\n\n' + body : body
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: SELF_KIND, form: SKILL_SOURCE_FORM, name: skill.name },
  }
}

/**
 * The service the plugin mounts. `measure` returns `{ tokens, window }` or null
 * when there is no meter; `forceFoldAt` is the share at which a fold fires anyway,
 * so re-injection stands down and lets the fold win.
 */
export function createSkillReinject({ cfg, measure = () => null, log = () => {} }) {
  const pools = new WeakMap()
  const message = (error) => (error && error.message ? error.message : String(error))

  /**
   * Fold one batch of loads into the pool, keeping first-appearance order. The scan
   * only moves forward: scannedTo remembers the last seq absorbed, and a read that
   * throws leaves it there so the next call rescans that seq.
   */
  function absorb(pool, loads) {
    for (const skill of loads) {
      const key = String(skill.name).toLowerCase()
      const seq = Number.isFinite(skill.textSeq) ? skill.textSeq : Number(skill.lastSeq) || 0
      const seen = pool.byName.get(key)
      if (!seen) {
        pool.byName.set(key, { name: skill.name, text: skill.text, firstSeq: skill.firstSeq, lastSeq: skill.lastSeq, textSeq: seq, rootCallId: skill.rootCallId })
        continue
      }
      // Take the newest body by seq, the same rule activeSkills uses.
      if (seq >= seen.textSeq) { seen.text = skill.text; seen.textSeq = seq; seen.rootCallId = skill.rootCallId }
      seen.firstSeq = Math.min(seen.firstSeq, skill.firstSeq)
      seen.lastSeq = Math.max(seen.lastSeq, skill.lastSeq)
    }
  }

  /**
   * What a fold and a tool result say to the fold gate: the numeric span each
   * summary shadowed (the same hull shadowedEvents uses, so nested PTC dispatches
   * inside the span are covered), and where each root call's tool/result landed.
   */
  function notice(pool, event, at) {
    const data = event.data || {}
    if (event.type === 'compaction/summary') {
      const seqs = shadowedSeqsOf(data)
      let lo
      let hi
      if (seqs) {
        lo = Math.min(...seqs)
        hi = Math.max(...seqs)
      } else if (data.shadowedRange) {
        const start = Number(data.shadowedRange.start)
        const end = Number(data.shadowedRange.end)
        if (Number.isFinite(start) && Number.isFinite(end)) {
          lo = Math.min(start, end)
          hi = Math.max(start, end)
        }
      }
      if (Number.isFinite(lo) && Number.isFinite(hi) && lo <= hi) pool.folds.push({ lo, hi })
      return
    }
    if (event.type === 'tool/result') {
      const msg = data.message || {}
      const src = msg.source || {}
      const callId = msg.toolCallId != null ? msg.toolCallId : src.callId
      if (callId != null) pool.callResults.set(String(callId), at)
    }
  }

  /** Every skill this session has loaded, in first-appearance order, newest last. */
  function poolFor(session) {
    if (!session || typeof session !== 'object') return []
    let pool = pools.get(session)
    if (!pool) {
      pool = { scannedTo: 0, byName: new Map(), callNames: new Map(), callResults: new Map(), folds: [] }
      pools.set(session, pool)
    }
    const end = Number(session.seq)
    if (!Number.isFinite(end) || end <= 0) return [...pool.byName.values()]
    const from = Math.min(pool.scannedTo, end)
    for (let seq = from; seq < end; seq += 1) {
      const { event, error } = readEvent(session, seq)
      if (error) {
        // A throw is not the empty gap eventAt answers with undefined. Stop before the
        // seq we could not read and leave scannedTo there, so the next call rescans it.
        log('skill pool skipped seq ' + seq + ': ' + message(error))
        return [...pool.byName.values()]
      }
      if (event) {
        const at = event.seq === undefined ? seq : Number(event.seq)
        notice(pool, event, at)
        absorb(pool, activeSkills(loadsOfEvent(event.seq === undefined ? { ...event, seq } : event, pool.callNames)))
      }
      pool.scannedTo = seq + 1
    }
    return [...pool.byName.values()]
  }

  /**
   * Whether a fold has shadowed the latest real load that gave this skill its
   * body. A user invocation and a classic tool result are their own surface
   * carrier; a PTC dispatch rides the enclosing run_code tool/result, which the
   * scan resolves through rootCallId. Before any fold takes that carrier away,
   * the model still has the skill (or chose not to read it): never re-attach.
   */
  function foldedAway(session, skill) {
    const pool = pools.get(session)
    if (!pool || pool.folds.length === 0) return false
    const at = [Number(skill.textSeq)]
    if (skill.rootCallId !== undefined) {
      const carrier = pool.callResults.get(String(skill.rootCallId))
      if (carrier !== undefined) at.push(carrier)
    }
    return pool.folds.some((fold) => at.some((seq) => Number.isFinite(seq) && seq >= fold.lo && seq <= fold.hi))
  }

  /** Whether the latest load's carrier is still a node on the session surface. */
  function delivered(session, skill) {
    const pool = pools.get(session)
    if (!pool) return false
    const nodes = session && session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : []
    const carrier = skill.rootCallId !== undefined
      ? pool.callResults.get(String(skill.rootCallId))
      : Number(skill.textSeq)
    return carrier !== undefined && nodes.includes(carrier)
  }

  /** Whether the window already stands where a fold fires anyway, so a re-injection yields to it. */
  function standsDown(session) {
    let reading = null
    try {
      reading = measure(session)
    } catch (error) {
      reading = null
      log('skill re-inject measure skipped: ' + message(error))
    }
    return Boolean(reading && reading.window > 0 && reading.tokens / reading.window >= cfg.forceFoldAt)
  }

  /**
   * The one decision chain, shared by messagesFor and plan.
   *
   * States: `released` when the name has a waterline newer than its latest real
   * load; `already` when a body sits on the surface or the latest load's carrier is
   * still a surface node (a PTC skill printed without its <skill_content> wrapper is
   * still delivered by the run_code result it rode in); `pending` otherwise. A name
   * the global blocklist holds, or one with no body, is not a row. `carrying` is
   * the pending set whose latest load a fold has shadowed, unless the master
   * switch is off or the window is at the fold line.
   */
  function judge(session, decision, pool, options = {}) {
    // `want` is the pool minus blocklisted names and empty bodies, so presence stops early on names that can be rows.
    const cutoffs = cutoffsOf(options.released)
    const blocked = parseBlocklist(cfg.reinjectSkillsBlocklist)
    const enabled = Boolean(cfg.reinjectSkills)
    const want = pool.filter((skill) => !blocked.has(String(skill.name).toLowerCase()) && String(skill.text || '').trim() !== '')
    const present = new Set([...presentSkillNames(session, decision, want.map((s) => s.name))].map((n) => String(n).toLowerCase()))
    const rows = []
    const candidates = []
    for (const skill of want) {
      const key = String(skill.name).toLowerCase()
      const cutoff = cutoffs.get(key)
      const released = cutoff !== undefined && Number(skill.lastSeq) < cutoff
      const state = released ? 'released' : present.has(key) || delivered(session, skill) ? 'already' : 'pending'
      rows.push({ name: skill.name, state })
      if (state === 'pending' && foldedAway(session, skill)) candidates.push(skill)
    }
    const standDown = enabled && candidates.length > 0 && standsDown(session)
    const carrying = enabled && !standDown ? candidates : []
    return { enabled, standDown, blocked, present, rows, carrying }
  }

  function messagesFor(session, decision, released) {
    if (!cfg.reinjectSkills) return []
    const pool = poolFor(session)
    if (pool.length === 0) return []
    const verdict = judge(session, decision, pool, { released })
    return verdict.carrying.map((skill) => skillMessage(skill, REINJECT_FRAMING))
  }

  /** The panel's ledger: every loaded skill with its next-step state. */
  async function plan(session, options = {}) {
    const opts = options || {}
    const pool = session && typeof session === 'object' ? poolFor(session) : []
    const verdict = judge(session, opts.decision, pool, { released: opts.released })
    return {
      session: session && session.id !== undefined && session.id !== null ? String(session.id) : '',
      enabled: verdict.enabled,
      standDown: verdict.standDown,
      rows: verdict.rows,
    }
  }

  /** The ledger's skill names (blocklist and empty bodies excluded), for matching fold release names. */
  function names(session) {
    const blocked = parseBlocklist(cfg.reinjectSkillsBlocklist)
    return poolFor(session)
      .filter((skill) => !blocked.has(String(skill.name).toLowerCase()) && String(skill.text || '').trim() !== '')
      .map((skill) => skill.name)
  }

  return { messagesFor, plan, names }
}
