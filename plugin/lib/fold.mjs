/**
 * The words, and the surface as the planner sees it.
 *
 * Split by concern into three siblings and re-exported here, so every consumer
 * keeps importing from one place:
 *   - fold-surface   - reading the log: nodes, turn state, silence, plan shape
 *   - fold-transcript - the archived transcript and its image citations
 *   - fold-wording   - every line this plugin says in its own voice
 *
 * The public surface of this module is exactly these twenty-five names; the
 * split changes where they live, never what they are or what they say.
 */

export { readSurface, turnState, planTail, idleMinutes, planNodes, planPayload } from './fold-surface.mjs'

export { spanDocument, spanText, applyImageRefs, formatImageList, imagePlaceholder, filePlaceholder } from './fold-transcript.mjs'

export { formatStamp, renderNote, describeReason, renderHalfForcedNotice, renderHalfForcedFirst, renderForcedNotice, renderSoftNotice, delayText, DELAY_REFUSAL, delayRefusal, detectLanguage, newCompactionId, renderIdlePreheat } from './fold-wording.mjs'
