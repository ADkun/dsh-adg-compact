/**
 * FoldRun's durable bracket, as one tested unit.
 *
 * A fold's four events are a platform contract (design.md R1 / I13-I15):
 * compaction/start -> compaction/summary -> user/message(surfaceOp:replace) ->
 * compaction/end, in order and adjacent. A summary with no start before it makes
 * the session log unloadable; a start with no end is the compaction lock. The
 * closing rule is the subtle part and worth isolating: any failure after start is
 * closed with an error-bearing end before the error is re-thrown, while a failure
 * to write the final end is only logged (the replacement already landed and the
 * fold is real). Keeping that rule in one function - and unit-testing it against a
 * fake session - lets the invariant be checked without staging a whole fold.
 *
 * It touches nothing but session.append, so it is pure orchestration: the caller
 * owns planning, summarising, archiving and the note; this owns writing the bracket.
 */

// These two mirror the entry module's module-private helpers (index.js) so this
// unit is self-contained and testable without importing the entry. They must stay
// in step: if either changes there, change it here too.
const message = (error) => (error && error.message ? String(error.message) : String(error))

/** Tag which stage of the fold an error belongs to, without changing its shape. */
function stageError(error, stage) {
  if (error && typeof error === 'object') error.foldStage = stage
  return error
}

export function appendFourEvents(session, params) {
  // log defaults to a no-op so the bracket is safe to unit-test alone; every
  // production caller passes the fold's real log.
  const {
    lifecycle, summary, note, noteMessage,
    firstSeq, lastSeq, shadowedSeqs, shadowedHeuristic,
    sourceCommandId, log = () => {},
  } = params

  // The start goes down before anything that can fail in the body above us is
  // committed; from here a dangling start would lock every later compaction, so
  // every exit path below must leave an end behind.
  const startEvent = session.append('compaction/start', lifecycle)
  let summarySeq
  let endSeq
  try {
    const summaryEvent = session.append('compaction/summary', {
      compactionId: lifecycle.compactionId,
      ...(sourceCommandId !== undefined ? { sourceCommandId } : {}),
      summary: [{ type: 'text', text: note }],
      shadowedRange: { start: firstSeq, end: lastSeq },
      shadowedSeqs,
      // The platform subtracts this from its own heuristic total, so it must be
      // the same estimator's price - not the routed one the model was billed (I17).
      shadowedTokenCount: shadowedHeuristic,
      provider: summary.provider,
      model: summary.model,
      maxTokens: summary.maxTokens,
      // The platform's own field for this request's cost. Without it the fold's
      // tokens are invisible in the UI and absent from the host's usage projection.
      ...(summary.usage ? { usage: summary.usage } : {}),
      rawOutput: [{ type: 'text', text: note }],
      llmStreamCall: true,
    })
    summarySeq = summaryEvent.seq
    session.append('user/message', noteMessage, {
      surfaceOp: { op: 'replace', startSeq: firstSeq, endSeq: lastSeq },
      sourceEventSeqs: [summaryEvent.seq, ...shadowedSeqs],
    })
  } catch (error) {
    // I15: one closing attempt. A dangling start would block every later compaction.
    try {
      session.append('compaction/end', { ...lifecycle, error: message(error) })
    } catch {
      // the log refused every write; nothing left to say
    }
    throw stageError(error, 'commit')
  }
  try {
    endSeq = session.append('compaction/end', lifecycle).seq
  } catch (error) {
    // The replacement already landed: the fold is real even if the closing marker
    // is missing, so this is reported and not thrown.
    log('folded, but the closing compaction/end could not be written: ' + message(error))
  }
  return { startEvent, summarySeq, endSeq }
}
