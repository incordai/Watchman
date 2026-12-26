//! 1:1 pure-Rust port of `D:\Projects\watchman\src\features\chat\model\replyQualityJudge.ts`.
//!
//! Deterministic <1ms reply quality check + async fire-and-forget telemetry to Inagent's
//! background Heartbeat Reply-Judge (`POST /v1/personal/judge/record`).

#![deny(unsafe_code)]

use serde_json::json;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReplyJudgeIssue {
    pub code: &'static str,
    pub severity: &'static str,
    pub detail: &'static str,
}

#[derive(Clone, Debug, Default)]
pub struct ReplyJudgeInput<'a> {
    pub question: &'a str,
    pub reply: &'a str,
    pub chat_window: bool,
    pub whiteboard_requested: bool,
    pub whiteboard_calls_executed: usize,
    pub whiteboard_failed: bool,
    pub has_live_data: bool,
    pub has_missing_dna_task: bool,
}

#[derive(Clone, Debug, Default)]
pub struct ReplyJudgeVerdict {
    pub pass: bool,
    pub needs_retry: bool,
    pub issues: Vec<ReplyJudgeIssue>,
    pub retry_instructions: String,
}

fn contains_any_ci(haystack: &str, needles: &[&str]) -> bool {
    let low = haystack.to_ascii_lowercase();
    needles.iter().any(|n| low.contains(n))
}

fn has_raw_markdown_heading(text: &str) -> bool {
    text.lines().any(|line| {
        let t = line.trim_start();
        (t.starts_with("# ") || t.starts_with("## ") || t.starts_with("### ")) && t.len() > 3
    })
}

fn has_raw_score_clutter(text: &str) -> bool {
    let low = text.to_ascii_lowercase();
    for part in low.split('(').skip(1) {
        if let Some(inner) = part.split(')').next() {
            let trimmed = inner.trim();
            let digits_prefix = trimmed.chars().take_while(|c| c.is_ascii_digit()).count();
            if digits_prefix > 0 {
                let tail = trimmed[digits_prefix..].trim();
                if matches!(tail, "pt" | "pts" | "point" | "points" | "upvote" | "upvotes" | "↑") {
                    return true;
                }
            }
        }
    }
    false
}

/// Deterministically evaluates whether `reply` met Watchman's quality bar (<1ms, zero tokens).
pub fn judge_chat_reply(input: &ReplyJudgeInput<'_>) -> ReplyJudgeVerdict {
    let mut issues: Vec<ReplyJudgeIssue> = Vec::new();
    let q = input.question.trim();
    let r = input.reply.trim();

    if r.len() < 16
        || contains_any_ci(
            r,
            &["as an ai language model", "i'm just an ai", "i am just an ai"],
        )
    {
        issues.push(ReplyJudgeIssue {
            code: "generic_or_empty",
            severity: "high",
            detail: "Reply was empty or used a generic AI refusal instead of a direct, personalized answer.",
        });
    }

    if input.whiteboard_requested
        && (input.whiteboard_calls_executed == 0 || input.whiteboard_failed)
    {
        issues.push(ReplyJudgeIssue {
            code: "whiteboard_missing_draw",
            severity: "high",
            detail: "The user asked for a Whiteboard visual/chart/diagram, but no valid drawing succeeded on the board.",
        });
    }

    if input.has_live_data
        && contains_any_ci(
            r,
            &[
                "i don't have access to real-time",
                "i do not have access to real-time",
                "i don't have access to live",
                "i cannot browse the internet",
                "my knowledge cutoff",
                "i don't have access to your email",
                "i don't have access to your inbox",
                "i don't have access to your calendar",
                "i don't have access to your whatsapp",
            ],
        )
    {
        issues.push(ReplyJudgeIssue {
            code: "ignored_live_data",
            severity: "high",
            detail: "Watchman already injected live local data, yet the reply falsely claimed it lacked live access.",
        });
    }

    let focused_q = contains_any_ci(
        q,
        &[
            "grow", "growth", "business", "company", "marketing", "startup", "bitcoin", "btc",
            "crypto", "stock", "stocks", "earnings", "finance", "revenue", "project", "product",
            "whiteboard", "chart", "graph", "code", "bug", "error", "deploy",
        ],
    );
    if focused_q
        && contains_any_ci(r, &["did you know"])
        && contains_any_ci(
            r,
            &[
                "cortisol", "adenosine", "caffeine", "circadian", "melatonin",
                "physiological sigh", "baylor sleep",
            ],
        )
    {
        issues.push(ReplyJudgeIssue {
            code: "unrelated_did_you_know",
            severity: "high",
            detail: "The reply pasted unrelated trivia onto a focused question.",
        });
    }

    if input.chat_window && (has_raw_markdown_heading(r) || has_raw_score_clutter(r)) {
        issues.push(ReplyJudgeIssue {
            code: "voice_format_clutter",
            severity: "medium",
            detail: "Personal chat reply included raw Markdown headings or raw point counts like '(50 pts)'.",
        });
    }

    let debugging_or_stop = contains_any_ci(
        q,
        &[
            "error", "exception", "stack trace", "crash", "bug", "fix", "compile", "cargo",
            "vitest", "typescript", "stop asking", "don't ask", "no questions",
        ],
    );
    if input.chat_window
        && input.has_missing_dna_task
        && !input.whiteboard_requested
        && q.len() >= 12
        && !debugging_or_stop
        && !r.contains('?')
    {
        issues.push(ReplyJudgeIssue {
            code: "missed_dna_question",
            severity: "medium",
            detail: "Personal chat turn omitted a short natural follow-up question for an empty User DNA field.",
        });
    }

    let high_count = issues.iter().filter(|i| i.severity == "high").count();
    let needs_retry = high_count > 0 || issues.len() >= 2;
    let retry_instructions = if needs_retry {
        let mut lines = vec![
            "<watchman_reply_judge_retry>".to_string(),
            "Your previous draft did not meet Watchman's requirements. Fix EVERY issue below:".to_string(),
        ];
        for (idx, issue) in issues.iter().enumerate() {
            lines.push(format!("{}. [{}] {}", idx + 1, issue.code, issue.detail));
        }
        lines.push("</watchman_reply_judge_retry>".to_string());
        lines.join("\n")
    } else {
        String::new()
    };

    ReplyJudgeVerdict {
        pass: issues.is_empty(),
        needs_retry,
        issues,
        retry_instructions,
    }
}

/// Fire-and-forget handoff of `(question, reply, judge_issues)` to Inagent's background
/// Heartbeat Reply-Judge (`POST /v1/personal/judge/record`).
pub fn record_reply_judge_turn_async(
    question: String,
    reply: String,
    mode: String,
    issues: Vec<String>,
    retried: bool,
    had_live_data: bool,
    had_whiteboard: bool,
) {
    let q = question.trim().chars().take(600).collect::<String>();
    let r = reply.trim().chars().take(1200).collect::<String>();
    if q.is_empty() || r.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        let _ = crate::record_personal_judge(json!({
            "question": q,
            "reply": r,
            "mode": mode,
            "issues": issues,
            "retried": retried,
            "had_live_data": had_live_data,
            "had_whiteboard": had_whiteboard,
        }));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_false_no_access_and_voice_clutter() {
        let v = judge_chat_reply(&ReplyJudgeInput {
            question: "What is BTC trading at today?",
            reply: "## Market\nI don't have access to real-time prices (42 pts).",
            chat_window: true,
            whiteboard_requested: false,
            whiteboard_calls_executed: 0,
            whiteboard_failed: false,
            has_live_data: true,
            has_missing_dna_task: false,
        });
        assert!(!v.pass);
        assert!(v.needs_retry);
        assert!(v.issues.iter().any(|i| i.code == "ignored_live_data"));
        assert!(v.issues.iter().any(|i| i.code == "voice_format_clutter"));
    }

    #[test]
    fn passes_clean_personalized_reply() {
        let v = judge_chat_reply(&ReplyJudgeInput {
            question: "How is BTC moving today?",
            reply: "Bitcoin is trading near $94,200 today, up about 2.1% over the last 24 hours on steady spot ETF inflows. Are you planning to rebalance this week?",
            chat_window: true,
            whiteboard_requested: false,
            whiteboard_calls_executed: 0,
            whiteboard_failed: false,
            has_live_data: true,
            has_missing_dna_task: true,
        });
        assert!(v.pass);
        assert!(!v.needs_retry);
    }
}
