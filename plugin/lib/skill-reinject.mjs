/**
 * Re-inject into context the skills a fold has just removed.
 *
 * A fold replaces a span of messages with one note and archives the originals. If
 * that span held skill loads - a user's /skill invocation, or a skill the model
 * loaded through the `skill` tool - the model loses the full instructions and,
 * two folds later, may be working on a summary of a procedure it can no longer
 * read. This module finds exactly those loads, once per fold, and hands back one
 * message per still-relevant skill to splice back into the request.
 *
 * It is deliberately log-derived and stateless in effect: the set is read from the
 * hull of the most recent `compaction/summary`'s `shadowedSeqs`, so a resume
 * rebuilds it and the injected copies (which are themselves folded next time) keep
 * it sticky without any durable ledger.
 *
 * `plan` answers the reader's question rather than the step's: an accumulating pool over
 * every skill this session has loaded (minus rows under a drop waterline), so a body still sitting on the surface - the
 * one the NEXT fold will take away and put back - is a row someone can switch off
 * before that happens, and so is one an older fold already put back. The two share
 * one judgement, because a panel whose checkboxes disagree with the request is worse
 * than no panel.
 *
 * The three load shapes, all recorded in the session log:
 *   - user  : role user, source.kind 'skill-invocation', name in source
 *   - model : top-level `skill` tool result (classic) - call args carry the name
 *   - model : 'tool/ptc-dispatch' with name 'skill' (PTC / run_code), content is
 *             the rendered `<skill_content>` block
 * Every injected copy is re-emitted with source.kind = the plugin namespace and
 * form 'skill-reinvoke', so this module recognises its own output on the next fold.
 */
import { randomUUID } from 'node:crypto'

import {
  SELF_KIND, eventAt, kindOf, latestSummary, messageOfEvent, readEvent, shadowedEvents, shadowedSeqsOf,
} from './session-log.mjs'

/** The source.form that marks a re-injected skill message (distinct from reminders). */
export const SKILL_SOURCE_FORM = 'skill-reinvoke'

/**
 * The line every re-injected skill carries. A folded skill body re-enters as a
 * user message newer than the fold; without this the model reads it as a fresh
 * user instruction (the reported /bro misunderstanding), and with the wrong wording
 * it reads a still-active skill as downgraded. This sentence keeps the provenance
 * (re-attached after a fold), states the skill is still in effect, and forbids
 * treating it as a new instruction. One fixed English sentence, not per-language:
 * the model follows English instructions fine and a constant keeps the warm cache
 * prefix stable.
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

/** Drop waterlines as lowerName -> finite positive cutoff seq, from a Map or a plain object. */
function cutoffsOf(dropped) {
  const out = new Map()
  const pairs = dropped instanceof Map
    ? dropped.entries()
    : dropped && typeof dropped === 'object' && !Array.isArray(dropped) ? Object.entries(dropped) : []
  for (const [rawKey, rawSeq] of pairs) {
    const key = String(rawKey == null ? '' : rawKey).toLowerCase()
    const seq = Number(rawSeq)
    if (key && Number.isFinite(seq) && seq > 0) out.set(key, seq)
  }
  return out
}

/**
 * Only loads at or after a name's drop cutoff; without cutoffs the input itself is
 * returned. cutoff is session.seq at drop time = the NEXT event's seq, so events
 * already in the log have seq < cutoff and the first event appended after the drop
 * has seq === cutoff.
 */
function postCutoffLoads(loads, cutoffs) {
  const list = loads || []
  if (cutoffs.size === 0) return list
  return list.filter((load) => {
    const cutoff = cutoffs.get(String(load && load.name).toLowerCase())
    return cutoff === undefined || Number(load.seq) >= cutoff
  })
}

/** Framing this plugin minted before the current wording; only stripFraming needs these, to recover the body of an old in-flight copy instead of letting a second framing stack on it. */
const LEGACY_FRAMINGS = ['The following is recalled context from before the fold, not a new task.']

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
 * The skill loads one event records, as `{ name, category, text, seq }`.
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
    const kind = kindOf(src)
    if (kind === 'skill-invocation' && src.name) {
      return [{ name: String(src.name), category: 'user', text: textOf(data.content), seq }]
    }
    if (kind === SELF_KIND && src.form === SKILL_SOURCE_FORM && src.name) {
      const category = src.category === 'user' ? 'user' : 'model'
      return [{ name: String(src.name), category, text: stripFraming(textOf(data.content)), seq }]
    }
    return []
  }
  if (type === 'tool/ptc-dispatch') {
    if (String(data.name) === 'skill' && !data.isError) {
      const text = textOf(data.content)
      const name = (data.arguments && data.arguments.name) || nameFromContent(text)
      if (name) return [{ name: String(name), category: 'model', text, seq }]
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
      if (name && /<skill_content\b/.test(text)) return [{ name: String(name), category: 'model', text, seq }]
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
 * One active skill per name: the latest loaded text, and a category of `user` if
 * it was ever invoked by the user in the window (a user's explicit call should not
 * be lost just because the model also loaded it). `firstSeq`/`lastSeq` drive the cap
 * ordering - the earliest a user skill appeared, the latest a model skill did.
 */
export function activeSkills(loads) {
  const byName = new Map()
  for (const load of loads || []) {
    if (!load || !load.name) continue
    let a = byName.get(load.name)
    if (!a) {
      a = { name: load.name, category: load.category, text: load.text, firstSeq: load.seq, lastSeq: load.seq, textSeq: load.seq, sawUser: load.category === 'user' }
      byName.set(load.name, a)
    } else {
      // The latest version wins by seq, not by input order: a caller that hands the
      // events out of order still keeps the newest body.
      if (load.seq >= a.textSeq) { a.text = load.text; a.textSeq = load.seq }
      a.firstSeq = Math.min(a.firstSeq, load.seq)
      a.lastSeq = Math.max(a.lastSeq, load.seq)
      if (load.category === 'user') a.sawUser = true
    }
  }
  return [...byName.values()].map((a) => ({
    name: a.name,
    category: a.sawUser ? 'user' : 'model',
    text: a.text,
    firstSeq: a.firstSeq,
    lastSeq: a.lastSeq,
    textSeq: a.textSeq,
  }))
}

/** A cap as this module means it: a positive whole number, or 0 for unlimited. */
export function capOf(value) {
  return Number(value) > 0 ? Math.floor(Number(value)) : 0
}

/**
 * Keep the enabled categories, order user-first (earliest first) then model
 * (latest first), and cap at `max` when it is > 0 (0 = unlimited).
 */
export function selectSkills(active, { userSkills = true, modelSkills = true, max = 0 } = {}) {
  const kept = (active || []).filter((s) => (s.category === 'user' ? userSkills : modelSkills))
  const user = kept.filter((s) => s.category === 'user').sort((a, b) => a.firstSeq - b.firstSeq)
  const model = kept.filter((s) => s.category === 'model').sort((a, b) => b.lastSeq - a.lastSeq)
  const ordered = user.concat(model)
  const cap = capOf(max)
  return cap > 0 ? ordered.slice(0, cap) : ordered
}

/** The skill names whose body already sits on the session surface (or in the step's admitted messages). */
export function presentSkillNames(session, decision, want) {
  const names = new Set()
  const targets = want instanceof Set ? want : want ? new Set(want) : null
  const complete = () => targets && [...targets].every((n) => names.has(n))
  const nodes = session && session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : []
  for (const seq of nodes) {
    if (complete()) break
    const message = messageOfEvent(session, eventAt(session, seq))
    if (!message) continue
    const src = message.source || {}
    const kind = kindOf(src)
    if ((kind === SELF_KIND && src.form === SKILL_SOURCE_FORM && src.name) || (kind === 'skill-invocation' && src.name)) {
      names.add(String(src.name))
      continue
    }
    const text = textOf(message.content)
    const re = /<skill_content\s+name="([^"]+)"/g
    let m
    while ((m = re.exec(text))) names.add(m[1])
  }
  const admitted = decision && Array.isArray(decision.messages) ? decision.messages : []
  for (const message of admitted) {
    const src = message && message.source ? message.source : {}
    if (kindOf(src) === SELF_KIND && src.form === SKILL_SOURCE_FORM && src.name) names.add(String(src.name))
  }
  return names
}

/** The one message shape a re-injection mints: verbatim body, plugin-namespaced source. */
export function skillMessage(skill, framing) {
  const body = skill && skill.text != null ? String(skill.text) : ''
  const text = framing ? String(framing) + '\n\n' + body : body
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: SELF_KIND, form: SKILL_SOURCE_FORM, name: skill.name, category: skill.category },
  }
}

/**
 * The service the plugin mounts: given a session and the step's decision, returns
 * the skill messages to append (respecting the switches, the cap, a pressure guard
 * and surface dedup). `measure` returns `{ tokens, window }` or null when there is
 * no meter; `forceFoldAt` is the share at which a fold would fire anyway, so a
 * re-injection stands down and lets the fold win.
 */
export function createSkillReinject({ cfg, measure = () => null, log = () => {} }) {
  const cache = new WeakMap()
  // The panel's ledger is a different question from this step's set: it is every
  // skill any fold of this session has taken away, so it keeps its own scan.
  const pools = new WeakMap()
  const message = (error) => (error && error.message ? error.message : String(error))

  function observe(session, event) {
    try {
      if (event && event.type === 'compaction/summary') {
        const range = event.data && event.data.shadowedRange
        if (range && Number.isFinite(Number(range.start)) && Number.isFinite(Number(range.end))) {
          cache.set(session, {
            compactionId: event.data.compactionId,
            start: Number(range.start),
            end: Number(range.end),
            seqs: shadowedSeqsOf(event.data),
            summarySeq: Number(event.seq),
            scannedTo: Number(event.seq),
            loads: null,
          })
        }
      }
    } catch (error) {
      log('skill re-inject observe skipped: ' + message(error))
    }
  }

  function entryFor(session) {
    let entry = cache.get(session)
    // A fold can land inside this very pre-step (forceFold / coldFold) before the
    // session/event hook runs in tests or a lagging host. If a summary newer than the
    // one we cached exists, drop the cache and rebuild from it, so the set is the span
    // this fold just took - not the previous one.
    const end = Number(session.seq)
    if (entry && Number.isFinite(entry.scannedTo) && Number.isFinite(end)) {
      // Only events appended since the last check can hold a new summary - probe just those.
      const from = Math.min(entry.scannedTo, end)
      for (let seq = end - 1; seq >= from; seq -= 1) {
        const { event } = readEvent(session, seq)
        if (event && event.type === 'compaction/summary') {
          entry = undefined
          break
        }
      }
      if (entry) entry.scannedTo = end
    }
    if (!entry) {
      const summary = latestSummary(session)
      if (!summary) return undefined
      entry = { compactionId: summary.compactionId, start: summary.start, end: summary.end, seqs: summary.seqs, summarySeq: summary.seq, scannedTo: end, loads: null }
      cache.set(session, entry)
    }
    if (!entry.loads) {
      entry.loads = extractSkillLoads(shadowedEvents(session, entry))
    }
    return entry
  }

  /**
   * Fold a batch of loads into the session pool, keeping the order names first appeared in.
   * The cache absorbs every original load even under a drop cutoff (scannedTo only
   * moves forward, so dropping a pre-cutoff load at scan time would lose it on undo
   * after a cold scan). Only a post-cutoff load replaces a pre-drop cached entry and
   * moves it to the Map's end; poolRows filters visibility by cutoff at return time.
   */
  function absorb(pool, loads, cutoffs) {
    for (const skill of loads) {
      const key = String(skill.name).toLowerCase()
      const cutoff = cutoffs.get(key)
      const seq = Number.isFinite(skill.textSeq) ? skill.textSeq : skill.lastSeq
      const seen = pool.byName.get(key)
      if (!seen || (cutoff !== undefined && seen.lastSeq < cutoff && seq >= cutoff)) {
        if (seen) pool.byName.delete(key)
        pool.byName.set(key, { name: skill.name, category: skill.category, text: skill.text, firstSeq: skill.firstSeq, lastSeq: skill.lastSeq, textSeq: seq })
        continue
      }
      // Take the newest body by seq, the same rule activeSkills uses. A later-absorbed
      // summary can reach an OLDER seq with its hull, so its copy is not automatically
      // newer; overwriting on arrival would put an older body where the newest belongs.
      if (seq >= seen.textSeq) { seen.text = skill.text; seen.textSeq = seq }
      seen.category = seen.category === 'user' || skill.category === 'user' ? 'user' : 'model'
      seen.firstSeq = Math.min(seen.firstSeq, skill.firstSeq)
      seen.lastSeq = Math.max(seen.lastSeq, skill.lastSeq)
    }
  }

  function poolRows(pool, cutoffs) {
    // Undo simply lifts a cutoff: an entry never replaced by a post-cutoff load kept
    // its original cache slot and Map order, so it comes back where it was. If a
    // post-cutoff load did replace it meanwhile, that newer entry stays as the single
    // entry for the name (byName dedups by lowerName), with its post-cutoff text.
    return [...pool.byName.values()].filter((skill) => {
      const cutoff = cutoffs.get(String(skill.name).toLowerCase())
      return cutoff === undefined || skill.lastSeq >= cutoff
    })
  }

  /**
   * Every skill this session has loaded, in the order each name first appeared in the
   * log (the Map is filled as the scan walks forward, so the newest sits at the bottom).
   *
   * The reader's question is "which skills could a fold take away and put back?", and
   * that is not limited to what a fold has already taken: a body sitting on the surface
   * right now is exactly what the NEXT fold removes and then re-injects. Scanning only
   * the summaries' spans would answer after the fact - the panel could not show a skill
   * used a minute ago, which is the one moment muting it still spares the coming round.
   * So the scan covers every event; `loadsOfEvent` decides which are loads.
   *
   * entryFor above answers the narrower question - what the LATEST fold took, which is
   * what a step may re-inject.
   *
   * The scan only ever moves forward: scannedTo remembers the last seq absorbed, and a
   * read that throws leaves it there so the next call rescans that seq.
   */
  function poolFor(session, dropped) {
    if (!session || typeof session !== 'object') return []
    let pool = pools.get(session)
    if (!pool) {
      pool = { scannedTo: 0, byName: new Map(), callNames: new Map() }
      pools.set(session, pool)
    }
    const cutoffs = cutoffsOf(dropped)
    const end = Number(session.seq)
    if (!Number.isFinite(end) || end <= 0) return poolRows(pool, cutoffs)
    const from = Math.min(pool.scannedTo, end)
    for (let seq = from; seq < end; seq += 1) {
      const { event, error } = readEvent(session, seq)
      if (error) {
        // A throw is not the empty gap eventAt answers with undefined. Stop before the
        // seq we could not read and leave scannedTo there, so the next call rescans it.
        // If we stepped over it and pushed scannedTo past, a load that threw once would
        // never be read again and its skill would vanish from the panel for good.
        log('skill mute pool skipped seq ' + seq + ': ' + message(error))
        return poolRows(pool, cutoffs)
      }
      if (event) absorb(pool, activeSkills(loadsOfEvent(event.seq === undefined ? { ...event, seq } : event, pool.callNames)), cutoffs)
      pool.scannedTo = seq + 1
    }
    return poolRows(pool, cutoffs)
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
   * The one decision chain: what this step carries, and what it leaves out. Both
   * messagesFor and plan come through here - a second copy of this chain is what
   * would let the panel's checkboxes disagree with the request that is sent.
   *
   * `muted` is an iterable of lowercased names this session has switched off, and
   * `want` the names whose presence on the surface is worth looking for: a step asks
   * only about what it is about to send, the panel asks about every row it lists.
   */
  function judge(session, decision, active, options = {}) {
    const mutes = new Set()
    for (const name of options.muted || []) {
      const key = String(name).toLowerCase()
      if (key) mutes.add(key)
    }
    // A blocked or muted skill is dropped before the cap is applied, so it never
    // consumes a slot another skill could use.
    const blocked = parseBlocklist(cfg.reinjectSkillsBlocklist)
    const allowed = (active || []).filter((skill) => {
      const key = String(skill.name).toLowerCase()
      return !blocked.has(key) && !mutes.has(key)
    })
    const enabled = Boolean(cfg.reinjectSkills)
    let selected = enabled
      ? selectSkills(allowed, {
        userSkills: cfg.reinjectUserSkills,
        modelSkills: cfg.reinjectModelSkills,
        max: cfg.reinjectSkillsMax,
      })
      : []
    if (selected.length > 0 && standsDown(session)) selected = []
    const wanted = options.want ? new Set(options.want) : new Set(selected.map((skill) => skill.name))
    const present = presentSkillNames(session, decision, wanted)
    const carrying = selected.filter((skill) => !present.has(skill.name) && String(skill.text || '').trim() !== '')
    return { enabled, cap: capOf(cfg.reinjectSkillsMax), blocked, mutes, present, carrying }
  }

  function messagesFor(session, decision, muted, dropped) {
    if (!cfg.reinjectSkills) return []
    const entry = entryFor(session)
    if (!entry || !entry.loads || entry.loads.length === 0) return []
    const active = activeSkills(postCutoffLoads(entry.loads, cutoffsOf(dropped)))
    return judge(session, decision, active, { muted }).carrying.map((skill) => skillMessage(skill, REINJECT_FRAMING))
  }

  /**
   * What the panel shows: this session's ledger, one row per skill the session has
   * loaded, each carrying what the next step does with it.
   *
   *   already  a copy of the body is on the surface right now
   *   pending  this step's re-injection will carry it
   *   skipped  no body comes this round (over the cap, its category switch is off,
   *            the pressure gate stands down, or the latest fold did not shadow it)
   *   blocked  this session has muted it - and that wins over "already"
   */
  async function plan(session, options = {}) {
    const opts = options || {}
    const cutoffs = cutoffsOf(opts.dropped)
    const pool = poolFor(session, opts.dropped)
    const entry = session && typeof session === 'object' ? entryFor(session) : undefined
    const active = entry && entry.loads ? activeSkills(postCutoffLoads(entry.loads, cutoffs)) : []
    const verdict = judge(session, opts.decision, active, {
      muted: opts.muted,
      want: pool.map((skill) => skill.name),
    })
    const present = new Set([...verdict.present].map((name) => String(name).toLowerCase()))
    const carrying = new Set(verdict.carrying.map((skill) => String(skill.name).toLowerCase()))
    const rows = []
    for (const skill of pool) {
      const key = String(skill.name).toLowerCase()
      // A name the global list blocks is not a row: this panel is the session's own
      // ledger, and that list is in settings.
      if (verdict.blocked.has(key)) continue
      // A load with no body has nothing to put back, so it is not a row either.
      if (String(skill.text || '').trim() === '') continue
      const state = verdict.mutes.has(key) ? 'blocked' : present.has(key) ? 'already' : carrying.has(key) ? 'pending' : 'skipped'
      rows.push({ name: skill.name, category: skill.category === 'user' ? 'user' : 'model', state })
    }
    return {
      session: session && session.id !== undefined && session.id !== null ? String(session.id) : '',
      enabled: verdict.enabled,
      cap: verdict.cap,
      muted: rows.filter((row) => row.state === 'blocked').length,
      rows,
    }
  }

  return { observe, messagesFor, plan }
}
