//! Pure-Rust voice command fuzzy matcher, multi-accent normalizer, `"What you can say"` guide,
//! live mid-task work narration helpers (`workNarration.ts` 1:1), Haru held-draft voice
//! confirmation parser, and question-intent detector (`ExpressiveBlobAvatar.tsx`).

#![deny(unsafe_code)]

use std::collections::HashSet;

use super::voice_teach::{VOICE_COMMAND_DEFS, normalise_voice_phrase};

const MAX_RECENT_USER_TURNS: usize = 4;

/// Likeness threshold for fuzzy multi-word voice command matching (`voiceCommands.ts::NEAR_MATCH`).
pub const NEAR_MATCH: f32 = 0.6;
const NEAR_EXTRA_WORDS: usize = 2;

/// Exact spoken confirmation prompt when Haru holds a draft (`VoiceButton.tsx`).
pub const HARU_HOLD_CONFIRM_PROMPT: &str = "Should I send that, or clear it?";

/// Standalone aliases for `/btw` (`chat` mode) from `voiceCommands.ts::STANDALONE_BTW_ALIASES`.
const STANDALONE_BTW_ALIASES: &[&str] = &[
    "buy the way",
    "bye the way",
    "bi the way",
    "b t w",
    "btw mode",
    "by the way mode",
    "buy the way mode",
];

/// Exact 1:1 `workNarration.ts:46-61`: prompt tail added when Hands-Free + "Explain work live" is ON.
pub fn live_narration_turn_block() -> String {
    [
        "",
        "",
        "<voice_live_narration>",
        "Hands-free voice mode is active with live explanation on. Teach the user like a friendly senior engineer guiding an attentive student: between tool batches, write 2 to 3 clear spoken sentences naming the exact function, component, or command you are working on, explaining WHAT it does, and explaining WHY it matters (for example, how a new check prevents a security breach, race condition, or regression, or what a specific test command is proving). Never say vague filler like 'I am running a command' or 'editing files' without saying WHICH command or function and WHY. Plain spoken English only: no markdown, code blocks, full paths, or bullet lists.",
        "</voice_live_narration>",
    ]
    .join("\n")
}

fn explain_command_detail(raw: &str) -> Option<(String, &'static str)> {
    let clean: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return None;
    }
    let low = clean.to_ascii_lowercase();
    if low.contains("vitest")
        || low.contains("jest")
        || low.contains("pytest")
        || low.contains("cargo test")
        || low.contains("npm test")
        || low.contains("pnpm test")
    {
        let runner = if low.contains("vitest") {
            "Vitest"
        } else if low.contains("cargo test") {
            "Cargo test"
        } else if low.contains("pytest") {
            "Pytest"
        } else {
            "the test suite"
        };
        return Some((
            format!("running {runner}"),
            "to prove the new logic handles edge cases without breaking existing behavior",
        ));
    }
    if low.contains("tsc")
        || low.contains("typecheck")
        || low.contains("mypy")
        || low.contains("pyright")
        || low.contains("cargo check")
    {
        let checker = if low.contains("cargo check") {
            "Cargo check"
        } else if low.contains("tsc") {
            "TypeScript type checking"
        } else {
            "static type checking"
        };
        return Some((
            format!("running {checker}"),
            "to catch any mismatched types or broken imports before runtime",
        ));
    }
    if low.contains("eslint")
        || low.contains("clippy")
        || low.contains("ruff")
        || low.contains("biome")
        || low.contains("lint")
    {
        return Some((
            "running the linter".into(),
            "to catch code-quality issues, unsafe patterns, and unused code early",
        ));
    }
    if low.contains("vite build")
        || low.contains("npm run build")
        || low.contains("cargo build")
        || low.contains("next build")
        || low.contains("tauri build")
    {
        return Some((
            "running a production build".into(),
            "to make sure everything compiles and bundles cleanly",
        ));
    }
    if low.contains("git diff") || low.contains("git status") || low.contains("git log") {
        let what = if low.contains("diff") {
            "inspecting git diff"
        } else if low.contains("log") {
            "inspecting git history"
        } else {
            "inspecting git status"
        };
        return Some((
            what.into(),
            "to double-check exactly what changed before moving forward",
        ));
    }
    let short_cmd: String = clean
        .split([';', '&', '|'])
        .next()
        .unwrap_or("")
        .trim()
        .chars()
        .take(60)
        .collect();
    if short_cmd.is_empty()
        || matches!(
            short_cmd.to_ascii_lowercase().as_str(),
            "command" | "shell" | "bash" | "run" | "exec"
        )
    {
        return None;
    }
    Some((
        format!("running {short_cmd}"),
        "to verify this step against the live workspace",
    ))
}

fn short_target_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let base = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed).trim();
    base.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Deterministic fallback live-narration sentence (`workNarration.ts::fallbackNarrationLine`).
pub fn fallback_narration_line(tool_name: &str, summary: &str) -> String {
    let tool_low = tool_name.trim().to_ascii_lowercase();
    let clean_sum: String = summary.split_whitespace().collect::<Vec<_>>().join(" ");
    let cmd_hint = explain_command_detail(&clean_sum);
    let looks_like_file = clean_sum.contains('.')
        && !clean_sum.contains(' ')
        && clean_sum.len() <= 140;
    let target = if looks_like_file {
        short_target_name(&clean_sum)
    } else {
        String::new()
    };

    if tool_low.contains("edit")
        || tool_low.contains("write")
        || tool_low.contains("patch")
        || tool_low.contains("replace")
    {
        if !target.is_empty() {
            return format!("I'm updating {target} right now to wire in this change.");
        }
        return "I'm editing the code files right now.".into();
    }
    if tool_low.contains("test") || clean_sum.to_ascii_lowercase().contains("test") {
        if !target.is_empty() {
            return format!("I'm running tests on {target} to verify the behavior.");
        }
        if let Some((what, why)) = cmd_hint {
            return format!("I'm {what} {why}.");
        }
        return "I'm running the tests to verify the changes.".into();
    }
    if tool_low.contains("read") || tool_low.contains("view") || tool_low.contains("open") {
        if !target.is_empty() {
            return format!("I'm reading {target} to see how the parts connect.");
        }
        return "I'm reading through the code to check how everything connects.".into();
    }
    if tool_low.contains("search")
        || tool_low.contains("grep")
        || tool_low.contains("find")
        || tool_low.contains("glob")
    {
        if !clean_sum.is_empty() {
            let snippet: String = clean_sum.chars().take(50).collect();
            return format!(
                "I'm searching the codebase for {snippet} to see everywhere this connects."
            );
        }
        return "I'm searching the codebase to locate where this connects.".into();
    }
    if tool_low.contains("web") || tool_low.contains("fetch") || tool_low.contains("browse") {
        return "I'm looking up documentation online for this piece.".into();
    }
    if tool_low.contains("agent") || tool_low.contains("subagent") || tool_low.contains("worker") {
        return "A helper agent is working on part of this task in parallel.".into();
    }
    if let Some((what, why)) = cmd_hint {
        return format!("I'm {what} {why}.");
    }
    if !target.is_empty() {
        return format!("I'm working on {target} right now.");
    }
    "Still working through the steps on this task.".into()
}

/// Multi-accent phrase & word normalizer for voice commands (`accentNormalizer.ts`).
pub fn normalize_accent_voice_text(text: &str) -> String {
    let mut s = normalise_voice_phrase(text);
    if s.is_empty() {
        return s;
    }
    const PHRASE_REPLACERS: &[(&str, &str)] = &[
        ("tan off", "turn off"),
        ("tun off", "turn off"),
        ("turn ov", "turn off"),
        ("tern off", "turn off"),
        ("tan on", "turn on"),
        ("tun on", "turn on"),
        ("tern on", "turn on"),
        ("weke up", "wake up"),
        ("waik up", "wake up"),
        ("vaik up", "wake up"),
        ("wake op", "wake up"),
        ("go to slep", "go to sleep"),
        ("go to slib", "go to sleep"),
        ("go tu sleep", "go to sleep"),
        ("stop toking", "stop talking"),
        ("stop takin", "stop talking"),
        ("stob talking", "stop talking"),
        ("stop lisening", "stop listening"),
        ("stop lisning", "stop listening"),
        ("stob listening", "stop listening"),
        ("start lisening", "start listening"),
        ("start lisning", "start listening"),
        ("stat listening", "start listening"),
        ("be kwiet", "be quiet"),
        ("be kwaiet", "be quiet"),
        ("bi quiet", "be quiet"),
        ("bye bai", "bye bye"),
        ("bai bye", "bye bye"),
        ("bai bai", "bye bye"),
        ("gud bye", "goodbye"),
        ("good bai", "goodbye"),
        ("re peat", "repeat"),
    ];
    let mut padded = format!(" {s} ");
    for &(from, to) in PHRASE_REPLACERS {
        let needle = format!(" {from} ");
        if padded.contains(&needle) {
            padded = padded.replace(&needle, &format!(" {to} "));
        }
    }
    s = padded
        .split_whitespace()
        .map(|w| match w {
            "closs" | "cloze" | "kloz" | "klose" | "cloz" => "close",
            "kwiet" | "kwaiet" | "quait" => "quiet",
            "slep" | "slib" => "sleep",
            "waik" | "vaik" | "weke" => "wake",
            "stob" | "stope" => "stop",
            "stat" => "start",
            "dans" | "danse" => "dance",
            "repite" | "repeet" => "repeat",
            other => other,
        })
        .collect::<Vec<_>>()
        .join(" ");
    s
}

/// 1.0 for identical strings, 0.0 for nothing alike: `1 - levenshtein / max_len` (`voiceCommands.ts::likeness`).
pub fn phrase_likeness(a: &str, b: &str) -> f32 {
    if a == b {
        return 1.0;
    }
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let longer = ac.len().max(bc.len());
    if longer == 0 {
        return 1.0;
    }
    let mut row: Vec<usize> = (0..=bc.len()).collect();
    let mut next = vec![0usize; bc.len() + 1];
    for (i, &ca) in ac.iter().enumerate() {
        next[0] = i + 1;
        for (j, &cb) in bc.iter().enumerate() {
            let cost = usize::from(ca != cb);
            next[j + 1] = (row[j + 1] + 1)
                .min(next[j] + 1)
                .min(row[j] + cost);
        }
        std::mem::swap(&mut row, &mut next);
    }
    1.0 - (row[bc.len()] as f32 / longer as f32)
}

/// Extracts `<question>` from a spoken `"by the way ..."` / `"btw ..."` prefix (`voiceCommands.ts::extractBtwVoicePrefix`).
pub fn extract_btw_voice_prefix(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    if words.len() < 2 {
        return None;
    }
    let norm_tok = |w: &str| normalise_voice_phrase(w);
    let mut idx = 0usize;
    if matches!(
        norm_tok(words[0]).as_str(),
        "oh" | "hey" | "um" | "uh" | "and" | "so" | "actually"
    ) {
        idx = 1;
    }
    if idx >= words.len() {
        return None;
    }
    let consumed = if words.len() >= idx + 3
        && matches!(norm_tok(words[idx]).as_str(), "by" | "buy" | "bye" | "bi")
        && norm_tok(words[idx + 1]) == "the"
        && norm_tok(words[idx + 2]) == "way"
    {
        idx + 3
    } else if words.len() >= idx + 2
        && norm_tok(words[idx]) == "slash"
        && matches!(norm_tok(words[idx + 1]).as_str(), "btw" | "b t w")
    {
        idx + 2
    } else if words[idx].eq_ignore_ascii_case("/btw")
        || matches!(norm_tok(words[idx]).as_str(), "btw" | "b t w")
    {
        idx + 1
    } else {
        return None;
    };
    if consumed >= words.len() {
        return None;
    }
    let question = words[consumed..]
        .join(" ")
        .trim_start_matches([',', '.', ':', ';', '-'])
        .trim()
        .to_string();
    if question.is_empty() {
        return None;
    }
    if normalise_voice_phrase(&question) == "mode" {
        return None;
    }
    Some(question)
}

/// True when the user asks Uma to repeat her last spoken reply (`"repeat"`, `"repeat that"`, `"come again"`).
pub fn is_repeat_voice_phrase(text: &str) -> bool {
    let norm = normalize_accent_voice_text(text);
    matches!(
        norm.as_str(),
        "repeat"
            | "repeat that"
            | "repeat please"
            | "repeat that please"
            | "can you repeat that"
            | "could you repeat that"
            | "say that again"
            | "say again"
            | "come again"
            | "pardon"
            | "what did you say"
    )
}

fn nearest_voice_command(heard: &str) -> Option<&'static str> {
    let heard_words = heard.split_whitespace().count();
    let mut best: Option<(&'static str, f32)> = None;
    let mut tie = false;
    for def in VOICE_COMMAND_DEFS {
        if def.confirmed_only {
            continue;
        }
        for &phrase in def.phrases {
            let norm_p = normalise_voice_phrase(phrase);
            let words = norm_p.split_whitespace().count();
            if words < 2 || heard_words > words + NEAR_EXTRA_WORDS {
                continue;
            }
            let score = phrase_likeness(heard, &norm_p);
            if score < NEAR_MATCH {
                continue;
            }
            match best {
                None => {
                    tie = false;
                    best = Some((def.id, score));
                }
                Some((best_id, best_score)) if score > best_score => {
                    tie = false;
                    best = Some((def.id, score));
                    let _ = best_id;
                }
                Some((best_id, best_score))
                    if (score - best_score).abs() < f32::EPSILON && best_id != def.id =>
                {
                    tie = true;
                }
                _ => {}
            }
        }
    }
    if tie { None } else { best.map(|(id, _)| id) }
}

/// Matches all 12 Watchman voice commands plus `"repeat"` with accent normalization + `NEAR_MATCH = 0.6` fuzzy match.
/// Sensitive approval commands (`approve`, `deny`) are strictly exact-only (never fuzzy-matched).
pub fn match_voice_command_fuzzy(text: &str) -> Option<&'static str> {
    if is_repeat_voice_phrase(text) {
        return Some("repeat");
    }
    if extract_btw_voice_prefix(text).is_some() {
        return None;
    }
    let heard = normalise_voice_phrase(text);
    if heard.is_empty() {
        return None;
    }
    for def in VOICE_COMMAND_DEFS {
        if def.phrases.iter().any(|p| normalise_voice_phrase(p) == heard) {
            return Some(def.id);
        }
    }
    if STANDALONE_BTW_ALIASES.contains(&heard.as_str()) {
        return Some("chat");
    }
    let accented = normalize_accent_voice_text(&heard);
    if !accented.is_empty() && accented != heard {
        for def in VOICE_COMMAND_DEFS {
            if !def.confirmed_only
                && def
                    .phrases
                    .iter()
                    .any(|p| normalise_voice_phrase(p) == accented)
            {
                return Some(def.id);
            }
        }
        if let Some(near) = nearest_voice_command(&accented) {
            return Some(near);
        }
    }
    nearest_voice_command(&heard)
}

/// Returns the 12 `(phrase, description)` rows for `"What you can say"` (`voiceCommands.ts:69-75`).
pub fn voice_command_guide_rows() -> Vec<(String, &'static str)> {
    VOICE_COMMAND_DEFS
        .iter()
        .map(|def| {
            let say = def
                .phrases
                .iter()
                .take(2)
                .map(|p| format!("“{p}”"))
                .collect::<Vec<_>>()
                .join(" or ");
            (say, def.does)
        })
        .collect()
}

/// Exact `VoiceButton.tsx:128-140` spoken companion lines for voice commands.
pub fn voice_command_companion_line(cmd: &str) -> Option<&'static str> {
    match cmd {
        "sleep" => Some("Okay, I'll step away. Say wake when you need me."),
        "wake" => Some("I'm back."),
        "stop" => Some("Stopped. Nothing gets written until you say start."),
        "start" => Some("Listening again."),
        "chat" => Some("Chat mode. Your words go to the side thread, and the agent keeps working."),
        "work" => Some("Work mode. Your words go to the agent again."),
        "bye" => Some("Bye, take care."),
        _ => None,
    }
}

/// Exact `VoiceButton.tsx:433-437`: parses a hands-free spoken reply to Haru's held-draft prompt.
pub fn haru_held_confirmation_action(text: &str) -> Option<&'static str> {
    let norm = normalise_voice_phrase(text);
    if matches!(
        norm.as_str(),
        "yes"
            | "yeah"
            | "yep"
            | "yup"
            | "sure"
            | "ok"
            | "okay"
            | "send"
            | "send it"
            | "send anyway"
            | "go ahead"
            | "do it"
            | "keep it"
            | "submit"
    ) {
        return Some("send");
    }
    if matches!(
        norm.as_str(),
        "no"
            | "nope"
            | "nah"
            | "clear"
            | "clear it"
            | "cancel"
            | "delete"
            | "delete it"
            | "drop"
            | "drop it"
            | "discard"
            | "never mind"
            | "nevermind"
            | "forget it"
            | "remove"
            | "remove it"
    ) {
        return Some("clear");
    }
    None
}

/// Exact `ExpressiveBlobAvatar.tsx:81-88`: true when Uma's reply asks a question or awaits choice.
pub fn is_asking_question_text(text: &str) -> bool {
    let clean = text.trim();
    if clean.is_empty() {
        return false;
    }
    if clean.contains('?') {
        return true;
    }
    let low = clean.to_ascii_lowercase();
    [
        "should i",
        "do you want",
        "would you like",
        "which one",
        "which account",
        "which option",
        "which model",
        "option a",
        "say yes or no",
        "send that, or clear it",
        "send that or clear it",
    ]
    .iter()
    .any(|p| low.contains(p))
}

/// Exact 1:1 port of `isInvalidAmbientUtterance` (`haruVoiceFilter.ts`): drops short ambient STT
/// noise hallucinations ("The.", "I.", "Uh.", "Thank you for watching.") while preserving real
/// commands and short answers ("yes", "no", "ok", "go", "send", "stop", "start", "bye").
pub fn is_ambient_stt_junk(raw: &str) -> bool {
    const EXACT_NOISE: &[&str] = &[
        "the", "a", "an", "i", "i am", "im", "you", "it", "to", "of", "in", "on", "at", "is",
        "are", "was", "and", "or", "but", "so", "uh", "um", "umm", "uhh", "hmm", "hm", "mm", "oh",
        "ah", "eh", "huh", "well", "like", "just", "that", "this", "there", "here", "hey", "hi",
    ];
    const HALLUCINATIONS: &[&str] = &[
        "thank you for watching",
        "thank you very much for watching",
        "thanks for watching",
        "please subscribe",
        "subscribe to my channel",
        "subscribe to our channel",
        "subtitles by",
        "subtitle by",
        "captioned by",
        "mbc news",
        "amara org",
    ];

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return true;
    }
    if (trimmed.starts_with('[') && trimmed.ends_with(']'))
        || (trimmed.starts_with('(') && trimmed.ends_with(')'))
        || trimmed
            .chars()
            .all(|c| c == '♪' || c.is_whitespace() || c.is_ascii_punctuation())
    {
        return true;
    }
    let norm = normalise_voice_phrase(trimmed);
    if norm.is_empty() {
        return true;
    }
    if HALLUCINATIONS.iter().any(|h| norm.starts_with(h)) {
        return true;
    }
    if EXACT_NOISE.contains(&norm.as_str()) {
        return true;
    }
    let words: Vec<&str> = norm.split_whitespace().collect();
    words.len() >= 2 && words.iter().all(|&w| w == words[0] && EXACT_NOISE.contains(&w))
}

/// Granular semantic end-of-turn assessment matching `haruVoiceFilter.ts::assessSemanticEndOfTurn`
/// (`800 / 950 / 1000 / 1100 / 1200 ms`).
pub fn assess_semantic_end_of_turn(draft: &str) -> (bool, u32, &'static str) {
    let trimmed = draft.trim();
    if trimmed.is_empty() {
        return (true, 0, "empty");
    }
    let without_comma = trimmed
        .trim_end_matches([',', ';', ':', '-', '–', '—'])
        .trim();
    let had_comma_pause = without_comma.len() != trimmed.len();
    let stripped = without_comma.trim_end_matches(['.', '!', '?']).trim();
    if stripped.is_empty() {
        return (true, 0, "empty");
    }
    let norm = normalise_voice_phrase(stripped);
    const OPEN_CLAUSES: &[&str] = &[
        "can you",
        "can you please",
        "could you",
        "could you please",
        "would you",
        "would you please",
        "will you",
        "will you please",
        "please",
        "hey uma",
        "uma",
        "i want to",
        "i need to",
        "let me",
        "lets",
        "tell me",
        "show me",
        "open the",
    ];
    if OPEN_CLAUSES.contains(&norm.as_str()) {
        return (false, 1_200, "open_clause");
    }
    let words: Vec<&str> = norm.split_whitespace().collect();
    let Some(&last) = words.last() else {
        return (true, 0, "empty");
    };
    if matches!(
        last,
        "and"
            | "or"
            | "but"
            | "so"
            | "because"
            | "while"
            | "although"
            | "though"
            | "unless"
            | "until"
            | "then"
            | "plus"
    ) {
        return (false, 1_100, "trailing_conjunction");
    }
    let tail_two = if words.len() >= 2 {
        format!("{} {}", words[words.len() - 2], last)
    } else {
        String::new()
    };
    if matches!(
        last,
        "to" | "for"
            | "with"
            | "about"
            | "from"
            | "into"
            | "onto"
            | "in"
            | "on"
            | "at"
            | "by"
            | "of"
            | "under"
            | "over"
            | "between"
            | "like"
    ) || matches!(tail_two.as_str(), "search for" | "look up")
    {
        return (false, 1_000, "trailing_preposition");
    }
    if matches!(
        last,
        "the"
            | "a"
            | "an"
            | "my"
            | "your"
            | "our"
            | "this"
            | "that"
            | "these"
            | "those"
            | "some"
            | "any"
    ) {
        return (false, 950, "trailing_article");
    }
    if had_comma_pause {
        return (false, 800, "open_clause");
    }
    (true, 0, "complete")
}

const HARU_STOP_WORDS: &[&str] = &[
    "this", "that", "with", "from", "have", "what", "when", "where", "which", "would", "could",
    "should", "about", "there", "their", "them", "they", "then", "than", "just", "like", "into",
    "over", "also", "more", "some", "very", "here", "make", "want", "need", "know", "think",
    "will", "your", "youre", "dont", "cant", "wont", "been", "were", "going",
];

fn extract_topic_tokens(text: &str) -> HashSet<String> {
    let mut tokens = HashSet::new();
    for raw in text
        .to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '_' | '.' | '/' | '-'))
    {
        if raw.len() >= 4 && !HARU_STOP_WORDS.contains(&raw) {
            tokens.insert(raw.to_string());
        }
    }
    tokens
}

pub fn count_topic_overlap(draft: &str, recent_turns: &[String]) -> usize {
    if recent_turns.is_empty() {
        return 0;
    }
    let draft_tokens = extract_topic_tokens(draft);
    if draft_tokens.is_empty() {
        return 0;
    }
    let mut history_tokens = HashSet::new();
    for turn in recent_turns.iter().rev().take(MAX_RECENT_USER_TURNS) {
        for tok in extract_topic_tokens(turn) {
            history_tokens.insert(tok);
        }
    }
    draft_tokens
        .iter()
        .filter(|tok| history_tokens.contains(*tok))
        .count()
}

pub fn is_direct_ai_address(raw: &str, wake_name: &str) -> bool {
    let norm = normalise_voice_phrase(raw);
    let words: Vec<&str> = norm.split_whitespace().collect();
    if words.is_empty() {
        return false;
    }
    let wn = wake_name.trim().to_ascii_lowercase();
    let is_target = |w: &str| {
        matches!(
            w,
            "uma" | "ooma" | "watchman" | "haru" | "assistant" | "claude" | "codex" | "gemini"
        ) || (!wn.is_empty() && w == wn)
    };
    if is_target(words[0]) {
        return true;
    }
    if words.len() >= 2
        && matches!(words[0], "hey" | "hi" | "ok" | "okay" | "yo")
        && is_target(words[1])
    {
        return true;
    }
    false
}

pub fn is_short_in_context_reply(raw: &str) -> bool {
    let norm = normalise_voice_phrase(raw);
    matches!(
        norm.as_str(),
        "yes"
            | "yeah"
            | "yep"
            | "yup"
            | "no"
            | "nope"
            | "nah"
            | "ok"
            | "okay"
            | "sure"
            | "fine"
            | "good"
            | "great"
            | "thanks"
            | "thank you"
            | "go ahead"
            | "do it"
            | "fix it"
            | "run it"
            | "push it"
            | "ship it"
            | "build it"
            | "test it"
            | "try again"
            | "continue"
            | "proceed"
            | "looks good"
            | "sounds good"
            | "all good"
            | "that one"
            | "the first one"
            | "the second one"
            | "both"
            | "neither"
            | "correct"
            | "exactly"
            | "right"
            | "option a"
            | "option b"
            | "option c"
            | "option d"
            | "open a"
            | "open b"
            | "open c"
            | "open d"
            | "play a"
            | "play b"
            | "play c"
            | "play d"
    )
}

pub fn has_clear_ai_work_cue(raw: &str) -> bool {
    let norm = normalise_voice_phrase(raw);
    const WORK_WORDS: &[&str] = &[
        "fix", "build", "compile", "deploy", "commit", "push", "pull", "merge", "refactor",
        "debug", "test", "vitest", "cargo", "pytest", "docker", "ssh", "vps", "github", "git",
        "branch", "pr", "api", "endpoint", "server", "database", "sql", "bug", "error", "crash",
        "file", "folder", "code", "function", "component", "css", "html", "rust", "python",
        "typescript", "react", "tauri", "watchman", "inmem", "incu", "haru", "sonora",
        "rustpotter", "harbor", "benchmark", "summarize", "explain", "analyze", "search", "draft",
        "write", "generate", "create", "orchestrator", "session", "whiteboard", "inveda", "codex",
        "chatgpt", "gpt", "openai", "claude", "gemini", "antigravity", "agy", "copilot", "grok",
        "xai", "incode", "cursor", "opencode", "openrouter", "deepseek", "qwen", "kimi", "ollama",
        "opus", "sonnet", "haiku", "operator", "worktree", "automation", "model", "account",
    ];
    if norm.contains("stack trace") || norm.contains("memory graph") || norm.contains("chat gpt") {
        return true;
    }
    norm.split_whitespace().any(|w| WORK_WORDS.contains(&w))
}

pub fn has_phone_call_cue(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    let norm = normalise_voice_phrase(&low);
    const EXACT_CALLS: &[&str] = &[
        "hello",
        "haan bolo",
        "haan bhai",
        "hello speaking",
        "haan ji",
        "haan haan",
        "hello hello",
        "are you there",
    ];
    if (low.starts_with("hello?") || norm != "hello") && EXACT_CALLS.contains(&norm.as_str()) {
        return true;
    }
    const CALL_STARTERS: &[&str] = &[
        "hello who is this",
        "hello whos this",
        "hello speaking",
        "haan bhai",
        "haan bro",
        "haan bolo",
        "haan kya hua",
        "haan kahan ho",
        "haan sun",
        "haan suno",
        "hanji bhai",
        "hanji bro",
        "hanji bolo",
        "hanji kya hua",
        "hanji kahan ho",
        "hanji sun",
        "hanji suno",
    ];
    if CALL_STARTERS.iter().any(|p| norm.starts_with(p)) {
        return true;
    }
    const PHONE_PHRASES: &[&str] = &[
        "call you back",
        "call you later",
        "call me back",
        "call me later",
        "give me a call",
        "on the phone",
        "on a call",
        "on the call",
        "hang up",
        "pick up the phone",
        "bad reception",
        "can you hear me",
        "breaking up",
        "put you on speaker",
        "missed your call",
        "calling from",
        "call karta",
        "call karunga",
        "phone pe",
        "abhi call",
        "baad mein baat",
        "baad mein call",
        "network nahi",
        "awaaz nahi",
        "on my way",
        "almost there",
        "where are you",
        "when are you coming",
        "reached home",
        "text me",
        "ping me",
        "whatsapp me",
        "send me the location",
        "send me your location",
        "send me the address",
        "send me your number",
        "talk to you later",
        "catch you later",
        "gotta go",
        "have to go",
        "keep in touch",
    ];
    PHONE_PHRASES.iter().any(|p| norm.contains(p))
}

pub fn has_side_conversation_cue(raw: &str) -> bool {
    let norm = normalise_voice_phrase(raw);
    const SIDE_STARTERS: &[&str] = &[
        "yeah yeah",
        "uh huh",
        "mm hmm",
        "ok ok",
        "okay okay",
        "alright alright",
        "bye bye",
        "ok bye",
        "okay bye",
        "haan theek hai",
        "accha accha",
        "theek hai",
    ];
    if SIDE_STARTERS.iter().any(|p| norm.starts_with(p)) {
        return true;
    }
    const SIDE_PHRASES: &[&str] = &[
        "hey mom",
        "hey dad",
        "hey honey",
        "hey babe",
        "hey baby",
        "hey bro",
        "hey bhai",
        "hey man",
        "hey dude",
        "hey guys",
        "hey yaar",
        "hey dost",
        "come here",
        "close the door",
        "lock the door",
        "turn on the light",
        "turn off the light",
        "turn on the lights",
        "turn off the lights",
        "turn on the fan",
        "turn off the fan",
        "turn on the ac",
        "turn off the ac",
        "turn on the tv",
        "turn off the tv",
        "bring me",
        "pass me",
        "get me water",
        "get me some water",
        "get me coffee",
        "get me tea",
        "get me food",
        "whats for dinner",
        "what is for dinner",
        "whats for lunch",
        "what is for lunch",
        "whats for breakfast",
        "dinner is ready",
        "lunch is ready",
        "coming in a minute",
        "coming in five minutes",
        "give me a minute",
        "give me five minutes",
        "not now please",
        "see you soon",
        "see you later",
        "see you tomorrow",
        "dont forget to buy",
        "did you pick up",
        "did you eat",
        "khana",
        "paani",
        "chai",
        "ek minute",
        "abhi aata",
        "theek hai bhai",
        "accha theek hai",
        "chalo theek",
        "baad mein",
        "ruk ja",
        "ruko",
        "sun na",
        "kya kar rahe",
    ];
    SIDE_PHRASES.iter().any(|p| norm.contains(p))
}

/// Strips hidden `Topic:` headers, markdown code blocks, links, headings, emphasis markers, and
/// raw URLs cleanly so assistant replies sound natural when spoken via TTS.
pub fn strip_markdown_for_speech(markdown: &str) -> String {
    crate::app::spoken_reply::clean_speakable_text(markdown)
}

#[allow(dead_code)]
fn _legacy_strip_markdown_for_speech(markdown: &str) -> String {
    let without_topics = crate::strip_topic_lines_for_speech(markdown);
    let mut out = String::with_capacity(without_topics.len().min(1400));
    let mut in_fence = false;

    for raw_line in without_topics.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('|')
            && trimmed
                .chars()
                .all(|c| matches!(c, '|' | '-' | ':' | ' '))
        {
            continue;
        }
        let line = trimmed
            .trim_start_matches('#')
            .trim_start_matches('>')
            .trim_start_matches(['-', '*', '•'])
            .trim();
        let line = strip_inline_markdown(line);
        if !line.is_empty() {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(&line);
        }
    }

    let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= 1_200 {
        return collapsed;
    }
    let prefix: String = collapsed.chars().take(1_200).collect();
    if let Some(cut) = prefix.rfind(['.', '!', '?'])
        && cut > 200
    {
        return prefix[..=cut].trim().to_string();
    }
    prefix.trim().to_string()
}

fn strip_inline_markdown(line: &str) -> String {
    let mut s = String::with_capacity(line.len());
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'['
            && let Some(close_br) = line[i + 1..].find(']')
        {
            let label_end = i + 1 + close_br;
            if bytes.get(label_end + 1) == Some(&b'(')
                && let Some(close_par) = line[label_end + 2..].find(')')
            {
                s.push_str(&line[i + 1..label_end]);
                i = label_end + 2 + close_par + 1;
                continue;
            }
        }
        let ch = line[i..].chars().next().unwrap_or(' ');
        if !matches!(ch, '`' | '*' | '_' | '~' | '|') {
            s.push(ch);
        } else if ch == '|' {
            s.push(' ');
        }
        i += ch.len_utf8();
    }
    s.split_whitespace()
        .filter(|w| !w.starts_with("http://") && !w.starts_with("https://"))
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_all_12_commands_repeat_accent_and_fuzzy_without_fuzzy_approve() {
        assert_eq!(match_voice_command_fuzzy("stop"), Some("stop"));
        assert_eq!(match_voice_command_fuzzy("start listening"), Some("start"));
        assert_eq!(match_voice_command_fuzzy("be quiet"), Some("quiet"));
        assert_eq!(match_voice_command_fuzzy("go to sleep"), Some("sleep"));
        assert_eq!(match_voice_command_fuzzy("waik up"), Some("wake"));
        assert_eq!(match_voice_command_fuzzy("by the way"), Some("chat"));
        assert_eq!(match_voice_command_fuzzy("work mode"), Some("work"));
        assert_eq!(match_voice_command_fuzzy("dance"), Some("dance"));
        assert_eq!(match_voice_command_fuzzy("approve"), Some("approve"));
        assert_eq!(match_voice_command_fuzzy("deny"), Some("deny"));
        assert_eq!(match_voice_command_fuzzy("bye bye"), Some("bye"));
        assert_eq!(match_voice_command_fuzzy("turn off voice mode"), Some("end"));
        assert_eq!(match_voice_command_fuzzy("tan off voice mode"), Some("end"));
        assert_eq!(match_voice_command_fuzzy("repeat that"), Some("repeat"));
        assert_eq!(match_voice_command_fuzzy("come again"), Some("repeat"));
        // Approve/deny must NEVER fuzzy match
        assert_eq!(match_voice_command_fuzzy("improve it"), None);
        // One-shot "by the way ..." returns None from command matcher and extracts question
        assert_eq!(match_voice_command_fuzzy("by the way what time is it"), None);
        assert_eq!(
            extract_btw_voice_prefix("by the way, what time is it?").as_deref(),
            Some("what time is it?")
        );
    }

    #[test]
    fn voice_command_guide_has_12_rows_and_narration_helpers_work() {
        let rows = voice_command_guide_rows();
        assert_eq!(rows.len(), 12);
        assert!(rows[0].0.contains("stop"));
        assert!(live_narration_turn_block().contains("<voice_live_narration>"));
        assert!(fallback_narration_line("shell", "cargo test -p watchman-ui").contains("Cargo test"));
        assert_eq!(haru_held_confirmation_action("Send anyway!"), Some("send"));
        assert_eq!(haru_held_confirmation_action("clear it"), Some("clear"));
        assert!(is_asking_question_text("Should I send that, or clear it?"));
    }
}
