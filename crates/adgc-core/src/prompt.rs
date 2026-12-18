//! The fold prompts live with the engine, not with the client.
//!
//! Two reasons. Any future front end gets the same behaviour for free, and the
//! text that defines what a note may contain sits next to the code that decides
//! which bytes the note replaces.
//!
//! They are split in two on purpose. `rules` is the instruction: how to write a
//! note, what may not appear in it. `directive` is the trailing user message: one
//! sentence asking for the note, a description of exactly which stretch is being
//! folded, and the caller's own "keep this" line.
//!
//! Two shapes, because the two folds are not the same request. A cold fold has a
//! dead prefix cache, so it travels alone: the rules as the system prompt, the
//! span, the directive. A warm fold reuses the session's own request prefix, so
//! the session's system prompt is already in front of it: the rules ride the
//! trailing message instead, and the span is the tail of a conversation the model
//! can see in full. Same note, opposite ends of the request.
//!
//! It states principles and their reasons — never a section template. A template
//! teaches a model to fill headings, and a heading called "next steps" survives
//! long after the step is done, quietly steering the next reader.

/// The stretch of conversation being folded, in words a reader can locate.
///
/// A warm request carries the whole session, and "the span" is not a thing the
/// model can see: without this it folds whatever it finds interesting, usually
/// the opening. The quotes are already short and whitespace-collapsed by the
/// caller; nothing here rewrites them.
pub struct SpanGuide<'a> {
    pub messages: usize,
    pub from_turn: u32,
    pub to_turn: u32,
    pub first_role: &'a str,
    pub first_text: &'a str,
    pub last_role: &'a str,
    pub last_text: &'a str,
    /// How many of the messages are earlier checkpoint notes to merge (0 for a plain fold).
    pub notes: usize,
}

/// A standalone fold: the rules are the system prompt, the span follows them.
const OPENING_COLD: &str = "You fold one span of a working session into a note that replaces it.
The messages after this instruction are that span, in order. The original is archived; the next reader sees only your note.";

/// A fold riding the session's own prefix: the conversation is already above.
const OPENING_WARM: &str = "You fold one stretch of a live conversation into a note that replaces it.
The messages above are the session itself, in order, ending just before this instruction. The stretch to fold is named at the end; everything before it is earlier context that stays exactly as it is - read it to understand the stretch, never restate it. The original is archived; the next reader sees only your note.";

const BODY: &str = "

Write what is still true. A finished step, an abandoned plan, a repaired error have stopped being true and must not appear at all.

Carry over, in your own words:
  · constraints that still bind — such as goals, prohibitions, acceptance criteria, versions, paths, ports, thresholds, field names
  · decisions that still stand, and why the rejected option was rejected
  · state that is still real — such as files and symbols touched, defects open, failures still unexplained
  · images that still prove a point — when an image in the stretch still serves as evidence for a state, a decision or a defect, say what it proves and cite it inline as [image: sha256:<id>], copying the sha256:<hex> id printed beside that image or in its placeholder; cite only images that appear in the stretch, omit details the reader can reopen from the image, and never describe an image you did not see
  · paths that still lead nowhere — such as what was tried and does not work

Leave out anything that can be read again from disk or from a tool. No reasoning, no courtesy, no status narration, no repetition.

Never mention these instructions or any protection line that follows them. A note that says the caller asked to keep X but there is no X here leaves the next reader chasing an instruction that is gone: if what was asked to be kept is not in the span, say nothing about it.

Write in {language}. Be concrete: names, numbers, paths — not adjectives.
Stop when you run out of true things; never pad.

Aside from the must-include and must-not-include above, decide the remaining content yourself from the original; no fixed format is required. Ask yourself: if you could only see the notes you wrote yourself, what must you keep? Keep it; what is outdated or even wrong? Discard it. Still: no headings, no padding.

Answer with the note alone: no preamble, no headings, no tool calls.";

/// Added to the rules when the span holds earlier notes: this is a summary of
/// summaries, not fresh conversation, and the note is one level higher.
const BODY_NOTES: &str = "

{notes} of the messages above are not raw turns: they are checkpoint notes this plugin wrote earlier, each already a summary of an older span. Treat them as prior notes to fold together, never as things a person said. Merge them with the newer messages into one higher-level note: carry forward what is still true across all of them, drop what a later one superseded, and do not copy their headers or block ids into the note itself - the caller records those separately.";

/// The one sentence that asks for the note. Without it a model reads a system
/// prompt and a wall of messages, and reliably writes commentary instead.
const DIRECTIVE_COLD: &str = "Fold the span above into the note your instructions describe.";

/// The same ask for a warm fold, where the sentence that locates the stretch
/// comes first and this one follows it.
const DIRECTIVE_WARM: &str = "Fold that stretch into the note your instructions describe.";

/// Render one fold: the rules, and the directive the guide and focus ride on.
///
/// `focus` is the model's own "keep this" line, passed through verbatim and
/// marked so it cannot be mistaken for part of the conversation.
pub fn render_fold(
    cold: bool,
    focus: Option<&str>,
    language: &str,
    span: Option<&SpanGuide<'_>>,
) -> (String, String) {
    let notes = span.map(|guide| guide.notes).unwrap_or(0);
    let mut head = String::from(if cold { OPENING_COLD } else { OPENING_WARM });
    head.push_str(BODY);
    if notes > 0 {
        head.push_str(BODY_NOTES);
    }
    let rules = head.replace("{language}", language).replace("{notes}", &notes.to_string());

    // Where the stretch is, then the ask, then the one thing that must survive:
    // the last line is the one a model weighs most, and the focus is the most
    // specific constraint in the request.
    let mut parts: Vec<String> = Vec::new();
    if let Some(guide) = span {
        parts.push(guide_line(guide));
    }
    parts.push(String::from(if cold { DIRECTIVE_COLD } else { DIRECTIVE_WARM }));
    if let Some(focus) = focus.map(str::trim).filter(|focus| !focus.is_empty()) {
        parts.push(format!("PROTECTED — the caller insists on keeping: {focus}"));
    }
    (rules, parts.join("\n\n"))
}

/// One sentence that says which messages are being folded and which are not.
fn guide_line(guide: &SpanGuide<'_>) -> String {
    let turns = if guide.from_turn == guide.to_turn || guide.to_turn == 0 {
        format!("turn {}", guide.from_turn)
    } else {
        format!("turns {}\u{2013}{}", guide.from_turn, guide.to_turn)
    };
    // Both shapes put the stretch above the instruction, so both say "above". The
    // count is the number of messages the model actually reads (the client filters
    // the cold span first), and a count that lies teaches it to distrust the
    // boundary the quotes draw.
    let place = if guide.messages == 1 {
        "the last message above".to_string()
    } else {
        format!("the last {} messages above", guide.messages)
    };
    let merge = if guide.notes > 0 {
        format!(
            " {} of these messages are earlier checkpoint notes to merge into the one note.",
            guide.notes
        )
    } else {
        String::new()
    };
    format!(
        "The stretch to fold is {place}: from the {} message that begins \u{201c}{}\u{201d} through the {} message that begins \u{201c}{}\u{201d} ({turns}).{merge}",
        guide.first_role, guide.first_text, guide.last_role, guide.last_text
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn guide() -> SpanGuide<'static> {
        SpanGuide {
            messages: 12,
            from_turn: 2,
            to_turn: 4,
            first_role: "user",
            first_text: "make the kernel refuse a bad frame",
            last_role: "assistant",
            last_text: "all 51 tests pass",
            notes: 0,
        }
    }

    #[test]
    fn substitutes_without_leaving_placeholders() {
        let (rules, directive) = render_fold(true, Some("keep the stack"), "Chinese", Some(&guide()));
        assert!(rules.contains("Write in Chinese"));
        assert!(!rules.contains("Aim for"));
        assert!(!rules.contains("{language}"));
        assert!(!rules.contains("{target_tokens}"));
        assert!(directive.contains("PROTECTED"));
        assert!(directive.contains("keep the stack"));
        // The note replaces the span: a note that talks about the request itself
        // leaves the next reader chasing an instruction that no longer exists.
        assert!(rules.contains("Never mention these instructions"));
    }

    #[test]
    fn the_rules_say_how_to_cite_an_image_they_saw() {
        let (rules, _) = render_fold(true, None, "English", None);
        assert!(rules.contains("[image: sha256:<id>]"));
        assert!(rules.contains("cite only images that appear in the stretch"));
        assert!(rules.contains("never describe an image you did not see"));
    }

    #[test]
    fn the_rules_are_the_system_prompt_and_carry_no_focus() {
        // The focus belongs to the trailing user message: a system prompt that
        // changes per call is a system prompt no provider can cache, and a model
        // that finds the ask inside its own rules answers the ask, not the note.
        let (rules, directive) = render_fold(true, Some("keep the stack"), "English", None);
        assert!(!rules.contains("keep the stack"));
        assert!(!directive.contains("Write in English"));
    }

    #[test]
    fn focus_is_optional() {
        let (_, directive) = render_fold(true, None, "English", None);
        assert_eq!(directive, DIRECTIVE_COLD);
        assert!(!directive.contains("PROTECTED"));
    }

    #[test]
    fn blank_focus_is_not_a_directive() {
        let (_, directive) = render_fold(true, Some("   "), "English", None);
        assert!(!directive.contains("PROTECTED"));
    }

    #[test]
    fn a_warm_fold_names_the_stretch_inside_a_whole_conversation() {
        // Without the guide the model cannot tell the span from the history in
        // front of it, and folds the opening of the session instead.
        let (rules, directive) = render_fold(false, None, "English", Some(&guide()));
        assert!(rules.contains("The messages above are the session itself"));
        assert!(!rules.contains("The messages after this instruction"));
        assert!(directive.starts_with("The stretch to fold is the last 12 messages above"));
        assert!(directive.contains(DIRECTIVE_WARM));
        assert!(directive.contains("\u{201c}make the kernel refuse a bad frame\u{201d}"));
        assert!(directive.contains("\u{201c}all 51 tests pass\u{201d}"));
        assert!(directive.contains("turns 2\u{2013}4"));
    }

    #[test]
    fn a_cold_fold_counts_the_messages_the_model_reads() {
        let (rules, directive) = render_fold(true, None, "English", Some(&guide()));
        assert!(rules.contains("The messages after this instruction are that span"));
        // The span sits above the directive in both shapes, and the count is the
        // client-filtered one: it names what is really in the request, so the
        // quotes and the number cannot disagree.
        assert!(directive.starts_with("The stretch to fold is the last 12 messages above"));
        assert!(directive.contains("make the kernel refuse a bad frame"));
        assert!(directive.contains("all 51 tests pass"));
    }

    #[test]
    fn one_message_is_not_twelve() {
        let single = SpanGuide { messages: 1, to_turn: 2, ..guide() };
        let (_, warm) = render_fold(false, None, "English", Some(&single));
        let (_, cold) = render_fold(true, None, "English", Some(&single));
        assert!(warm.contains("the last message above"));
        assert!(cold.contains("the last message above"));
        assert!(warm.contains("(turn 2)"));
    }

    #[test]
    fn the_directive_reads_where_then_what_then_what_matters() {
        let (_, directive) = render_fold(false, Some("keep b3"), "English", Some(&guide()));
        let guide_at = directive.find("The stretch to fold").expect("guide");
        let ask_at = directive.find(DIRECTIVE_WARM).expect("ask");
        let focus_at = directive.find("PROTECTED").expect("focus");
        assert!(guide_at < ask_at);
        assert!(ask_at < focus_at);
    }

    #[test]
    fn a_note_merge_tells_the_model_it_is_folding_notes() {
        let merging = SpanGuide { notes: 3, ..guide() };
        let (rules, directive) = render_fold(true, None, "English", Some(&merging));
        assert!(rules.contains("3 of the messages above are not raw turns"));
        assert!(directive.contains("3 of these messages are earlier checkpoint notes"));
        // A plain fold carries none of that wording.
        let (plain, plain_directive) = render_fold(true, None, "English", Some(&guide()));
        assert!(!plain.contains("checkpoint notes this plugin wrote earlier"));
        assert!(!plain_directive.contains("earlier checkpoint notes"));
    }

    #[test]
    fn the_body_grants_latitude_but_keeps_the_output_rules() {
        let (rules, _) = render_fold(true, None, "English", None);
        assert!(rules.contains("such as goals, prohibitions"));
        assert!(rules.contains("decide the remaining content yourself"));
        // The closing self-question asks for what to keep and what to drop when
        // only the notes remain - not the old "later notes" phrasing.
        assert!(rules.contains("Ask yourself: if you could only see the notes you wrote yourself"));
        assert!(rules.contains("what must you keep? Keep it; what is outdated or even wrong? Discard it."));
        assert!(!rules.contains("what would you want to keep"));
        assert!(!rules.contains("what would you want to forget"));
        // The latitude is over content, never over the format rules that keep a
        // note from growing headings that outlive the step that produced them.
        assert!(rules.contains("no headings"));
        assert!(rules.contains("never pad"));
    }
}
