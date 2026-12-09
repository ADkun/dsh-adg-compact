//! Fold-range arithmetic and its guard rails.
//!
//! The model never chooses a range: it says "fold", and this module decides what
//! that can mean. A range that would rewrite an existing note, split a tool
//! call from its result, cover the system head, or reach into the protected
//! window is not clamped silently — the plan comes back with a reason instead.
//!
//! Two kinds of protection, and the difference matters:
//!
//! * A **soft window** of the newest messages. It is a courtesy to the work in
//!   progress, so a forced fold may drop it (`Limits::relax`).
//! * **Hard rules** that never move: the system head, developer messages, every
//!   note already written, and tool pairs. The goal - the user message the
//!   current turn is working on - is kept only while that turn is still open
//!   (`Tail::Open`); once the turn settles it is history like any other message.

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize, Default)]
pub struct Node {
    pub id: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub bytes: u64,
    #[serde(default)]
    pub tokens: Option<u64>,
    #[serde(default)]
    pub turn: u32,
    #[serde(default)]
    pub step: u32,
    /// Every call this node made. A parallel batch is one node and several calls,
    /// so the balance check has to see all of them.
    #[serde(default)]
    pub tool_calls: Vec<String>,
    #[serde(default)]
    pub tool_result: Option<String>,
    /// True for a checkpoint this plugin wrote earlier.
    #[serde(default)]
    pub checkpoint: bool,
    /// What wrote this message: "user", or the harness ("time-context",
    /// "runtime-context", "skill-catalog", ...). Empty when the caller did not say.
    #[serde(default)]
    pub source: String,
}

/// Which turn, if any, is still open. A fold removes settled history; it must
/// never fold away the task the fold is being asked inside of.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tail {
    /// This turn is open: its user goal stays verbatim.
    Open(u32),
    /// No turn is open: every message is settled and foldable.
    Settled,
    /// The caller did not say. Fall back to keeping the newest task message - the
    /// pre-turn-aware safe default.
    Unknown,
}

impl Default for Tail {
    fn default() -> Self {
        Tail::Unknown
    }
}

/// How much of the tail stays out of reach, and how big a fold has to be.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Soft: this many newest messages stay whole.
    pub protect_messages: u32,
    /// Below this the fold is not worth a model call.
    pub min_fold_tokens: u64,
    /// A forced fold drops the soft window: at the ceiling the choice is folding
    /// or overflowing.
    pub relax: bool,
    /// Fold the earlier checkpoint notes too. Set once the note zone has grown past
    /// its own threshold: the span then begins at the first note instead of after the
    /// last, so this one fold merges every prior note into a single higher-level note.
    pub merge_notes: bool,
    /// Whether a turn is still open, so the goal it protects is known.
    pub tail: Tail,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { protect_messages: 3, min_fold_tokens: 8_000, relax: false, merge_notes: false, tail: Tail::Unknown }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    /// Inclusive start index into the caller's node array.
    pub lower: usize,
    /// Exclusive end index.
    pub upper: usize,
    pub bytes: u64,
    pub tokens: u64,
    /// `None` means the range is executable.
    pub reason: Option<&'static str>,
}

fn refused(reason: &'static str) -> Plan {
    Plan { lower: 0, upper: 0, bytes: 0, tokens: 0, reason: Some(reason) }
}

fn size_of(node: &Node) -> u64 {
    node.tokens.unwrap_or(node.bytes / 4)
}

/// Where the soft window starts: the newest `protect_messages` messages.
///
/// Counting messages rather than tokens is deliberate. A token budget makes the
/// window shrink exactly when the newest message is huge — one 100 KB tool result
/// and the protection either swallows the whole session or switches itself off —
/// and nobody reading the settings can tell what they will get. A count is what
/// the person setting it can predict.
fn soft_start(nodes: &[Node], limits: &Limits) -> usize {
    nodes.len().saturating_sub(limits.protect_messages as usize)
}

/// The best legal range inside `[start, cap)`, or why there is none.
///
/// The walk forward, the stop before a system/developer message and the tool-pair
/// balance are the same wherever the range begins, so both candidate spans below
/// are shaped here.
fn fit(nodes: &[Node], start: usize, cap: usize, limits: &Limits) -> Plan {
    // A span may start at a user or an assistant message, never at a tool result
    // (its call would be outside).
    let mut lower = start;
    while lower < cap {
        match nodes.get(lower) {
            Some(node) if node.role == "user" && (!node.checkpoint || limits.merge_notes) => break,
            Some(node) if node.role == "assistant" => break,
            _ => lower += 1,
        }
    }
    if lower >= cap {
        return refused("nothing_foldable");
    }

    // A system or developer message is never rewritten: the system head belongs
    // to the platform, and a developer message records a tool-set change the
    // history is read through. The stretch stops before it; the caller retries
    // after it (best_in), so one wall does not condemn the whole turn.
    let mut upper = cap;
    if let Some((index, _)) = wall(nodes, lower, upper) {
        upper = index;
    }

    // A cut between a tool call and its result leaves the surface unbalanced, so
    // the range ends at the last boundary where every call is answered. This is
    // also why the soft window is a lower bound, not an exact token count.
    let mut open: Vec<&str> = Vec::new();
    let mut balanced = None;
    for (index, node) in nodes.iter().enumerate().take(upper).skip(lower) {
        for call in &node.tool_calls {
            open.push(call.as_str());
        }
        if let Some(result) = node.tool_result.as_deref() {
            match open.iter().position(|call| *call == result) {
                Some(at) => {
                    open.remove(at);
                }
                None => return refused("tool_pairing"),
            }
        }
        if open.is_empty() {
            balanced = Some(index + 1);
        }
    }
    let Some(upper) = balanced else {
        return refused("tool_pairing");
    };

    let span = nodes.get(lower..upper).unwrap_or(&[]);
    let bytes = span.iter().map(|node| node.bytes).sum();
    let tokens = span.iter().map(|node| size_of(node)).sum();
    let reason = if tokens < limits.min_fold_tokens { Some("too_small") } else { None };
    Plan { lower, upper, bytes, tokens, reason }
}

/// The first message inside [start, cap) that may never be folded.
fn wall(nodes: &[Node], start: usize, cap: usize) -> Option<(usize, &'static str)> {
    nodes
        .iter()
        .enumerate()
        .skip(start)
        .take(cap.saturating_sub(start))
        .find(|(_, node)| node.role == "system" || node.role == "developer")
        .map(|(index, _)| (index, "message"))
}

/// The best range in [start, cap), retrying past every wall it meets.
///
/// A single developer message in the middle of a long turn used to end the story:
/// everything after it was unreachable, so the stretch only ever grew while the
/// plugin kept saying "too small". The stretch after the wall is tried too now.
fn best_in(nodes: &[Node], start: usize, cap: usize, limits: &Limits) -> Plan {
    let mut best = refused("nothing_foldable");
    let mut from = start;
    while from < cap {
        let plan = fit(nodes, from, cap, limits);
        if plan.reason.is_none() {
            return plan;
        }
        // Keep the first real diagnosis: "a result has no call" is worth more to a
        // reader than "nothing here".
        if best.reason == Some("nothing_foldable") || plan.tokens > best.tokens {
            best = plan;
        }
        match wall(nodes, from, cap) {
            Some((index, _)) if index + 1 > from => from = index + 1,
            _ => break,
        }
    }
    best
}

/// A message the user actually sent. DSH stamps it `source.kind == "user"` (a
/// slash command carries the same kind); a log with no source at all counts too.
/// This is the one authoritative "the user asked for this" mark - every other
/// user-role message in a turn is either a delivered task or harness context.
fn is_real_user(node: &Node) -> bool {
    !node.checkpoint && node.role == "user" && matches!(node.source.as_str(), "" | "user")
}

/// A task delivered through a channel or relayed from a parent agent - a chat or
/// schedule firing, a skill invocation, the answer to a goal question, an
/// `agent-message`. The kinds were measured from real logs; a channel plugin may
/// contribute its own, but the core task kinds are all here. It is the goal only
/// when the turn has no real user message, so a later one can never fold the
/// request the user actually typed away.
fn is_delivered_task(node: &Node) -> bool {
    !node.checkpoint
        && node.role == "user"
        && matches!(
            node.source.as_str(),
            "bot" | "goal" | "user-question-reply" | "schedule" | "skill-invocation" | "agent-message"
        )
}

/// Every user-role message worth protecting as a task, including the harness
/// blocks a subagent session may carry its task in. `agent-instructions` and
/// `user-approval` sit below real and delivered tasks so a turn whose only
/// user-role messages are those still fails towards protecting something.
fn is_task_message(node: &Node) -> bool {
    is_real_user(node)
        || is_delivered_task(node)
        || (!node.checkpoint && node.role == "user" && matches!(node.source.as_str(), "user-approval" | "agent-instructions"))
}

/// Where the "goal" sits for a given tail state, if it is still protected.
/// `Settled` has no goal: the whole turn, conclusion included, is history.
///
/// The tiers matter: a real user message always wins, so a supplementary block
/// that arrives later in the same turn (pasted context, harness instructions)
/// can never fold the request away. Delivered tasks and then harness blocks are
/// fallbacks for turns that carry no message the user typed.
fn goal_index(nodes: &[Node], tail: Tail) -> Option<usize> {
    match tail {
        Tail::Settled => None,
        Tail::Open(open) => nodes
            .iter()
            .rposition(|node| node.turn == open && is_real_user(node))
            .or_else(|| nodes.iter().rposition(|node| node.turn == open && is_delivered_task(node)))
            .or_else(|| nodes.iter().rposition(|node| node.turn == open && is_task_message(node)))
            .or_else(|| nodes.iter().rposition(|node| node.turn == open && node.role == "user" && !node.checkpoint)),
        Tail::Unknown => nodes
            .iter()
            .rposition(is_real_user)
            .or_else(|| nodes.iter().rposition(is_delivered_task))
            .or_else(|| nodes.iter().rposition(is_task_message))
            .or_else(|| nodes.iter().rposition(|node| node.role == "user" && !node.checkpoint)),
    }
}

pub fn compute(nodes: &[Node], limits: &Limits) -> Plan {
    if nodes.is_empty() {
        return refused("empty");
    }
    // A note-zone merge is tried first, but only when it can fold *every* note at once.
    // Otherwise the ordinary single-level plan runs unchanged: a span bounded by the
    // newest goal cannot reach a note on the far side of that goal, and folding the one
    // it can reach would re-summarise a lone note forever without shrinking the zone.
    if limits.merge_notes {
        if let Some(plan) = merge_plan(nodes, limits) {
            return plan;
        }
        let plain = Limits { merge_notes: false, ..*limits };
        return compute_inner(nodes, &plain);
    }
    compute_inner(nodes, limits)
}

/// The merge plan, if this layout can fold every note into one span. `None` means
/// "fall back to ordinary planning": the newest real user goal sits between notes (no
/// contiguous span reaches the newer notes without eating the goal), the notes do not
/// all fall in one span, or the span would re-summarise a single lone note with nothing
/// newer around it - a loss of fidelity, not a merge.
fn merge_plan(nodes: &[Node], limits: &Limits) -> Option<Plan> {
    let checkpoints: Vec<usize> = nodes
        .iter()
        .enumerate()
        .filter(|(_, node)| node.checkpoint)
        .map(|(index, _)| index)
        .collect();
    let first = *checkpoints.first()?;
    let last = *checkpoints.last()?;
    let goal = goal_index(nodes, limits.tail);
    if let Some(goal) = goal {
        if first < goal && goal < last {
            return None;
        }
    }
    let plan = compute_inner(nodes, limits);
    if plan.reason.is_some() {
        return None;
    }
    let spanned = &nodes[plan.lower..plan.upper];
    let notes_in_span = spanned.iter().filter(|node| node.checkpoint).count();
    let raw_in_span = spanned.len() - notes_in_span;
    if notes_in_span != checkpoints.len() || (notes_in_span < 2 && raw_in_span == 0) {
        return None;
    }
    Some(plan)
}

fn compute_inner(nodes: &[Node], limits: &Limits) -> Plan {
    if nodes.is_empty() {
        return refused("empty");
    }
    // A single-level fold never rewrites a note: the cached prefix only grows if the
    // fold point only moves right, so the span begins after the last checkpoint. A
    // note-zone merge is the deliberate exception - the notes have grown past their
    // own threshold, so the span begins at the first one and folds them all together.
    let anchor = if limits.merge_notes {
        nodes.iter().position(|node| node.checkpoint).unwrap_or(0)
    } else {
        nodes
            .iter()
            .rposition(|node| node.checkpoint)
            .map(|index| index + 1)
            .unwrap_or(0)
    };
    if anchor >= nodes.len() {
        return refused("nothing_foldable");
    }

    // The newest user message is what the whole session is for; a fold that eats
    // it leaves the model working on a summary of its own instructions. But only a
    // message of the still-open turn is protected: a turn that has already ended is
    // settled history and may be folded. Protecting a finished turn's goal leaves its
    // resolution outside the span while the note (appended last) lands after it, which
    // reads as "done, yet the summary says not done".
    let goal = goal_index(nodes, limits.tail);

    let candidate = if limits.relax { nodes.len() } else { soft_start(nodes, limits) };

    // Two spans can shrink the context, and which one is right depends on where
    // the goal sits:
    //
    // * the older conversation *before* the goal, which is the ordinary case;
    // * the work *after* the goal, which is the only thing there is to fold when a
    //   single turn runs for dozens of steps - the goal itself stays verbatim, and
    //   the note lands behind it.
    // When the goal sits after the last note, the older span ends before it. When
    // it sits *before* the last note (a note written mid-turn), everything from the
    // note onwards is foldable again - otherwise a long single turn could be folded
    // exactly once.
    let cap_before = match goal {
        Some(goal) if goal >= anchor => goal.min(candidate),
        _ => candidate,
    };
    let before = best_in(nodes, anchor, cap_before, limits);
    let after = match goal {
        Some(goal) if goal >= anchor && goal + 1 < candidate => best_in(nodes, goal + 1, candidate, limits),
        _ => refused("nothing_foldable"),
    };

    let prefer = |plan: &Plan| plan.reason.is_none();
    if prefer(&before) {
        return before;
    }
    if prefer(&after) {
        return after;
    }
    // Neither is worth a model call: report the bigger one, so "short by N tokens"
    // tells the truth about the best opportunity there is. A tie goes to the
    // specific diagnosis - "a result has no call" is worth more to a reader than
    // "nothing here".
    if after.tokens > before.tokens {
        return after;
    }
    if after.tokens == before.tokens && before.reason == Some("nothing_foldable") {
        return after;
    }
    before
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(id: &str, turn: u32) -> Node {
        Node { id: id.to_string(), role: "user".into(), turn, bytes: 1000, ..Default::default() }
    }
    fn assistant(id: &str, turn: u32) -> Node {
        Node { id: id.to_string(), role: "assistant".into(), turn, bytes: 1000, ..Default::default() }
    }
    fn checkpoint(id: &str, turn: u32) -> Node {
        Node { id: id.to_string(), role: "user".into(), turn, bytes: 200, checkpoint: true, ..Default::default() }
    }
    fn call(id: &str, turn: u32, tool: &str) -> Node {
        let mut node = assistant(id, turn);
        node.tool_calls = vec![tool.into()];
        node
    }
    fn result(id: &str, turn: u32, tool: &str) -> Node {
        let mut node = Node { id: id.to_string(), role: "tool".into(), turn, bytes: 1000, ..Default::default() };
        node.tool_result = Some(tool.into());
        node
    }
    fn limits(protect_messages: u32, min_fold_tokens: u64) -> Limits {
        Limits { protect_messages, min_fold_tokens, ..Default::default() }
    }

    #[test]
    fn folds_everything_before_the_soft_window() {
        let nodes = vec![user("a", 1), assistant("b", 1), user("c", 2), assistant("d", 2), user("e", 3), assistant("f", 3)];
        let plan = compute(&nodes, &limits(2, 100));
        assert_eq!((plan.lower, plan.upper), (0, 4));
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn keeps_the_newest_user_message_out_of_the_span() {
        // One turn, many steps: the goal stays, the middle becomes foldable.
        let nodes = vec![user("goal", 1), assistant("b", 1), assistant("c", 1), assistant("d", 1), assistant("e", 1)];
        let plan = compute(&nodes, &limits(2, 100));
        assert_eq!((plan.lower, plan.upper), (1, 3));
    }

    #[test]
    fn a_single_turn_session_can_still_fold_after_its_goal() {
        // The shape that used to be unfoldable: 1 turn, 10 steps, 1 user message.
        let mut nodes = vec![user("goal", 1)];
        for index in 0..10 {
            nodes.push(assistant(&format!("a{index}"), 1));
        }
        let plan = compute(&nodes, &limits(3, 100));
        assert_eq!((plan.lower, plan.upper), (1, 8));
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn a_fat_tail_does_not_widen_the_window() {
        // Counting messages means a 90 KB result at the end costs exactly one slot,
        // not the whole session. It used to depend on where the byte budget landed.
        let mut nodes = vec![user("goal", 1)];
        for index in 0..5 {
            nodes.push(assistant(&format!("a{index}"), 1));
        }
        nodes[5].tokens = Some(90_000);
        let plan = compute(&nodes, &limits(1, 100));
        assert_eq!(plan.upper, nodes.len() - 1);
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn a_zero_window_means_no_message_protection() {
        // Zero is a real setting, not a typo: nothing but the goal is spared.
        let nodes = vec![user("goal", 1), assistant("b", 1), assistant("c", 1)];
        let plan = compute(&nodes, &limits(0, 100));
        assert_eq!((plan.lower, plan.upper), (1, 3));
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn a_finished_turn_is_folded_not_protected() {
        // The bug: a fold at the start of the next turn used to protect the
        // already-answered goal, so the span stopped before it and the note (appended
        // last) landed after the resolution, reading as stale. A settled tail folds it.
        let nodes = vec![user("goal", 1), assistant("answer", 1)];
        let plan = compute(&nodes, &Limits { tail: Tail::Settled, ..limits(0, 100) });
        assert_eq!((plan.lower, plan.upper), (0, 2));
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn an_open_turn_keeps_its_goal() {
        let nodes = vec![user("goal", 1), assistant("b", 1), assistant("c", 1)];
        let plan = compute(&nodes, &Limits { tail: Tail::Open(1), ..limits(0, 100) });
        assert_eq!((plan.lower, plan.upper), (1, 3));
    }

    #[test]
    fn an_open_turn_without_its_message_folds_everything() {
        // Turn 2 is open but its user message is not in the surface yet: there is no
        // goal to protect, so the settled history before it folds whole.
        let nodes = vec![user("goal", 1), assistant("answer", 1)];
        let plan = compute(&nodes, &Limits { tail: Tail::Open(2), ..limits(0, 100) });
        assert_eq!((plan.lower, plan.upper), (0, 2));
    }

    #[test]
    fn an_unknown_tail_still_protects_the_newest_user_message() {
        // Callers that cannot report turn state keep the old, safe behaviour.
        let nodes = vec![user("goal", 1), assistant("b", 1), assistant("c", 1)];
        let plan = compute(&nodes, &limits(0, 100));
        assert_eq!((plan.lower, plan.upper), (1, 3));
    }

    #[test]
    fn a_forced_fold_drops_the_soft_window_but_keeps_the_goal() {
        let nodes = vec![user("goal", 1), assistant("b", 1), assistant("c", 1), assistant("d", 1)];
        let plan = compute(&nodes, &Limits { relax: true, ..Default::default() });
        assert_eq!((plan.lower, plan.upper), (1, 4));
    }

    #[test]
    fn starts_after_the_last_checkpoint() {
        let nodes = vec![checkpoint("cp", 1), user("a", 2), assistant("b", 2), user("c", 3)];
        let plan = compute(&nodes, &limits(1, 100));
        assert_eq!((plan.lower, plan.upper), (1, 3));
    }

    #[test]
    fn refuses_when_only_the_goal_and_its_note_are_left() {
        let nodes = vec![user("goal", 1), assistant("b", 1)];
        assert_eq!(compute(&nodes, &limits(1, 100)).reason, Some("nothing_foldable"));
    }

    #[test]
    fn merges_every_note_when_asked() {
        // Two checkpoints with real turns between them, and a newer goal at the end.
        let nodes = vec![
            checkpoint("c1", 1),
            user("a", 2),
            assistant("b", 2),
            checkpoint("c2", 3),
            user("c", 4),
            assistant("d", 4),
            user("e", 5),
            assistant("f", 5),
        ];
        // Without the flag the span begins after the last note, as a single fold must.
        let single = compute(&nodes, &limits(1, 100));
        assert_eq!((single.lower, single.upper), (4, 6));
        // With the flag it begins at the first note and swallows them all.
        let mut wide = limits(1, 100);
        wide.merge_notes = true;
        let merged = compute(&nodes, &wide);
        assert_eq!((merged.lower, merged.upper), (0, 6));
    }

    #[test]
    fn refuses_small_ranges() {
        let nodes = vec![user("a", 1), assistant("b", 1), user("c", 2), assistant("d", 2), user("e", 3)];
        assert_eq!(compute(&nodes, &limits(1, 100_000)).reason, Some("too_small"));
    }

    #[test]
    fn stops_before_a_developer_message_instead_of_refusing() {
        let mut tool_update = Node { role: "developer".into(), turn: 1, bytes: 200, ..Default::default() };
        tool_update.kind = "developer/message".into();
        let nodes = vec![user("a", 1), assistant("b", 1), tool_update, user("c", 2), assistant("d", 2), assistant("e", 2)];
        let plan = compute(&nodes, &limits(1, 10));
        assert_eq!((plan.lower, plan.upper), (0, 2));
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn a_boundary_never_splits_a_tool_call_from_its_result() {
        let nodes = vec![
            user("goal", 1),
            call("c1", 1, "t1"),
            result("r1", 1, "t1"),
            call("c2", 1, "t2"),
            result("r2", 1, "t2"),
            call("c3", 1, "t3"),
            result("r3", 1, "t3"),
        ];
        let plan = compute(&nodes, &limits(1, 10));
        // The last call has no answer inside the range, so the cut backs off to
        // the end of the second pair.
        assert_eq!((plan.lower, plan.upper), (1, 5));
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn a_parallel_batch_counts_as_answered_only_together() {
        let mut batch = assistant("c1", 1);
        batch.tool_calls = vec!["t1".into(), "t2".into()];
        let nodes = vec![
            user("goal", 1),
            batch,
            result("r1", 1, "t1"),
            result("r2", 1, "t2"),
            call("c2", 1, "t3"),
        ];
        let plan = compute(&nodes, &limits(1, 10));
        // The last call has no result, so the range stops before it.
        assert_eq!((plan.lower, plan.upper), (1, 4));
    }

    #[test]
    fn refuses_when_a_result_has_no_call_inside_the_span() {
        let nodes = vec![
            user("goal", 1),
            assistant("b", 1),
            result("r1", 1, "t1"),
            assistant("c", 1),
            assistant("d", 1),
        ];
        assert_eq!(compute(&nodes, &limits(1, 10)).reason, Some("tool_pairing"));
    }

    #[test]
    fn the_same_span_shapes_itself_after_the_goal_when_nothing_older_is_worth_folding() {
        // One user message, then eight exchanges of real work: the prefix above the
        // goal is a couple of injections, the bulk sits after it.
        let mut nodes = vec![user("goal", 1)];
        for step in 0..8 {
            let mut call = assistant("a", 1);
            call.tokens = Some(1_500);
            call.tool_calls = vec![format!("t{step}")];
            nodes.push(call);
            let mut answer = result("r", 1, &format!("t{step}"));
            answer.tokens = Some(3_000);
            nodes.push(answer);
        }
        let plan = compute(&nodes, &limits(3, 8_000));
        // The goal stays verbatim; the note lands behind it and stops before the
        // newest three messages.
        assert_eq!(plan.lower, 1);
        // 17 nodes, a 3-message tail: the cap is 14, and the last boundary where
        // every call is answered is one earlier (the call at 13 has no result yet).
        assert_eq!(plan.upper, nodes.len() - 4);
        assert_eq!(plan.reason, None);
        assert!(plan.tokens >= 8_000);
    }

    #[test]
    fn the_older_conversation_wins_when_it_is_already_worth_folding() {
        let nodes = vec![
            user("old goal", 1),
            {
                let mut message = assistant("big", 1);
                message.tokens = Some(20_000);
                message
            },
            user("new goal", 2),
        ];
        let plan = compute(&nodes, &limits(1, 8_000));
        // The old turn is folded whole - an older user message may be folded; only
        // the newest one is sacred - and the work after the newest goal is empty.
        assert_eq!((plan.lower, plan.upper), (0, 2));
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn a_second_fold_after_a_mid_turn_note_still_has_something_to_fold() {
        // The note sits at 3, i.e. *after* the goal: on the next fold the old rule
        // (range ends before the goal) refused everything, so a single long turn
        // could be folded only once.
        let mut first = assistant("a1", 1);
        first.tool_calls = vec!["t0".into()];
        let mut second = assistant("a2", 1);
        second.tool_calls = vec!["t1".into()];
        let mut third = assistant("a3", 1);
        third.tool_calls = vec!["t2".into()];
        let big = |id: &str, result_of: &str| {
            let mut node = result(id, 1, result_of);
            node.tokens = Some(5_000);
            node
        };
        let mut note = user("note", 2);
        note.checkpoint = true;
        let nodes = vec![
            user("goal", 1),
            first,
            big("r0", "t0"),
            note,
            second,
            big("r1", "t1"),
            third,
            big("r2", "t2"),
        ];
        let plan = compute(&nodes, &limits(1, 4_000));
        assert_eq!((plan.lower, plan.upper), (4, 6));
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn a_synthetic_user_message_does_not_stand_in_for_the_goal() {
        // The harness appends user-role messages of its own. In a long session one
        // of those is the newest, and treating it as the goal folded the task away.
        let mut task = user("task", 1);
        task.source = "user".into();
        let mut work = assistant("a", 1);
        work.tokens = Some(30_000);
        let mut clock = user("clock", 1);
        clock.source = "time-context".into();
        clock.tokens = Some(10);
        let nodes = vec![task, work, clock];
        let plan = compute(&nodes, &limits(1, 8_000));
        // The span is the work, not the task: the time stamp is not the goal.
        assert_eq!((plan.lower, plan.upper), (1, 2));
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn a_wall_in_the_middle_only_splits_the_stretch() {
        let mut first = assistant("a1", 1);
        first.tool_calls = vec!["t0".into()];
        let mut small = result("r0", 1, "t0");
        small.tokens = Some(3_000);
        let mut toll = Node { id: "dev".into(), role: "developer".into(), bytes: 900, ..Default::default() };
        toll.tokens = Some(200);
        let mut nodes = vec![user("goal", 1), first, small, toll];
        for step in 0..10 {
            let mut call = assistant("b", 1);
            call.tool_calls = vec![format!("u{step}")];
            call.tokens = Some(1_000);
            nodes.push(call);
            let mut answer = result("q", 1, &format!("u{step}"));
            answer.tokens = Some(3_000);
            nodes.push(answer);
        }
        let plan = compute(&nodes, &limits(3, 8_000));
        // The first stretch is too small, so the planner tries again after the wall
        // instead of declaring the whole turn unfoldeable.
        assert_eq!(plan.lower, 4);
        assert_eq!(plan.reason, None);
        assert!(plan.tokens >= 8_000);
    }

    #[test]
    fn empty_surface_is_refused() {
        assert_eq!(compute(&[], &limits(1, 10)).reason, Some("empty"));
    }

    #[test]
    fn a_goal_between_notes_is_not_merged() {
        // Layout [c1, u, g, c2, x, y]: the newest real user goal g sits between two
        // notes, so no span bounded by g can reach c2. The merge must decline and fall
        // back to the ordinary plan, never fold the lone older note c1 all by itself.
        let mut c1 = checkpoint("c1", 1);
        c1.bytes = 2000; // big enough that folding it alone would otherwise succeed
        let nodes = vec![
            c1,
            user("u", 2),
            user("g", 3),
            checkpoint("c2", 3),
            assistant("x", 3),
            assistant("y", 3),
        ];
        let mut wide = limits(0, 100);
        wide.merge_notes = true;
        let merged = compute(&nodes, &wide);
        let plain = compute(&nodes, &limits(0, 100));
        assert_eq!(
            (merged.lower, merged.upper, merged.reason),
            (plain.lower, plain.upper, plain.reason)
        );
        assert_ne!(merged.lower, 0, "the lone older note was folded on its own");
    }

    #[test]
    fn a_lone_note_with_nothing_newer_is_not_merged() {
        // One note and no conversation around it: re-summarising it is not a merge.
        let mut only = checkpoint("c1", 1);
        only.bytes = 2000;
        let nodes = vec![only];
        let mut wide = limits(0, 100);
        wide.merge_notes = true;
        assert_eq!(compute(&nodes, &wide).reason, Some("nothing_foldable"));
    }

    #[test]
    fn one_note_plus_new_turns_still_merges() {
        // A single note followed by fresh conversation before the goal is a real fold,
        // not a lone-note re-summary, and is still allowed (no count limit).
        let mut only = checkpoint("c1", 1);
        only.bytes = 2000;
        let nodes = vec![only, user("u", 2), assistant("a", 2), user("g", 3)];
        let mut wide = limits(1, 100);
        wide.merge_notes = true;
        let plan = compute(&nodes, &wide);
        assert_eq!((plan.lower, plan.upper), (0, 3));
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn an_injected_block_in_the_same_turn_is_not_the_goal() {
        let mut inject = user("instr", 1);
        inject.source = "agent-instructions".into();
        let nodes = vec![user("request", 1), assistant("a", 1), inject, assistant("b", 1)];
        let plan = compute(&nodes, &Limits { tail: Tail::Open(1), ..limits(0, 100) });
        assert_eq!((plan.lower, plan.upper), (1, 4), "the request stays out, the injection may fold");
        assert_eq!(plan.reason, None);
    }

    #[test]
    fn a_delivered_task_is_the_goal_when_no_user_message_exists() {
        // A bot/schedule/skill turn carries its task in that source, not `user`;
        // with no real user message in the turn, the delivered task is the goal.
        for source in ["bot", "goal", "user-question-reply", "schedule", "skill-invocation"] {
            let mut request = user("request", 1);
            request.source = source.into();
            let mut inject = user("instr", 1);
            inject.source = "agent-instructions".into();
            let nodes = vec![request, assistant("a", 1), inject, assistant("b", 1)];
            let plan = compute(&nodes, &Limits { tail: Tail::Open(1), ..limits(0, 100) });
            assert_eq!((plan.lower, plan.upper), (1, 4), "{source} must be the goal, not the injected block");
        }
    }

    #[test]
    fn a_later_supplementary_context_never_steals_the_goal() {
        // Pasted context (insert-context) arriving after the user's question is
        // supplementary, not the request: the question stays the goal. This is a
        // forward guardrail - HEAD never folded it (insert-context was not a task
        // kind there), but the intermediate whitelist that put insert-context in the
        // goal tier did, so this test goes red against that regression.
        let mut paste = user("paste", 1);
        paste.source = "insert-context".into();
        let nodes = vec![user("task", 1), assistant("a", 1), paste, assistant("b", 1)];
        let plan = compute(&nodes, &Limits { tail: Tail::Open(1), ..limits(0, 100) });
        assert_eq!((plan.lower, plan.upper), (1, 4), "the typed request stays out of the span");
    }

    #[test]
    fn a_later_supplementary_context_never_steals_a_delivered_task() {
        // Same in a channel turn with no `user` message: the later paste is still
        // supplementary and must not outrank the delivered task.
        let mut task = user("task", 1);
        task.source = "bot".into();
        let mut paste = user("paste", 1);
        paste.source = "insert-context".into();
        let nodes = vec![task, assistant("a", 1), paste, assistant("b", 1)];
        let plan = compute(&nodes, &Limits { tail: Tail::Open(1), ..limits(0, 100) });
        assert_eq!((plan.lower, plan.upper), (1, 4), "the bot task stays out of the span");
    }

    #[test]
    fn an_agent_message_does_not_steal_the_goal_from_a_user_request() {
        let mut from_parent = user("parent", 1);
        from_parent.source = "agent-message".into();
        let nodes = vec![user("task", 1), assistant("a", 1), from_parent, assistant("b", 1)];
        let plan = compute(&nodes, &Limits { tail: Tail::Open(1), ..limits(0, 100) });
        assert_eq!((plan.lower, plan.upper), (1, 4), "the user's request stays out of the span");
    }

    #[test]
    fn a_settled_layout_merges_notes_across_an_answered_goal() {
        let nodes = vec![
            checkpoint("c1", 1),
            user("u", 2),
            assistant("a2", 2),
            checkpoint("c2", 3),
            assistant("a3", 3),
            assistant("a4", 3),
        ];
        let mut wide = limits(0, 100);
        wide.merge_notes = true;
        wide.tail = Tail::Settled;
        let plan = compute(&nodes, &wide);
        assert_eq!((plan.lower, plan.upper), (0, 6));
    }
}
