/**
 * The fold door: the one seam every fold in this plugin passes through.
 *
 * A fold can start from seven places - the `fold` tool, `/hotfold`, `/coldfold`,
 * the forced guard, the cold guard, the direct idle preheat and the platform's
 * compaction engine. Each of them used to hold its own lock, spell out foldSpan's
 * sixteen arguments, and remember on its own to reset the reminder and report to
 * the idle preheat: three locks, five copies of the assembly, three copies of the
 * reset. The door owns those three things once, and a caller says only which fold
 * it wants.
 *
 * What the door does not own stays with the caller: when a fold is worth starting
 * (the share threshold, the idle minutes), the turn that ends after a preheat fold
 * (the tool's exec), and every message word and log line.
 *
 * One lock per session. A second caller that arrives while a fold is in flight gets
 * `{ status: 'busy' }` and decides what to say about it. See docs/design.md.
 */
const message = (error) => (error && error.message ? String(error.message) : String(error))

/**
 * Build the door. Every dependency is handed in, so the module creates nothing and
 * a test can hand it fakes.
 */
export function createFoldDoor({ foldSpan, cfg, kernel, meter, llm, news, stats, store, imagePath, filePath, reminder, idleFold, log }) {
  // Keyed by the session object, the way the fold commands and the direct preheat
  // always keyed it: one Session instance is one conversation.
  const folding = new Set()
  return {
    /**
     * Fold this session, or answer `busy` when a fold is already in flight.
     *
     * `options` uses foldSpan's own names - focus, signal, relax, cold, range,
     * sourceCommandId - so there is no second vocabulary, plus `report`, which says
     * whose idle preheat attempt this fold may settle: 'fold' for an ordinary fold,
     * 'direct' for the direct launcher's own preheat, 'none' for the forced and
     * cold guards, which never reported.
     */
    async fold(session, options = {}) {
      if (folding.has(session)) return { status: 'busy' }
      folding.add(session)
      const { focus, signal, relax = false, cold = false, range = null, sourceCommandId, report = 'fold' } = options
      try {
        let result
        try {
          result = await foldSpan({ session, kernel, meter: meter(), llm: llm(), cfg, focus, relax, cold, range, sourceCommandId, signal, log, news, stats, store, imagePath, filePath })
        } catch (error) {
          if (report !== 'none') idleFold.afterFoldError(session, error, report === 'direct')
          throw error
        }
        // Any fold re-anchors the growth baseline and clears the soft-reminder
        // state: the reminder module's one reset path.
        if (result.status === 'folded') await reminder.reset(session)
        if (report !== 'none') {
          try { await idleFold.afterFold(session, result, report === 'direct') } catch (error) { log('idle preheat report skipped: ' + message(error)) }
        }
        return result
      } finally {
        folding.delete(session)
      }
    },
  }
}
