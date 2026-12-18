/**
 * The words: everything this plugin says in its own voice - the frame around a
 * note, the growth notices, the delay vocabulary, language detection, the
 * checkpoint id and the idle-preheat line. Pure and dependency-free.
 */
import { randomUUID } from 'node:crypto'

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g
const LATIN = /[A-Za-z]/g

/** Local wall-clock time to the second, e.g. 2025-12-09 18:32:34. */
export function formatStamp(ms) {
  const d = new Date(Number(ms))
  if (Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

/**
 * The frame around a note, in the conversation's own language.
 *
 * It does three jobs: it says this is a checkpoint and not something a person
 * said, it names the block that holds the original, and it says what kind of
 * question the archive can answer. Every number is one the fold measured.
 */
export function renderNote(note, meta) {
  const zh = meta.language === 'zh'
  const stamp = meta.at ? ' · ' + (zh ? '摘要于 ' : 'summarised at ') + meta.at : ''
  const head = zh
    ? '【已折叠上下文 · 第 ' + meta.fromTurn + '–' + meta.toTurn + ' 轮 · ' + meta.messages + ' 条消息 → 1 条笔记' + stamp + '】'
    : '[context folded - turns ' + meta.fromTurn + '-' + meta.toTurn + ' - ' + meta.messages + ' messages became this note' + stamp + ']'
  let where = zh
    ? '原文归档为区块 ' + meta.block + '（' + meta.lines + ' 行）：折叠块通常很大，别直接整块 unfold——先用 recall 检索定位到相关行，再用 unfold ' + meta.block + ' from_line/to_line 只取那一段。'
    : 'The original is archived as block ' + meta.block + ' (' + meta.lines + ' lines): a folded span is usually large, so do not unfold it whole - first recall to find the lines you need, then unfold ' + meta.block + ' from_line/to_line for just that range.'
  const merged = Array.isArray(meta.merged) ? meta.merged.filter(Boolean) : []
  if (merged.length > 0) {
    where += zh
      ? ' 本条还把 ' + merged.length + ' 条更早的笔记合并了进来，它们的原文分别在区块 ' + merged.join('、') + '：同样先 recall 定位、再 unfold 按行分段取。'
      : ' This note also merged ' + merged.length + ' earlier note' + (merged.length === 1 ? '' : 's') + '; their originals are in blocks ' + merged.join(', ') + ' - likewise recall to locate, then unfold a line range to read.'
  }
  const tail = zh ? '【折叠段结束】' : '[end of folded span]'
  return [head, where, '', note.trim(), '', tail].join('\n')
}

/**
 * Why a fold did not happen, in a sentence a reader can act on.
 *
 * Every reason ends by saying whether to try again, because a model that reads
 * only "refused" tends to resend the same request - and each attempt is a full
 * model round trip.
 */
export function describeReason(reason, need, window, { advice = false } = {}) {
  const tail = []
  if (window && window.messages) tail.push(window.messages + ' messages')
  const hot = tail.length > 0 ? ' (the newest ' + tail.join(' + ') + ')' : ''
  // Only a fold that just refused adds the advice: budget runs one step earlier,
  // when "nothing to fold" is a fact about now, not a verdict.
  //
  // The advice used to say "resending now will not change that". True while the
  // window was measured in tokens, false since it is measured in messages: the
  // window is counted from the tail, so every new message slides it forward and a
  // retry does free something. It is still a bad idea - each retry is a full model
  // round trip - so the advice now says what actually happens.
  const stop = advice ? '; it grows as work continues, so fold again later rather than retrying now' : ''
  switch (reason) {
    // Neither of these goes away by asking again, and saying otherwise costs a
    // model round trip every time the model believes it: a developer message in the
    // middle of a turn or a stretch that never grows will not "pass on its own".
    case 'too_small':
      return need > 0
        ? 'the biggest stretch available is about ' + fmt(need) + ' tokens short of the minimum worth folding' + stop
        : 'the biggest stretch available is below the minimum worth folding' + stop
    case 'nothing_foldable':
      return 'nothing is foldable right now: what is left is the protected tail' + hot +
        ', the newest user message, or something already inside a note' + stop
    case 'tool_pairing':
      // A window boundary cutting through a call/result pair is the common cause,
      // and a smaller tail is the way out, so say so instead of blaming the pair.
      return 'the only stretch available would separate a tool call from its result' +
        (window && window.messages ? ' - a shorter protected tail would leave a whole pair behind it' : '') + stop
    case 'nothing_replayable':
      return 'this stretch is all harness injections (skill catalogue, snapshots, reminders), so there is nothing left to fold' + stop
    case 'empty':
      return 'this conversation has nothing old enough to fold yet'
    default:
      return String(reason).replace(/_/g, ' ')
  }
}

/**
 * The notice, in two voices.
 *
 * Both ask the same narrow question - is the stage in your hands finished - which
 * is the only checkpoint a model can answer honestly at a step boundary. Neither
 * says "stop": a reminder that reads like an ending gets obeyed as one, and the
 * fold is the cheap move here, not the exit. The second voice adds how often it
 * has been said and the one reassurance that makes folding mid-task attractive -
 * the note is not a loss, unfold and recall bring the text back.
 *
 * English, like the fold rules and directive themselves: the notice is
 * scaffolding that steers the model, so it reads the same whether the
 * conversation runs in Chinese or English. Only a note's body and frame follow
 * the span's language; the surrounding instructions never do.
 */
export function renderHalfForcedNotice({ n, grown, total, window, threshold }) {
  const share = window > 0
    ? ' (' + Math.round((total / window) * 100) + '% of ' + fmt(window) + ')'
    : ''
  const over = Math.max(0, grown - threshold)
  const mark = over > 0
    ? ', ' + fmt(over) + ' past the ' + fmt(threshold) + '-token mark.'
    : ', at the ' + fmt(threshold) + '-token mark.'
  return 'Reminder ' + n + ' (half-forced): the context has grown by ' + fmt(grown) + ' tokens since the last fold, now ' + fmt(total) + share + mark +
    ' This is the second reminder, and scheduling is now closed - do not call delay. ' +
    'Folding is a checkpoint, not the end of the task: finish the stage you are on, start nothing new until you have called fold. You may first save important work to a file, then call fold immediately and carry on with your work. ' +
    'Anything you fold stays retrievable with unfold and recall, so folding loses nothing you may still need.'
}

export function renderHalfForcedFirst({ grown, total, window, threshold }) {
  const share = window > 0
    ? ' (' + Math.round((total / window) * 100) + '% of ' + fmt(window) + ')'
    : ''
  const over = Math.max(0, grown - threshold)
  const mark = over > 0
    ? ', ' + fmt(over) + ' past the ' + fmt(threshold) + '-token mark.'
    : ', at the ' + fmt(threshold) + '-token mark.'
  return 'Reminder 1 (half-forced): the context has grown by ' + fmt(grown) + ' tokens since the last fold, now ' + fmt(total) + share + mark +
    ' Soft reminders are off because a fixed half-forced threshold is configured, so scheduling is closed - do not call delay. ' +
    'Folding is a checkpoint, not the end of the task: finish the stage you are on, start nothing new until you have called fold. You may first save important work to a file, then call fold immediately and carry on with your work. ' +
    'Anything you fold stays retrievable with unfold and recall, so folding loses nothing you may still need.'
}

export function renderForcedNotice({ n, grown, total, window, threshold }) {
  const share = window > 0
    ? ' (' + Math.round((total / window) * 100) + '% of ' + fmt(window) + ')'
    : ''
  const over = Math.max(0, grown - threshold)
  const mark = over > 0
    ? ', ' + fmt(over) + ' past the ' + fmt(threshold) + '-token mark.'
    : ', at the ' + fmt(threshold) + '-token mark.'
  return 'Reminder ' + n + ' (forced): the context has grown by ' + fmt(grown) + ' tokens since the last fold, now ' + fmt(total) + share + mark +
    ' You have been reminded ' + n + ' times without folding. ' +
    'Folding is a checkpoint, not the end of the task: if the stage you are on is finished, call fold now; if it needs a few more steps, take those steps and call fold immediately - then start the next stage, not before. You may first save important work to a file. ' +
    'Anything you fold stays retrievable with unfold and recall, so folding loses nothing you may still need.'
}

function fmt(value) {
  return Number(value || 0).toLocaleString('en-US')
}

/**
 * The soft reminder: the one the model can answer.
 *
 * Same shape as the growth notice (real numbers, English scaffolding, never an
 * ending), but it asks a question and names the lever - fold if the big stage is
 * done, else `delay` with an estimate - so the fold lands at a stage boundary
 * instead of wherever the growth happened to cross a threshold.
 */
export function renderSoftNotice({ n, grown, total, window }) {
  const share = window > 0
    ? ' (' + Math.round((total / window) * 100) + '% of ' + fmt(window) + ')'
    : ''
  return 'Soft reminder ' + n + ': context has grown by ' + fmt(grown) + ' tokens since the last fold, now ' + fmt(total) + share + '. ' +
    'This is a checkpoint you must answer now - call fold if the current big stage is finished (you may first save important work to a file), or call delay with how much of it is done (1-100%). ' +
    'Do not continue without one of these two: if you ignore this reminder, the next one comes as a half-forced reminder and you will no longer be able to schedule it. ' +
    'Folding is a checkpoint, not the end of the task - unfold and recall bring everything back.'
}

/** What the model reads back after a successful `delay`: the confirmed schedule. */
export function delayText({ percent, grown, next }) {
  return 'Recorded ~' + percent + '% of the current big stage done. The next reminder is now fixed at ~' + fmt(next) +
    ' tokens grown (you are at ' + fmt(grown) + '); scheduling is closed for this cycle - fold now if the stage is actually finished.'
}

/**
 * The refusal vocabulary shared by the reminder module (which decides when to refuse)
 * and delayRefusal (which says why). Naming the reasons here lets both sides agree by
 * symbol instead of by a bare string that could silently drift into the default branch.
 * Values are the wire strings the switch matches on.
 */
export const DELAY_REFUSAL = Object.freeze({
  DISABLED: 'disabled',
  TOO_EARLY: 'too-early',
  ESCALATED: 'escalated',
  ONCE: 'once',
  FIXED_HALF: 'fixed-half',
  DONE: 'done',
  ZERO: 'zero',
  NO_GROWTH: 'no-growth',
  NO_BASELINE: 'no-baseline',
  OVER_CEILING: 'over-ceiling',
  OVER_CEILING_PAST: 'over-ceiling-past',
})

/**
 * What `delay` says when it cannot schedule the next soft reminder. One home for the
 * wording, next to delayText: the reminder module decides when to refuse, this says how.
 */
export function delayRefusal(kind, info) {
  const d = info || {}
  switch (kind) {
    case DELAY_REFUSAL.DISABLED: return 'The plugin is disabled.'
    case DELAY_REFUSAL.TOO_EARLY: return 'No reminder has fired yet this cycle - keep working; when the soft reminder comes, answer it with fold or delay.'
    case DELAY_REFUSAL.ESCALATED: return 'The half-forced reminder has already fired for this cycle - fold now; scheduling is no longer available until after the next fold.'
    case DELAY_REFUSAL.ONCE: return 'You have already scheduled this cycle - the next reminder is fixed; fold now if the stage is finished.'
    case DELAY_REFUSAL.FIXED_HALF: return 'A fixed half-forced threshold is configured, so there is no soft reminder to schedule - fold now if the stage is done.'
    case DELAY_REFUSAL.DONE: return '100% means the stage is done - call fold now.'
    case DELAY_REFUSAL.ZERO: return '0% cannot project the stage length - give an estimate of 1-100, or fold if the stage is actually done.'
    case DELAY_REFUSAL.NO_GROWTH: return 'Nothing has accumulated since the last fold to project the stage - keep working.'
    case DELAY_REFUSAL.NO_BASELINE: return 'No growth baseline for this session yet.'
    case DELAY_REFUSAL.OVER_CEILING: return 'Projecting that share would put the next reminder at ~' + fmt(d.landing) + ' tokens - past the ~' + fmt(d.thresholdAbs) + '-token ceiling (the smaller of the forced-fold ' + d.forcePercent + '% and compaction-engine ' + d.enginePercent + '% of the ' + fmt(d.window) + '-token window). You are at ~' + fmt(d.currentAbs) + ' tokens in context (' + fmt(d.grown) + ' grown on a ' + fmt(d.baseline) + ' baseline), so report ' + d.minPercent + '%-99% of the big stage done (100% means the stage is finished - call fold instead); anything lower projects a longer stage. Split the work into a smaller stage and call delay again.'
    case DELAY_REFUSAL.OVER_CEILING_PAST: return 'The next reminder cannot be scheduled inside the ~' + fmt(d.thresholdAbs) + '-token ceiling (the smaller of the forced-fold ' + d.forcePercent + '% and compaction-engine ' + d.enginePercent + '% of the ' + fmt(d.window) + '-token window): you have already grown ~' + fmt(d.grown) + ' tokens on a ' + fmt(d.baseline) + ' baseline (~' + fmt(d.currentAbs) + ' tokens in context), and no completion share keeps the reminder before the ceiling. Fold now.'
    default: return 'delay cannot schedule right now.'
  }
}

/**
 * Chinese when the span itself is mostly Chinese; a note in the wrong language is
 * a tax on every later step. The kernel takes the language by name, because it
 * puts the word into "Write in {language}".
 */
export function detectLanguage(text) {
  const cjk = String(text || '').match(CJK)
  const latin = String(text || '').match(LATIN)
  const cjkCount = cjk ? cjk.length : 0
  const latinCount = latin ? latin.length : 0
  return cjkCount > 40 && cjkCount * 2 >= latinCount ? 'Chinese' : 'English'
}

/** A transaction identity the compaction events and the checkpoint note share. */
export function newCompactionId() {
  return 'adgc-' + randomUUID().replace(/-/g, '').slice(0, 20)
}

/**
 * The one English user message the idle-preheat timer puts into a quiet session.
 * It says two things, in order: the model may first save important work to a
 * file, then call the fold tool once with a focus of its own - and do nothing
 * else. No idle time or cache preface - the working model does not need them.
 */
export function renderIdlePreheat() {
  return 'You may first save important work to a file, then call the fold tool once with a focus you choose, and do nothing else.'
}
