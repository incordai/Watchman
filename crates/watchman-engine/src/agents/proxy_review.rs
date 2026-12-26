//! 1:1 pure-Rust port of `D:\Projects\watchman\src\features\memory\model\proxyReview.ts`
//! and `D:\Projects\watchman\src\features\sessions\model\proxyReviewer.ts`:
//! Hands permission requests from Auto/Supervised coding sessions (Claude, Codex, Antigravity)
//! to `inmem`'s Proxy (`POST /v1/owner/enqueue` with `source: "forward"`, `severity: 3`),
//! waits for the Proxy's verdict (`GET /v1/owner/wait`), and settles the card (`POST /v1/owner/decide`)
//! if answered elsewhere. Escalated cards or offline engine fall back safely (never auto-allow).

#![deny(unsafe_code)]

use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProxyVerdict {
    pub verb: String,
    pub note: String,
    pub reason: String,
    pub decided_by: String,
}

/// Exact `proxyReview.ts::usesProxyReview`: Claude, Codex, and Antigravity in Auto/Supervised mode.
pub fn uses_proxy_review(harness: &str, proxy_level: u8, planning: bool) -> bool {
    if planning || proxy_level < 2 {
        return false;
    }
    matches!(
        harness.trim().to_ascii_lowercase().as_str(),
        "claude" | "codex" | "antigravity" | "agy"
    )
}

/// Exact `proxyReview.ts::requestDetail`.
pub fn proxy_request_detail(title: &str, kind: &str, preview: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    if !kind.trim().is_empty() {
        lines.push(format!("kind: {}", kind.trim()));
    }
    if !title.trim().is_empty() {
        lines.push(format!("action: {}", title.trim()));
    }
    if !preview.trim().is_empty() {
        let clipped: String = preview.trim().chars().take(1_500).collect();
        lines.push(clipped);
    }
    lines.join("\n")
}

/// Maps an `inmem` owner/proxy verdict verb to a CLI approval decision (`"allow"` | `"deny"`).
/// Escalations or non-binary answers return `None` so the owner decides.
pub fn proxy_verdict_decision(verb: &str) -> Option<&'static str> {
    match verb.trim().to_ascii_lowercase().as_str() {
        "approve" | "allow" | "accept" => Some("allow"),
        "reject" | "dismiss" | "deny" | "decline" => Some("deny"),
        _ => None,
    }
}

/// Raises a `source: "forward"` decision card on `inmem` (`POST /v1/owner/enqueue`, `severity: 3`)
/// for the Proxy to review (`proxyReview.ts::raiseProxyCard`).
pub fn raise_proxy_card(
    title: &str,
    detail: &str,
    project: &str,
    session_id: &str,
) -> Result<Option<String>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let short_title: String = if title.trim().is_empty() {
        "Agent permission request".into()
    } else {
        title.trim().chars().take(200).collect()
    };
    let body = json!({
        "title": short_title,
        "detail": detail,
        "severity": 3,
        "source": "forward",
        "project": project,
        "cwd": project,
        "session_id": session_id,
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

/// Long-polls `GET /v1/owner/wait?token=...&timeout_secs=...` for the Proxy or Owner verdict.
pub fn await_proxy_verdict(token: &str, timeout_secs: u64) -> Result<Option<ProxyVerdict>, String> {
    let wait_s = timeout_secs.clamp(1, 25);
    let client = client_with_timeout((wait_s + 5) * 1_000);
    let tok = read_owner_token();
    let ans = get_json(
        &client,
        &engine_api::owner::wait(token, wait_s),
        tok.as_deref(),
    )?;
    let decided = ans
        .get("decided")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let verb = ans
        .get("verb")
        .or_else(|| ans.pointer("/verdict/verb"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if !decided && verb.is_empty() {
        return Ok(None);
    }
    Ok(Some(ProxyVerdict {
        verb,
        note: ans
            .get("note")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        reason: ans
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        decided_by: ans
            .get("decided_by")
            .or_else(|| ans.get("decidedBy"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    }))
}

/// Closes a previously raised proxy card when answered locally (`proxyReview.ts::settleProxyCard`).
pub fn settle_proxy_card(token: &str, decision: &str) -> Result<(), String> {
    let verb = if matches!(decision.trim(), "allow" | "approve" | "accept") {
        "approve"
    } else {
        "dismiss"
    };
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let _ = post_json(
        &client,
        &engine_api::owner::decide(),
        json!({ "token": token, "verb": verb }),
        tok.as_deref(),
    )?;
    Ok(())
}

/// Runs one full Proxy permission review round for a coding CLI (`proxyReviewer.ts` 1:1).
/// Returns `Some(true)` on allow, `Some(false)` on deny, or `None` if escalated/unreachable.
#[allow(clippy::too_many_arguments)]
pub fn review_coding_approval_via_proxy(
    harness: &str,
    proxy_level: u8,
    planning: bool,
    cwd: &str,
    session_id: &str,
    title: &str,
    kind: &str,
    preview: &str,
) -> Option<bool> {
    if !uses_proxy_review(harness, proxy_level, planning) {
        return None;
    }
    let detail = proxy_request_detail(title, kind, preview);
    let token = raise_proxy_card(title, &detail, cwd, session_id).ok().flatten()?;
    // Wait up to 20s for immediate Proxy decision (or owner decision on desktop/phone).
    if let Ok(Some(verdict)) = await_proxy_verdict(&token, 20) {
        return match proxy_verdict_decision(&verdict.verb) {
            Some("allow") => Some(true),
            Some("deny") => Some(false),
            _ => None,
        };
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_proxy_review_eligibility_and_verdicts_1_to_1() {
        assert!(uses_proxy_review("codex", 2, false));
        assert!(uses_proxy_review("claude", 3, false));
        assert!(uses_proxy_review("antigravity", 2, false));
        assert!(!uses_proxy_review("codex", 1, false));
        assert!(!uses_proxy_review("codex", 2, true));
        assert!(!uses_proxy_review("incode", 3, false));

        assert_eq!(proxy_verdict_decision("approve"), Some("allow"));
        assert_eq!(proxy_verdict_decision("reject"), Some("deny"));
        assert_eq!(proxy_verdict_decision("dismiss"), Some("deny"));
        assert_eq!(proxy_verdict_decision("escalate"), None);
        assert_eq!(proxy_verdict_decision("change:something"), None);

        let d = proxy_request_detail("Run npm test", "command", "npm test");
        assert!(d.contains("kind: command"));
        assert!(d.contains("action: Run npm test"));
    }
}
