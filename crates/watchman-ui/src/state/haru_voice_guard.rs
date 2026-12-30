//! Haru hands-free voice guard helpers (`haruVoiceFilter.ts` 1:1 parity + ambient chatter protection).
//! Kept in a dedicated module so `composer_voice.rs` stays well below 2,000 lines.

#![forbid(unsafe_code)]

const EXPLICIT_REQUEST_PREFIXES: &[&str] = &[
    "can you ",
    "could you ",
    "would you ",
    "will you ",
    "please ",
    "tell me ",
    "show me ",
    "give me ",
    "help me ",
    "explain ",
    "summarize ",
    "compare ",
    "translate ",
    "calculate ",
    "define ",
    "list ",
    "check ",
    "find ",
    "search ",
    "look up ",
    "remind me ",
    "schedule ",
    "open ",
    "close ",
    "play ",
    "watch ",
    "create ",
    "make ",
    "build ",
    "write ",
    "draft ",
    "read ",
    "run ",
    "fix ",
    "update ",
    "add ",
    "remove ",
    "delete ",
    "what ",
    "what's ",
    "whats ",
    "who ",
    "who's ",
    "when ",
    "when's ",
    "where ",
    "where's ",
    "why ",
    "how ",
    "how's ",
    "which ",
    "any updates",
    "status update",
    "latest update",
    "weather",
    "news",
    "price of ",
    "stock of ",
    "option a",
    "option b",
    "option c",
    "option d",
];

/// Keywords indicating the owner asked Uma to run a personal assistant tool rather than chatter.
/// Topic: haru voice guard
const PERSONAL_TOOL_CUES: &[&str] = &[
    "weather",
    "forecast",
    "temperature",
    "calendar",
    "schedule",
    "meeting",
    "meetings",
    "email",
    "emails",
    "inbox",
    "mail",
    "whatsapp",
    "github",
    "pull request",
    "pull requests",
    "issue",
    "issues",
    "commit",
    "commits",
    "tweet",
    "tweets",
    "linkedin",
    "instagram",
    "facebook",
    "stock",
    "stocks",
    "market",
    "markets",
    "crypto",
    "bitcoin",
    "news",
    "headline",
    "headlines",
    "joke",
    "jokes",
    "research",
    "document",
    "documents",
    "report",
    "reports",
    "summary",
    "briefing",
];

/// Conversational phrases treated as ambient room chatter and ignored in hands-free mode.
/// Topic: haru voice guard
const AMBIENT_CHATTER_FRAGMENTS: &[&str] = &[
    "more like",
    "coffee with",
    "lunch with",
    "dinner with",
    "drinks with",
    "hang out with",
    "she said",
    "he said",
    "they said",
    "tell him",
    "tell her",
    "ask him",
    "ask her",
    "did you see",
    "look at that",
    "look at this guy",
    "over there",
    "right behind",
    "on the table",
    "in the kitchen",
    "in the car",
    "at the store",
    "what did she",
    "what did he",
    "no way",
    "are you serious",
    "just kidding",
    "hold on a sec",
    "wait a second",
    "one second",
    "be right back",
    "excuse me",
    "bless you",
];

/// Normalizes spoken STT text to lowercase space-separated words, unifying curly apostrophes
/// and stripping surrounding punctuation so prefixes and cues match on whole-word boundaries.
/// Topic: haru voice guard
fn normalize_voice_words(text: &str) -> Vec<String> {
    let unified = text.replace(['\u{2019}', '\u{2018}', '\u{02BC}'], "'");
    unified
        .split(|c: char| !(c.is_alphanumeric() || c == '\''))
        .filter_map(|w| {
            let trimmed = w.trim_matches('\'').to_lowercase();
            (!trimmed.is_empty()).then_some(trimmed)
        })
        .collect()
}

/// Returns true when `tokens` contains all words of `phrase` consecutively on whole-word boundaries.
/// Topic: haru voice guard
fn contains_whole_phrase(tokens: &[String], phrase: &str) -> bool {
    let needle: Vec<&str> = phrase.split_whitespace().collect();
    if needle.is_empty() || needle.len() > tokens.len() {
        return false;
    }
    tokens
        .windows(needle.len())
        .any(|win| win.iter().zip(needle.iter()).all(|(a, b)| a == b))
}

/// True when the spoken utterance begins with a recognized AI request/command prefix
/// (ignoring bare trailing `?` so overheard rhetorical questions never bypass ambient hold).
/// Topic: haru voice guard
pub fn has_explicit_ai_request_prefix(draft: &str) -> bool {
    let trimmed = draft.trim();
    if trimmed.is_empty() {
        return false;
    }
    let words = normalize_voice_words(trimmed);
    if words.is_empty() {
        return false;
    }
    let start_idx = if matches!(
        words[0].as_str(),
        "also" | "then" | "now" | "next" | "so" | "and"
    ) && words.len() > 1
    {
        1
    } else {
        0
    };
    let tail = &words[start_idx..];
    EXPLICIT_REQUEST_PREFIXES.iter().any(|p| {
        let p_words: Vec<&str> = p.split_whitespace().collect();
        !p_words.is_empty()
            && tail.len() >= p_words.len()
            && tail
                .iter()
                .zip(p_words.iter())
                .all(|(a, b)| a == b)
    })
}

/// True when the spoken utterance is clearly an explicit question, request, or command for AI,
/// tolerating STT punctuation/curly apostrophes while matching prefixes on word boundaries.
/// Topic: haru voice guard
pub fn has_explicit_ai_request_cue(draft: &str) -> bool {
    let trimmed = draft.trim();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.ends_with('?') {
        return true;
    }
    has_explicit_ai_request_prefix(trimmed)
}

/// True when the spoken utterance invokes a live Watchman personal tool on whole-word boundaries.
/// Topic: haru voice guard
pub fn has_personal_tool_cue(draft: &str) -> bool {
    let tokens = normalize_voice_words(draft);
    PERSONAL_TOOL_CUES
        .iter()
        .any(|c| contains_whole_phrase(&tokens, c))
}

/// True when the utterance resembles overheard room chatter or a casual off-mic fragment
/// on whole-word boundaries.
/// Topic: haru voice guard
pub fn has_ambient_chatter_fragment(draft: &str) -> bool {
    let tokens = normalize_voice_words(draft);
    AMBIENT_CHATTER_FRAGMENTS
        .iter()
        .any(|p| contains_whole_phrase(&tokens, p))
}

/// Evaluates whether an utterance should be HELD in the composer when Stage 3 Haru LLM is
/// unavailable, skipped, or timed out (instead of blindly blasting garbage voice to an agent!).
/// Checks ambient chatter before loose overlap/tool fallbacks so overheard remarks stay held.
/// Topic: haru voice guard
pub fn fallback_hold_label_when_stage3_unavailable(
    draft: &str,
    is_workspace_session: bool,
    has_phone: bool,
    has_side: bool,
    has_work: bool,
    overlap: usize,
) -> Option<&'static str> {
    if has_phone {
        return Some("Held — sounds like a phone call");
    }
    if has_side {
        return Some("Held — sounds like a side conversation");
    }
    let has_prefix = has_explicit_ai_request_prefix(draft);
    let has_explicit = has_explicit_ai_request_cue(draft);
    let has_ambient = has_ambient_chatter_fragment(draft);
    // When ambient chatter is present (e.g. overheard "Are you serious?"), bare terminal `?`
    // must NOT bypass the hold; require a recognized AI request prefix instead.
    let explicit_allowed = if has_ambient { has_prefix } else { has_explicit };
    if has_ambient && !has_work && !explicit_allowed {
        return Some("Held — sounds like a side conversation");
    }
    if has_work {
        return None;
    }
    // On coding/orchestrator sessions, require an explicit request or non-ambient topic overlap
    // when Stage 3 could not verify the draft (tool nouns in casual remarks must not bypass hold).
    if is_workspace_session {
        if explicit_allowed || (overlap >= 1 && !has_ambient) {
            return None;
        }
        return Some("Held — ambient or unclear voice (say 'send' or 'clear')");
    }
    if has_ambient {
        return Some("Held — sounds like a side conversation");
    }
    None
}

/// Result of running off-thread Haru intake for a regular non-orchestrator Session turn.
///
/// Topic: session haru intake
pub(crate) enum SessionIntakeOutcome {
    DirectAnswer { text: String, model: String },
    Envelope(Option<String>),
}

/// Runs off-thread Haru intake for a regular non-orchestrator Session turn,
/// never letting Haru `DirectAnswer` bypass `research_on` or `planning`.
///
/// Topic: session haru intake
pub(crate) fn run_session_haru_intake(
    session_id: &str,
    cwd: &str,
    user_prompt: &str,
    planning: bool,
    research_on: bool,
) -> SessionIntakeOutcome {
    if planning {
        return SessionIntakeOutcome::Envelope(None);
    }
    let Some(res) = watchman_engine::request_haru_intake(session_id, cwd, user_prompt, false) else {
        return SessionIntakeOutcome::Envelope(None);
    };
    if !research_on
        && res.route == "answer_directly"
        && let Some(ans) = res
            .direct_answer
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    {
        let model = res.model.unwrap_or_else(|| "Haru".into());
        let formatted = watchman_engine::format_direct_answer_message(ans, &model);
        watchman_engine::app_log_line(
            "session.haru.direct",
            &format!("sid={session_id} model={model} chars={}", formatted.len()),
        );
        return SessionIntakeOutcome::DirectAnswer {
            text: formatted,
            model,
        };
    }
    if res.route != "passthrough"
        && let Some(ref pkt) = res.packet
    {
        return SessionIntakeOutcome::Envelope(Some(watchman_engine::format_intake_envelope(
            pkt,
            user_prompt,
        )));
    }
    SessionIntakeOutcome::Envelope(None)
}

/// Returns the last `Topic:` stated by the assistant in this Session (for Incode continuation hint).
///
/// Topic: session haru intake
pub(crate) fn last_session_reply_topic(sess: &super::SessionRecord) -> Option<String> {
    sess.turns
        .iter()
        .rev()
        .filter(|t| !t.assistant_markdown.trim().is_empty())
        .find_map(|t| watchman_engine::reply_topic(&t.assistant_markdown))
}

/// Syncs Haru compact state off-thread after a Session turn settles (`250ms` timeout, fail-soft).
pub(crate) fn spawn_session_compact_state_sync(
    session_id: String,
    cwd: String,
    reply_raw: String,
    edited_files: Vec<String>,
) {
    if session_id.trim().is_empty() {
        return;
    }
    std::thread::spawn(move || {
        let topic = watchman_engine::reply_topic(&reply_raw);
        let clean = watchman_engine::without_reply_topic(&reply_raw, false);
        let summary: String = clean
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(380)
            .collect();
        let _ = watchman_engine::update_haru_compact_state(
            &session_id,
            &cwd,
            topic.as_deref(),
            (!summary.is_empty()).then_some(summary.as_str()),
            &edited_files,
        );
    });
}

/// Runs `<1ms` deterministic reply quality judge (`replyQualityJudge.ts`) on a settled UMA Chat
/// turn and posts fire-and-forget telemetry to Inagent's Heartbeat Reply-Judge
/// (`POST /v1/personal/judge/record`).
#[allow(clippy::too_many_arguments)]
pub fn run_post_reply_judge(
    question: &str,
    reply: &str,
    mode: &str,
    had_live_data: bool,
    whiteboard_requested: bool,
    whiteboard_ok_count: usize,
    whiteboard_failed: bool,
    has_missing_dna_task: bool,
) {
    let verdict = watchman_engine::judge_chat_reply(&watchman_engine::ReplyJudgeInput {
        question,
        reply,
        chat_window: true,
        whiteboard_requested,
        whiteboard_calls_executed: whiteboard_ok_count,
        whiteboard_failed,
        has_live_data: had_live_data,
        has_missing_dna_task,
    });
    let issue_lines: Vec<String> = verdict
        .issues
        .iter()
        .map(|i| format!("{}: {}", i.code, i.detail))
        .collect();
    watchman_engine::record_reply_judge_turn_async(
        question.to_string(),
        reply.to_string(),
        mode.to_string(),
        issue_lines,
        false,
        had_live_data,
        whiteboard_ok_count > 0,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holds_ambient_room_chatter_like_coffee_with_girls() {
        let label_ws = fallback_hold_label_when_stage3_unavailable(
            "More like coffee with a girls.",
            true,
            false,
            false,
            false,
            0,
        );
        assert!(label_ws.is_some(), "workspace must hold ambient chatter");

        let label_chat = fallback_hold_label_when_stage3_unavailable(
            "More like coffee with a girls.",
            false,
            false,
            false,
            false,
            0,
        );
        assert!(label_chat.is_some(), "chat must hold overheard ambient fragment");
    }

    #[test]
    fn allows_legitimate_questions_tools_and_coding_requests() {
        assert!(
            fallback_hold_label_when_stage3_unavailable(
                "Can you fix the build error in orchestrator?",
                true,
                false,
                false,
                true,
                0,
            )
            .is_none()
        );
        assert!(
            fallback_hold_label_when_stage3_unavailable(
                "What is the weather in Austin today?",
                false,
                false,
                false,
                false,
                0,
            )
            .is_none()
        );
        assert!(
            fallback_hold_label_when_stage3_unavailable(
                "Tell me a quick joke",
                false,
                false,
                false,
                false,
                0,
            )
            .is_none()
        );
    }

    #[test]
    fn voice_echo_and_send_phrase_boundaries_hold() {
        use super::super::composer_voice::{is_voice_echo, strip_send_phrase};
        let said = "I updated the database migration script and verified every unit test.";
        let saying = "Okay, let me find that for you.";
        assert!(is_voice_echo("Okay", said, saying));
        assert!(!is_voice_echo("deploy", said, saying));
        assert!(is_voice_echo("updated the database migration script", said, saying));
        assert!(is_voice_echo("blah database migration whatever foo", said, saying));
        assert!(!is_voice_echo("Please open the settings page and check notifications", said, saying));
        assert_eq!(strip_send_phrase("start over"), ("start over".into(), false));
        assert_eq!(strip_send_phrase("let's go"), ("let's go".into(), false));
        assert_eq!(strip_send_phrase("ready to send"), ("ready to send".into(), false));
        assert_eq!(strip_send_phrase("Fix the build. Go."), ("Fix the build.".into(), true));
        assert_eq!(strip_send_phrase("fix the build send"), ("fix the build".into(), true));
        assert_eq!(strip_send_phrase("Sand."), ("".into(), true));
    }

    /// Verifies whole-word cue matching, STT punctuation/curly apostrophes, and ambient hold precedence.
    /// Topic: tests
    #[test]
    fn voice_guard_enforces_word_boundaries_punctuation_and_ambient_precedence() {
        assert!(!has_personal_tool_cue("Grab a tissue at the supermarket"));
        assert!(!has_personal_tool_cue("The committee watched a documentary"));
        assert!(has_personal_tool_cue("Check my emails and pull requests"));
        assert!(!has_ambient_chatter_fragment("Update the said struct and task her"));
        assert!(has_ambient_chatter_fragment("He said the migration failed"));

        assert!(has_explicit_ai_request_cue("Also, fix the build."));
        assert!(has_explicit_ai_request_cue("What\u{2019}s broken."));
        assert!(has_explicit_ai_request_cue("Summarize."));
        assert!(!has_explicit_ai_request_cue("Newspaper on the desk"));

        assert!(
            fallback_hold_label_when_stage3_unavailable(
                "He said the migration failed",
                true,
                false,
                false,
                false,
                1,
            )
            .is_some()
        );
        // Overheard ambient utterance ending in `?` must stay held, while an explicit prefix passes.
        assert!(
            fallback_hold_label_when_stage3_unavailable(
                "Are you serious?",
                true,
                false,
                false,
                false,
                0,
            )
            .is_some()
        );
        assert!(
            fallback_hold_label_when_stage3_unavailable(
                "Can you fix the build?",
                true,
                false,
                false,
                false,
                0,
            )
            .is_none()
        );
    }
}
