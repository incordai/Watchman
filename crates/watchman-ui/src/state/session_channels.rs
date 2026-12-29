//! Inter-Agent Channels 3 & 4 + Atomic Notification Deduplication + Desktop `watchman-cli app` Dispatcher.
//!
//! 1:1 pure-Rust (`#![forbid(unsafe_code)]`) port of:
//! - `D:\Projects\watchman\src\app\model\replyAsks.ts` (Channel 3A: answered continuation cards -> auto-resume)
//! - `D:\Projects\watchman\src\app\model\lateApprovals.ts` (Channel 3B: late guard/standing approvals -> `POST /v1/owner/delivered` -> auto-resume)
//! - `D:\Projects\watchman\src\features\notifications\ui\IncordCardToasts.tsx` (inline deduplication + atomic dismiss across desktop/MiniBar/mobile)
//! - `D:\Projects\watchman\src\features\agent-app\model\agentTools.ts` (`terminal.*`, `browser.*`, `orchestration.propose/delegate`, `project.create/open`)

#![forbid(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{Value, json};
use watchman_engine::{
    AppToolContext, OwnerCard, app_log_line, claim_owner_card_delivered, current_unix_ms,
    decide_owner_card_live, fetch_owner_history, late_approval_prompt,
    register_app_tool_dispatcher, reply_ask_answer_prompt, same_project_ref,
};

use super::{Page, SessionRecord, WatchmanState};

#[derive(Clone, Debug)]
pub struct PendingReplyAsk {
    pub session_id: String,
    pub turn_id: u64,
}

#[derive(Default)]
pub struct SessionChannelsState {
    pub reply_ask_cards: HashMap<String, PendingReplyAsk>,
    pub delivered_tokens: HashSet<String>,
    pub last_resume_poll_secs: f64,
    pub resume_poll_in_flight: bool,
}

#[derive(Clone, Debug)]
struct DecidedCardEntry {
    token: String,
    source: String,
    verb: String,
    decided_by: String,
    title: String,
    detail: String,
    project: String,
    session_id: String,
    delivery: String,
    wait_until: Option<i64>,
}

fn parse_decided_history(val: &Value) -> Vec<DecidedCardEntry> {
    let arr = val
        .get("items")
        .or_else(|| val.get("cards"))
        .or_else(|| val.get("history"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    arr.into_iter()
        .filter_map(|v| {
            let token = v.get("token").and_then(Value::as_str)?.trim().to_string();
            if token.is_empty() {
                return None;
            }
            let verb = v
                .get("verb")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if verb.is_empty() {
                return None;
            }
            let delivered_at = v.get("delivered_at").and_then(Value::as_i64).unwrap_or(0);
            let delivery = v
                .get("delivery")
                .and_then(Value::as_str)
                .map(String::from)
                .unwrap_or_else(|| {
                    if delivered_at > 0 {
                        "delivered".into()
                    } else {
                        "awaiting".into()
                    }
                });
            Some(DecidedCardEntry {
                token,
                source: v
                    .get("source")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                verb,
                decided_by: v
                    .get("decided_by")
                    .or_else(|| v.get("decidedBy"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                title: v
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                detail: v
                    .get("detail")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                project: v
                    .get("project")
                    .or_else(|| v.get("cwd"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                session_id: v
                    .get("session_id")
                    .or_else(|| v.get("sessionId"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                delivery,
                wait_until: v
                    .get("wait_until")
                    .or_else(|| v.get("waitUntil"))
                    .and_then(Value::as_i64),
            })
        })
        .collect()
}

impl WatchmanState {
    /// Returns true when `card` belongs to `sess` (by explicit `session_id` / `provider_session_id`,
    /// or by exact project match ONLY when the card has no explicit `session_id` and `sess` is an
    /// active/non-blank session for that project).
    pub fn owner_card_belongs_to_session(&self, card: &OwnerCard, sess: &SessionRecord) -> bool {
        if self
            .session_channels
            .reply_ask_cards
            .get(&card.token)
            .is_some_and(|p| p.session_id == sess.id)
        {
            return true;
        }
        let card_sid = card.session_id.trim();
        if !card_sid.is_empty() {
            return card_sid == sess.id
                || sess.provider_session_id.as_deref() == Some(card_sid);
        }
        // Fallback for cards without a `session_id`: never attach to a blank 0-turn `New session`
        // tab so opening a fresh tab in the same project never duplicates another session's card!
        !sess.is_new_project
            && (!sess.turns.is_empty() || sess.busy)
            && !sess.project_path.trim().is_empty()
            && !card.project.trim().is_empty()
            && matches!(card.source.as_str(), "continuation" | "agent" | "guard" | "standing")
            && same_project_ref(&sess.project_path, &card.project)
    }

    /// Exact 1:1 `IncordCardToasts.tsx:242-252` desktop inline deduplication:
    /// ONLY suppresses a floating `NoticeStack` popup when the user is ACTUALLY looking at the
    /// session pane that renders that card's inline `QuestionForm` right now (`Page::Workspace`,
    /// NOT Project Board, NOT a detached file-only tab, NOT Settings, NOT MiniBar, and NEVER on
    /// Chat / Automations / Memory / Design / Notes / Agents / Company / Network / Inbox).
    pub fn is_card_claimed_inline(&self, card: &OwnerCard) -> bool {
        if self.phase7.minibar_open || self.settings_open {
            return false;
        }
        if self.page != Page::Workspace || self.project_board.open || card.questions.is_empty() {
            return false;
        }
        let Some(tab) = self.active_workspace_tab() else {
            return false;
        };
        if tab.is_file_only() {
            return false;
        }
        self.current_session().is_some_and(|sess| {
            tab.session_id.as_deref() == Some(sess.id.as_str())
                && self.owner_card_belongs_to_session(card, sess)
        })
    }

    /// Atomic close everywhere (desktop inline, desktop popup, MiniBar, AND mobile via `inmem`):
    /// whenever the user answers in the session chat directly, immediately close any pending
    /// `continuation` / `agent` question card belonging to that session so no duplicate popup lingers!
    pub fn settle_session_owner_cards(&mut self, sess_idx: usize, answer_text: &str) {
        let Some(sess) = self.sessions.get(sess_idx).cloned() else {
            return;
        };
        let mut matching_tokens: Vec<String> = self
            .notices_ui
            .pending_cards
            .iter()
            .filter(|c| {
                (!c.questions.is_empty() || matches!(c.source.as_str(), "continuation" | "agent"))
                    && self.owner_card_belongs_to_session(c, &sess)
            })
            .map(|c| c.token.clone())
            .collect();
        for c in &self.notices_ui.terminal_question_cards {
            if self.owner_card_belongs_to_session(c, &sess)
                && !matching_tokens.contains(&c.token)
            {
                matching_tokens.push(c.token.clone());
            }
        }
        if matching_tokens.is_empty() {
            return;
        }
        for tok in &matching_tokens {
            self.notices_ui.decided_card_tokens.insert(tok.clone());
            self.notices_ui.minimized_cards.remove(tok);
            self.notices_ui.bar_set_aside_cards.remove(tok);
            self.session_channels.delivered_tokens.insert(tok.clone());
            self.session_channels.reply_ask_cards.remove(tok);
        }
        self.notices_ui
            .pending_cards
            .retain(|c| !matching_tokens.contains(&c.token));
        self.notices_ui
            .terminal_question_cards
            .retain(|c| !matching_tokens.contains(&c.token));

        let ans = answer_text.trim().to_string();
        std::thread::spawn(move || {
            for tok in matching_tokens {
                let verb = if ans.is_empty() { "dismiss" } else { "change" };
                let _ = decide_owner_card_live(&tok, verb, &ans, "");
            }
        });
    }

    /// Channel 3 (`replyAsks.ts` + `lateApprovals.ts` 1:1):
    /// Polls decided `inmem` cards on `SSE "decided"` (and 8s backstop), claims single delivery
    /// via `POST /v1/owner/delivered` for late guard/standing approvals, and auto-resumes the
    /// matching coding session with the owner/proxy's answer!
    pub fn poll_decided_cards_for_resume(&mut self) {
        if self.session_channels.resume_poll_in_flight || !self.engine.inmem.online {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.session_channels.resume_poll_in_flight = true;
        let _ = rune::task::spawn("watchman-decided-resume-poll", move || {
            let history = fetch_owner_history()
                .map(|v| parse_decided_history(&v))
                .unwrap_or_default();
            let now_secs = (current_unix_ms() / 1000) as i64;

            let (tx_cand, rx_cand) =
                mpsc::channel::<Vec<(String, String, String, bool)>>();
            let history_for_match = history.clone();
            handle.update_if(move |s, _| {
                s.session_channels.resume_poll_in_flight = false;
                let mut to_resume: Vec<(String, String, String, bool)> = Vec::new();
                for card in history_for_match {
                    if s.session_channels.delivered_tokens.contains(&card.token) {
                        continue;
                    }
                    // 1. Reply Asks (`replyAsks.ts`): answered continuation card
                    if let Some(pending) = s.session_channels.reply_ask_cards.get(&card.token).cloned() {
                        let Some(prompt) = reply_ask_answer_prompt(&card.verb, &card.decided_by) else {
                            s.session_channels.reply_ask_cards.remove(&card.token);
                            s.session_channels.delivered_tokens.insert(card.token);
                            continue;
                        };
                        let Some(sess) = s.sessions.iter().find(|x| x.id == pending.session_id) else {
                            continue;
                        };
                        if sess.busy {
                            continue;
                        }
                        if sess.turns.last().map(|t| t.id) != Some(pending.turn_id) {
                            s.session_channels.reply_ask_cards.remove(&card.token);
                            s.session_channels.delivered_tokens.insert(card.token);
                            continue;
                        }
                        s.session_channels.reply_ask_cards.remove(&card.token);
                        s.session_channels.delivered_tokens.insert(card.token.clone());
                        to_resume.push((card.token, sess.id.clone(), prompt, false));
                        continue;
                    }
                    // 2. Late Approvals (`lateApprovals.ts`): approved guard/standing card whose wait expired
                    if matches!(card.source.as_str(), "guard" | "standing")
                        && card.verb == "approve"
                        && card.delivery == "awaiting"
                        && card.wait_until.is_some_and(|w| w > 0 && w < now_secs)
                        && !card.session_id.is_empty()
                    {
                        let matched = s.sessions.iter().find(|sess| {
                            !sess.busy
                                && sess.orch_run.is_none()
                                && (sess.id == card.session_id
                                    || sess.provider_session_id.as_deref()
                                        == Some(card.session_id.as_str())
                                    || (!card.project.is_empty()
                                        && !sess.project_path.is_empty()
                                        && same_project_ref(&sess.project_path, &card.project)))
                        });
                        if let Some(sess) = matched {
                            let prompt =
                                late_approval_prompt(&card.title, &card.decided_by, &card.detail);
                            to_resume.push((card.token, sess.id.clone(), prompt, true));
                        }
                    }
                }
                let _ = tx_cand.send(to_resume);
                false
            });

            let Ok(candidates) = rx_cand.recv_timeout(Duration::from_secs(2)) else {
                return;
            };
            for (token, sid, prompt, needs_claim) in candidates {
                if needs_claim {
                    let won = claim_owner_card_delivered(&token).unwrap_or(false);
                    if !won {
                        let tok_lost = token.clone();
                        handle.update_if(move |s, _| {
                            s.session_channels.delivered_tokens.insert(tok_lost);
                            false
                        });
                        continue;
                    }
                }
                app_log_line(
                    "channel.auto_resume",
                    &format!("token={token} session={sid} claim={needs_claim}"),
                );
                let tok_done = token.clone();
                handle.update_if(move |s, _| {
                    s.session_channels.delivered_tokens.insert(tok_done);
                    s.submit_automated_session_prompt(&sid, prompt);
                    true
                });
            }
        });
    }

    /// Native Watchman Browser Operator route for Chat (`match_watchman_browser_intent`):
    /// opens Watchman's built-in Browser directly inside the app instead of invoking external
    /// OS Computer Use (`incu open_app`) or recording an Alt+F4 reversal that could close Watchman.
    pub fn try_handle_chat_watchman_browser(
        &mut self,
        idx: usize,
        msg_id: u64,
        content_for_cli: &str,
    ) -> bool {
        let Some(url_opt) = watchman_engine::match_watchman_browser_intent(content_for_cli) else {
            return false;
        };
        let reply_md = match url_opt {
            Some(url) => {
                self.open_chat_browser_pane(Some(url.clone()));
                format!("Opened [{url}]({url}) inside Watchman Browser.")
            }
            None => {
                self.open_chat_browser_pane(None);
                "Opened Watchman Browser inside the app.".to_string()
            }
        };
        let reply_unix = current_unix_ms() / 1000;
        if let Some(th) = self.chat_threads.get_mut(idx) {
            th.messages.push(super::ChatMessage {
                id: msg_id + 1,
                from_user: false,
                // Record real local date+time on browser-pane chat replies instead of `"now"`.
                author: "Uma".into(),
                timestamp: watchman_engine::format_local_datetime_from_unix(reply_unix),
                created_at_unix: reply_unix,
                markdown: reply_md,
                attachments: Vec::new(),
                ai_trace: Some("Watchman Browser".into()),
                visual_cards: Vec::new(),
            });
        }
        true
    }

    /// Submits an automated resume/wake prompt (from Heartbeat, Idle Watch, Reply Ask, Late Approval,
    /// or `orchestration.propose`) directly into the target session without losing the focused tab's
    /// composer draft or having `sync_active_session_context()` overwrite the prompt with an empty draft.
    /// Topic: session channels
    pub fn submit_automated_session_prompt_with_origin(
        &mut self,
        session_id: &str,
        prompt: String,
        origin: &str,
    ) -> bool {
        let Some(idx) = self.sessions.iter().position(|x| x.id == session_id) else {
            return false;
        };
        if self.sessions[idx].busy || prompt.trim().is_empty() {
            return false;
        }
        let target_sid = self.sessions[idx].id.clone();
        let target_agent = self.sessions[idx].agent.clone();
        let target_model = self.sessions[idx].model.clone();
        let target_proj = self.sessions[idx].project_path.clone();

        // Snapshot focused composer/session state and align `session_input_owner_id` to `target_sid`
        // so `send_session_turn()` -> `sync_active_session_context()` does not wipe the automated prompt.
        let prev_active = self.active_session;
        let prev_owner_id = std::mem::replace(&mut self.session_input_owner_id, target_sid.clone());
        let prev_input = std::mem::replace(&mut self.session_input, rune::TextEdit::new(prompt));
        let prev_target_draft = self.session_draft_inputs.remove(&target_sid);
        let prev_attachments = std::mem::take(&mut self.session_attachments);
        let prev_modes = std::mem::take(&mut self.active_modes);
        let prev_stage = self.orchestration_stage.take();
        let prev_agent = self.selected_agent.clone();
        let prev_model = self.selected_model.clone();
        let prev_project = self.active_project;
        let prev_turns_len = self.sessions[idx].turns.len();

        self.active_session = idx;
        if !target_agent.trim().is_empty() {
            self.selected_agent = target_agent;
        }
        if !target_model.trim().is_empty() {
            self.selected_model = target_model;
        }
        if !target_proj.trim().is_empty()
            && let Some(pidx) = self
                .engine
                .projects
                .iter()
                .position(|p| same_project_ref(&p.path, &target_proj))
        {
            self.active_project = pidx;
        }
        self.suppress_owner_observe_once = true;
        self.send_session_turn();
        self.suppress_owner_observe_once = false;

        let dispatched = self
            .sessions
            .get(idx)
            .is_some_and(|sess| sess.turns.len() > prev_turns_len);
        if dispatched
            && !origin.is_empty()
            && let Some(turn) = self.sessions.get_mut(idx).and_then(|x| x.turns.last_mut())
        {
            turn.metrics_tooltip = format!("{} · origin={origin}", turn.metrics_tooltip);
        }

        // Restore the user's focused tab, composer draft, agent/model, and modes untouched.
        self.active_session = prev_active.min(self.sessions.len().saturating_sub(1));
        self.session_input_owner_id = prev_owner_id;
        self.session_input = prev_input;
        if let Some(d) = prev_target_draft {
            self.session_draft_inputs.insert(target_sid, d);
        }
        self.session_attachments = prev_attachments;
        self.active_modes = prev_modes;
        self.orchestration_stage = prev_stage;
        self.selected_agent = prev_agent;
        self.selected_model = prev_model;
        self.active_project = prev_project;
        dispatched
    }

    /// Submits an automated resume prompt (from an answered Reply Ask, Late Approval, or
    /// `orchestration.propose` trigger) directly into the target session.
    /// Topic: session channels
    pub fn submit_automated_session_prompt(&mut self, session_id: &str, prompt: String) {
        let _ = self.submit_automated_session_prompt_with_origin(session_id, prompt, "automated");
    }
}

/// Registers the desktop `watchman-cli app <ACTION>` tool dispatcher once on startup (`agentTools.ts` 1:1):
/// bridges `terminal.*`, `browser.*`, `project.create/open`, and `orchestration.propose/delegate`
/// straight to the live Watchman desktop window!
pub fn install_desktop_app_tool_dispatcher(handle: rune::AppHandle<WatchmanState>) {
    register_app_tool_dispatcher(move |ctx: &AppToolContext, action: &str, input: Value| {
        let h = handle.clone();
        let sid = ctx.session_id.clone();
        let cwd = ctx.cwd.clone();
        let act = action.to_string();
        let (tx, rx) = mpsc::channel::<Result<Value, String>>();

        match act.as_str() {
            "terminal.open" => {
                let cmd_line = input
                    .get("command")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let term_cwd = input
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| cwd.clone());
                if !cmd_line.is_empty() {
                    let g = watchman_engine::agent_guard_in(&cmd_line, &term_cwd);
                    if !g.allowed {
                        return Err(g.reason.unwrap_or_else(|| "Command blocked by Risk Guard.".into()));
                    }
                    if g.needs_approval {
                        let detail = g.reason.unwrap_or_else(|| format!("Approve terminal command: {cmd_line}"));
                        require_owner_terminal_approval("Approve terminal command", &detail, &term_cwd, &sid)?;
                    }
                }
                h.update_if(move |s, _| {
                    s.terminal_dock_open = true;
                    if !cmd_line.is_empty() {
                        s.run_local_task_in_watchman_terminal(&cmd_line, Some(&term_cwd));
                    } else {
                        s.spawn_terminal_shell();
                    }
                    let id = s
                        .term
                        .tabs
                        .last()
                        .map(|t| t.id.clone())
                        .unwrap_or_else(|| "term-1".into());
                    let _ = tx.send(Ok(json!({
                        "id": id,
                        "cwd": term_cwd,
                        "what": "Opened a visible Watchman terminal tab."
                    })));
                    true
                });
            }
            "terminal.list" => {
                h.update_if(move |s, _| {
                    let list: Vec<Value> = s
                        .term
                        .tabs
                        .iter()
                        .map(|t| {
                            json!({
                                "id": t.id,
                                "title": t.title,
                                "cwd": t.cwd.as_ref().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
                                "running": t.running
                            })
                        })
                        .collect();
                    let _ = tx.send(Ok(json!({ "terminals": list })));
                    false
                });
            }
            "terminal.send" => {
                let id = input
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let text = input
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if !text.trim().is_empty() {
                    let g = watchman_engine::agent_guard_in(&text, &cwd);
                    if !g.allowed {
                        return Err(g.reason.unwrap_or_else(|| "Command blocked by Risk Guard.".into()));
                    }
                    if g.needs_approval {
                        let detail = g.reason.unwrap_or_else(|| format!("Approve terminal input: {text}"));
                        require_owner_terminal_approval("Approve terminal command", &detail, &cwd, &sid)?;
                    }
                }
                h.update_if(move |s, _| {
                    let ok = if let Some(tab) = s.term.find(&id)
                        && let Some(ref sess_arc) = tab.session
                        && let Ok(guard) = sess_arc.lock()
                    {
                        guard.write_bytes(format!("{text}\r").into_bytes());
                        true
                    } else {
                        false
                    };
                    let _ = tx.send(if ok {
                        Ok(json!({ "sent": true, "id": id, "text": text }))
                    } else {
                        Err(format!("Terminal `{id}` not found."))
                    });
                    true
                });
            }
            "terminal.key" => {
                let id = input
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let key = input
                    .get("key")
                    .and_then(Value::as_str)
                    .unwrap_or("ctrl_c")
                    .to_string();
                let bytes = match key.as_str() {
                    "ctrl_c" => "\x03",
                    "ctrl_d" => "\x04",
                    "escape" => "\x1b",
                    _ => "\x03",
                };
                h.update_if(move |s, _| {
                    let ok = if let Some(tab) = s.term.find(&id)
                        && let Some(ref sess_arc) = tab.session
                        && let Ok(guard) = sess_arc.lock()
                    {
                        guard.write_bytes(bytes.as_bytes().to_vec());
                        true
                    } else {
                        false
                    };
                    let _ = tx.send(if ok {
                        Ok(json!({ "sent": true, "key": key }))
                    } else {
                        Err(format!("Terminal `{id}` not found."))
                    });
                    true
                });
            }
            "terminal.read" => {
                let id = input
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let max_lines = input
                    .get("lines")
                    .and_then(Value::as_u64)
                    .unwrap_or(120)
                    .clamp(1, 500) as usize;
                h.update_if(move |s, _| {
                    let res = if let Some(tab) = s.term.find(&id) {
                        let running = tab.running;
                        let full = tab
                            .session
                            .as_ref()
                            .and_then(|arc| arc.lock().ok())
                            .map(|g| g.visible_text())
                            .unwrap_or_default();
                        let tail: Vec<&str> = full.lines().rev().take(max_lines).collect();
                        let raw_output: String =
                            tail.into_iter().rev().collect::<Vec<_>>().join("\n");
                        let term_cwd = tab
                            .cwd
                            .as_ref()
                            .map(|p| p.to_string_lossy().into_owned())
                            .unwrap_or_else(|| cwd.clone());
                        let output = watchman_engine::redact_project_secret_values(
                            &term_cwd,
                            &raw_output,
                        );
                        Ok(json!({
                            "id": id,
                            "title": tab.title,
                            "state": if running { "running" } else { "closed" },
                            "output": output
                        }))
                    } else {
                        Err(format!("Terminal `{id}` not found."))
                    };
                    let _ = tx.send(res);
                    false
                });
            }
            "terminal.run_admin" => {
                let cmd_line = input
                    .get("command")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "terminal.run_admin requires a non-empty `command`.".to_string())?
                    .to_string();
                let term_cwd = input
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| cwd.clone());
                let g = watchman_engine::agent_guard_in(&cmd_line, &term_cwd);
                if !g.allowed {
                    return Err(g.reason.unwrap_or_else(|| "Admin command blocked by Risk Guard.".into()));
                }
                let why = input
                    .get("reason")
                    .and_then(Value::as_str)
                    .unwrap_or("Elevated command requested by agent");
                let detail = format!("{why}\n\nCommand: {cmd_line}\nSHA-256: {}", g.digest);
                require_owner_terminal_approval("Approve admin terminal command", &detail, &term_cwd, &sid)?;
                h.update_if(move |s, _| {
                    s.terminal_dock_open = true;
                    s.run_local_task_in_watchman_terminal(&cmd_line, Some(&term_cwd));
                    let id = s
                        .term
                        .tabs
                        .last()
                        .map(|t| t.id.clone())
                        .unwrap_or_else(|| "term-1".into());
                    let _ = tx.send(Ok(json!({
                        "approved": true,
                        "id": id,
                        "cwd": term_cwd,
                        "digest": g.digest
                    })));
                    true
                });
            }
            "browser.open" => {
                let url = input
                    .get("url")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                h.update_if(move |s, _| {
                    if !url.is_empty() {
                        s.open_link_in_watchman_browser(url.clone());
                    }
                    let (tab_id, title, cur_url) = s
                        .browser
                        .active()
                        .map(|t| (t.id.clone(), t.title.clone(), t.address.text.clone()))
                        .unwrap_or_else(|| (s.browser.active_tab_id.clone(), String::new(), url.clone()));
                    let _ = tx.send(Ok(json!({
                        "tab": tab_id,
                        "url": if url.is_empty() { cur_url } else { url },
                        "title": title,
                        "next": "The page is now open in Watchman Browser for you and the owner to inspect."
                    })));
                    true
                });
            }
            "browser.look" => {
                let url = input
                    .get("url")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let full_page = input
                    .get("full_page")
                    .or_else(|| input.get("fullPage"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let all_views = input
                    .get("views")
                    .and_then(Value::as_str)
                    .is_some_and(|v| v.eq_ignore_ascii_case("all"));
                let (cdp_tx, cdp_rx) = std::sync::mpsc::channel();
                h.update_if(move |s, _| {
                    if !url.is_empty() {
                        s.open_link_in_watchman_browser(url.clone());
                    }
                    let info = s.browser.active().map(|t| {
                        (
                            t.id.clone(),
                            t.title.clone(),
                            t.address.text.clone(),
                            t.cdp.as_ref().map(|c| c.client()),
                        )
                    });
                    let _ = cdp_tx.send(info);
                    true
                });
                let res = match cdp_rx.recv_timeout(Duration::from_secs(5)) {
                    Ok(Some((tab_id, title, cur_url, Some(client)))) => {
                        std::thread::sleep(Duration::from_millis(600));
                        let shots = if all_views {
                            client
                                .capture_device_pack(vec![
                                    watchman_browser::DeviceView::Desktop,
                                    watchman_browser::DeviceView::phone(),
                                    watchman_browser::DeviceView::ipad(),
                                ])
                                .ok()
                                .map(|pack| {
                                    pack.into_iter()
                                        .map(|(n, p)| json!({ "device": n, "path": p.display().to_string() }))
                                        .collect::<Vec<_>>()
                                })
                        } else {
                            None
                        };
                        let shot = client
                            .capture_screenshot_with(full_page)
                            .ok()
                            .map(|p| p.display().to_string());
                        let page = client.read_page().ok();
                        let console = client.console_log().ok();
                        Ok(json!({
                            "tab": tab_id,
                            "url": page.as_ref().map(|p| p.url.as_str()).unwrap_or(&cur_url),
                            "title": page.as_ref().map(|p| p.title.as_str()).unwrap_or(&title),
                            "screenshot": shot,
                            "snapshots": shots,
                            "page": page,
                            "console": console,
                        }))
                    }
                    Ok(Some((tab_id, title, cur_url, None))) => Ok(json!({
                        "tab": tab_id,
                        "url": cur_url,
                        "title": title,
                        "note": "Tab opened; Chromium CDP session not attached yet."
                    })),
                    _ => Err("No active Watchman Browser tab.".to_string()),
                };
                return res;
            }
            "browser.tabs" => {
                h.update_if(move |s, _| {
                    let tabs: Vec<Value> = s
                        .browser
                        .tabs
                        .iter()
                        .map(|t| json!({ "id": t.id, "title": t.title, "url": t.address.text }))
                        .collect();
                    let _ = tx.send(Ok(json!({ "tabs": tabs })));
                    false
                });
            }
            "browser.reload" => {
                h.update_if(move |s, _| {
                    if let Some(tab) = s.browser.active()
                        && let Some(ref cdp) = tab.cdp
                    {
                        cdp.reload();
                    }
                    let _ = tx.send(Ok(json!({ "reloaded": true })));
                    true
                });
            }
            // Route both raw `browser.read` and compact `browser.read_annotated` through CDP.
            "browser.read"
            | "browser.read_annotated"
            | "browser.click"
            | "browser.type"
            | "browser.console"
            | "browser.eval"
            | "browser.snapshot"
            | "browser.view"
            | "browser.pick"
            | "browser.pointer"
            | "browser.watch"
            | "browser.wait" => {
                let target_tab = input
                    .get("tab")
                    .or_else(|| input.get("tabId"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from);
                let (cdp_tx, cdp_rx) = std::sync::mpsc::channel();
                h.update_if(move |s, _| {
                    let tab = if let Some(ref tid) = target_tab {
                        s.browser.tabs.iter().find(|t| &t.id == tid)
                    } else {
                        s.browser.active()
                    };
                    let dev_url = s
                        .current_project()
                        .and_then(|p| watchman_engine::load_project_profile(&p.path).dev_url.into())
                        .filter(|u: &String| !u.trim().is_empty());
                    let found = tab.map(|t| {
                        (
                            t.id.clone(),
                            t.viewport_size,
                            t.cdp.as_ref().map(|c| c.client()),
                            dev_url,
                        )
                    });
                    let _ = cdp_tx.send(found);
                    false
                });
                let (tab_id, vp, client, dev_url) = match cdp_rx.recv_timeout(Duration::from_secs(5)) {
                    Ok(Some((tid, vp, Some(c), d))) => (tid, vp, c, d),
                    Ok(Some((_, _, None, _))) => {
                        return Err("Active Watchman Browser tab has no live page loaded yet; call `browser.open` first.".into());
                    }
                    _ => return Err("No active Watchman Browser tab. Call `browser.open` first.".into()),
                };
                return match act.as_str() {
                    "browser.read" => {
                        let wants_annotated = input
                            .get("format")
                            .and_then(Value::as_str)
                            .is_some_and(|f| f.eq_ignore_ascii_case("annotated"));
                        if wants_annotated {
                            // Support compact annotated DOM snapshots (`ANNOTATED_DOM_JS`) to cut vision tokens.
                            let snap = client.read_annotated_dom()?;
                            let compact = watchman_browser::format_annotated_dom_compact(&snap);
                            Ok(json!({
                                "tab": tab_id,
                                "format": "annotated",
                                "url": snap.url,
                                "title": snap.title,
                                "count": snap.items.len(),
                                "compact": compact,
                                "items": snap.items,
                            }))
                        } else {
                            let page = client.read_page()?;
                            Ok(json!({ "tab": tab_id, "page": page }))
                        }
                    }
                    "browser.read_annotated" => {
                        // Direct action alias returning the compact indexed interactive DOM snapshot.
                        let snap = client.read_annotated_dom()?;
                        let compact = watchman_browser::format_annotated_dom_compact(&snap);
                        Ok(json!({
                            "tab": tab_id,
                            "format": "annotated",
                            "url": snap.url,
                            "title": snap.title,
                            "count": snap.items.len(),
                            "compact": compact,
                            "items": snap.items,
                        }))
                    }
                    "browser.click" => {
                        let ref_id = input
                            .get("ref")
                            .or_else(|| input.get("ref_id"))
                            .and_then(Value::as_u64)
                            .map(|v| v as usize);
                        let selector = input
                            .get("selector")
                            .and_then(Value::as_str)
                            .map(String::from);
                        let target_text = input
                            .get("text")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        let resolved_ref = if ref_id.is_none() && selector.is_none() {
                            if let Some(needle) = target_text {
                                let nl = needle.to_ascii_lowercase();
                                let page = client.read_page()?;
                                let matches: Vec<_> = page
                                    .elements
                                    .iter()
                                    .filter(|e| e.name.to_ascii_lowercase().contains(&nl))
                                    .collect();
                                if matches.is_empty() {
                                    return Err(format!("No element found matching text `{needle}`."));
                                }
                                Some(matches[0].ref_id)
                            } else {
                                None
                            }
                        } else {
                            ref_id
                        };
                        let out = client.click_element(resolved_ref, selector)?;
                        Ok(json!({ "tab": tab_id, "clicked": true, "detail": out }))
                    }
                    "browser.type" => {
                        let ref_id = input
                            .get("ref")
                            .or_else(|| input.get("ref_id"))
                            .and_then(Value::as_u64)
                            .map(|v| v as usize);
                        let selector = input
                            .get("selector")
                            .and_then(Value::as_str)
                            .map(String::from);
                        let text = input
                            .get("text")
                            .or_else(|| input.get("value"))
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let out = client.type_element(ref_id, selector, text)?;
                        Ok(json!({ "tab": tab_id, "typed": true, "detail": out }))
                    }
                    "browser.console" => {
                        let log = client.console_log()?;
                        Ok(json!({ "tab": tab_id, "console": log }))
                    }
                    "browser.eval" => {
                        let script = input
                            .get("script")
                            .or_else(|| input.get("expression"))
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let out = client.eval_local_only(script, dev_url)?;
                        Ok(json!({ "tab": tab_id, "result": out }))
                    }
                    "browser.snapshot" => {
                        let full = input
                            .get("full_page")
                            .or_else(|| input.get("fullPage"))
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let wants_all_views = input.get("devices").and_then(Value::as_bool) == Some(true)
                            || input
                                .get("views")
                                .and_then(Value::as_str)
                                .is_some_and(|v| v.eq_ignore_ascii_case("all"));
                        if wants_all_views {
                            let pack = client.capture_device_pack(vec![
                                watchman_browser::DeviceView::Desktop,
                                watchman_browser::DeviceView::phone(),
                                watchman_browser::DeviceView::ipad(),
                            ])?;
                            let items: Vec<Value> = pack
                                .into_iter()
                                .map(|(name, path)| json!({ "device": name, "path": path.display().to_string() }))
                                .collect();
                            Ok(json!({ "tab": tab_id, "snapshots": items }))
                        } else {
                            let path = client.capture_screenshot_with(full)?;
                            Ok(json!({ "tab": tab_id, "path": path.display().to_string(), "full_page": full }))
                        }
                    }
                    "browser.view" => {
                        let mode = input
                            .get("device")
                            .or_else(|| input.get("view"))
                            .and_then(Value::as_str)
                            .unwrap_or("desktop");
                        let landscape = input
                            .get("landscape")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let dv = match mode.to_ascii_lowercase().as_str() {
                            "desktop" => watchman_browser::DeviceView::Desktop,
                            "phone" | "mobile" | "iphone" => watchman_browser::DeviceView::phone(),
                            "android" => watchman_browser::DeviceView::android_phone(),
                            "tablet" | "ipad" => {
                                if landscape {
                                    watchman_browser::DeviceView::ipad_landscape()
                                } else {
                                    watchman_browser::DeviceView::ipad()
                                }
                            }
                            other => watchman_browser::find_device(other)
                                .map(|d| watchman_browser::DeviceView::from_id(d.id, landscape))
                                .unwrap_or(watchman_browser::DeviceView::Desktop),
                        };
                        let (w, h_px) = dv
                            .emulation()
                            .map(|(w, h, _, _, _)| (w, h))
                            .unwrap_or((vp[0], vp[1]));
                        client.set_viewport(w, h_px, dv);
                        // Sync live UI tab device & viewport so the owner sees the Browser switch to mobile/tablet/desktop!
                        let tab_id_ui = tab_id.clone();
                        h.update_if(move |s, _| {
                            if let Some(tab) = s.browser.tabs.iter_mut().find(|t| t.id == tab_id_ui) {
                                tab.device = dv;
                                tab.viewport_size = [w, h_px];
                                return true;
                            }
                            false
                        });
                        Ok(json!({ "tab": tab_id, "device": mode, "width": w, "height": h_px, "landscape": landscape }))
                    }
                    "browser.pick" => {
                        let ref_id = input.get("ref").or_else(|| input.get("ref_id")).and_then(Value::as_u64).map(|v| v as usize);
                        let selector = input.get("selector").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
                        let target_text = input.get("text").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
                        if let Some(sel) = selector {
                            let js_sel = serde_json::to_string(sel).unwrap_or_else(|_| "\"\"".into());
                            let script = format!(
                                "(() => {{ const el = document.querySelector({js_sel}); if (!el) return null; \
                                 const r = el.getBoundingClientRect(); \
                                 return JSON.stringify({{ tag: el.tagName.toLowerCase(), id: el.id || '', \
                                 text: (el.innerText || el.textContent || '').trim().slice(0, 200), \
                                 rect: {{ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }} }}); }})()"
                            );
                            let raw = client.eval_local_only(script, dev_url)?;
                            let parsed: Value = serde_json::from_str(raw.trim()).unwrap_or(Value::Null);
                            if parsed.is_null() {
                                Err(format!("No DOM element matched selector `{sel}`."))
                            } else {
                                Ok(json!({ "tab": tab_id, "selector": sel, "picked": parsed }))
                            }
                        } else if ref_id.is_some() || target_text.is_some() {
                            let page = client.read_page()?;
                            let found = page.elements.iter().find(|e| {
                                ref_id.is_some_and(|r| e.ref_id == r)
                                    || target_text.is_some_and(|needle| {
                                        let nl = needle.to_ascii_lowercase();
                                        e.name.to_ascii_lowercase().contains(&nl) || e.tag.eq_ignore_ascii_case(&nl)
                                    })
                            });
                            if let Some(el) = found {
                                Ok(json!({ "tab": tab_id, "picked": el }))
                            } else {
                                Err("No matching element found for browser.pick.".into())
                            }
                        } else if let Some(picked) = client.take_picked() {
                            Ok(json!({ "tab": tab_id, "picked": picked }))
                        } else {
                            client.toggle_picker();
                            Ok(json!({ "tab": tab_id, "picker_toggled": true, "note": "Element picker activated in Watchman Browser." }))
                        }
                    }
                    "browser.pointer" => {
                        let x = input.get("x").and_then(Value::as_f64).unwrap_or(0.0);
                        let y = input.get("y").and_then(Value::as_f64).unwrap_or(0.0);
                        let kind = input
                            .get("action")
                            .or_else(|| input.get("kind"))
                            .and_then(Value::as_str)
                            .unwrap_or("click");
                        match kind {
                            "move" => client.dispatch_mouse(
                                watchman_browser::MouseKind::Move,
                                x,
                                y,
                                watchman_browser::MouseButton::None,
                                0,
                                0,
                            ),
                            "down" => client.dispatch_mouse(
                                watchman_browser::MouseKind::Down,
                                x,
                                y,
                                watchman_browser::MouseButton::Left,
                                1,
                                0,
                            ),
                            "up" => client.dispatch_mouse(
                                watchman_browser::MouseKind::Up,
                                x,
                                y,
                                watchman_browser::MouseButton::Left,
                                1,
                                0,
                            ),
                            "wheel" => {
                                let dx = input.get("dx").and_then(Value::as_f64).unwrap_or(0.0);
                                let dy = input.get("dy").and_then(Value::as_f64).unwrap_or(120.0);
                                client.dispatch_wheel(x, y, dx, dy);
                            }
                            "drag" => {
                                let tx = input.get("to_x").or_else(|| input.get("toX")).and_then(Value::as_f64).unwrap_or(x);
                                let ty = input.get("to_y").or_else(|| input.get("toY")).and_then(Value::as_f64).unwrap_or(y);
                                client.dispatch_mouse(watchman_browser::MouseKind::Move, x, y, watchman_browser::MouseButton::None, 0, 0);
                                client.dispatch_mouse(watchman_browser::MouseKind::Down, x, y, watchman_browser::MouseButton::Left, 1, 0);
                                client.dispatch_mouse(watchman_browser::MouseKind::Move, tx, ty, watchman_browser::MouseButton::Left, 1, 0);
                                client.dispatch_mouse(watchman_browser::MouseKind::Up, tx, ty, watchman_browser::MouseButton::Left, 1, 0);
                            }
                            _ => {
                                client.dispatch_mouse(watchman_browser::MouseKind::Move, x, y, watchman_browser::MouseButton::None, 0, 0);
                                client.dispatch_mouse(watchman_browser::MouseKind::Down, x, y, watchman_browser::MouseButton::Left, 1, 0);
                                client.dispatch_mouse(watchman_browser::MouseKind::Up, x, y, watchman_browser::MouseButton::Left, 1, 0);
                            }
                        }
                        let snap = if input.get("watch").and_then(Value::as_bool) == Some(true) {
                            std::thread::sleep(Duration::from_millis(200));
                            client.capture_screenshot_with(false).ok().map(|p| p.display().to_string())
                        } else {
                            None
                        };
                        Ok(json!({ "tab": tab_id, "action": kind, "x": x, "y": y, "screenshot": snap }))
                    }
                    "browser.watch" => {
                        let frames = input.get("frames").and_then(Value::as_u64).unwrap_or(3).clamp(1, 8);
                        let interval_ms = input.get("interval_ms").and_then(Value::as_u64).unwrap_or(400).clamp(100, 3000);
                        let mut paths = Vec::new();
                        for i in 0..frames {
                            if i > 0 {
                                std::thread::sleep(Duration::from_millis(interval_ms));
                            }
                            if let Ok(p) = client.capture_screenshot_with(false) {
                                paths.push(p.display().to_string());
                            }
                        }
                        Ok(json!({ "tab": tab_id, "frames": paths }))
                    }
                    "browser.wait" => {
                        let text_needle = input.get("text").and_then(Value::as_str);
                        let url_contains = input.get("url").or_else(|| input.get("url_contains")).and_then(Value::as_str);
                        let selector = input.get("selector").and_then(Value::as_str);
                        let timeout_ms = input.get("timeout_ms").and_then(Value::as_u64).unwrap_or(8_000);
                        let page = client.wait_for(text_needle, url_contains, selector, timeout_ms)?;
                        Ok(json!({ "tab": tab_id, "matched": true, "url": page.url, "title": page.title }))
                    }
                    _ => unreachable!(),
                };
            }
            "project.open" => {
                let target_path = input
                    .get("path")
                    .or_else(|| input.get("folder"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                h.update_if(move |s, _| {
                    if target_path.is_empty() {
                        let _ = tx.send(Err("project.open requires `path`.".into()));
                        return false;
                    }
                    if let Some(idx) = s.engine.projects.iter().position(|p| {
                        p.path.eq_ignore_ascii_case(&target_path)
                            || p.name.eq_ignore_ascii_case(&target_path)
                    }) {
                        s.select_project(idx);
                        s.navigate(super::Page::Workspace);
                        let _ = tx.send(Ok(json!({ "opened": true, "path": s.engine.projects[idx].path })));
                        true
                    } else {
                        let _ = tx.send(Err(format!("Project `{target_path}` not found in Watchman workspace.")));
                        false
                    }
                });
            }
            "project.create" => {
                let name = input
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let summary = input
                    .get("summary")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                h.update_if(move |s, _| {
                    if s.proj.pending_project_create_reply.is_some()
                        || s.proj.new_project_dialog.is_some()
                    {
                        let _ = tx.send(Err(
                            "The owner is already being asked about another project; try again shortly."
                                .into(),
                        ));
                        return false;
                    }
                    s.proj.pending_project_create_reply = Some(tx);
                    s.open_new_project_dialog(sid.clone(), name.clone(), summary);
                    true
                });
            }
            "orchestration.propose" => {
                let milestone = input
                    .get("milestone")
                    .and_then(Value::as_str)
                    .unwrap_or("m1")
                    .trim()
                    .to_string();
                h.update_if(move |s, _| {
                    let Some(sess_idx) = s.sessions.iter().position(|x| x.id == sid) else {
                        let _ = tx.send(Err("Session not found.".into()));
                        return false;
                    };
                    let sess_cwd = s.sessions[sess_idx].project_path.clone();
                    if s.sessions[sess_idx].is_new_project
                        || sess_cwd.trim().is_empty()
                        || !std::path::Path::new(sess_cwd.trim()).is_dir()
                    {
                        let _ = tx.send(Err(
                            "No project folder exists yet. Call `project.create` first before proposing orchestration."
                                .into(),
                        ));
                        return false;
                    }
                    if s.sessions[sess_idx]
                        .orch_run
                        .as_ref()
                        .is_some_and(|r| r.status == "paused")
                    {
                        s.orch_run_resume_active(sess_idx);
                        let _ = tx.send(Ok(json!({
                            "resumed": true,
                            "milestone": milestone,
                            "what": "Resumed paused orchestration run for this project."
                        })));
                        return true;
                    }
                    let prompt = format!(
                        "/orchestrator Build roadmap milestone `{milestone}` with parallel tasks, tests, and Watchman terminal + browser verification."
                    );
                    if s.sessions[sess_idx].busy {
                        super::chat_prompt::push_session_followup(
                            &sid,
                            super::chat_prompt::QueuedSessionTurn {
                                raw_prompt: prompt,
                                attachments: Vec::new(),
                            },
                            false,
                        );
                    } else {
                        s.submit_automated_session_prompt(&sid, prompt);
                    }
                    let _ = tx.send(Ok(json!({
                        "queued": true,
                        "milestone": milestone,
                        "what": "Queued Orchestrator Go card proposal for the owner. End your turn now."
                    })));
                    true
                });
            }
            "orchestration.delegate" => {
                let task = input
                    .get("task")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let harness = input
                    .get("harness")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                h.update_if(move |s, _| {
                    let prompt = if harness.is_empty() {
                        format!("/orchestrator Delegate task: {task}")
                    } else {
                        format!("/orchestrator Delegate task on {harness}: {task}")
                    };
                    if s.sessions.iter().any(|x| x.id == sid && x.busy) {
                        super::chat_prompt::push_session_followup(
                            &sid,
                            super::chat_prompt::QueuedSessionTurn {
                                raw_prompt: prompt,
                                attachments: Vec::new(),
                            },
                            false,
                        );
                    } else {
                        s.submit_automated_session_prompt(&sid, prompt);
                    }
                    let _ = tx.send(Ok(json!({
                        "queued": true,
                        "task": task,
                        "what": "Queued Orchestrator delegation card for the owner. End your turn now."
                    })));
                    true
                });
            }
            // Forward all extended Watchman Operator actions (app.*, board.*, roadmap.*,
            // proxy.*, auditor.*, insi.*, jobs.*, notices.*, secrets.*, dna.*, profile.*,
            // outreach.*, notes.*, worktrees.*, folders.*, tabs.*, minibar.*, voice.*, live.*).
            other => {
                if !super::operator_actions::dispatch_operator_action_on_ui(
                    &h, ctx, other, input, tx,
                ) {
                    return Err(format!(
                        "App tool `{other}` is recognized; check Watchman Browser/Terminal tab state."
                    ));
                }
            }
        }

        let wait_timeout = match act.as_str() {
            "project.create" | "project.open" | "terminal.run_admin" => Duration::from_secs(300),
            _ => Duration::from_secs(15),
        };
        rx.recv_timeout(wait_timeout)
            .map_err(|_| format!("Timed out waiting for Watchman desktop to execute `{action}`."))?
    });
}

fn require_owner_terminal_approval(
    title: &str,
    detail: &str,
    cwd: &str,
    sid: &str,
) -> Result<(), String> {
    let tok = watchman_engine::raise_proxy_card(title, detail, cwd, sid)?
        .ok_or_else(|| "Owner Console did not issue an approval card token.".to_string())?;
    let deadline = std::time::Instant::now() + Duration::from_secs(240);
    while std::time::Instant::now() < deadline {
        if let Some(verdict) = watchman_engine::await_proxy_verdict(&tok, 20)? {
            return if watchman_engine::proxy_verdict_decision(&verdict.verb) == Some("allow") {
                Ok(())
            } else {
                Err(if verdict.reason.trim().is_empty() {
                    "Owner declined terminal command approval.".into()
                } else {
                    format!("Owner declined terminal command approval: {}", verdict.reason)
                })
            };
        }
    }
    Err("Timed out waiting for owner terminal command approval.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_operator_opens_native_watchman_browser_tab_inside_app() {
        let mut s = WatchmanState {
            page: Page::Chat,
            ..Default::default()
        };
        let idx = 0;
        if s.chat_threads.is_empty() {
            s.chat_threads.push(super::super::ChatThread {
                id: "t-1".into(),
                title: "Daily".into(),
                subtitle: String::new(),
                workspace_id: "default".into(),
                day_key: "2026-12-24".into(),
                is_daily: true,
                updated_at_unix: 1,
                messages: Vec::new(),
            });
        }
        let handled = s.try_handle_chat_watchman_browser(idx, 10, "open watchman browser");
        assert!(handled);
        assert_eq!(s.page, Page::Chat);
        assert!(matches!(s.uma.side_pane, super::super::ChatSidePane::Browser(_)));
        let last = s.chat_threads[idx].messages.last().expect("reply message");
        assert!(!last.from_user);
        assert!(last.markdown.contains("Watchman Browser"));
    }
}
