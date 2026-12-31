//! Same-provider Quota / 429 / Auth Fallback Chain, Live Work Narration Prompt,
//! Live Sentence Streaming TTS Buffer, Context Window Lookup, and Default Model Resolver.
//!
//! 1:1 pure-Rust (`#![forbid(unsafe_code)]`) port of:
//! - `D:\Projects\watchman\src\features\providers\model\cliFallback.ts`
//! - `D:\Projects\watchman\src\app\hooks\useCliFallback.ts`
//! - `D:\Projects\watchman\src\features\voice\model\workNarration.ts`

#![forbid(unsafe_code)]

// Engine fallback, handoff, and session memory persistence imports.
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::Value;
use watchman_engine::{
    AgentModelSlot, ChatReply, HarnessStreamEvent, HarnessToolKind, HarnessTurnRequest,
    HarnessTurnResult, RunEvent, SavedSessionRecord, WatchmanCaptureEvent, app_log_line,
    build_transfer_packet, capture_watchman_events, check_session_saved_state, current_unix_ms,
    decide_owner_card_live, fetch_session_memory_with_context, harness_title,
    index_session_record, load_engine_config, load_local_sessions, load_session_index,
    read_attachment_info, resolve_agent_slot_default, run_harness_turn, save_session_index,
    send_engine_chat, should_use_incode_chat, sniff_mime_type, wsession_conv_id,
};
pub use watchman_engine::sessions::memory::write_and_verify_memory_handoff;
use watchman_kit::NoticeKind;

use super::{ComposerAttachment, SessionRecord, WatchmanState};

/// Minimum remaining headroom required on ANY fallback target (`>= 5%` left, i.e., `<= 95%` used; matches `cliFallback.ts`).
pub const MIN_SAME_PROVIDER_HEADROOM_PCT: i32 = 5;
/// Cross-provider fallback requires >= 5% remaining headroom (matches `cliFallback.ts::MIN_FALLBACK_HEADROOM_PERCENT`).
pub const MIN_CROSS_PROVIDER_HEADROOM_PCT: i32 = 5;
/// Proactive immediate-switch threshold (`<= 2%` headroom = `>= 98%` used on 5h or 7d window; matches `useCliFallback.ts`).
pub const PROACTIVE_IMMEDIATE_SWITCH_HEADROOM_PCT: i32 = 2;

/// Ordered Antigravity Claude/GPT-bucket fallback candidates tried whenever Antigravity's
/// Gemini bucket is exhausted or another provider falls back into Antigravity's Claude/GPT bucket.
/// Topic: automatic CLI fallback
const ANTIGRAVITY_CLAUDE_GPT_FALLBACKS: &[&str] = &[
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "gpt-oss-120b-medium",
];
const ANTIGRAVITY_GEMINI_FALLBACKS: &[&str] = &["gemini-4-carbon", "gemini-4-neon", "gemini-helium", "gemini-4-hydrogen", "gemini-3.8-flash"];
const DEFAULT_PROVIDER_ORDER: &[&str] = &["claude", "codex", "copilot", "antigravity", "incode"];

/// True when `err` describes a single-model limit (not an account-wide 5h/7d usage exhaustion),
/// matching `cliFallback.ts::classifyFailure` (`reason === "model_limit"`).
/// Topic: automatic CLI fallback
pub fn is_model_only_limit_error(provider: &str, err: &str) -> bool {
    let norm = WatchmanState::normalize_provider_id(provider);
    let low = err.to_ascii_lowercase();
    let explicit_account = (low.contains("workspace_member_usage_limit")
        || low.contains("usage_limit_reached")
        || low.contains("you've hit your usage limit")
        || low.contains("you’ve hit your usage limit"))
        && !low.contains("limit for ");
    if explicit_account {
        return false;
    }
    contains_any(
        &low,
        &[
            "limit for ",
            "opus limit",
            "sonnet limit",
            "haiku limit",
            "restricts the number of copilot model requests",
            "switch to auto model",
            "switch to a different model",
            "is not available",
            "model not found",
            "unsupported model",
        ],
    ) || (norm == "antigravity" && (low.contains("quota") || low.contains("resource_exhausted")))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TurnFailureKind {
    QuotaLimit,
    RateLimit429,
    AuthError,
    CrashedEmpty,
    Other,
}

impl TurnFailureKind {
    pub fn is_fallback_eligible(self) -> bool {
        !matches!(self, Self::Other)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FallbackTarget {
    pub agent: String,
    pub model: String,
    pub account_id: String,
    pub account_label: String,
    pub reason: String,
    pub same_provider: bool,
}

fn contains_any(low: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| low.contains(n))
}

fn has_standalone_429(low: &str) -> bool {
    low.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|tok| tok == "429")
}

/// Classifies a CLI/API turn error (or empty response) into exact fallback buckets
/// matching `cliFallback.ts::classifyFailure`.
pub fn classify_turn_failure(err: &str) -> TurnFailureKind {
    let trimmed = err.trim();
    if trimmed.is_empty() {
        return TurnFailureKind::CrashedEmpty;
    }
    let low = trimmed.to_ascii_lowercase();

    if contains_any(
        &low,
        &[
            "refresh token has expired",
            "token has expired",
            "login reached its time limit",
            "cannot be renewed",
            "session has expired",
            "token is expired",
            "refresh token was revoked",
            "authentication_failed",
            "failed to authenticate",
            "invalid api key",
            "permission_denied",
            "(code 403)",
            "disabled in this account",
            "does not have access",
            "error authenticating",
            "authentication cancelled",
            "opening authentication page",
            "unauthorized",
            "session was not created with authentication info",
            "(401)",
            "logged out",
            "log out and sign in",
            "not logged in",
            "not signed in",
            "please log in",
            "please login",
            "login again",
            "please sign in",
            "sign in again",
            "needs to be authenticated",
            "not authenticated",
            "authentication required",
            "no authentication",
            "run `claude`",
            "/login",
        ],
    ) {
        return TurnFailureKind::AuthError;
    }

    if has_standalone_429(&low)
        || contains_any(
            &low,
            &[
                "(code 429)",
                "too many requests",
                "hit a rate limit",
                "rate limit",
                "rate-limit",
            ],
        )
    {
        return TurnFailureKind::RateLimit429;
    }

    if contains_any(
        &low,
        &[
            "usage limit",
            "usage_limit",
            "hit your limit",
            "weekly limit",
            "5-hour limit",
            "five-hour limit",
            "limit reached",
            "quota",
            "resource_exhausted",
            "premium request",
            "out of credit",
            "insufficient_quota",
            "credit balance",
            "insufficient credits",
            "insufficient balance",
            "payment is past due",
            "pay or renew",
            "can't use your",
            "cannot use your",
            "limit for ",
            "opus limit",
            "sonnet limit",
            "haiku limit",
            "restricts the number of copilot model requests",
            "switch to auto model",
            "switch to a different model",
        ],
    ) {
        return TurnFailureKind::QuotaLimit;
    }

    // Treat unexpected stream/transport drops (e.g. Antigravity gRPC `subscriber fell behind
    // updates` or interrupted connections) as retryable crash/transport failures so Watchman
    // auto-recovers/falls back instead of permanently failing a worker after 10+ minutes of work.
    if (low.contains(" exited ") && low.contains("no answer"))
        || contains_any(
            &low,
            &[
                "exited before returning",
                "exited before completing",
                "exited early",
                "failed to start conversation",
                "cannot create a file when that file already exists",
                "failed to run",
                "process is not running",
                "empty response",
                "returned no answer",
                "cli not found",
                "could not start",
                "is not recognized as",
                "no such file or directory",
                "conversation update stream lost",
                "subscriber fell behind",
                "connection to the agent was interrupted",
                "stream lost",
                "broken pipe",
                "connection reset",
            ],
        )
    {
        return TurnFailureKind::CrashedEmpty;
    }

    TurnFailureKind::Other
}

/// Exact 1:1 `workNarration.ts::liveNarrationTurnBlock` prompt tail when hands-free
/// voice mode is active with live narration enabled.
pub fn live_narration_prompt_block() -> &'static str {
    "\n\n<voice_live_narration>\nHands-free voice mode is active with live explanation on. Teach the user like a friendly senior engineer guiding an attentive student: between tool batches, write 2 to 3 clear spoken sentences naming the exact function, component, or command you are working on, explaining WHAT it does, and explaining WHY it matters (for example, how a new check prevents a security breach, race condition, or regression, or what a specific test command is proving). Never say vague filler like 'I am running a command' or 'editing files' without saying WHICH command or function and WHY. Plain spoken English only: no markdown, code blocks, full paths, or bullet lists.\n</voice_live_narration>"
}

/// Real per-model context window size (tokens) for accurate live context ring percentage.
pub fn context_window_for_model(agent: &str, model: &str) -> u64 {
    let norm = WatchmanState::normalize_provider_id(agent);
    let low = model.trim().to_ascii_lowercase();
    if low.contains("[1m]") || low.contains("1m") {
        return 1_000_000;
    }
    if low.contains("gemini") {
        return 1_000_000;
    }
    if low.contains("claude") || norm == "claude" {
        return 200_000;
    }
    if low.contains("gpt-6")
        || low.contains("gpt-5.4")
        || low.contains("gpt-5.5")
        || low.contains("gpt-5.6")
        || low.contains("astra")
        || low.contains("sol")
        || low.contains("terra")
    {
        return 400_000;
    }
    if low.contains("gpt-5") || low.contains("codex") || norm == "codex" {
        return 272_000;
    }
    if low.contains("grok") || norm == "grok" {
        return 256_000;
    }
    if norm == "antigravity" {
        return 1_000_000;
    }
    200_000
}

/// Keeps the inverted session search index fresh whenever a session is saved locally.
pub fn index_persisted_session(rec: &SavedSessionRecord) {
    let mut idx = load_session_index();
    index_session_record(&mut idx, rec);
    let _ = save_session_index(&idx);
}

/// Formats image and document/media attachments for a Session prompt using real `read_attachment_info`
/// metadata and UTF-8 text previews (never falsely labeling PDFs/docs/audio/video as images).
pub fn format_session_attachments(
    prompt: &str,
    attached: &[ComposerAttachment],
) -> (String, String) {
    let mut image_lines = Vec::new();
    let mut file_blocks = Vec::new();
    for att in attached {
        let path = std::path::Path::new(&att.path);
        let mime = sniff_mime_type(path);
        let is_image = mime.starts_with("image/") && mime != "image/svg+xml";
        if is_image {
            image_lines.push(format!("- {} ({})", att.label, att.path));
        } else {
            match read_attachment_info(path) {
                Ok(info) => {
                    let mut block = format!(
                        "- {} [{} · {} bytes] ({})",
                        info.name, info.mime, info.byte_len, att.path
                    );
                    if let Some(preview) = info.text_preview
                        && !preview.trim().is_empty()
                    {
                        let snippet: String = preview.chars().take(8_000).collect();
                        block.push_str(&format!("\n```\n{snippet}\n```"));
                    }
                    file_blocks.push(block);
                }
                Err(_) => {
                    file_blocks.push(format!("- {} ({})", att.label, att.path));
                }
            }
        }
    }
    let display_prompt = if prompt.trim().is_empty() {
        if !image_lines.is_empty() && file_blocks.is_empty() {
            format!(
                "Inspect {} attached {}",
                attached.len(),
                if attached.len() == 1 { "image" } else { "images" }
            )
        } else {
            format!(
                "Inspect {} attached {}",
                attached.len(),
                if attached.len() == 1 { "file" } else { "files" }
            )
        }
    } else {
        prompt.to_string()
    };
    let mut agent_prompt = display_prompt.clone();
    if !image_lines.is_empty() {
        agent_prompt.push_str(&format!("\n\nAttached images:\n{}", image_lines.join("\n")));
    }
    if !file_blocks.is_empty() {
        agent_prompt.push_str(&format!("\n\nAttached files:\n{}", file_blocks.join("\n\n")));
    }
    (display_prompt, agent_prompt)
}

/// Runs a CLI harness turn with up to 2 automatic fallback hops on quota/429/auth/crashed/empty
/// failures. Never mutates the user's persisted default CLI when falling back cross-provider.
#[allow(clippy::too_many_arguments)]
pub fn run_cli_turn_with_fallback(
    initial_req: &HarnessTurnRequest,
    fallback_hops: &[FallbackTarget],
    handle: &rune::AppHandle<WatchmanState>,
    session_id: &str,
    turn_gen: u64,
    turn_id: u64,
    mut on_event: impl FnMut(HarnessStreamEvent),
) -> (Result<HarnessTurnResult, String>, Option<FallbackTarget>) {
    // Allow up to 6 fallback hops (sibling account -> Antigravity cross-bucket -> cheaper model
    // -> cross-provider CLIs/APIs) instead of stopping prematurely after only 2 hops.
    let mut req = initial_req.clone();
    let mut used_fallback: Option<FallbackTarget> = None;
    let max_hops = fallback_hops.len().min(6);
    let total_attempts = 1 + max_hops;

    let mut tried_targets: Vec<(String, String, String)> = Vec::new();
    let mut stale_retried = false;
    let mut attempt = 0usize;
    while attempt < total_attempts {
        if watchman_engine::is_session_cancelled(session_id) { return (Err("Stopped by owner".into()), used_fallback); }
        let run_res = if should_use_incode_chat(&req.agent, &req.model) {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                send_engine_chat(&req.agent, &req.model, &[("user".into(), req.prompt.clone())])
            }))
            .unwrap_or_else(|_| Err("Internal panic while running fallback API turn.".into()))
            .map(|r| HarnessTurnResult {
                text: r.text,
                model: r.model,
                conversation_id: None,
                input_tokens: r.input_tokens,
                output_tokens: r.output_tokens,
            })
        } else {
            let is_cross_provider = used_fallback.as_ref().is_some_and(|fb| !fb.same_provider);
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                run_harness_turn(&req, |ev| {
                    if is_cross_provider && matches!(ev, HarnessStreamEvent::ConversationId(_)) {
                        return;
                    }
                    on_event(ev);
                })
            }))
            .unwrap_or_else(|_| Err("Internal panic while running CLI agent turn.".into()))
        };

        let normalized = match run_res {
            Ok(out) if out.text.trim().is_empty() => Err(format!(
                "{} returned an empty response with no answer.",
                harness_title(&WatchmanState::normalize_provider_id(&req.agent))
            )),
            other => other,
        };

        match normalized {
            Ok(out) => return (Ok(out), used_fallback),
            Err(err) => {
                if watchman_engine::is_session_cancelled(session_id) { return (Err("Stopped by owner".into()), used_fallback); }
                // Retry once fresh with Incord memory when a resumed provider conversation ID vanished.
                if !stale_retried && super::session_recovery::recover_stale_cli_req(&mut req, &err, handle, session_id, turn_gen, turn_id) {
                    stale_retried = true;
                    clear_live_tts_buffer(session_id, turn_id);
                    continue;
                }
                let kind = classify_turn_failure(&err);
                if !kind.is_fallback_eligible() || attempt >= max_hops { return (Err(err), used_fallback); }
                tried_targets.push((
                    WatchmanState::normalize_provider_id(&req.agent),
                    req.model.clone(),
                    req.account_id.clone(),
                ));
                // Trigger a real live usage refresh and resolve the next healthy fallback target
                // directly from `providers.snapshot.account_usage` + this turn's failure reason.
                let (tx_hop, rx_hop) = std::sync::mpsc::channel::<Option<FallbackTarget>>();
                let cur_a = req.agent.clone();
                let cur_m = req.model.clone();
                let cur_acc = req.account_id.clone();
                let err_snap = err.clone();
                let tried_snap = tried_targets.clone();
                handle.update_if(move |s, _| {
                    s.refresh_usage();
                    let next = s.next_fallback_target_for_failure(
                        &cur_a,
                        &cur_m,
                        &cur_acc,
                        &err_snap,
                        &tried_snap,
                    );
                    let _ = tx_hop.send(next);
                    false
                });
                let live_hop = rx_hop
                    .recv_timeout(std::time::Duration::from_millis(500))
                    .ok()
                    .flatten();
                let Some(hop) = live_hop.or_else(|| fallback_hops.get(attempt).cloned()) else {
                    return (Err(err), used_fallback);
                };
                clear_live_tts_buffer(session_id, turn_id);
                let switching_provider = WatchmanState::normalize_provider_id(&hop.agent)
                    != WatchmanState::normalize_provider_id(&req.agent);
                let switching_account = hop.account_id != req.account_id;
                if switching_provider || switching_account {
                    let prev_psid = req.provider_session_id.take();
                    // Attach fresh `inmem` session/packet (or local transfer packet) so the
                    // fallback provider/account NEVER starts blind.
                    let mem_pkt = fetch_session_memory_with_context(
                        &req.cwd,
                        &req.prompt,
                        Some(session_id),
                        prev_psid.as_deref(),
                        &[],
                        &hop.agent,
                    );
                    if !mem_pkt.text.trim().is_empty() {
                        req.memory_block = Some(mem_pkt.text);
                    } else if req.memory_block.is_none()
                        && let Some(saved) = load_local_sessions().into_iter().find(|s| s.id == session_id)
                    {
                        let xfer = build_transfer_packet(&saved, 3_000);
                        if !xfer.trim().is_empty() {
                            req.memory_block = Some(xfer);
                        }
                    }
                }
                req.agent = hop.agent.clone();
                req.model = hop.model.clone();
                req.account_id = hop.account_id.clone();

                let notice_body = format!("{} (after: {})", hop.reason, err.lines().next().unwrap_or(&err));
                let sid_u = session_id.to_string();
                let hop_agent_u = hop.agent.clone();
                let hop_model_u = hop.model.clone();
                let hop_reason_u = hop.reason.clone();
                handle.update_if(move |s, _| {
                    if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_u)
                        && sess.turn_gen == turn_gen
                    {
                        sess.active_activity = hop_reason_u.clone();
                        if let Some(turn) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                            turn.agent = hop_agent_u;
                            turn.model = hop_model_u;
                            turn.assistant_markdown.clear();
                            turn.work_summary = hop_reason_u;
                        }
                    }
                    s.push_notice(
                        NoticeKind::Info,
                        "Automatic fallback retry",
                        Some(notice_body),
                        Some("fallback"),
                    );
                    true
                });
                used_fallback = Some(hop);
                attempt += 1;
            }
        }
    }

    (
        Err("All fallback attempts exhausted without a response.".into()),
        used_fallback,
    )
}

/// Runs an Incode API chat turn with up to 2 automatic fallback hops on quota/429/auth/crashed/empty.
#[allow(clippy::too_many_arguments)]
pub fn run_incode_turn_with_fallback(
    initial_agent: &str,
    initial_model: &str,
    history_msgs: &[(String, String)],
    fallback_hops: &[FallbackTarget],
    cwd: &str,
    proxy_level: u8,
    planning: bool,
    handle: &rune::AppHandle<WatchmanState>,
    session_id: &str,
    turn_gen: u64,
    turn_id: u64,
) -> (Result<ChatReply, String>, Option<FallbackTarget>) {
    let mut cur_agent = initial_agent.to_string();
    let mut cur_model = initial_model.to_string();
    // Allow up to 6 fallback hops across API routes and CLIs (matching `run_cli_turn_with_fallback`).
    let mut cur_acct = "default".to_string();
    let mut used_fallback: Option<FallbackTarget> = None;
    let max_hops = fallback_hops.len().min(6);
    let total_attempts = 1 + max_hops;

    let mut tried_targets: Vec<(String, String, String)> = Vec::new();
    for attempt in 0..total_attempts {
        if watchman_engine::is_session_cancelled(session_id) { return (Err("Stopped by owner".into()), used_fallback); }
        let run_res = if should_use_incode_chat(&cur_agent, &cur_model) {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                send_engine_chat(&cur_agent, &cur_model, history_msgs)
            }))
            .unwrap_or_else(|_| Err("Internal panic while sending Incode chat turn.".into()))
        } else {
            let prompt = history_msgs
                .last()
                .map(|(_, c)| c.clone())
                .unwrap_or_default();
            let mem_pkt = fetch_session_memory_with_context(
                cwd,
                &prompt,
                Some(session_id),
                None,
                &[],
                &cur_agent,
            );
            let fb_mem = if !mem_pkt.text.trim().is_empty() {
                Some(mem_pkt.text)
            } else {
                load_local_sessions()
                    .into_iter()
                    .find(|s| s.id == session_id)
                    .map(|s| build_transfer_packet(&s, 3_000))
                    .filter(|t| !t.trim().is_empty())
            };
            let req = HarnessTurnRequest {
                session_id: session_id.to_string(),
                agent: cur_agent.clone(),
                model: cur_model.clone(),
                effort: None,
                account_id: cur_acct.clone(),
                cwd: cwd.to_string(),
                prompt,
                memory_block: fb_mem,
                proxy_level,
                planning,
                provider_session_id: None,
                skip_memory_record: false,
            };
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                run_harness_turn(&req, |_| {})
            }))
            .unwrap_or_else(|_| Err("Internal panic while running fallback CLI turn.".into()))
            .map(|r| ChatReply {
                text: r.text,
                model: r.model,
                input_tokens: r.input_tokens,
                output_tokens: r.output_tokens,
            })
        };

        let normalized = match run_res {
            Ok(reply) if reply.text.trim().is_empty() => {
                Err("Engine returned an empty response with no answer.".into())
            }
            other => other,
        };

        match normalized {
            Ok(reply) => return (Ok(reply), used_fallback),
            Err(err) => {
                if watchman_engine::is_session_cancelled(session_id) { return (Err("Stopped by owner".into()), used_fallback); }
                let kind = classify_turn_failure(&err);
                if !kind.is_fallback_eligible() || attempt >= max_hops { return (Err(err), used_fallback); }
                tried_targets.push((
                    WatchmanState::normalize_provider_id(&cur_agent),
                    cur_model.clone(),
                    cur_acct.clone(),
                ));
                // Trigger a real live usage refresh and resolve the next healthy fallback target
                // directly from `providers.snapshot.account_usage` + this turn's failure reason.
                let (tx_hop, rx_hop) = std::sync::mpsc::channel::<Option<FallbackTarget>>();
                let cur_a = cur_agent.clone();
                let cur_m = cur_model.clone();
                let cur_acc = cur_acct.clone();
                let err_snap = err.clone();
                let tried_snap = tried_targets.clone();
                handle.update_if(move |s, _| {
                    s.refresh_usage();
                    let next = s.next_fallback_target_for_failure(
                        &cur_a,
                        &cur_m,
                        &cur_acc,
                        &err_snap,
                        &tried_snap,
                    );
                    let _ = tx_hop.send(next);
                    false
                });
                let live_hop = rx_hop
                    .recv_timeout(std::time::Duration::from_millis(500))
                    .ok()
                    .flatten();
                let Some(hop) = live_hop.or_else(|| fallback_hops.get(attempt).cloned()) else {
                    return (Err(err), used_fallback);
                };
                clear_live_tts_buffer(session_id, turn_id);
                cur_agent = hop.agent.clone();
                cur_model = hop.model.clone();
                cur_acct = hop.account_id.clone();

                let notice_body = format!("{} (after: {})", hop.reason, err.lines().next().unwrap_or(&err));
                let sid_u = session_id.to_string();
                let hop_agent_u = hop.agent.clone();
                let hop_model_u = hop.model.clone();
                let hop_reason_u = hop.reason.clone();
                handle.update_if(move |s, _| {
                    if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_u)
                        && sess.turn_gen == turn_gen
                    {
                        sess.active_activity = hop_reason_u.clone();
                        if let Some(turn) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                            turn.agent = hop_agent_u;
                            turn.model = hop_model_u;
                            turn.work_summary = hop_reason_u;
                        }
                    }
                    s.push_notice(
                        NoticeKind::Info,
                        "Automatic fallback retry",
                        Some(notice_body),
                        Some("fallback"),
                    );
                    true
                });
                used_fallback = Some(hop);
            }
        }
    }

    (
        Err("All fallback attempts exhausted without a response.".into()),
        used_fallback,
    )
}

// ── Live Sentence-Streaming TTS Buffer (backed by `watchman_engine::SentenceQueue`) ──

/// Per-turn incremental TTS sentence buffer backed by `watchman_engine::SentenceQueue`
/// so streaming replies speak sentence-by-sentence without splitting abbreviations or code fences.
/// Topic: voice playback
#[derive(Default)]
struct LiveTtsTurnBuffer {
    header_buf: String,
    queue: watchman_engine::SentenceQueue,
    streamed_any: bool,
    checked_topic_header: bool,
    in_code_fence: bool,
}

static LIVE_TTS_BUFFERS: OnceLock<Mutex<HashMap<(String, u64), LiveTtsTurnBuffer>>> =
    OnceLock::new();

fn live_tts_buffers() -> &'static Mutex<HashMap<(String, u64), LiveTtsTurnBuffer>> {
    LIVE_TTS_BUFFERS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Filters fenced code blocks out of sentences produced by `SentenceQueue` so code dumps are never spoken.
/// Topic: voice playback
fn filter_spoken_sentence(buf: &mut LiveTtsTurnBuffer, sentence: String) -> Option<String> {
    let trimmed = sentence.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains("```") {
        let mut out_lines = Vec::new();
        for line in trimmed.lines() {
            if line.trim_start().starts_with("```") {
                buf.in_code_fence = !buf.in_code_fence;
                continue;
            }
            if !buf.in_code_fence {
                out_lines.push(line);
            }
        }
        let joined = out_lines.join(" ");
        let clean = joined.trim();
        return (!clean.is_empty()).then(|| clean.to_string());
    }
    if buf.in_code_fence {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Buffers streaming `TextDelta` chunks via `watchman_engine::SentenceQueue` and returns any
/// newly completed sentences ready for immediate TTS enqueue, preserving abbreviations (`e.g.`,
/// `Dr.`, `v1.2`) and skipping hidden `Topic:` headers and fenced code blocks.
/// Topic: voice playback
pub fn push_live_tts_delta(session_id: &str, turn_id: u64, delta: &str) -> Vec<String> {
    if delta.is_empty() {
        return Vec::new();
    }
    let Ok(mut map) = live_tts_buffers().lock() else {
        return Vec::new();
    };
    let buf = map
        .entry((session_id.to_string(), turn_id))
        .or_default();

    let feed = if !buf.checked_topic_header {
        buf.header_buf.push_str(delta);
        let trimmed_start = buf.header_buf.trim_start();
        if trimmed_start.starts_with("Topic:") || trimmed_start.starts_with("topic:") {
            if let Some(nl) = buf.header_buf.find('\n') {
                buf.header_buf.drain(..=nl);
                buf.checked_topic_header = true;
                std::mem::take(&mut buf.header_buf)
            } else {
                return Vec::new();
            }
        } else if buf.header_buf.len() >= 8 || buf.header_buf.contains('\n') {
            buf.checked_topic_header = true;
            std::mem::take(&mut buf.header_buf)
        } else {
            return Vec::new();
        }
    } else {
        delta.to_string()
    };

    let mut ready = Vec::new();
    for s in buf.queue.push_delta(&feed) {
        if let Some(clean) = filter_spoken_sentence(buf, s) {
            buf.streamed_any = true;
            ready.push(clean);
        }
    }
    ready
}

/// Flushes any remaining un-spoken tail from `SentenceQueue` at turn completion.
/// - If sentences were already streamed live, returns ONLY the remaining tail (never repeats!).
/// - If nothing was streamed live, returns `Some(full_reply)` for standard turn-end TTS.
///
/// Topic: voice playback
pub fn flush_live_tts_remainder(
    session_id: &str,
    turn_id: u64,
    full_reply: &str,
) -> Option<String> {
    let removed = live_tts_buffers()
        .lock()
        .ok()
        .and_then(|mut map| map.remove(&(session_id.to_string(), turn_id)));
    match removed {
        Some(mut buf) if buf.streamed_any => {
            if !buf.header_buf.is_empty() {
                let rem = std::mem::take(&mut buf.header_buf);
                let _ = buf.queue.push_delta(&rem);
            }
            let tail = buf.queue.finish()?;
            filter_spoken_sentence(&mut buf, tail)
        }
        _ => {
            let clean = full_reply.trim();
            (!clean.is_empty()).then(|| clean.to_string())
        }
    }
}

pub fn clear_live_tts_buffer(session_id: &str, turn_id: u64) {
    if let Ok(mut map) = live_tts_buffers().lock() {
        map.remove(&(session_id.to_string(), turn_id));
    }
}

// ── Fallback Order, Model Matching & Headroom Helpers ────────────────────────

fn engine_fallback_order() -> Vec<String> {
    if let Ok(cfg) = load_engine_config()
        && let Some(arr) = cfg.watchman.pointer("/agent_fallback/order").and_then(Value::as_array)
    {
        let mut out = Vec::new();
        for item in arr {
            if let Some(s) = item.as_str() {
                let low = s.trim().to_ascii_lowercase();
                if low.is_empty() || low.starts_with('@') {
                    continue;
                }
                let norm = WatchmanState::normalize_provider_id(&low);
                if !out.contains(&norm) {
                    out.push(norm);
                }
            }
        }
        if !out.is_empty() {
            return out;
        }
    }
    DEFAULT_PROVIDER_ORDER.iter().map(|s| (*s).to_string()).collect()
}

/// Resolves the ordered fallback model specs for a provider from `memory-engine.json` or built-in defaults.
/// Topic: provider fallback
fn engine_fallback_model_specs(provider: &str) -> Vec<String> {
    let norm = WatchmanState::normalize_provider_id(provider);
    if let Ok(cfg) = load_engine_config() {
        let ptr = format!("/agent_fallback/models/{norm}");
        let alt_ptr = if norm == "antigravity" {
            Some("/agent_fallback/models/agy")
        } else {
            None
        };
        let arr = cfg
            .watchman
            .pointer(&ptr)
            .or_else(|| alt_ptr.and_then(|p| cfg.watchman.pointer(p)))
            .and_then(Value::as_array);
        if let Some(list) = arr {
            let specs: Vec<String> = list
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect();
            if !specs.is_empty() {
                return specs;
            }
        }
    }
    match norm.as_str() {
        "claude" => vec!["opus".into(), "sonnet".into(), "haiku".into()],
        "codex" => vec!["newest:astra".into(), "newest:sol".into(), "newest:luna".into()],
        "copilot" => vec![
            "newest:mai-code".into(),
            "newest:mai-code-flash".into(),
            "auto".into(),
        ],
        // Match `memory-engine.json` two-bucket Antigravity list (Google/Gemini + third-party Claude/GPT).
        "antigravity" => vec![
            "newest:carbon".into(),
            "top:neon".into(),
            "newest:helium".into(),
            "top:hydrogen".into(),
            "top:flash".into(),
            "top:sonnet".into(),
            "top:opus".into(),
            "top:gpt".into(),
        ],
        _ => Vec::new(),
    }
}

fn is_claude_gpt_model(model: &str) -> bool {
    let low = model.to_ascii_lowercase();
    low.contains("claude") || low.contains("gpt")
}

fn resolve_spec_in_catalog(spec: &str, catalog: &[watchman_engine::AgentModelInfo]) -> Option<String> {
    let raw = spec.trim();
    if raw.is_empty() {
        return None;
    }
    let clean = raw
        .strip_prefix("newest:")
        .or_else(|| raw.strip_prefix("top:"))
        .unwrap_or(raw);
    let needle = clean
        .split_once(':')
        .map(|(_, rhs)| rhs)
        .unwrap_or(clean)
        .trim()
        .to_ascii_lowercase();
    if needle.is_empty() {
        return None;
    }
    // 1. Exact value match
    if let Some(m) = catalog
        .iter()
        .find(|m| m.value.eq_ignore_ascii_case(&needle) || m.value.eq_ignore_ascii_case(raw))
    {
        return Some(m.value.clone());
    }
    // 2. Family/token substring match
    catalog
        .iter()
        .find(|m| {
            let vl = m.value.to_ascii_lowercase();
            let ll = m.label.to_ascii_lowercase();
            vl.contains(&needle) || ll.contains(&needle)
        })
        .map(|m| m.value.clone())
}

fn is_tried_tuple(
    tried: &[(String, String, String)],
    agent: &str,
    model: &str,
    account_id: &str,
) -> bool {
    let norm_a = WatchmanState::normalize_provider_id(agent);
    let low_m = model.trim().to_ascii_lowercase();
    tried.iter().any(|(a, m, acc)| {
        WatchmanState::normalize_provider_id(a) == norm_a
            && m.trim().to_ascii_lowercase() == low_m
            && acc == account_id
    })
}

impl WatchmanState {
    /// Returns remaining quota headroom (0..=100) for `(provider, account_id, model)` strictly
    /// from live `providers.snapshot.account_usage` (no cooldown or synthetic state), honoring
    /// Antigravity's separate Gemini vs Claude/GPT quota buckets.
    /// Topic: automatic CLI fallback
    pub fn account_headroom_percent(
        &self,
        provider: &str,
        account_id: &str,
        model: &str,
    ) -> Option<i32> {
        let norm = Self::normalize_provider_id(provider);
        let usage = self.usage_for_account(&norm, account_id)?;
        if usage.status == "unavailable" || usage.error.is_some() {
            return Some(0);
        }
        if norm == "antigravity" && !usage.groups.is_empty() {
            let wants_claude_gpt = is_claude_gpt_model(model);
            if let Some(group) = usage.groups.iter().find(|g| {
                let gl = g.label.to_ascii_lowercase();
                if wants_claude_gpt {
                    gl.contains("claude") || gl.contains("gpt")
                } else {
                    gl.contains("gemini")
                }
            }) {
                let max_used = [&group.session, &group.weekly]
                    .into_iter()
                    .flatten()
                    .map(|w| w.used_percent as i32)
                    .max()
                    .unwrap_or(0);
                return Some((100 - max_used).clamp(0, 100));
            }
        }
        usage
            .tightest_percent()
            .map(|used| (100 - (used as i32)).clamp(0, 100))
    }

    /// Proactive 98% switch check (`<= 2%` remaining on 5h or 7d window from live usage):
    /// returns the healthiest fallback target immediately so agents hand off before hitting 100%.
    /// Topic: automatic CLI fallback
    pub fn proactive_fallback_at_98(
        &self,
        agent: &str,
        model: &str,
        account_id: &str,
    ) -> Option<FallbackTarget> {
        let headroom = self.account_headroom_percent(agent, account_id, model)?;
        if headroom > PROACTIVE_IMMEDIATE_SWITCH_HEADROOM_PCT {
            return None;
        }
        let err = if Self::normalize_provider_id(agent) == "antigravity" {
            "antigravity quota exhausted (98% proactive handoff)"
        } else {
            "usage_limit_reached (98% proactive handoff)"
        };
        self.next_fallback_target_for_failure(agent, model, account_id, err, &[])
    }

    fn is_account_authenticated(&self, norm: &str, account_id: &str) -> bool {
        let is_api_key = self
            .providers
            .snapshot
            .accounts
            .list_for(norm)
            .iter()
            .find(|a| a.id == account_id)
            .is_some_and(|a| a.is_api_key());
        if is_api_key {
            return true;
        }
        if self
            .identity_for_account(norm, account_id)
            .is_some_and(|i| i.signed_in)
        {
            return true;
        }
        self.usage_for_account(norm, account_id)
            .is_some_and(|u| u.status == "ok" && u.error.is_none())
    }

    /// Resolves the best default model for `provider` from user prefs + `memory-engine.json`
    /// (`default_models`, `preferred_models`, `default_model_fallbacks`, `resolve_agent_slot_default`)
    /// rather than blindly taking `models.first()`.
    pub fn default_model_for_provider(&self, provider: &str) -> Option<String> {
        let norm = Self::normalize_provider_id(provider);
        let models = self.models_for_agent(provider);
        let is_ok = |mid: &str| self.model_disabled_reason(provider, Some(mid)).is_none();

        // 1. User's explicit per-provider default model preference
        if let Some(pref_m) = self
            .providers
            .snapshot
            .prefs
            .default_models
            .get(&norm)
            .or_else(|| self.providers.snapshot.prefs.default_models.get(provider))
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
            if let Some(found) = resolve_spec_in_catalog(pref_m, &models)
                && is_ok(&found)
            {
                return Some(found);
            }
            if is_ok(pref_m) {
                return Some(pref_m.to_string());
            }
        }

        // 2. Engine's `memory-engine.json` default_models / preferred_models / default_model_fallbacks
        if let Ok(cfg) = load_engine_config() {
            let wm = &cfg.watchman;
            let mut specs: Vec<String> = Vec::new();
            for key in [norm.as_str(), provider] {
                if let Some(s) = wm
                    .pointer(&format!("/default_models/{key}"))
                    .and_then(Value::as_str)
                {
                    specs.push(s.to_string());
                }
                if let Some(arr) = wm
                    .pointer(&format!("/preferred_models/{key}"))
                    .and_then(Value::as_array)
                {
                    for item in arr {
                        if let Some(s) = item.as_str() {
                            specs.push(s.to_string());
                        }
                    }
                }
                if let Some(s) = wm
                    .pointer(&format!("/default_model_fallbacks/{key}"))
                    .and_then(Value::as_str)
                {
                    specs.push(s.to_string());
                }
            }
            for spec in specs {
                if let Some(found) = resolve_spec_in_catalog(&spec, &models)
                    && is_ok(&found)
                {
                    return Some(found);
                }
            }
        }

        // 3. Slot default resolver from `memory-engine.json`
        let catalog_pairs: Vec<(String, String)> = models
            .iter()
            .map(|m| (m.value.clone(), m.label.clone()))
            .collect();
        let (slot_model, _) = resolve_agent_slot_default(&norm, AgentModelSlot::OrchBuilder, &catalog_pairs);
        if let Some(found) = resolve_spec_in_catalog(&slot_model, &models)
            && is_ok(&found)
        {
            return Some(found);
        }

        // 4. First non-disabled model in catalog
        models
            .iter()
            .find(|m| is_ok(&m.value))
            .map(|m| m.value.clone())
    }

    /// Computes the next fallback target in EXACT priority order, distinguishing account-wide
    /// quota exhaustion from single-model limits (matching `cliFallback.ts::nextStep`):
    /// 1. Same provider, sibling account (A -> B -> C) with roomiest headroom >= 5% (never 98%/99%).
    /// 2. Antigravity cross-bucket fallback (Gemini <-> Claude/GPT on Antigravity) with >= 5% headroom.
    /// 3. Same provider, next cheaper/fallback model — ONLY when `allow_same_account_models` is true
    ///    (never wastes hops retrying other Codex/Claude models on an already-exhausted account!).
    /// 4. Cross-provider fallback across ALL signed-in accounts AND BOTH Antigravity buckets
    ///    (Gemini + Claude/GPT), requiring >= 5% remaining headroom (`<= 95%` used).
    ///
    /// Topic: automatic CLI fallback
    pub fn next_fallback_target_for_failure(
        &self,
        agent: &str,
        model: &str,
        current_account_id: &str,
        err: &str,
        tried: &[(String, String, String)],
    ) -> Option<FallbackTarget> {
        let norm = Self::normalize_provider_id(agent);
        let kind = classify_turn_failure(err);
        let account_wide_exhausted = matches!(
            kind,
            TurnFailureKind::QuotaLimit | TurnFailureKind::RateLimit429 | TurnFailureKind::AuthError
        ) && !is_model_only_limit_error(&norm, err);
        let allow_same_account_models = !account_wide_exhausted;
        self.next_fallback_target_inner(
            agent,
            model,
            current_account_id,
            tried,
            allow_same_account_models,
        )
    }

    /// Computes the next fallback target using default model-level + cross-provider priority.
    /// Topic: automatic CLI fallback
    pub fn next_fallback_target(
        &self,
        agent: &str,
        model: &str,
        current_account_id: &str,
        tried: &[(String, String, String)],
    ) -> Option<FallbackTarget> {
        let norm = Self::normalize_provider_id(agent);
        let allow_same_account_models = norm == "antigravity"
            || self
                .account_headroom_percent(&norm, current_account_id, model)
                .is_none_or(|h| h >= MIN_SAME_PROVIDER_HEADROOM_PCT);
        self.next_fallback_target_inner(
            agent,
            model,
            current_account_id,
            tried,
            allow_same_account_models,
        )
    }

    /// Picks the best healthy `(account_id, account_label, model, headroom)` candidate on `other_agent`,
    /// inspecting ALL configured accounts AND (for Antigravity) BOTH Gemini and Claude/GPT buckets so
    /// an exhausted Gemini bucket never hides a healthy Antigravity GPT/Claude bucket.
    /// Topic: automatic CLI fallback
    fn best_cross_provider_candidate(
        &self,
        other_norm: &str,
        other_agent: &str,
        already_tried: &dyn Fn(&str, &str, &str) -> bool,
    ) -> Option<(i32, FallbackTarget)> {
        let accounts: Vec<(String, String)> = if Self::supports_multi_accounts(other_norm) {
            let list = self.providers.snapshot.accounts.list_for(other_norm);
            if list.is_empty() {
                let active = self.active_account_id_for(other_norm);
                vec![(active.clone(), active)]
            } else {
                list.into_iter().map(|a| (a.id, a.label)).collect()
            }
        } else {
            let active = self.active_account_id_for(other_norm);
            vec![(active.clone(), active)]
        };

        let mut candidate_models: Vec<String> = Vec::new();
        if let Some(def) = self.default_model_for_provider(other_agent) {
            candidate_models.push(def);
        }
        if other_norm == "antigravity" {
            // Check BOTH Antigravity quota buckets (Gemini + Claude/GPT) so healthy GPT/Claude
            // quota is used automatically when Gemini is out (and vice versa).
            for m in self.models_for_agent(other_agent) {
                if !candidate_models
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case(&m.value))
                {
                    candidate_models.push(m.value);
                }
            }
            for &extra in ANTIGRAVITY_CLAUDE_GPT_FALLBACKS
                .iter()
                .chain(ANTIGRAVITY_GEMINI_FALLBACKS.iter())
            {
                if !candidate_models
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case(extra))
                {
                    candidate_models.push(extra.to_string());
                }
            }
        }

        let mut best: Option<(i32, FallbackTarget)> = None;
        for (acct_id, acct_label) in &accounts {
            if other_norm != "incode" && !self.is_account_authenticated(other_norm, acct_id) {
                continue;
            }
            for cand_model in &candidate_models {
                if already_tried(other_norm, cand_model, acct_id) {
                    continue;
                }
                if self
                    .model_disabled_reason(other_agent, Some(cand_model))
                    .is_some()
                {
                    continue;
                }
                if !self.is_account_in_credit(other_norm, acct_id, Some(cand_model)) {
                    continue;
                }
                let headroom = self.account_headroom_percent(other_norm, acct_id, cand_model);
                if let Some(h) = headroom
                    && h < MIN_CROSS_PROVIDER_HEADROOM_PCT
                {
                    continue;
                }
                let score = match headroom {
                    Some(h) => 100 + h,
                    None => 50,
                };
                if best.as_ref().is_none_or(|(bs, _)| score > *bs) {
                    best = Some((
                        score,
                        FallbackTarget {
                            agent: other_agent.to_string(),
                            model: cand_model.clone(),
                            account_id: acct_id.clone(),
                            account_label: acct_label.clone(),
                            reason: format!(
                                "Per-turn fallback to {} ({cand_model}); default CLI unchanged",
                                harness_title(other_norm)
                            ),
                            same_provider: false,
                        },
                    ));
                }
            }
        }
        best
    }

    /// Core fallback target resolver shared by reactive error retries and proactive 98% switches.
    /// Topic: automatic CLI fallback
    fn next_fallback_target_inner(
        &self,
        agent: &str,
        model: &str,
        current_account_id: &str,
        tried: &[(String, String, String)],
        allow_same_account_models: bool,
    ) -> Option<FallbackTarget> {
        let norm = Self::normalize_provider_id(agent);
        let already_tried = |a: &str, m: &str, acc: &str| -> bool {
            let na = Self::normalize_provider_id(a);
            if na == norm && m.eq_ignore_ascii_case(model) && acc == current_account_id {
                return true;
            }
            is_tried_tuple(tried, a, m, acc)
        };

        // ── Priority 1: Same provider, sibling account (roomiest headroom >= 5%, never 98%/99%) ──
        if Self::supports_multi_accounts(&norm) {
            let accounts = self.providers.snapshot.accounts.list_for(&norm);
            let mut best_acct: Option<(i32, watchman_engine::ProviderAccountRecord)> = None;
            for acct in accounts {
                if acct.id == current_account_id || already_tried(&norm, model, &acct.id) {
                    continue;
                }
                if !self.is_account_authenticated(&norm, &acct.id) {
                    continue;
                }
                let headroom = self.account_headroom_percent(&norm, &acct.id, model);
                if let Some(h) = headroom
                    && h < MIN_SAME_PROVIDER_HEADROOM_PCT
                {
                    continue;
                }
                let score = match headroom {
                    Some(h) => 100 + h,
                    None => 50,
                };
                if best_acct.as_ref().is_none_or(|(best_s, _)| score > *best_s) {
                    best_acct = Some((score, acct));
                }
            }
            if let Some((_, acct)) = best_acct {
                return Some(FallbackTarget {
                    agent: agent.to_string(),
                    model: model.to_string(),
                    account_id: acct.id,
                    account_label: acct.label.clone(),
                    reason: format!(
                        "Switched {} to sibling account \"{}\"",
                        harness_title(&norm),
                        acct.label
                    ),
                    same_provider: true,
                });
            }
        }

        // ── Priority 2: Antigravity cross-bucket fallback (Gemini <-> Claude/GPT) ──
        if norm == "antigravity" {
            let on_claude_gpt = is_claude_gpt_model(model);
            let catalog = self.models_for_agent("antigravity");
            let mut cross_candidates: Vec<String> = catalog
                .iter()
                .filter(|m| is_claude_gpt_model(&m.value) != on_claude_gpt)
                .map(|m| m.value.clone())
                .collect();
            let extra = if on_claude_gpt {
                ANTIGRAVITY_GEMINI_FALLBACKS
            } else {
                ANTIGRAVITY_CLAUDE_GPT_FALLBACKS
            };
            for m in extra {
                if !cross_candidates.iter().any(|x| x.eq_ignore_ascii_case(m)) {
                    cross_candidates.push((*m).to_string());
                }
            }
            for cand in cross_candidates {
                if already_tried("antigravity", &cand, current_account_id) {
                    continue;
                }
                if self.model_disabled_reason("antigravity", Some(&cand)).is_some() {
                    continue;
                }
                if let Some(h) =
                    self.account_headroom_percent("antigravity", current_account_id, &cand)
                    && h < MIN_SAME_PROVIDER_HEADROOM_PCT
                {
                    continue;
                }
                return Some(FallbackTarget {
                    agent: agent.to_string(),
                    model: cand.clone(),
                    account_id: current_account_id.to_string(),
                    account_label: current_account_id.to_string(),
                    reason: format!("Antigravity cross-bucket fallback to {cand}"),
                    same_provider: true,
                });
            }
        }

        // ── Priority 3: Same provider, next cheaper/fallback model (skipped on account-wide quota exhaustion!) ──
        if allow_same_account_models {
            let catalog = self.models_for_agent(agent);
            let specs = engine_fallback_model_specs(&norm);
            let mut ordered: Vec<String> = Vec::new();
            for spec in &specs {
                if let Some(resolved) = resolve_spec_in_catalog(spec, &catalog)
                    && !ordered.iter().any(|x| x.eq_ignore_ascii_case(&resolved))
                {
                    ordered.push(resolved);
                }
            }
            for m in &catalog {
                if !ordered.iter().any(|x| x.eq_ignore_ascii_case(&m.value)) {
                    ordered.push(m.value.clone());
                }
            }
            let cur_pos = ordered
                .iter()
                .position(|m| m.eq_ignore_ascii_case(model))
                .map(|idx| idx + 1)
                .unwrap_or(0);
            let mut rotated = Vec::with_capacity(ordered.len());
            rotated.extend_from_slice(&ordered[cur_pos..]);
            rotated.extend_from_slice(&ordered[..cur_pos]);

            for cand in rotated {
                if cand.eq_ignore_ascii_case(model)
                    || already_tried(&norm, &cand, current_account_id)
                {
                    continue;
                }
                if self.model_disabled_reason(agent, Some(&cand)).is_some() {
                    continue;
                }
                if let Some(h) = self.account_headroom_percent(&norm, current_account_id, &cand)
                    && h < MIN_SAME_PROVIDER_HEADROOM_PCT
                {
                    continue;
                }
                return Some(FallbackTarget {
                    agent: agent.to_string(),
                    model: cand.clone(),
                    account_id: current_account_id.to_string(),
                    account_label: current_account_id.to_string(),
                    reason: format!("Switched {} to fallback model {cand}", harness_title(&norm)),
                    same_provider: true,
                });
            }
        }

        // ── Priority 4: Cross-provider fallback (all signed-in accounts + both Antigravity buckets, headroom >= 5%) ──
        let order = engine_fallback_order();
        let start = order.iter().position(|h| h == &norm).map(|i| i + 1).unwrap_or(0);
        let mut rotated_providers = Vec::with_capacity(order.len());
        rotated_providers.extend_from_slice(&order[start..]);
        rotated_providers.extend_from_slice(&order[..start]);

        let mut best_cross: Option<(i32, FallbackTarget)> = None;
        for other_norm in rotated_providers {
            if other_norm == norm {
                continue;
            }
            let agent_name = self
                .engine
                .agents
                .iter()
                .find(|a| a.installed && Self::normalize_provider_id(&a.name) == other_norm)
                .map(|a| a.name.clone());
            let Some(other_agent) = agent_name else {
                continue;
            };
            if self.provider_unavailable_reason(&other_agent).is_some() {
                continue;
            }
            if let Some((score, target)) =
                self.best_cross_provider_candidate(&other_norm, &other_agent, &already_tried)
                && best_cross.as_ref().is_none_or(|(best_s, _)| score > *best_s)
            {
                best_cross = Some((score, target));
            }
        }
        best_cross.map(|(_, target)| target)
    }

    /// Precomputes up to `max_hops` ordered fallback hops for automatic turn retry.
    pub fn build_fallback_candidates(
        &self,
        agent: &str,
        model: &str,
        account_id: &str,
        max_hops: usize,
    ) -> Vec<FallbackTarget> {
        let mut hops = Vec::with_capacity(max_hops);
        let mut tried: Vec<(String, String, String)> = vec![(
            Self::normalize_provider_id(agent),
            model.to_string(),
            account_id.to_string(),
        )];
        let mut cur_agent = agent.to_string();
        let mut cur_model = model.to_string();
        let mut cur_acct = account_id.to_string();
        for _ in 0..max_hops {
            let Some(next) = self.next_fallback_target(&cur_agent, &cur_model, &cur_acct, &tried)
            else {
                break;
            };
            tried.push((
                Self::normalize_provider_id(&next.agent),
                next.model.clone(),
                next.account_id.clone(),
            ));
            cur_agent = next.agent.clone();
            cur_model = next.model.clone();
            cur_acct = next.account_id.clone();
            hops.push(next);
        }
        hops
    }

    /// Reusable fallback lookup exposed for Chat turns (`chat_prompt.rs`).
    #[allow(dead_code)]
    pub fn find_same_provider_fallback_for_chat(
        &self,
        agent: &str,
        model: &str,
        current_account_id: &str,
        tried: &[(String, String, String)],
    ) -> Option<FallbackTarget> {
        self.next_fallback_target(agent, model, current_account_id, tried)
    }
}

// ── Orchestrator Worker/Lead Turn Runner Helpers (keeps `session_orch.rs` < 1,950 lines) ──

#[derive(Clone)]
pub(crate) struct OrchWorkerSlot {
    pub task_id: String,
    pub harness: String,
    pub model: String,
    pub effort: Option<String>,
    pub account_id: String,
    pub work_cwd: String,
    pub branch: Option<String>,
    pub provider_session_id: Option<String>,
}

pub(crate) fn resolve_worker_sid_for_key(
    key: &str,
    task_to_session: &Arc<Mutex<HashMap<String, String>>>,
    workers: &Arc<Mutex<HashMap<String, OrchWorkerSlot>>>,
) -> String {
    if let Ok(map) = task_to_session.lock()
        && let Some(sid) = map.get(key)
    {
        return sid.clone();
    }
    if let Ok(g) = workers.lock() {
        if g.contains_key(key) {
            return key.to_string();
        }
        if let Some((sid, _)) = g.iter().find(|(_, slot)| slot.task_id == key) {
            return sid.clone();
        }
    }
    key.to_string()
}

pub(crate) fn resolve_orch_slot(
    sid: &str,
    is_lead: bool,
    lead_cfg: &(String, String, String, Option<String>),
    cwd: &str,
    lead_psid: &Arc<Mutex<Option<String>>>,
    workers: &Arc<Mutex<HashMap<String, OrchWorkerSlot>>>,
) -> OrchWorkerSlot {
    if is_lead {
        let psid = lead_psid.lock().ok().and_then(|g| g.clone());
        return OrchWorkerSlot {
            task_id: String::new(),
            harness: lead_cfg.0.clone(),
            model: lead_cfg.1.clone(),
            effort: lead_cfg.3.clone(),
            account_id: lead_cfg.2.clone(),
            work_cwd: cwd.to_string(),
            branch: None,
            provider_session_id: psid,
        };
    }
    workers
        .lock()
        .ok()
        .and_then(|g| g.get(sid).cloned())
        .unwrap_or(OrchWorkerSlot {
            task_id: String::new(),
            harness: lead_cfg.0.clone(),
            model: lead_cfg.1.clone(),
            effort: lead_cfg.3.clone(),
            account_id: lead_cfg.2.clone(),
            work_cwd: cwd.to_string(),
            branch: None,
            provider_session_id: None,
        })
}

pub(crate) fn handle_orch_respond_approval(
    payload: &Value,
    handle: &rune::AppHandle<WatchmanState>,
) {
    let req_id = payload
        .get("request_id")
        .or_else(|| payload.get("token"))
        .and_then(|v| {
            v.as_str()
                .map(String::from)
                .or_else(|| v.as_i64().map(|n| n.to_string()))
                .or_else(|| v.as_u64().map(|n| n.to_string()))
        })
        .unwrap_or_default();
    let decision_raw = payload
        .get("decision")
        .and_then(|v| v.as_str())
        .unwrap_or("approve");
    let verb = if matches!(decision_raw, "deny" | "decline" | "dismiss" | "reject") {
        "dismiss"
    } else {
        "approve"
    };
    let note = payload
        .get("note")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if !req_id.is_empty() {
        let _ = decide_owner_card_live(&req_id, verb, &note, "");
        let tok_u = req_id;
        handle.update_if(move |s, _| {
            s.notices_ui.decided_card_tokens.insert(tok_u);
            true
        });
    }
}

pub(crate) fn handle_orch_answer_question(
    payload: &Value,
    handle: &rune::AppHandle<WatchmanState>,
    pending_steers: &Arc<Mutex<HashMap<String, Vec<String>>>>,
) {
    let sid = payload
        .get("session_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let req_id = payload
        .get("request_id")
        .or_else(|| payload.get("token"))
        .and_then(|v| {
            v.as_str()
                .map(String::from)
                .or_else(|| v.as_i64().map(|n| n.to_string()))
                .or_else(|| v.as_u64().map(|n| n.to_string()))
        })
        .unwrap_or_default();
    let reply_txt = payload
        .get("reply")
        .map(|v| {
            v.as_str()
                .map(String::from)
                .unwrap_or_else(|| v.to_string())
        })
        .unwrap_or_default();
    if !req_id.is_empty() {
        let verb = if reply_txt.trim().is_empty() {
            "approve"
        } else {
            "change"
        };
        let _ = decide_owner_card_live(&req_id, verb, &reply_txt, "");
        let tok_u = req_id;
        handle.update_if(move |s, _| {
            s.notices_ui.decided_card_tokens.insert(tok_u);
            true
        });
    } else if !sid.is_empty() && !reply_txt.trim().is_empty()
        && let Ok(mut q) = pending_steers.lock()
    {
        q.entry(sid).or_default().push(reply_txt);
    }
}

// ── Verified Handoff, CLI Turn Settlement, Roadmap & Tab-Close Saved-State ───

#[allow(clippy::too_many_arguments)]
pub fn spawn_verified_handoff_for_session(
    handle: rune::AppHandle<WatchmanState>,
    cwd: String,
    session_id: String,
    provider_session_id: Option<String>,
    occasion: &'static str,
    title: String,
    last_prompt: String,
    last_reply: String,
    edited_files: Vec<String>,
    topics: Vec<String>,
) {
    if cwd.trim().is_empty() || (last_prompt.trim().is_empty() && last_reply.trim().is_empty()) {
        return;
    }
    let _ = rune::task::spawn("watchman-save-handoff", move || {
        match write_and_verify_memory_handoff(
            &cwd, &session_id, provider_session_id.as_deref(), occasion,
            &title, &last_prompt, &last_reply, &edited_files, &topics,
        ) {
            Ok(true) => app_log_line("handoff.verified", &format!("sid={session_id} occasion={occasion} cwd={cwd}")),
            Ok(false) => {
                app_log_line("handoff.unverified", &format!("sid={session_id} occasion={occasion}"));
                handle.update_if(|s, _| {
                    s.push_notice(
                        NoticeKind::Warning,
                        "Handoff did not verify on readback",
                        Some("Inmem kept a newer handoff or did not return this one.".into()),
                        Some("inmem"),
                    );
                    true
                });
            }
            Err(err) => app_log_line("handoff.err", &format!("sid={session_id} err={err}")),
        }
    });
}

/// Collects a CLI stream event into `RunEvent` and rich `WatchmanCaptureEvent`.
pub fn record_cli_stream_memory_event(
    ev: &HarnessStreamEvent,
    run_events: &Arc<Mutex<Vec<RunEvent>>>,
    tool_caps: &Arc<Mutex<Vec<WatchmanCaptureEvent>>>,
    model: &str,
) {
    if let HarnessStreamEvent::ToolStep { kind, verb, target, detail, done: true, failed, .. } = ev {
        let now_ms = current_unix_ms();
        let now_s = now_ms / 1000;
        if let Ok(mut g) = run_events.lock() {
            match kind {
                HarnessToolKind::Run => g.push(RunEvent::Command {
                    at: now_s,
                    command: format!("{verb} {target}").trim().to_string(),
                    failed: *failed,
                    output: detail.clone().unwrap_or_default().chars().take(600).collect(),
                }),
                HarnessToolKind::Research if !target.trim().is_empty() => {
                    g.push(RunEvent::Read { file: target.trim().to_string() });
                }
                HarnessToolKind::Agent => g.push(RunEvent::Agent {
                    at: now_s,
                    task: format!("{verb} {target}").trim().to_string(),
                    conv: String::new(),
                }),
                _ => {}
            }
        }
        if let Ok(mut g) = tool_caps.lock() {
            g.push(WatchmanCaptureEvent {
                seq: 0,
                at_ms: now_ms,
                kind: "tool_step".into(),
                origin: None,
                text: Some(format!("{verb} {target}").trim().to_string()),
                model: Some(model.to_string()),
                payload: detail.clone().unwrap_or_default().chars().take(800).collect(),
            });
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn settle_cli_turn_memory(
    sid: &str,
    agent: &str,
    cwd: &str,
    mem_proj: Option<&str>,
    turn_id: u64,
    prompt: &str,
    reply_text: &str,
    model: &str,
    conv_id: Option<&str>,
    prev_psid: Option<&str>,
    capture_seq: u64,
    run_events: Vec<RunEvent>,
    tool_caps: Vec<WatchmanCaptureEvent>,
) -> Option<u64> {
    watchman_engine::sessions::memory::settle_cli_turn_memory_engine(
        sid, agent, cwd, mem_proj, turn_id, prompt, reply_text, model,
        conv_id, prev_psid, capture_seq, run_events, tool_caps,
    )
}

pub fn spawn_roadmap_turn_end_check(
    h: rune::AppHandle<WatchmanState>, cwd: String, sid: String, agent: String,
    last_words: String, lead: bool, on: bool,
) { super::orch_recovery::spawn_roadmap_turn_end_check_full(h, cwd, sid, agent, last_words, lead, on); }

/// Finalizes capture (`final: true`) and checks `POST /v1/memory/session/saved-state` on close/archive.
pub fn spawn_finalize_session_on_close(
    handle: Option<rune::AppHandle<WatchmanState>>,
    sess: &SessionRecord,
    fallback_cwd: &str,
) {
    let Some(handle) = handle else { return };
    if sess.turns.is_empty() {
        return;
    }
    let sid = sess.id.clone();
    let agent = WatchmanState::normalize_provider_id(&sess.agent);
    let psid = sess.provider_session_id.clone();
    let cwd = if sess.project_path.trim().is_empty() { fallback_cwd.to_string() } else { sess.project_path.clone() };
    let proj = sess.memory_project.clone();
    let seq = sess.capture_seq + 1;
    let _ = rune::task::spawn("watchman-session-close-finalize", move || {
        let eff_psid = psid.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or(&sid);
        let final_ev = [WatchmanCaptureEvent {
            seq, at_ms: current_unix_ms(), kind: "session_closed".into(),
            origin: Some("watchman".into()), text: None, model: None, payload: String::new(),
        }];
        let _ = capture_watchman_events(&sid, &agent, eff_psid, &cwd, proj.as_deref(), &final_ev, true);
        // Exact 1:1 `sessionScratch.ts::finishSessionScratch`: clean `.incord/temp` scratch files on close/archive
        if let Some(ref p) = psid
            && !p.trim().is_empty()
        {
            watchman_engine::finish_session_scratch(p);
        }
        let mut engine_ids = vec![wsession_conv_id(&sid)];
        let mut transcript_ids = Vec::new();
        if let Some(ref p) = psid && !p.trim().is_empty() {
            engine_ids.push(p.clone());
            transcript_ids.push(p.clone());
        }
        if let Ok((saved, reason)) = check_session_saved_state(&sid, &engine_ids, &transcript_ids) {
            app_log_line("session.saved_state", &format!("sid={sid} saved={saved} reason={reason}"));
            if !saved && !reason.trim().is_empty() {
                handle.update_if(move |s, _| {
                    s.push_notice(NoticeKind::Warning, "Session memory still syncing", Some(reason), Some("inmem"));
                    true
                });
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use watchman_engine::{
        AccountIdentity, AgentModelInfo, AgentProviderInfo, ProviderAccountRecord,
        ProviderUsageItem, UsageGroup, UsageWindow,
    };

    #[test]
    fn classifies_quota_429_auth_and_crashed_failures() {
        assert_eq!(
            classify_turn_failure("HTTP 429 Too Many Requests"),
            TurnFailureKind::RateLimit429
        );
        assert_eq!(
            classify_turn_failure("You hit your weekly limit. Resets Monday."),
            TurnFailureKind::QuotaLimit
        );
        assert_eq!(
            classify_turn_failure("authentication_failed: token has expired"),
            TurnFailureKind::AuthError
        );
        assert_eq!(
            classify_turn_failure("Antigravity exited before returning a result."),
            TurnFailureKind::CrashedEmpty
        );
        assert_eq!(classify_turn_failure("   "), TurnFailureKind::CrashedEmpty);
        assert_eq!(
            classify_turn_failure("Syntax error in user prompt"),
            TurnFailureKind::Other
        );
    }

    #[test]
    fn enforces_exact_fallback_priority_order() {
        let mut st = WatchmanState::default();
        let m = |v: &str, l: &str| AgentModelInfo { value: v.into(), label: l.into(), ..Default::default() };
        st.engine.agents = vec![
            AgentProviderInfo {
                name: "agy".into(),
                label: "Antigravity".into(),
                installed: true,
                is_api: false,
                models: vec![
                    m("gemini-4-neon", "Gemini 4 Neon"),
                    m("gemini-4-hydrogen", "Gemini 4 Hydrogen"),
                    m("claude-sonnet-5-5", "Claude Sonnet 5.5"),
                ],
            },
            AgentProviderInfo {
                name: "codex".into(),
                label: "Codex".into(),
                installed: true,
                is_api: false,
                models: vec![m("gpt-6.2-sol", "GPT-6.2 Sol")],
            },
        ];
        // Add sibling account B on Antigravity with 80% headroom
        st.providers.snapshot.accounts.accounts.insert(
            "antigravity".into(),
            vec![
                ProviderAccountRecord { id: "default".into(), provider: "antigravity".into(), label: "Personal".into(), auth: None },
                ProviderAccountRecord { id: "acct-b".into(), provider: "antigravity".into(), label: "Work".into(), auth: None },
            ],
        );
        for k in ["antigravity:default", "antigravity:acct-b"] {
            st.providers.snapshot.identities.insert(k.into(), AccountIdentity { signed_in: true, ..Default::default() });
        }
        let make_usage = |prov: &str, lbl: &str, pct: u8, groups: Vec<UsageGroup>| ProviderUsageItem {
            provider: prov.into(),
            label: lbl.into(),
            status: "ok".into(),
            session: if groups.is_empty() {
                Some(UsageWindow { label: "5h".into(), used_percent: pct, resets_at: None })
            } else {
                None
            },
            weekly: None,
            monthly: None,
            groups,
            error: None,
        };
        st.providers.snapshot.account_usage.insert(
            "antigravity:default".into(),
            make_usage(
                "antigravity",
                "Antigravity",
                100,
                vec![
                    UsageGroup {
                        label: "Gemini Models".into(),
                        session: Some(UsageWindow { label: "5h".into(), used_percent: 100, resets_at: None }),
                        weekly: None,
                    },
                    UsageGroup {
                        label: "Claude and GPT models".into(),
                        session: Some(UsageWindow { label: "5h".into(), used_percent: 10, resets_at: None }),
                        weekly: None,
                    },
                ],
            ),
        );
        st.providers
            .snapshot
            .account_usage
            .insert("antigravity:acct-b".into(), make_usage("antigravity", "Antigravity", 20, Vec::new()));
        st.providers
            .snapshot
            .account_usage
            .insert("codex:default".into(), make_usage("codex", "Codex", 15, Vec::new()));

        // Step 1: Same provider, sibling account B first!
        let step1 = st
            .next_fallback_target("agy", "gemini-4-neon", "default", &[])
            .unwrap();
        assert_eq!(step1.account_id, "acct-b");
        assert!(step1.same_provider);

        // Step 2: Once sibling account B is tried, Antigravity cross-bucket (Claude/GPT) BEFORE leaving Antigravity!
        let tried = vec![
            ("antigravity".into(), "gemini-4-neon".into(), "default".into()),
            ("antigravity".into(), "gemini-4-neon".into(), "acct-b".into()),
        ];
        let step2 = st
            .next_fallback_target("agy", "gemini-4-neon", "default", &tried)
            .unwrap();
        assert_eq!(WatchmanState::normalize_provider_id(&step2.agent), "antigravity");
        assert!(step2.model.contains("claude"));
        assert!(step2.same_provider);
    }

    #[test]
    fn live_tts_streams_sentences_without_repeating_at_turn_end() {
        let sid = "test-tts-stream";
        let tid = 999;
        clear_live_tts_buffer(sid, tid);
        let s1 = push_live_tts_delta(sid, tid, "Topic: test\nUse e.g. Dr. Smith in v1.2 now. Second ");
        assert_eq!(s1, vec!["Use e.g. Dr. Smith in v1.2 now."]);
        let s2 = push_live_tts_delta(sid, tid, "sentence! Tail");
        assert_eq!(s2, vec!["Second sentence!"]);
        let rem = flush_live_tts_remainder(sid, tid, "Use e.g. Dr. Smith in v1.2 now. Second sentence! Tail");
        assert_eq!(rem.as_deref(), Some("Tail"));
    }

    /// Startup/sandbox failures like Antigravity's `failed to start conversation` must classify
    /// as fallback-eligible (`CrashedEmpty`) so workers automatically fail over instead of stalling.
    /// Topic: tests
    #[test]
    fn antigravity_startup_mkdir_error_classifies_as_fallback_eligible() {
        let err = "Antigravity: failed to start conversation: mkdir provider-accounts\\antigravity: Cannot create a file when that file already exists.";
        let kind = classify_turn_failure(err);
        assert_eq!(kind, TurnFailureKind::CrashedEmpty);
        assert!(kind.is_fallback_eligible());
    }

    #[test]
    fn computes_real_context_windows() {
        assert_eq!(context_window_for_model("agy", "gemini-4-neon"), 1_000_000);
        assert_eq!(context_window_for_model("claude", "claude-sonnet-4-6"), 200_000);
        assert_eq!(context_window_for_model("claude", "claude-opus-4-6[1m]"), 1_000_000);
        assert_eq!(context_window_for_model("codex", "gpt-5.4"), 400_000);
        assert_eq!(context_window_for_model("codex", "gpt-5-codex"), 272_000);
    }
}
