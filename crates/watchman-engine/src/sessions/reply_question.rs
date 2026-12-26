//! Reply Question Extraction, Reply Asks, Late Approvals & Session Title Generation.
//! 1:1 pure-Rust (`#![deny(unsafe_code)]`) port of:
//! - `D:\Projects\watchman\src\features\sessions\model\replyQuestion.ts`
//! - `D:\Projects\watchman\src\app\model\replyAsks.ts`
//! - `D:\Projects\watchman\src\app\model\lateApprovals.ts`
//! - `D:\Projects\watchman\src\features\sessions\model\sessionTitle.ts`

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, post_json, read_owner_token};

pub const REPLY_ASK_SOURCE: &str = "continuation";
const MAX_CHOICE: usize = 80;
const MAX_CHOICES: usize = 6;
const PARAGRAPHS_READ: usize = 3;
const YOU_DECIDE: &str = "You decide";
const ACTION_CHARS: usize = 2_000;
const TITLE_LIMIT: usize = 50;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplyQuestion {
    pub question: String,
    pub choices: Vec<String>,
    pub suggested: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeneratedWorkItemHint {
    pub kind: String,
    pub number: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeneratedSessionTitle {
    pub title: String,
    pub work_item: Option<GeneratedWorkItemHint>,
}

fn clean_inline(text: &str) -> String {
    let stripped = text.replace("**", "").replace("__", "").replace('`', "");
    stripped.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn split_sentences(text: &str) -> Vec<String> {
    let mut safe = text.to_string();
    for abbr in ["e.g.", "E.g.", "i.e.", "I.e.", "etc.", "vs."] {
        safe = safe.replace(abbr, &abbr.replace('.', "\u{0000}"));
    }
    let mut out = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = safe.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        cur.push(ch);
        if matches!(ch, '.' | '!' | '?') {
            let mut j = i + 1;
            while j < chars.len() && matches!(chars[j], '"' | '\u{201D}' | '\'' | ')' | ']') {
                cur.push(chars[j]);
                j += 1;
            }
            if j < chars.len() && chars[j].is_whitespace() {
                let mut k = j;
                while k < chars.len() && chars[k].is_whitespace() {
                    k += 1;
                }
                if k < chars.len()
                    && (chars[k].is_ascii_uppercase()
                        || chars[k].is_ascii_digit()
                        || matches!(chars[k], '"' | '\u{201C}' | '\'' | '('))
                {
                    let s = cur.replace('\u{0000}', ".").trim().to_string();
                    if !s.is_empty() {
                        out.push(s);
                    }
                    cur.clear();
                    i = k;
                    continue;
                }
            }
            i = j;
            continue;
        }
        i += 1;
    }
    let rem = cur.replace('\u{0000}', ".").trim().to_string();
    if !rem.is_empty() {
        out.push(rem);
    }
    out
}

fn is_not_a_decision(sentence: &str) -> bool {
    let low = sentence.to_ascii_lowercase();
    [
        "let me know",
        "feel free",
        "make sense",
        "any questions",
        "any other questions",
        "any further questions",
        "anything else",
        "sound good",
        "sounds good",
        "does that help",
        "hope this",
        "hope that",
        "is that ok",
        "is that okay",
        "is that clear",
        "is that right",
        "is that fine",
        "that okay",
    ]
    .iter()
    .any(|p| low.contains(p))
}

fn is_asking(sentence: &str) -> bool {
    let trimmed = sentence.trim_end_matches(['"', '\u{201D}', '\'', ')', ']']);
    trimmed.ends_with('?') && !is_not_a_decision(sentence)
}

fn is_tail_sentence(sentence: &str) -> bool {
    let low = sentence.trim().to_ascii_lowercase();
    if low.starts_with("for example")
        || low.starts_with("for instance")
        || low.starts_with("e.g.")
        || low.starts_with("eg ")
        || low.starts_with("such as")
        || low.starts_with("option")
        || low.starts_with("choice")
        || low.starts_with("or ")
        || low.starts_with("otherwise")
        || low.starts_with("alternatively")
        || low.starts_with("by default")
        || low.starts_with("my default")
        || low.starts_with("the default")
        || low.starts_with("default")
        || low.starts_with("i also need to know")
        || low.starts_with("i also want to know")
        || low.starts_with("please tell")
        || low.starts_with("please say")
        || low.starts_with("please choose")
        || low.starts_with("please pick")
        || low.starts_with("please answer")
        || low.starts_with("please reply")
    {
        return true;
    }
    if (low.starts_with("tell me") || low.starts_with("let me")) && !low.contains(" if ") {
        return true;
    }
    if low.starts_with("if you")
        && [
            "no preference",
            "not sure",
            "unsure",
            "undecided",
            "don't mind",
            "dont mind",
            "don't care",
            "have no preference",
        ]
        .iter()
        .any(|p| low.contains(p))
    {
        return true;
    }
    if (low.starts_with("i'll") || low.starts_with("i will") || low.starts_with("i would") || low.starts_with("i'd"))
        && ["go with", "default to", "assume", "use", "pick", "choose", "start with", "take"]
            .iter()
            .any(|p| low.contains(p))
    {
        return true;
    }
    false
}

fn parse_option_line(line: &str) -> Option<String> {
    let t = line.trim();
    if let Some(rest) = t
        .strip_prefix("- ")
        .or_else(|| t.strip_prefix("* "))
        .or_else(|| t.strip_prefix("\u{2022} "))
    {
        return Some(rest.trim().to_string());
    }
    // Match "A) ...", "1. ...", "(a) ...", "**B:** ..."
    let no_bold = t.trim_start_matches("**");
    let no_open = no_bold.strip_prefix('(').unwrap_or(no_bold);
    let mut chars = no_open.chars();
    let first = chars.next()?;
    if first.is_ascii_digit() || matches!(first, 'A'..='H' | 'a'..='h') {
        let rest = chars.as_str();
        for sep in [") ", ". ", ": ", ")** ", ".** ", ":** ", "** ", "**: ", "**) "] {
            if let Some(after) = rest.strip_prefix(sep) {
                let cleaned = after.trim().trim_start_matches("**").trim();
                if !cleaned.is_empty() {
                    return Some(cleaned.to_string());
                }
            }
        }
    }
    None
}

fn shorten_choice(phrase: &str) -> String {
    let trimmed = phrase.trim_end_matches([' ', ';', ',', '.']).trim();
    if trimmed.len() <= MAX_CHOICE {
        return trimmed.to_string();
    }
    let first_sent = split_sentences(trimmed)
        .into_iter()
        .next()
        .unwrap_or_else(|| trimmed.to_string());
    if first_sent.len() <= MAX_CHOICE {
        return first_sent;
    }
    for delim in [", ", " - ", " \u{2014} ", ": "] {
        if let Some((head, _)) = first_sent.split_once(delim) {
            let cut = head.trim_end_matches([' ', ';', ',', '.']).trim();
            if cut.len() >= 8 && cut.len() <= MAX_CHOICE {
                return cut.to_string();
            }
        }
    }
    String::new()
}

fn option_label(line: &str) -> String {
    let Some(raw) = parse_option_line(line) else {
        return String::new();
    };
    let cleaned = clean_inline(&raw);
    let sents = split_sentences(&cleaned);
    let pick = if sents.len() > 1 { &sents[0] } else { &cleaned };
    shorten_choice(pick)
}

fn extract_suggested(tail_joined: &str) -> Option<String> {
    let low = tail_joined.to_ascii_lowercase();
    for needle in [
        "i'll go with ",
        "i will go with ",
        "i'll default to ",
        "i will default to ",
        "i'll use ",
        "i will use ",
        "i'll pick ",
        "i will pick ",
        "i'll choose ",
        "i will choose ",
        "i'll start with ",
        "i will start with ",
    ] {
        if let Some(pos) = low.find(needle) {
            let after = &tail_joined[pos + needle.len()..];
            let chunk = after.split(['.', ';', '\n']).next().unwrap_or("").trim();
            let short = shorten_choice(&clean_inline(chunk));
            if !short.is_empty() {
                return Some(short);
            }
        }
    }
    None
}

fn is_yes_no_question(q: &str) -> bool {
    let low = q.trim().to_ascii_lowercase();
    if low.contains(" or ") {
        return false;
    }
    let first = low.split_whitespace().next().unwrap_or("");
    matches!(
        first,
        "is" | "are" | "was" | "were" | "do" | "does" | "did" | "can" | "could"
            | "should" | "shall" | "will" | "would" | "may" | "might"
            | "have" | "has" | "had" | "want" | "need"
    )
}

fn picks_among_options(q: &str) -> bool {
    let low = q.to_ascii_lowercase();
    ["which", "what", "pick", "choose", "prefer", "option", "options", "approach", "one"]
        .iter()
        .any(|w| low.contains(w))
}

/// Extracts inline comma/`or`-separated choices from a question sentence, e.g.:
/// `"Would you like to **Go**, **Talk more**, or **Research more**?"` -> `["Go", "Talk more", "Research more"]`.
fn extract_trailing_inline_choices(raw_question: &str) -> Vec<String> {
    let trimmed = raw_question
        .trim()
        .trim_end_matches(['?', '？', '"', '\u{201D}', '\'', ')', ']'])
        .trim();
    // 1. Prefer explicitly emphasized (`**...**` or `` `...` ``) choices when >= 2 appear with `or`.
    let low_raw = trimmed.to_ascii_lowercase();
    if low_raw.contains(" or ") {
        let mut bold_items: Vec<String> = Vec::new();
        let mut rest = trimmed;
        while let Some(start) = rest.find("**") {
            let after = &rest[start + 2..];
            let Some(end) = after.find("**") else { break };
            let item = clean_inline(&after[..end]);
            let short = shorten_choice(&item);
            if !short.is_empty() && short.len() <= 48 && !bold_items.contains(&short) {
                bold_items.push(short);
            }
            rest = &after[end + 2..];
        }
        if bold_items.len() >= 2 && bold_items.len() <= MAX_CHOICES {
            return bold_items;
        }
    }

    // 2. Fallback: parse `"A, B, or C"` after common lead-ins like `"like to "`, `"prefer "`, `"choose "`, `"want "`, `"use "`.
    let cleaned = clean_inline(trimmed);
    let low = cleaned.to_ascii_lowercase();
    let Some(or_pos) = low.rfind(" or ") else {
        return Vec::new();
    };
    let tail_opt = shorten_choice(&cleaned[or_pos + 4..]);
    if tail_opt.is_empty() || tail_opt.len() > 48 {
        return Vec::new();
    }
    let head = cleaned[..or_pos].trim_end_matches([',', ' ']);
    let head_low = head.to_ascii_lowercase();
    let mut slice_start = 0usize;
    for lead in [
        "would you like to ",
        "do you want to ",
        "would you prefer to ",
        "would you prefer ",
        "do you prefer ",
        "should we ",
        "want to ",
        "prefer ",
        "choose between ",
        "pick between ",
        "pick ",
        "choose ",
    ] {
        if let Some(p) = head_low.rfind(lead) {
            slice_start = slice_start.max(p + lead.len());
        }
    }
    let list_part = head[slice_start..].trim();
    if list_part.is_empty() {
        return Vec::new();
    }
    let mut out: Vec<String> = list_part
        .split(',')
        .map(shorten_choice)
        .filter(|s| !s.is_empty() && s.len() <= 48)
        .collect();
    if out.is_empty() {
        return Vec::new();
    }
    if !out.contains(&tail_opt) {
        out.push(tail_opt);
    }
    if out.len() >= 2 && out.len() <= MAX_CHOICES {
        out
    } else {
        Vec::new()
    }
}

/// Detects whether an agent's final reply ends with a decision question for the owner (`replyQuestion.ts`).
pub fn detect_reply_question(text: &str) -> Option<ReplyQuestion> {
    let norm = text.replace('\r', "");
    let paragraphs: Vec<Vec<String>> = norm
        .split("\n\n")
        .map(|p| {
            p.lines()
                .map(|l| l.trim_end().to_string())
                .filter(|l| !l.trim().is_empty())
                .collect::<Vec<_>>()
        })
        .filter(|ls| !ls.is_empty())
        .collect();
    let start = paragraphs.len().saturating_sub(PARAGRAPHS_READ);
    let lines: Vec<String> = paragraphs[start..].iter().flatten().cloned().collect();

    let mut tail: Vec<String> = Vec::new();
    let mut options: Vec<String> = Vec::new();
    let mut found_q: Option<(String, usize)> = None;

    for at in (0..lines.len()).rev() {
        let line = &lines[at];
        if parse_option_line(line).is_some() {
            options.insert(0, line.clone());
            continue;
        }
        let said = split_sentences(&clean_inline(line));
        let last_ask = said.iter().rposition(|s| is_asking(s));
        let Some(idx) = last_ask else {
            if !said.is_empty() && said.iter().all(|s| is_tail_sentence(s)) {
                for s in said.into_iter().rev() {
                    tail.insert(0, s);
                }
                continue;
            }
            return None;
        };
        if !said[idx + 1..].iter().all(|s| is_tail_sentence(s)) {
            return None;
        }
        let mut first = idx;
        while first > 0 && is_asking(&said[first - 1]) {
            first -= 1;
        }
        for s in said[idx + 1..].iter().rev() {
            tail.insert(0, s.clone());
        }
        let question = said[first..=idx].join(" ");
        found_q = Some((question, at));
        break;
    }

    let (question, q_at) = found_q?;
    if question.len() < 3 {
        return None;
    }

    if options.is_empty() && picks_among_options(&question) {
        let mut i = q_at;
        while i > 0 {
            i -= 1;
            if parse_option_line(&lines[i]).is_some() {
                options.insert(0, lines[i].clone());
            } else {
                break;
            }
        }
        if options.len() < 2 {
            options.clear();
        }
    }

    let mut choices: Vec<String> = options
        .iter()
        .map(|l| option_label(l))
        .filter(|s| !s.is_empty())
        .take(MAX_CHOICES)
        .collect();
    if choices.len() < 2 {
        let inline = extract_trailing_inline_choices(&lines[q_at]);
        if inline.len() >= 2 {
            choices = inline;
        }
    }
    if choices.len() < 2 && is_yes_no_question(&question) {
        choices = vec!["Yes".into(), "No".into()];
    }

    let mut suggested = None;
    if let Some(wanted) = extract_suggested(&tail.join(" ")) {
        let wl = wanted.to_ascii_lowercase();
        if let Some(existing) = choices
            .iter()
            .find(|c| {
                let cl = c.to_ascii_lowercase();
                cl.contains(&wl) || wl.contains(&cl)
            })
            .cloned()
        {
            suggested = Some(existing);
        } else {
            suggested = Some(wanted.clone());
            choices.insert(0, wanted);
            choices.truncate(MAX_CHOICES);
        }
    }
    if choices.is_empty() {
        choices.push(YOU_DECIDE.into());
    }
    Some(ReplyQuestion {
        question,
        choices,
        suggested,
    })
}

/// A single selectable option on an `OwnerCard` or inline session question (`QuestionForm.tsx` 1:1).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OwnerQuestionOption {
    pub label: String,
    pub description: String,
}

/// A structured multiple-choice question from `inmem` (`ask_question`) or parsed from prose reply.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OwnerQuestion {
    pub question: String,
    pub header: String,
    pub multi_select: bool,
    pub options: Vec<OwnerQuestionOption>,
}

/// Parses `questions` array from an `inmem` pending `OwnerCard` JSON payload.
pub fn parse_owner_questions(card: &Value) -> Vec<OwnerQuestion> {
    let Some(arr) = card.get("questions").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for q in arr {
        let question = q
            .get("question")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        if question.is_empty() {
            continue;
        }
        let header = q
            .get("header")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let multi_select = q
            .get("multi_select")
            .or_else(|| q.get("multiSelect"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let options = q
            .get("options")
            .and_then(Value::as_array)
            .map(|opts| {
                opts.iter()
                    .filter_map(|o| {
                        let label = o
                            .get("label")
                            .and_then(Value::as_str)
                            .or_else(|| o.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())?
                            .to_string();
                        let description = o
                            .get("description")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("")
                            .to_string();
                        Some(OwnerQuestionOption { label, description })
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        if !options.is_empty() {
            out.push(OwnerQuestion {
                question,
                header,
                multi_select,
                options,
            });
        }
    }
    out
}

/// Splits an inline prose question with bold/comma/or alternatives into crisp button choices.
fn extract_inline_or_choices(body: &str) -> Vec<String> {
    // 1. Prefer explicitly bolded options like `**HTML5 Canvas + JavaScript**`, `**Rust**`, `**Python**`
    let mut bolds: Vec<String> = Vec::new();
    let mut rest = body;
    while let Some(s) = rest.find("**") {
        let after = &rest[s + 2..];
        let Some(e) = after.find("**") else {
            break;
        };
        let chunk = after[..e].trim().trim_end_matches([':', '.', ',']).trim();
        if chunk.len() >= 2 && chunk.len() <= 64 && !bolds.iter().any(|b| b.eq_ignore_ascii_case(chunk)) {
            bolds.push(chunk.to_string());
        }
        rest = &after[e + 2..];
    }
    if bolds.len() >= 2 {
        return bolds.into_iter().take(MAX_CHOICES).collect();
    }
    // 2. Try comma / ` or ` alternatives inside the sentence ending with `?`
    let clean = clean_inline(body);
    let q_part = clean.split('?').next().unwrap_or(&clean);
    let after_colon = q_part.rsplit_once(':').map(|(_, r)| r).unwrap_or(q_part);
    let tail = after_colon
        .split_once(" a ")
        .map(|(_, r)| r)
        .or_else(|| after_colon.split_once(" in ").map(|(_, r)| r))
        .unwrap_or(after_colon);
    if tail.contains(" or ") {
        let parts: Vec<String> = tail
            .replace(", or ", " | ")
            .replace(" or ", " | ")
            .replace(", ", " | ")
            .split(" | ")
            .map(|p| {
                p.trim()
                    .trim_start_matches("a ")
                    .trim_start_matches("an ")
                    .trim_end_matches(['?', '.', ','])
                    .trim()
                    .to_string()
            })
            .filter(|p| p.len() >= 2 && p.len() <= 64)
            .collect();
        if parts.len() >= 2 {
            return parts.into_iter().take(MAX_CHOICES).collect();
        }
    }
    if is_yes_no_question(&clean) {
        return vec!["Yes".into(), "No".into()];
    }
    vec![YOU_DECIDE.into()]
}

/// Extracts clickable selection-based questions from ANY settled assistant reply:
/// - Handles multi-question numbered clarification lists (e.g. `1. Format: ...?`, `2. Location: ...?`)
/// - Falls back to `detect_reply_question` for single trailing questions (`replyQuestion.ts` 1:1)
pub fn extract_inline_reply_questions(text: &str) -> Vec<OwnerQuestion> {
    let norm = text.replace('\r', "");
    let mut numbered: Vec<OwnerQuestion> = Vec::new();
    for line in norm.lines() {
        let trimmed = line.trim();
        let Some(rest) = parse_option_line(trimmed) else {
            continue;
        };
        // Only treat numbered lines (`1. ...`, `2. ...`) that actually ask a question or offer choices
        let is_numbered = trimmed
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_digit());
        if !is_numbered {
            continue;
        }
        let cleaned = clean_inline(&rest);
        let asks_something = cleaned.contains('?')
            || cleaned.to_ascii_lowercase().contains("let me know")
            || cleaned.to_ascii_lowercase().contains("whether you want")
            || cleaned.to_ascii_lowercase().contains("would you like");
        if !asks_something {
            continue;
        }
        let (header, q_body_raw) = rest
            .split_once(':')
            .map(|(h, b)| (clean_inline(h), b.trim()))
            .unwrap_or((String::new(), &rest));
        let q_text = clean_inline(q_body_raw);
        let choices = extract_inline_or_choices(q_body_raw);
        if !q_text.is_empty() && !choices.is_empty() {
            numbered.push(OwnerQuestion {
                question: q_text,
                header,
                multi_select: false,
                options: choices
                    .into_iter()
                    .map(|label| OwnerQuestionOption {
                        label,
                        description: String::new(),
                    })
                    .collect(),
            });
        }
    }
    if numbered.len() >= 2 {
        return numbered;
    }
    if let Some(single) = detect_reply_question(text) {
        return vec![OwnerQuestion {
            question: single.question,
            header: String::new(),
            multi_select: false,
            options: single
                .choices
                .into_iter()
                .map(|label| {
                    let description = if single.suggested.as_deref() == Some(label.as_str()) {
                        "Suggested default".into()
                    } else {
                        String::new()
                    };
                    OwnerQuestionOption { label, description }
                })
                .collect(),
        }];
    }
    numbered
}

/// 1:1 port of `src/integrations/harness/core/sessionScratch.ts::finishSessionScratch`:
/// tells `inmem` (`POST /v1/memory/session/temp`, `op: "finish"`) to clean scratch files
/// created by `provider_session_id` in `.incord/temp` when a session closes/archives.
pub fn finish_session_scratch(provider_session_id: &str) {
    let id = provider_session_id.trim();
    if id.is_empty() {
        return;
    }
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    let _ = post_json(
        &client,
        &engine_api::memory::session_temp(),
        json!({
            "op": "finish",
            "session_id": id,
            "keep_secs": 7_200,
        }),
        tok.as_deref(),
    );
}

/// Raises a decision card on `inmem` (`POST /v1/owner/enqueue`, `source: "continuation"`)
/// so the proxy or phone/owner can answer an agent's prose question (`replyAsks.ts`).
pub fn raise_reply_ask_card(
    session_id: &str,
    provider_session_id: &str,
    cwd: &str,
    block_id: &str,
    ask: &ReplyQuestion,
) -> Result<Option<String>, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let title: String = ask.question.chars().take(200).collect();
    let options: Vec<Value> = ask
        .choices
        .iter()
        .map(|label| {
            let desc = if ask.suggested.as_deref() == Some(label.as_str()) {
                "What the agent said it would do with no answer"
            } else {
                ""
            };
            json!({ "label": label, "description": desc })
        })
        .collect();
    let body = json!({
        "title": title,
        "detail": format!(
            "project: {cwd}\nThe agent ended its reply with this question. Your answer goes back to it as its next message."
        ),
        "severity": 3,
        "source": REPLY_ASK_SOURCE,
        "project": cwd,
        "cwd": cwd,
        "session_id": provider_session_id,
        "dedup_key": format!("reply-ask:{session_id}:{block_id}"),
        "questions": [{ "question": ask.question, "options": options }],
    });
    let ans = post_json(&client, &engine_api::owner::enqueue(), body, tok.as_deref())?;
    let ok = ans.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let token = ans
        .get("token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from);
    Ok(if ok { token } else { None })
}

/// Formats the answered decision card back into the agent's next message (`replyAsks.ts::replyAskAnswer`).
pub fn reply_ask_answer_prompt(verb: &str, decided_by: &str) -> Option<String> {
    let answer = verb.strip_prefix("change:")?.trim();
    if answer.is_empty() {
        return None;
    }
    let who = if decided_by.eq_ignore_ascii_case("proxy") {
        "Your proxy"
    } else {
        "The owner"
    };
    Some(format!(
        "{who} answered your question: {answer}\nContinue with that answer; do not ask it again."
    ))
}

/// Extracts the approved action detail for a late approval (`lateApprovals.ts::approvedAction`).
pub fn approved_action_excerpt(detail: &str) -> String {
    let kept: Vec<&str> = detail
        .lines()
        .filter(|l| {
            !l.starts_with("project: ")
                && !l.starts_with("session: ")
                && !l.starts_with("agent: ")
                && !l.starts_with("Approve = ")
        })
        .collect();
    let joined = kept.join("\n").trim().to_string();
    if joined.chars().count() > ACTION_CHARS {
        let cut: String = joined.chars().take(ACTION_CHARS).collect();
        format!("{cut}\n[cut]")
    } else {
        joined
    }
}

/// Builds the resume prompt for an approval granted after the agent's pre-tool wait expired (`lateApprovals.ts`).
pub fn late_approval_prompt(title: &str, decided_by: &str, detail: &str) -> String {
    let what = if title.trim().is_empty() {
        "the action you were waiting on"
    } else {
        title.trim()
    };
    let approved = if decided_by.eq_ignore_ascii_case("owner") {
        "The owner approved it"
    } else if decided_by.eq_ignore_ascii_case("proxy") {
        "Your proxy approved it"
    } else {
        "It was approved"
    };
    let action = approved_action_excerpt(detail);
    if action.is_empty() {
        format!("{approved} after you stopped waiting: {what}. Go ahead and do it now, then carry on with the task.")
    } else {
        format!(
            "{approved} after you stopped waiting: {what}.\nThe approved action, as the card showed it:\n{action}\nIf it was already done another way, or is no longer needed, say so and do nothing. Otherwise do exactly this now, then carry on with the task."
        )
    }
}

/// Claims single delivery of a decided owner card (`POST /v1/owner/delivered`).
pub fn claim_owner_card_delivered(token: &str) -> Result<bool, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = post_json(
        &client,
        &engine_api::owner::delivered(),
        json!({ "token": token }),
        tok.as_deref(),
    )?;
    Ok(val
        .get("claimed")
        .or_else(|| val.get("ok"))
        .and_then(Value::as_bool)
        .unwrap_or(false))
}

const THREAD_TITLE_PROMPT: &str = "\
Generate a title that will help the user recognize this coding session weeks later.
Also identify one GitHub issue or pull request only when the user explicitly refers to it by number or URL.
Return JSON with exactly two keys: title and workItem.
workItem must be null or an object with exactly two keys: kind (\"issue\" or \"pr\") and number (a positive integer copied from the user message).
Never invent a work item number. If the reference is ambiguous or has no number, return null.
Do not call tools. Reply with JSON only.
Editorial rules:
- 3-8 words, fewer than 40 characters.
- Compact noun phrase or clear action phrase.
- Avoid quotes, labels, filler, and trailing punctuation.";

pub fn build_thread_title_prompt(message: &str) -> String {
    let clipped: String = message.chars().take(8_000).collect();
    format!("{THREAD_TITLE_PROMPT}\n\nUser message:\n{clipped}")
}

pub fn sanitize_thread_title(raw: &str) -> String {
    let first_line = raw
        .trim()
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .trim_matches(|c| matches!(c, '\'' | '"' | '`'))
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if first_line.is_empty() {
        return String::new();
    }
    let low = first_line.to_ascii_lowercase();
    if [
        "invalid api key",
        "credit balance is too low",
        "authentication_error",
        "failed to authenticate",
        "not logged in",
        "rate_limit_error",
        "insufficient_quota",
        "unauthorized",
    ]
    .iter()
    .any(|bad| low.contains(bad))
    {
        return String::new();
    }
    if first_line.chars().count() <= TITLE_LIMIT {
        first_line
    } else {
        let cut: String = first_line.chars().take(TITLE_LIMIT - 3).collect();
        format!("{}...", cut.trim_end())
    }
}

pub fn parse_generated_session_title(raw: &str, message: &str) -> Option<GeneratedSessionTitle> {
    if let (Some(s), Some(e)) = (raw.find('{'), raw.rfind('}'))
        && e > s
        && let Ok(v) = serde_json::from_str::<Value>(&raw[s..=e])
        && let Some(t) = v.get("title").and_then(Value::as_str)
    {
        let title = sanitize_thread_title(t);
        if !title.is_empty() {
            let wi = v.get("workItem").and_then(|w| {
                let kind = w.get("kind").and_then(Value::as_str)?;
                let number = w.get("number").and_then(Value::as_u64)?;
                if matches!(kind, "issue" | "pr")
                    && number > 0
                    && message.contains(&number.to_string())
                {
                    Some(GeneratedWorkItemHint {
                        kind: kind.to_string(),
                        number,
                    })
                } else {
                    None
                }
            });
            return Some(GeneratedSessionTitle { title, work_item: wi });
        }
    }
    let fallback = sanitize_thread_title(raw);
    if fallback.is_empty() || fallback.contains('{') || fallback.contains('}') {
        return None;
    }
    let words = fallback.split_whitespace().count();
    if !(2..=10).contains(&words) {
        return None;
    }
    Some(GeneratedSessionTitle {
        title: fallback,
        work_item: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_prose_question_options_and_suggested_default() {
        let reply = "I checked the database schema.\n\nWhich migration strategy should I use?\n1. Add a nullable column\n2. Create a separate table\nIf you have no preference, I'll go with Add a nullable column.";
        let q = detect_reply_question(reply).expect("should detect question");
        assert!(q.question.contains("migration strategy"));
        assert_eq!(q.choices, vec!["Add a nullable column", "Create a separate table"]);
        assert_eq!(q.suggested.as_deref(), Some("Add a nullable column"));

        assert!(detect_reply_question("Done! Let me know if you have any other questions?").is_none());
        let yn = detect_reply_question("Should I push this commit now?").expect("yes/no");
        assert_eq!(yn.choices, vec!["Yes", "No"]);

        let inline_go = detect_reply_question(
            "Here is the plan.\n\nWould you like to **Go**, **Talk more**, or **Research more**?",
        )
        .expect("inline Go/Talk more/Research more choices");
        assert_eq!(
            inline_go.choices,
            vec!["Go", "Talk more", "Research more"]
        );
    }

    #[test]
    fn formats_reply_ask_late_approval_and_parses_generated_titles() {
        let ans = reply_ask_answer_prompt("change:Yes", "proxy").unwrap();
        assert!(ans.starts_with("Your proxy answered your question: Yes"));

        let late = late_approval_prompt(
            "Run cargo test",
            "owner",
            "project: D:/repo\ncommand: cargo test\nApprove = run",
        );
        assert!(late.contains("The owner approved it"));
        assert!(late.contains("command: cargo test"));
        assert!(!late.contains("Approve = "));

        let parsed = parse_generated_session_title(
            r#"{"title":"Fix OAuth token refresh","workItem":{"kind":"issue","number":42}}"#,
            "Please fix issue #42 OAuth refresh bug",
        )
        .unwrap();
        assert_eq!(parsed.title, "Fix OAuth token refresh");
        assert_eq!(parsed.work_item.unwrap().number, 42);
    }
}
