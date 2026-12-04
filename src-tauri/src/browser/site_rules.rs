// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Deterministic site rules, human pacing, daily submit caps, and CAPTCHA
//! handoff for Watchman Browser agent automation (Doc 22 A3/A4).
//!
//! Watchman NEVER solves, clicks through, waits out, or bypasses a CAPTCHA or
//! anti-bot verification gate. When one is detected, automated actions halt
//! immediately with [`CAPTCHA_PERSON_NEEDED`] so the owner can take over in the
//! visible browser tab.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::agent::Target;
use super::PickedElement;

pub const CAPTCHA_PERSON_NEEDED: &str = "CAPTCHA_PERSON_NEEDED";
pub const ASSISTED_ONLY_REQUIRED: &str = "ASSISTED_ONLY_REQUIRED";
pub const PACING_COOLDOWN: &str = "PACING_COOLDOWN";
pub const DAILY_CAP_REACHED: &str = "DAILY_CAP_REACHED";

pub const CAPTCHA_NEXT_STEP: &str =
    "Pause automation and let the owner solve the verification directly in the visible browser tab.";

const MS_PER_DAY: u64 = 86_400_000;

/// Deterministic per-site automation guardrails.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteActionRule {
    pub site: &'static str,
    pub min_pacing_ms: u64,
    pub assisted_only_submit: bool,
    pub daily_submit_cap: u32,
}

/// Returns the deterministic action rule for `site` (a social site id or default).
pub fn rule_for_site(site: &str) -> SiteActionRule {
    match site.trim().to_ascii_lowercase().as_str() {
        "whatsapp" => SiteActionRule {
            site: "whatsapp",
            min_pacing_ms: 20_000,
            assisted_only_submit: false,
            daily_submit_cap: 60,
        },
        "linkedin" => SiteActionRule {
            site: "linkedin",
            min_pacing_ms: 10_000,
            assisted_only_submit: true,
            daily_submit_cap: 20,
        },
        "x" => SiteActionRule {
            site: "x",
            min_pacing_ms: 5_000,
            assisted_only_submit: false,
            daily_submit_cap: 30,
        },
        "reddit" => SiteActionRule {
            site: "reddit",
            min_pacing_ms: 5_000,
            assisted_only_submit: false,
            daily_submit_cap: 30,
        },
        "instagram" => SiteActionRule {
            site: "instagram",
            min_pacing_ms: 5_000,
            assisted_only_submit: false,
            daily_submit_cap: 30,
        },
        "facebook" => SiteActionRule {
            site: "facebook",
            min_pacing_ms: 5_000,
            assisted_only_submit: false,
            daily_submit_cap: 30,
        },
        "tiktok" => SiteActionRule {
            site: "tiktok",
            min_pacing_ms: 5_000,
            assisted_only_submit: false,
            daily_submit_cap: 30,
        },
        _ => SiteActionRule {
            site: "default",
            min_pacing_ms: 2_000,
            assisted_only_submit: false,
            daily_submit_cap: 100,
        },
    }
}

/// Structured handoff returned when a CAPTCHA or anti-bot gate is detected.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptchaChallenge {
    pub code: &'static str,
    pub provider: &'static str,
    pub guide: String,
    pub next_step: &'static str,
}

impl CaptchaChallenge {
    pub fn format_refusal(&self) -> String {
        format!(
            "{}: {} Next step: {}",
            self.code, self.guide, self.next_step
        )
    }
}

fn captcha(provider: &'static str, guide: impl Into<String>) -> CaptchaChallenge {
    CaptchaChallenge {
        code: CAPTCHA_PERSON_NEEDED,
        provider,
        guide: guide.into(),
        next_step: CAPTCHA_NEXT_STEP,
    }
}

/// Detects CAPTCHA, Turnstile, Arkose/FunCaptcha, and human-verification gates
/// from the page's URL, title, and visible text snippet.
pub fn detect_captcha_challenge(
    url: &str,
    title: &str,
    text_snippet: &str,
) -> Option<CaptchaChallenge> {
    let url_lc = url.to_ascii_lowercase();
    let title_lc = title.to_ascii_lowercase();
    let text_lc = text_snippet.to_ascii_lowercase();

    // Cloudflare Turnstile / interstitial challenge
    if url_lc.contains("/cdn-cgi/challenge-platform")
        || url_lc.contains("challenges.cloudflare.com")
        || title_lc.contains("just a moment")
        || title_lc.contains("attention required! | cloudflare")
        || text_lc.contains("cf-turnstile")
        || text_lc.contains("cloudflare turnstile")
        || text_lc.contains("checking your browser before accessing")
        || text_lc.contains("checking if the site connection is secure")
    {
        return Some(captcha(
            "cloudflare_turnstile",
            "Cloudflare Turnstile or browser verification gate detected on this page.",
        ));
    }

    // reCAPTCHA (avoid false positives from passive "Protected by reCAPTCHA" footers)
    let passive_recaptcha_footer = text_lc.contains("protected by recaptcha")
        && !text_lc.contains("i'm not a robot")
        && !text_lc.contains("im not a robot")
        && !text_lc.contains("select all images with")
        && !text_lc.contains("select all squares with");
    if url_lc.contains("google.com/recaptcha")
        || url_lc.contains("recaptcha.net")
        || url_lc.contains("/sorry/index")
        || title_lc.contains("recaptcha")
        || text_lc.contains("i'm not a robot")
        || text_lc.contains("im not a robot")
        || text_lc.contains("select all images with")
        || text_lc.contains("select all squares with")
        || (!passive_recaptcha_footer
            && (text_lc.contains("g-recaptcha")
                || (text_lc.contains("recaptcha")
                    && (text_lc.contains("verify")
                        || text_lc.contains("challenge")
                        || text_lc.contains("robot")))))
    {
        return Some(captcha(
            "recaptcha",
            "reCAPTCHA challenge detected on this page.",
        ));
    }

    // hCaptcha
    if url_lc.contains("hcaptcha.com")
        || title_lc.contains("hcaptcha")
        || text_lc.contains("h-captcha")
        || (text_lc.contains("hcaptcha")
            && (text_lc.contains("verify")
                || text_lc.contains("human")
                || text_lc.contains("challenge")
                || text_lc.contains("checkbox")))
    {
        return Some(captcha(
            "hcaptcha",
            "hCaptcha challenge detected on this page.",
        ));
    }

    // Arkose Labs / FunCaptcha
    if url_lc.contains("arkoselabs.com")
        || url_lc.contains("funcaptcha.com")
        || title_lc.contains("funcaptcha")
        || title_lc.contains("arkose")
        || text_lc.contains("funcaptcha")
        || text_lc.contains("arkose")
        || text_lc.contains("enforcement-challenge")
    {
        return Some(captcha(
            "arkose_funcaptcha",
            "Arkose/FunCaptcha verification challenge detected on this page.",
        ));
    }

    // Generic human verification / CAPTCHA gates
    let generic_phrases = [
        "verify you are human",
        "verify that you are human",
        "verify you're human",
        "prove you are human",
        "complete the captcha",
        "solve the captcha",
        "enter the captcha",
        "security verification",
        "are you a robot",
        "confirm you are human",
    ];
    if generic_phrases
        .iter()
        .any(|phrase| title_lc.contains(phrase) || text_lc.contains(phrase))
    {
        return Some(captcha(
            "human_verification",
            "Human or security verification gate detected on this page.",
        ));
    }

    None
}

/// Structured refusal returned by [`SitePacingGuard::check_and_record`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteRuleRefusal {
    pub code: &'static str,
    pub site: String,
    pub message: String,
    pub next_step: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u64>,
}

impl SiteRuleRefusal {
    pub fn format_refusal(&self) -> String {
        format!(
            "{}: {} Next step: {}",
            self.code, self.message, self.next_step
        )
    }
}

#[derive(Debug, Default)]
struct SiteCounters {
    last_action_ms: Option<u64>,
    day_bucket: u64,
    daily_submits: u32,
}

/// Thread-safe in-memory guard tracking per-site last-action timestamps and
/// daily submit counters.
#[derive(Debug, Default)]
pub struct SitePacingGuard {
    sites: Mutex<HashMap<String, SiteCounters>>,
}

impl SitePacingGuard {
    pub fn new() -> Self {
        Self::default()
    }

    /// Checks site rules (assisted-only submit, daily submit cap, and human pacing)
    /// and records the action when permitted.
    pub fn check_and_record(
        &self,
        site: &str,
        is_submit: bool,
        now_ms: u64,
    ) -> Result<(), SiteRuleRefusal> {
        let normalized = site.trim().to_ascii_lowercase();
        let rule = rule_for_site(&normalized);

        if is_submit && rule.assisted_only_submit {
            return Err(SiteRuleRefusal {
                code: ASSISTED_ONLY_REQUIRED,
                site: rule.site.to_string(),
                message: format!(
                    "Automated submit/send is disabled on {} (assisted-only mode).",
                    rule.site
                ),
                next_step: format!(
                    "Keep the compliant draft ready in the visible {} tab and ask the owner to review and click Post/Send.",
                    rule.site
                ),
                retry_after_ms: None,
            });
        }

        let key = if rule.site == "default" && !normalized.is_empty() {
            normalized
        } else {
            rule.site.to_string()
        };

        let mut map = self.sites.lock().unwrap_or_else(|e| e.into_inner());
        let entry = map.entry(key).or_default();
        let day_bucket = now_ms / MS_PER_DAY;
        if entry.day_bucket != day_bucket {
            entry.day_bucket = day_bucket;
            entry.daily_submits = 0;
        }

        if is_submit && entry.daily_submits >= rule.daily_submit_cap {
            return Err(SiteRuleRefusal {
                code: DAILY_CAP_REACHED,
                site: rule.site.to_string(),
                message: format!(
                    "Daily automated submit cap ({}/{}) reached for {}.",
                    entry.daily_submits, rule.daily_submit_cap, rule.site
                ),
                next_step: format!(
                    "Pause automated submissions on {} until the next UTC day or ask the owner to continue manually.",
                    rule.site
                ),
                retry_after_ms: None,
            });
        }

        if let Some(last_ms) = entry.last_action_ms {
            let elapsed = now_ms.saturating_sub(last_ms);
            if elapsed < rule.min_pacing_ms {
                let wait_ms = rule.min_pacing_ms - elapsed;
                return Err(SiteRuleRefusal {
                    code: PACING_COOLDOWN,
                    site: rule.site.to_string(),
                    message: format!(
                        "Action paced on {}: wait {} ms before the next automated action (minimum {} ms).",
                        rule.site, wait_ms, rule.min_pacing_ms
                    ),
                    next_step: format!(
                        "Wait at least {} ms before retrying the next action on {}.",
                        wait_ms, rule.site
                    ),
                    retry_after_ms: Some(wait_ms),
                });
            }
        }

        entry.last_action_ms = Some(now_ms);
        if is_submit {
            entry.daily_submits = entry.daily_submits.saturating_add(1);
        }
        Ok(())
    }
}

static GLOBAL_GUARD: OnceLock<SitePacingGuard> = OnceLock::new();

pub fn global_guard() -> &'static SitePacingGuard {
    GLOBAL_GUARD.get_or_init(SitePacingGuard::new)
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Checks whether a button/control label denotes an outgoing submit/publish/send
/// action rather than opening a draft composer.
fn label_looks_like_submit(raw: &str) -> bool {
    let text = raw.trim().to_ascii_lowercase();
    if text.is_empty() {
        return false;
    }
    // Opening a composer prepares a draft; never treat it as a final submit.
    const DRAFT_PHRASES: [&str; 6] = [
        "start a post",
        "new post",
        "create post",
        "write a post",
        "compose",
        "new message",
    ];
    if DRAFT_PHRASES.iter().any(|p| text.contains(p)) {
        return false;
    }
    const EXACT_SUBMITS: [&str; 12] = [
        "post",
        "send",
        "submit",
        "publish",
        "reply",
        "comment",
        "repost",
        "retweet",
        "share",
        "send message",
        "send now",
        "post now",
    ];
    if EXACT_SUBMITS.contains(&text.as_str()) {
        return true;
    }
    const PREFIX_SUBMITS: [&str; 6] = [
        "send ", "post ", "publish ", "submit ", "reply ", "comment ",
    ];
    PREFIX_SUBMITS.iter().any(|p| text.starts_with(p))
}

fn selector_looks_like_submit(raw: &str) -> bool {
    let sel = raw.trim().to_ascii_lowercase();
    if sel.is_empty() {
        return false;
    }
    const MARKERS: [&str; 9] = [
        "type=\"submit\"",
        "type='submit'",
        "type=submit",
        "tweetbutton",
        "send-button",
        "send_button",
        "share-actions__primary-action",
        "msg-form__send-button",
        "data-testid=\"send\"",
    ];
    MARKERS.iter().any(|m| sel.contains(m))
}

/// Pure heuristic for whether an agent `browser.click` / `browser.type` target
/// directly names a submit/send/post action.
pub fn looks_like_submit_target(action: &str, target: &Target) -> bool {
    if action != "click" && action != "down" && action != "up" {
        return false;
    }
    if target.text.as_deref().is_some_and(label_looks_like_submit) {
        return true;
    }
    if target.name.as_deref().is_some_and(label_looks_like_submit) {
        return true;
    }
    if target
        .selector
        .as_deref()
        .is_some_and(selector_looks_like_submit)
    {
        return true;
    }
    false
}

/// Pure heuristic for whether an inspected DOM element is a submit/send/post control.
pub fn looks_like_submit_element(element: &PickedElement) -> bool {
    if label_looks_like_submit(&element.text) || selector_looks_like_submit(&element.selector) {
        return true;
    }
    for attr in &element.attributes {
        let name = attr.name.to_ascii_lowercase();
        let val = attr.value.to_ascii_lowercase();
        if name == "type" && val == "submit" {
            return true;
        }
        if matches!(name.as_str(), "aria-label" | "title") && label_looks_like_submit(&attr.value) {
            return true;
        }
        if name == "data-testid"
            && (val.contains("tweetbutton")
                || val == "send"
                || val.contains("send-button")
                || val.contains("submit"))
        {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::NameValue;

    #[test]
    fn default_rules_match_doc_22_thresholds() {
        let wa = rule_for_site("whatsapp");
        assert_eq!(wa.min_pacing_ms, 20_000);
        assert!(!wa.assisted_only_submit);
        assert_eq!(wa.daily_submit_cap, 60);

        let li = rule_for_site("linkedin");
        assert_eq!(li.min_pacing_ms, 10_000);
        assert!(li.assisted_only_submit);
        assert_eq!(li.daily_submit_cap, 20);

        for site in ["x", "reddit", "instagram", "facebook", "tiktok"] {
            let rule = rule_for_site(site);
            assert_eq!(rule.site, site);
            assert_eq!(rule.min_pacing_ms, 5_000);
            assert!(!rule.assisted_only_submit);
            assert_eq!(rule.daily_submit_cap, 30);
        }

        let def = rule_for_site("unknown_site");
        assert_eq!(def.site, "default");
        assert_eq!(def.min_pacing_ms, 2_000);
        assert!(!def.assisted_only_submit);
        assert_eq!(def.daily_submit_cap, 100);
    }

    #[test]
    fn detects_cloudflare_recaptcha_hcaptcha_arkose_and_generic_gates() {
        let cf = detect_captcha_challenge(
            "https://example.com/cdn-cgi/challenge-platform/h/b/orchestrate",
            "Just a moment...",
            "Checking if the site connection is secure",
        )
        .expect("Cloudflare Turnstile must trigger");
        assert_eq!(cf.code, CAPTCHA_PERSON_NEEDED);
        assert_eq!(cf.provider, "cloudflare_turnstile");
        assert_eq!(cf.next_step, CAPTCHA_NEXT_STEP);

        let recaptcha = detect_captcha_challenge(
            "https://www.google.com/recaptcha/api2/anchor",
            "Verify",
            "I'm not a robot",
        )
        .expect("reCAPTCHA must trigger");
        assert_eq!(recaptcha.code, CAPTCHA_PERSON_NEEDED);
        assert_eq!(recaptcha.provider, "recaptcha");

        let hcaptcha = detect_captcha_challenge(
            "https://newassets.hcaptcha.com/captcha/v1/widget",
            "hCaptcha",
            "Please verify you are human",
        )
        .expect("hCaptcha must trigger");
        assert_eq!(hcaptcha.code, CAPTCHA_PERSON_NEEDED);
        assert_eq!(hcaptcha.provider, "hcaptcha");

        let arkose = detect_captcha_challenge(
            "https://client-api.arkoselabs.com/fc/gc/",
            "Verification",
            "Complete the FunCaptcha puzzle",
        )
        .expect("Arkose/FunCaptcha must trigger");
        assert_eq!(arkose.code, CAPTCHA_PERSON_NEEDED);
        assert_eq!(arkose.provider, "arkose_funcaptcha");

        let generic_verify = detect_captcha_challenge(
            "https://www.linkedin.com/checkpoint/challenge",
            "Security Verification",
            "Let's do a quick security verification to verify you are human.",
        )
        .expect("generic security verification must trigger");
        assert_eq!(generic_verify.code, CAPTCHA_PERSON_NEEDED);
        assert_eq!(generic_verify.next_step, CAPTCHA_NEXT_STEP);

        let generic_captcha = detect_captcha_challenge(
            "https://example.com/login",
            "Sign in",
            "Please complete the CAPTCHA below to continue.",
        )
        .expect("complete the captcha must trigger");
        assert_eq!(generic_captcha.code, CAPTCHA_PERSON_NEEDED);
    }

    #[test]
    fn clean_pages_do_not_false_positive_as_captcha() {
        let clean_pages = [
            (
                "https://www.linkedin.com/feed/",
                "Feed | LinkedIn",
                "Home My Network Jobs Messaging Notifications Start a post",
            ),
            (
                "https://web.whatsapp.com/",
                "WhatsApp",
                "Chats Search or start new chat Type a message",
            ),
            (
                "https://mail.google.com/mail/u/0/#inbox",
                "Inbox (3) - Gmail",
                "Compose Inbox Starred Sent Drafts",
            ),
            (
                "https://example.com/signup",
                "Create account",
                "Protected by reCAPTCHA and the Google Privacy Policy apply.",
            ),
        ];
        for (url, title, text) in clean_pages {
            assert_eq!(
                detect_captcha_challenge(url, title, text),
                None,
                "false positive on {url}"
            );
        }
    }

    #[test]
    fn linkedin_enforces_assisted_only_submit_while_allowing_drafting() {
        let guard = SitePacingGuard::new();
        // Drafting (non-submit) is allowed.
        assert!(guard.check_and_record("linkedin", false, 1_000).is_ok());
        // Automated submit is always refused on LinkedIn.
        let refusal = guard
            .check_and_record("linkedin", true, 20_000)
            .expect_err("LinkedIn submit must require owner click");
        assert_eq!(refusal.code, ASSISTED_ONLY_REQUIRED);
        assert_eq!(refusal.site, "linkedin");
        assert!(refusal.next_step.contains("owner"), "{}", refusal.next_step);
    }

    #[test]
    fn whatsapp_enforces_20_second_pacing_and_passes_after_cooldown() {
        let guard = SitePacingGuard::new();
        assert!(guard.check_and_record("whatsapp", true, 100_000).is_ok());

        // 5 seconds later: blocked with 15s remaining.
        let err = guard
            .check_and_record("whatsapp", false, 105_000)
            .expect_err("WhatsApp must enforce 20s pacing");
        assert_eq!(err.code, PACING_COOLDOWN);
        assert_eq!(err.retry_after_ms, Some(15_000));
        assert!(err.next_step.contains("15000"), "{}", err.next_step);

        // 19.999 seconds later: still blocked.
        let err2 = guard
            .check_and_record("whatsapp", true, 119_999)
            .expect_err("still inside 20s window");
        assert_eq!(err2.code, PACING_COOLDOWN);
        assert_eq!(err2.retry_after_ms, Some(1));

        // Exactly 20 seconds later: passes!
        assert!(guard.check_and_record("whatsapp", true, 120_000).is_ok());
    }

    #[test]
    fn daily_submit_cap_enforced_and_resets_next_day() {
        let guard = SitePacingGuard::new();
        let mut t = MS_PER_DAY + 10_000;
        // X has daily_submit_cap = 30 and min_pacing_ms = 5_000.
        for _ in 0..30 {
            assert!(guard.check_and_record("x", true, t).is_ok());
            t += 5_000;
        }
        // 31st submit on the same day is refused with DAILY_CAP_REACHED.
        let err = guard
            .check_and_record("x", true, t)
            .expect_err("31st submit must hit daily cap");
        assert_eq!(err.code, DAILY_CAP_REACHED);
        assert_eq!(err.site, "x");
        assert!(err.next_step.contains("owner") || err.next_step.contains("UTC"));

        // Non-submit actions after cooldown still work even after submit cap is hit.
        assert!(guard.check_and_record("x", false, t).is_ok());

        // Next UTC day resets the counter.
        let next_day = 2 * MS_PER_DAY + 10_000;
        assert!(guard.check_and_record("x", true, next_day).is_ok());
    }

    #[test]
    fn submit_target_and_element_detection_distinguish_draft_from_publish() {
        let post_btn = Target {
            role: Some("button".into()),
            name: Some("Post".into()),
            ..Target::default()
        };
        assert!(looks_like_submit_target("click", &post_btn));
        assert!(!looks_like_submit_target("type", &post_btn));

        let open_composer = Target {
            text: Some("Start a post".into()),
            ..Target::default()
        };
        assert!(!looks_like_submit_target("click", &open_composer));

        let send_sel = Target {
            selector: Some("button.msg-form__send-button".into()),
            ..Target::default()
        };
        assert!(looks_like_submit_target("click", &send_sel));

        let el = PickedElement {
            tag: "button".into(),
            selector: "#send".into(),
            path: String::new(),
            text: "Send".into(),
            html: String::new(),
            classes: vec![],
            attributes: vec![NameValue {
                name: "type".into(),
                value: "submit".into(),
            }],
            rect: Default::default(),
            styles: vec![],
            react: None,
        };
        assert!(looks_like_submit_element(&el));
    }
}
