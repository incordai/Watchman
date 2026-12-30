//! Unified Watchman Notifications, Approvals, Footer Minimized Chips, Expiry Countdown &
//! OS Desktop Notification controller (`NoticeStack.tsx` + `ErrorToasts.tsx` + `DecisionCard.tsx`
//! + `IncordCardToasts.tsx` + `BarPopups.tsx` 1:1 port).

#![forbid(unsafe_code)]

use std::collections::{HashMap, HashSet};

use rune::TextEdit;
use watchman_engine::{
    OwnerCard, current_unix_ms, decide_owner_card_live, extract_sse_notice_project,
    fetch_pending_owner_cards_live, is_shown_engine_sse_notification, owner_card_past_deadline,
    parse_engine_sse_notice_json, play_ui_cue, project_short_label, send_os_notification,
    should_notify,
};
use watchman_kit::{NoticeKind, TOAST_AUTO_DISMISS_MS};

/// Parses an incoming `inmem` SSE notification payload into clean `(NoticeKind, title, body, is_approval)`.
pub fn parse_engine_sse_notice(
    event: &str,
    data: &str,
    default_kind: NoticeKind,
    fallback_title: &str,
) -> (NoticeKind, String, Option<String>, bool) {
    let (sev, title, body, is_approval) =
        parse_engine_sse_notice_json(event, data, fallback_title);
    let kind = match sev.as_str() {
        "approval" => NoticeKind::Approval,
        "error" => NoticeKind::Error,
        "warn" => NoticeKind::Warning,
        "success" => NoticeKind::Success,
        "info" => default_kind,
        _ => default_kind,
    };
    (kind, title, body, is_approval)
}

use super::WatchmanState;

/// Tracks floating OwnerCard approvals, toast notices, OS dedup, reminders, and live-sync clocks.
/// Topic: live background sync
pub struct NoticesState {
    pub stack_expanded: bool,
    pub pending_cards: Vec<OwnerCard>,
    /// Non-expiring copies of question `OwnerCard`s for the in-terminal Session form:
    /// ONLY floating popups expire on `wait_until`/`expires_at`; the in-terminal form stays
    /// open until the owner answers it (via form or composer) or explicitly dismisses it.
    pub terminal_question_cards: Vec<OwnerCard>,
    pub minimized_cards: HashSet<String>,
    pub decided_card_tokens: HashSet<String>,
    pub card_detail_open: HashSet<String>,
    pub card_revising_token: Option<String>,
    pub card_revise_input: TextEdit,
    pub card_pin_input: TextEdit,
    pub card_busy_token: Option<String>,
    pub card_error_note: Option<(String, String)>,
    // MiniBar set-aside items (hidden on floating bar, still waiting in Watchman)
    pub bar_set_aside_cards: HashSet<String>,
    pub bar_set_aside_notices: HashSet<u64>,
    // OS notification dedup + polling timers
    pub os_notified_keys: HashSet<String>,
    pub cards_polling: bool,
    pub last_cards_poll_secs: f64,
    pub last_tick_secs: f64,
    pub now_unix_secs: i64,
    /// Selection-based `QuestionForm` answers keyed by `"{form_key}::q{idx}"`.
    pub question_selections: HashMap<String, Vec<String>>,
    /// Optional custom "Other" text inputs per question keyed by `"{form_key}::q{idx}"`.
    pub question_other_inputs: HashMap<String, TextEdit>,
    /// Inline session prose question forms already answered/dismissed (`"{sid}::turn-{id}"`).
    pub dismissed_inline_q_keys: HashSet<String>,
    /// Last seen `remote_media_cache_version()` so downloaded favicons/thumbnails trigger repaint.
    pub remote_media_version: u64,
    /// Last seen `design_visuals_version()` so fetched color palettes & background galleries repaint immediately.
    pub design_visuals_version: u64,
    /// Reminder IDs already fired into Watchman NoticeStack, OS notifications & Owner Feed.
    pub fired_reminder_ids: HashSet<String>,
    pub last_reminder_poll_secs: f64,
    pub reminders_loaded: bool,
    /// Periodic off-thread live-sync timestamps so Project Board, Automations, Inbox, and UMA
    /// stay continuously updated even when their pages are not currently open.
    pub last_live_fast_sync_secs: f64,
    pub last_live_slow_sync_secs: f64,
}

impl Default for NoticesState {
    /// Initializes notice state, approval dedup sets, and zeroed background live-sync clocks.
    /// Topic: live background sync
    fn default() -> Self {
        Self {
            stack_expanded: false,
            pending_cards: Vec::new(),
            terminal_question_cards: Vec::new(),
            minimized_cards: HashSet::new(),
            decided_card_tokens: HashSet::new(),
            card_detail_open: HashSet::new(),
            card_revising_token: None,
            card_revise_input: TextEdit::new(""),
            card_pin_input: TextEdit::new(""),
            card_busy_token: None,
            card_error_note: None,
            bar_set_aside_cards: HashSet::new(),
            bar_set_aside_notices: HashSet::new(),
            os_notified_keys: HashSet::new(),
            cards_polling: false,
            last_cards_poll_secs: 0.0,
            last_tick_secs: 0.0,
            now_unix_secs: (current_unix_ms() / 1000) as i64,
            question_selections: HashMap::new(),
            question_other_inputs: HashMap::new(),
            dismissed_inline_q_keys: HashSet::new(),
            remote_media_version: 0,
            design_visuals_version: 0,
            fired_reminder_ids: HashSet::new(),
            last_reminder_poll_secs: 0.0,
            reminders_loaded: false,
            // Initialize background live-sync clocks to 0 so first post-boot tick hydrates immediately.
            last_live_fast_sync_secs: 0.0,
            last_live_slow_sync_secs: 0.0,
        }
    }
}

impl WatchmanState {
    /// Active non-expired, non-held, non-decided `OwnerCard`s ordered oldest-first,
    /// excluding removed/archived projects and deduplicating repeated cards with the same
    /// `(project, source, title)` so a single commit/guard prompt never spams duplicate cards.
    pub fn active_owner_cards(&self) -> Vec<&OwnerCard> {
        let now = self.notices_ui.now_unix_secs;
        let mut candidates: Vec<&OwnerCard> = self
            .notices_ui
            .pending_cards
            .iter()
            .filter(|c| {
                !c.token.is_empty()
                    && !c.held
                    && !self.notices_ui.decided_card_tokens.contains(&c.token)
                    && !owner_card_past_deadline(c, now)
                    && !self.is_project_archived_ref(&c.project)
            })
            .collect();
        // Sort newest-first first so deduplication keeps the latest card for each
        // `(project, source, title)`, then re-sort oldest-first for consistent stack order.
        candidates.sort_by_key(|c| std::cmp::Reverse(c.created_at));
        let mut seen_keys: HashSet<(String, String, String)> = HashSet::new();
        let mut list: Vec<&OwnerCard> = Vec::with_capacity(candidates.len());
        for c in candidates {
            let proj_key = project_short_label(&c.project).to_ascii_lowercase();
            let dedup = (
                proj_key,
                c.source.trim().to_ascii_lowercase(),
                c.title.trim().to_ascii_lowercase(),
            );
            if seen_keys.insert(dedup) {
                list.push(c);
            }
        }
        // Order "Your call" cards ahead of "Proxy is on it" / exchange cards (oldest first within
        // each group), matching `IncordCardToasts.tsx:221-225` so owner escalations surface first.
        list.sort_by_key(|c| {
            let mv = crate::shell::notices::owner_card_move(
                c,
                self.is_proxy_on_for(&c.project),
                crate::shell::notices::proxy_authority_level_for(self, &c.project),
            );
            let rank: u8 = match mv {
                crate::shell::notices::OwnerCardMove::Owner => 0,
                crate::shell::notices::OwnerCardMove::Exchange => 1,
                crate::shell::notices::OwnerCardMove::Proxy => 2,
            };
            (rank, c.created_at)
        });
        list
    }

    /// Returns the non-expiring question card to display inline in a Session terminal.
    /// Unlike floating popups (which expire on `wait_until`/`expires_at`), the in-terminal form
    /// stays visible until the user answers or explicitly dismisses it.
    pub fn terminal_question_card_for_session(
        &self,
        sess: &super::SessionRecord,
    ) -> Option<&OwnerCard> {
        if let Some(live) = self
            .active_owner_cards()
            .into_iter()
            .find(|c| !c.questions.is_empty() && self.owner_card_belongs_to_session(c, sess))
        {
            return Some(live);
        }
        self.notices_ui
            .terminal_question_cards
            .iter()
            .rev()
            .find(|c| {
                !c.token.is_empty()
                    && !c.questions.is_empty()
                    && !self.notices_ui.decided_card_tokens.contains(&c.token)
                    && !self.is_project_archived_ref(&c.project)
                    && self.owner_card_belongs_to_session(c, sess)
            })
    }

    /// Submits an answer from the in-terminal question form:
    /// - If the `inmem` card is still within its wait window, posts `verb: "change"` to
    ///   `/v1/owner/decide` (and falls back to sending the answer as a session reply if `inmem`
    ///   reports the card already expired).
    /// - If the popup wait timer already expired, sends the answer directly into the session!
    pub fn answer_terminal_question_card(&mut self, token: String, answer: String, pin: String) {
        let trimmed = answer.trim().to_string();
        if trimmed.is_empty() {
            return;
        }
        let now = (current_unix_ms() / 1000) as i64;
        let still_live_in_inmem = self
            .notices_ui
            .pending_cards
            .iter()
            .find(|c| c.token == token)
            .is_some_and(|c| !owner_card_past_deadline(c, now));

        if !still_live_in_inmem {
            self.notices_ui.decided_card_tokens.insert(token.clone());
            self.notices_ui.pending_cards.retain(|c| c.token != token);
            self.notices_ui
                .terminal_question_cards
                .retain(|c| c.token != token);
            let q_prefix = format!("owner-{token}::");
            self.notices_ui
                .question_selections
                .retain(|k, _| !k.starts_with(&q_prefix));
            self.notices_ui
                .question_other_inputs
                .retain(|k, _| !k.starts_with(&q_prefix));
            self.session_input = TextEdit::new(&trimmed);
            self.send_session_turn();
            return;
        }

        let Some(handle) = self.app_handle.clone() else {
            self.decide_floating_card_action(token, "change", trimmed, pin);
            return;
        };
        if self.notices_ui.card_busy_token.as_deref() == Some(token.as_str()) {
            return;
        }
        self.notices_ui.card_busy_token = Some(token.clone());
        self.notices_ui.card_error_note = None;
        let tok = token.clone();
        std::thread::spawn(move || {
            let res = decide_owner_card_live(&tok, "change", &trimmed, &pin);
            handle.update(move |st, _| {
                st.notices_ui.card_busy_token = None;
                let clear_local = |st: &mut WatchmanState, tok: &str| {
                    st.notices_ui.decided_card_tokens.insert(tok.to_string());
                    st.notices_ui.pending_cards.retain(|c| c.token != tok);
                    st.notices_ui
                        .terminal_question_cards
                        .retain(|c| c.token != tok);
                    st.notices_ui.minimized_cards.remove(tok);
                    st.notices_ui.bar_set_aside_cards.remove(tok);
                    let q_prefix = format!("owner-{tok}::");
                    st.notices_ui
                        .question_selections
                        .retain(|k, _| !k.starts_with(&q_prefix));
                    st.notices_ui
                        .question_other_inputs
                        .retain(|k, _| !k.starts_with(&q_prefix));
                    if st.phase7.minibar_open {
                        st.sync_minibar_window_geometry();
                    }
                };
                match res {
                    Ok(()) => {
                        clear_local(st, &tok);
                        st.poll_pending_owner_cards();
                    }
                    Err(e) => {
                        let low = e.to_ascii_lowercase();
                        if low.contains("expired")
                            || low.contains("already")
                            || low.contains("unknown")
                            || low.contains("not found")
                        {
                            // Popup wait timer expired right before submit -> deliver answer
                            // directly as the user's reply to the active session!
                            clear_local(st, &tok);
                            st.session_input = TextEdit::new(&trimmed);
                            st.send_session_turn();
                        } else {
                            st.notices_ui.card_error_note = Some((tok, e));
                        }
                    }
                }
            });
        });
    }

    /// Explicitly dismisses an in-terminal question card (and dismisses in `inmem` if still live).
    pub fn dismiss_terminal_question_card(&mut self, token: String, pin: String) {
        let now = (current_unix_ms() / 1000) as i64;
        let still_live = self
            .notices_ui
            .pending_cards
            .iter()
            .find(|c| c.token == token)
            .is_some_and(|c| !owner_card_past_deadline(c, now));
        self.notices_ui.decided_card_tokens.insert(token.clone());
        self.notices_ui.pending_cards.retain(|c| c.token != token);
        self.notices_ui
            .terminal_question_cards
            .retain(|c| c.token != token);
        let q_prefix = format!("owner-{token}::");
        self.notices_ui
            .question_selections
            .retain(|k, _| !k.starts_with(&q_prefix));
        self.notices_ui
            .question_other_inputs
            .retain(|k, _| !k.starts_with(&q_prefix));
        if self.phase7.minibar_open {
            self.sync_minibar_window_geometry();
        }
        if still_live {
            std::thread::spawn(move || {
                let _ = decide_owner_card_live(&token, "dismiss", "", &pin);
            });
        }
    }

    /// True when any visible floating card/notice is shown in the bottom-right `NoticeStack`.
    pub fn has_visible_floating_notices(&self) -> bool {
        let has_card = self
            .active_owner_cards()
            .iter()
            .any(|c| !self.notices_ui.minimized_cards.contains(&c.token));
        let has_notice = self.notices.iter().any(|n| !n.minimized);
        has_card || has_notice
    }

    /// Exact 1:1 `noticePlace.ts::windowInView()` single-place notification check:
    /// - When MiniBar is open (`onBar`): `BarPopups` already renders the full card above the bar.
    /// - When the main Watchman window is visible and focused: `NoticeStack` renders the full card.
    ///
    /// In both cases Watchman is already showing the popup in-app, so we MUST NOT also fire a
    /// duplicate OS toast notification banner before/alongside it!
    pub fn window_in_view(&self) -> bool {
        if self.phase7.minibar_open {
            return true;
        }
        if self.phase7.main_hidden_to_bar {
            return false;
        }
        watchman_engine::is_current_process_foreground()
    }

    /// Dispatches a real native OS notification + subtle sound when enabled (never in headless tests),
    /// always honoring `notify_prefs` (enabled + quiet hours 22:00-08:00), per-project mute,
    /// and the `noticePlace.ts` single-place rule (never send an OS toast banner while Watchman or
    /// its floating MiniBar is already in view showing the interactive popup card!).
    pub fn dispatch_app_notification(&mut self, dedup_key: &str, title: &str, body: &str, urgent: bool) {
        let active_proj = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        self.dispatch_app_notification_for_project(dedup_key, title, body, urgent, &active_proj);
    }

    /// Dispatches OS toast, sound cue, and voice announcement respecting single-place `window_in_view()`.
    /// Topic: notifications
    pub fn dispatch_app_notification_for_project(
        &mut self,
        dedup_key: &str,
        title: &str,
        body: &str,
        _urgent: bool,
        project: &str,
    ) {
        if self.app_handle.is_none() {
            return;
        }
        if !self.notices_ui.os_notified_keys.insert(dedup_key.to_string()) {
            return;
        }
        let low_title = title.to_ascii_lowercase();
        let is_decision_card = dedup_key.starts_with("card:")
            || dedup_key.contains("Approval")
            || low_title.contains("approval")
            || low_title.contains("question")
            || low_title.contains("decision");

        // Hands-free voice mode ALWAYS speaks approval/question/decision cards via the queued
        // hands-free TTS pipeline (appending "Say approve or deny.") regardless of `notify_voice`
        // and WITHOUT calling `stop_speaking_now()` to interrupt active replies (`notificationSpeech.ts`).
        let mut spoke_hands_free = false;
        if self.voice.hands_free && is_decision_card {
            let trimmed = title.trim();
            let spoken_card = if trimmed.is_empty() {
                "Approval needed. Say approve or deny.".to_string()
            } else if trimmed.to_ascii_lowercase().contains("say approve or deny") {
                trimmed.to_string()
            } else {
                format!("{}. Say approve or deny.", trimmed.trim_end_matches('.'))
            };
            self.speak_reply_if_enabled(&spoken_card);
            spoke_hands_free = true;
        }

        let current_hour = watchman_engine::agents::computer_use::local_time_hm().0 as u8;
        let project_rule_muted = !project.trim().is_empty()
            && self
                .wp_pages
                .notif_rules
                .iter()
                .any(|(k, rule)| rule.muted && watchman_engine::same_project_ref(k, project));
        let allowed_by_prefs = should_notify(&self.inbox_ext.notify_prefs, project, current_hour)
            && !self.is_project_muted(project)
            && !project_rule_muted;
        if !allowed_by_prefs {
            return;
        }

        if self.sounds_enabled {
            play_ui_cue();
        }
        if self.notify_voice && !spoke_hands_free {
            let spoken = title.trim().to_string();
            if !spoken.is_empty() {
                // Honor General › Alerts › Notification voice strictly without overriding via Voice reply source.
                let use_system = self.general.notify_source == super::NotifyVoiceSource::System;
                let voice = if use_system {
                    if !self.general.notify_system_voice.trim().is_empty() {
                        self.general.notify_system_voice.clone()
                    } else {
                        self.agent_sec.voice_prefs.system_voice.clone()
                    }
                } else if !self.general.notify_engine_voice.trim().is_empty() {
                    self.general.notify_engine_voice.clone()
                } else {
                    self.agent_sec.voice_prefs.engine_voice.clone()
                };
                std::thread::spawn(move || {
                    let voice_opt = (!voice.trim().is_empty()).then_some(voice.as_str());
                    let _ = watchman_engine::speak_notification_blocking(
                        &spoken,
                        use_system,
                        voice_opt,
                    );
                });
            }
        }
        // Exact `noticePlace.ts` single-place rule: when Watchman or MiniBar is already in view
        // showing the full interactive popup card, NEVER send a duplicate OS toast banner!
        if self.notifications_enabled && !self.window_in_view() {
            let t = title.to_string();
            let b = body.to_string();
            std::thread::spawn(move || {
                let _ = send_os_notification(&t, &b);
            });
        }
    }

    /// Polls live pending `OwnerCard` approvals across ALL projects from `inmem`.
    pub fn poll_pending_owner_cards(&mut self) {
        if self.notices_ui.cards_polling || !self.engine.inmem.online {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.notices_ui.cards_polling = true;
        std::thread::spawn(move || {
            let res = fetch_pending_owner_cards_live("");
            handle.update(move |st, _| {
                st.notices_ui.cards_polling = false;
                if let Ok(cards) = res {
                    let now = (current_unix_ms() / 1000) as i64;
                    st.notices_ui.now_unix_secs = now;

                    // Auto-dismiss any lingering cards belonging to projects already removed/archived
                    // in Watchman so `inmem` stops holding them and stops re-prompting.
                    let mut stale_tokens: Vec<String> = Vec::new();
                    let mut live_cards: Vec<OwnerCard> = Vec::with_capacity(cards.len());
                    for card in cards {
                        if !card.token.is_empty() && st.is_project_archived_ref(&card.project) {
                            if st.notices_ui.decided_card_tokens.insert(card.token.clone()) {
                                stale_tokens.push(card.token);
                            }
                            continue;
                        }
                        live_cards.push(card);
                    }
                    if !stale_tokens.is_empty() {
                        std::thread::spawn(move || {
                            for tok in stale_tokens {
                                let _ = decide_owner_card_live(
                                    &tok,
                                    "dismiss",
                                    "Project removed from Watchman",
                                    "",
                                );
                            }
                        });
                    }

                    // Match `IncordCardToasts.tsx`: only alert/speak "Approval needed" when a card
                    // is actually the owner's call (`OwnerCardMove::Owner`). While Proxy is still
                    // reviewing ("Proxy is on it") or negotiating ("Proxy ↔ agent · N/4"), wait so
                    // the owner is only paged if Proxy escalates the card to them.
                    let new_notify: Vec<(String, String, String, String)> = live_cards
                        .iter()
                        .filter(|c| {
                            !c.held
                                && !c.token.is_empty()
                                && !owner_card_past_deadline(c, now)
                                && !st.notices_ui.os_notified_keys.contains(&format!("card:{}", c.token))
                                && crate::shell::notices::owner_card_move(
                                    c,
                                    st.is_proxy_on_for(&c.project),
                                    crate::shell::notices::proxy_authority_level_for(st, &c.project),
                                ) == crate::shell::notices::OwnerCardMove::Owner
                        })
                        .map(|c| {
                            (
                                format!("card:{}", c.token),
                                format!("Approval needed · {}", c.title),
                                if c.detail.is_empty() {
                                    "Waiting on your approval in Watchman.".into()
                                } else {
                                    c.detail.chars().take(120).collect()
                                },
                                c.project.clone(),
                            )
                        })
                        .collect();
                    for card in &live_cards {
                        if !card.token.is_empty()
                            && !card.questions.is_empty()
                            && !st.notices_ui.decided_card_tokens.contains(&card.token)
                            && !st.is_project_archived_ref(&card.project)
                        {
                            if let Some(existing) = st
                                .notices_ui
                                .terminal_question_cards
                                .iter_mut()
                                .find(|c| c.token == card.token)
                            {
                                *existing = card.clone();
                            } else {
                                st.notices_ui.terminal_question_cards.push(card.clone());
                            }
                        }
                    }
                    st.notices_ui.pending_cards = live_cards;
                    if st.phase7.minibar_open {
                        st.sync_minibar_window_geometry();
                    }
                    for (k, t, b, proj) in new_notify {
                        st.dispatch_app_notification_for_project(&k, &t, &b, true, &proj);
                    }
                }
            });
        });
    }

    /// Sends a real decision (`approve`, `dismiss`, `info`, `change`) to `inmem` `owner/decide`.
    pub fn decide_floating_card_action(
        &mut self,
        token: String,
        verb: &'static str,
        note: String,
        pin: String,
    ) {
        if self.notices_ui.card_busy_token.as_deref() == Some(token.as_str()) {
            return;
        }
        // Optimistic clear for headless tests or offline preview when app_handle is None
        let Some(handle) = self.app_handle.clone() else {
            if verb == "info" {
                self.notices_ui.card_error_note = Some((
                    token,
                    "Asked Proxy to explain it. Its answer appears in Proxy chat.".into(),
                ));
            } else {
                self.notices_ui.decided_card_tokens.insert(token.clone());
                self.notices_ui.minimized_cards.remove(&token);
                self.notices_ui.bar_set_aside_cards.remove(&token);
                if self.notices_ui.card_revising_token.as_deref() == Some(token.as_str()) {
                    self.notices_ui.card_revising_token = None;
                    self.notices_ui.card_revise_input = TextEdit::new("");
                }
            }
            return;
        };

        self.notices_ui.card_busy_token = Some(token.clone());
        self.notices_ui.card_error_note = None;
        let tok = token.clone();
        std::thread::spawn(move || {
            let res = decide_owner_card_live(&tok, verb, &note, &pin);
            handle.update(move |st, _| {
                st.notices_ui.card_busy_token = None;
                match res {
                    Ok(()) => {
                        if verb == "info" {
                            st.notices_ui.card_error_note = Some((
                                tok,
                                "Asked Proxy to explain it. Its answer appears in Proxy chat.".into(),
                            ));
                        } else {
                            st.notices_ui.decided_card_tokens.insert(tok.clone());
                            st.notices_ui.pending_cards.retain(|c| c.token != tok);
                            st.notices_ui
                                .terminal_question_cards
                                .retain(|c| c.token != tok);
                            st.notices_ui.minimized_cards.remove(&tok);
                            st.notices_ui.bar_set_aside_cards.remove(&tok);
                            let q_prefix = format!("owner-{tok}::");
                            st.notices_ui
                                .question_selections
                                .retain(|k, _| !k.starts_with(&q_prefix));
                            st.notices_ui
                                .question_other_inputs
                                .retain(|k, _| !k.starts_with(&q_prefix));
                            if st.notices_ui.card_revising_token.as_deref() == Some(tok.as_str()) {
                                st.notices_ui.card_revising_token = None;
                                st.notices_ui.card_revise_input = TextEdit::new("");
                            }
                            st.notices_ui.card_pin_input = TextEdit::new("");
                            if st.phase7.minibar_open {
                                st.sync_minibar_window_geometry();
                            }
                            st.poll_pending_owner_cards();
                        }
                    }
                    Err(e) => {
                        st.notices_ui.card_error_note = Some((tok, e));
                        if st.phase7.minibar_open {
                            st.sync_minibar_window_geometry();
                        }
                    }
                }
            });
        });
    }

    pub fn minimize_notice(&mut self, id: u64) {
        if let Some(n) = self.notices.iter_mut().find(|n| n.id == id) {
            n.minimized = true;
        }
    }

    pub fn restore_notice(&mut self, id: u64) {
        if let Some(n) = self.notices.iter_mut().find(|n| n.id == id) {
            n.minimized = false;
            // Give a restored timed toast a fresh window to be read
            if n.total_ms > 0 && n.remaining_ms < 2_500 {
                n.remaining_ms = TOAST_AUTO_DISMISS_MS;
                n.total_ms = TOAST_AUTO_DISMISS_MS;
            }
        }
    }

    /// Handles an incoming `/v1/memory/owner/stream` SSE event in real time across all pages
    /// without requiring the target page or Project Board to be open first.
    /// Topic: live background sync
    pub fn handle_owner_sse_event(&mut self, event: &str, _data: &str) {
        match event {
            "approval" | "pending" | "guard_pending" => {
                self.poll_pending_owner_cards();
                self.refresh_project_board_live();
            }
            "decided" => {
                self.poll_pending_owner_cards();
                self.poll_decided_cards_for_resume();
                self.refresh_project_board_live();
            }
            "feed" | "post" | "proxy_reply" => {
                let proj = self.auto.proxy_draft.project.clone();
                if !proj.trim().is_empty() {
                    self.refresh_proxy_chat(&proj);
                }
                // Always keep Project Board live (and auto-wake idle coders) even while closed.
                self.refresh_project_board_live();
            }
            "finding" | "audit" | "insi" | "watch" => {
                self.refresh_automations();
                self.refresh_project_board_live();
            }
            "inbox" | "email" | "message" => {
                self.refresh_inbox_live();
            }
            "agent_live" => {
                if self.live_agents_enabled {
                    self.refresh_workspace_sidebar();
                }
            }
            "team" => {
                self.refresh_team_settings_action();
                self.refresh_network_teams_and_roster();
            }
            "project" => {
                self.refresh_engines();
                self.refresh_automations();
                self.refresh_project_board_live();
                self.sync_project_groups_from_engine();
            }
            _ => {}
        }
    }

    /// Handles an incoming `/v1/memory/owner/notifications` SSE event 1:1 with `engineNotices.ts`:
    /// - Approval/guard events only refresh `pending_cards` (NEVER push duplicate `Approval x12` toasts).
    /// - Only the 6 whitelisted non-cleared notification kinds (`proxy_reply`, `project_docs`,
    ///   `project_added`, `insi_run`, `job_failure`, `local_model_fallback`) become toast notices.
    /// - Notices referencing an archived/removed project are silently dropped.
    pub fn handle_notify_sse_event(&mut self, event: &str, data: &str) {
        let (kind, title, body, is_approval) = parse_engine_sse_notice(
            event,
            data,
            NoticeKind::Info,
            "Engine notification",
        );
        if is_approval {
            self.poll_pending_owner_cards();
            return;
        }
        if !is_shown_engine_sse_notification(data) {
            return;
        }
        if let Some(proj) = extract_sse_notice_project(data)
            && self.is_project_archived_ref(&proj)
        {
            return;
        }
        self.push_notice(kind, title, body, Some("inmem"));
    }

    pub fn minimize_card(&mut self, token: String) {
        self.notices_ui.minimized_cards.insert(token);
    }

    pub fn restore_card(&mut self, token: String) {
        self.notices_ui.minimized_cards.remove(&token);
    }

    /// Toggles the expanded detail body on an approval card and re-syncs MiniBar geometry.
    /// Topic: notifications
    pub fn toggle_card_detail(&mut self, token: String) {
        if !self.notices_ui.card_detail_open.remove(&token) {
            self.notices_ui.card_detail_open.insert(token);
        }
        if self.phase7.minibar_open {
            self.sync_minibar_window_geometry();
        }
    }

    /// Ticks live expiry countdowns, auto-expires elapsed `OwnerCard`s, drains the 5-second
    /// auto-dismiss timer on uncovered Error/Info toasts, and polls `inmem` for live approvals.
    pub fn tick_notices_and_expiry(&mut self, now_secs: f64) -> bool {
        let mut dirty = self.tick_composer_voice(now_secs);

        // Sync floating MiniBar window height automatically whenever popups appear/disappear
        if self.phase7.minibar_open && self.minibar_target_size() != self.phase7.last_minibar_size {
            self.sync_minibar_window_geometry();
            dirty = true;
        }

        // Poll live pending OwnerCards every 6s when inmem is online
        if self.engine.inmem.online && (now_secs - self.notices_ui.last_cards_poll_secs) >= 6.0 {
            self.notices_ui.last_cards_poll_secs = now_secs;
            self.poll_pending_owner_cards();
        }
        // Backstop Channel 3 decided-card resume poll every 8s when inmem is online
        if self.engine.inmem.online
            && (now_secs - self.session_channels.last_resume_poll_secs) >= 8.0
        {
            self.session_channels.last_resume_poll_secs = now_secs;
            self.poll_decided_cards_for_resume();
        }

        // Poll due session/scheduled reminders every 5s and deliver to Watchman NoticeStack,
        // Notifications Center history, OS notifications, and Owner Notifications feed!
        if (now_secs - self.notices_ui.last_reminder_poll_secs) >= 5.0 {
            self.notices_ui.last_reminder_poll_secs = now_secs;
            if self.poll_due_reminders() {
                dirty = true;
            }
        }

        let dt_secs = if self.notices_ui.last_tick_secs > 0.0 {
            (now_secs - self.notices_ui.last_tick_secs).clamp(0.0, 1.0)
        } else {
            0.0
        };
        if dt_secs < 0.10 {
            return dirty;
        }
        self.notices_ui.last_tick_secs = now_secs;
        let dt_ms = (dt_secs * 1000.0).round() as i64;

        // 1. Live 1-second Unix clock for OwnerCard expiry countdowns & auto-expiry cleanup
        let real_now = (current_unix_ms() / 1000) as i64;
        let has_cards = !self.notices_ui.pending_cards.is_empty();
        if has_cards && real_now != self.notices_ui.now_unix_secs {
            self.notices_ui.now_unix_secs = real_now;
            let before = self.notices_ui.pending_cards.len();
            self.notices_ui
                .pending_cards
                .retain(|c| !owner_card_past_deadline(c, real_now));
            // Also prune minimized tokens for expired cards
            let live_tokens: HashSet<String> = self
                .notices_ui
                .pending_cards
                .iter()
                .map(|c| c.token.clone())
                .collect();
            self.notices_ui
                .minimized_cards
                .retain(|t| live_tokens.contains(t));
            if self.notices_ui.pending_cards.len() != before || !self.notices_ui.pending_cards.is_empty() {
                dirty = true;
            }
        }

        // 2. Drain 5-second auto-dismiss timer ONLY on visible uncovered Error/Info toasts
        //    (pauses automatically while minimized in footer or covered in collapsed stack!).
        let has_visible_card = self
            .active_owner_cards()
            .iter()
            .any(|c| !self.notices_ui.minimized_cards.contains(&c.token));
        let newest_visible_notice_id = self
            .notices
            .iter()
            .rev()
            .find(|n| !n.minimized)
            .map(|n| n.id);
        let expanded = self.notices_ui.stack_expanded;
        let mut expired_ids: Vec<u64> = Vec::new();
        for n in &mut self.notices {
            if n.minimized || n.total_ms <= 0 {
                continue;
            }
            // If stack is collapsed, only the front-most uncovered notice ticks down (`ErrorToasts.tsx`)
            let uncovered = expanded || (!has_visible_card && Some(n.id) == newest_visible_notice_id);
            if uncovered {
                n.remaining_ms = (n.remaining_ms - dt_ms).max(0);
                dirty = true;
                if n.remaining_ms <= 0 {
                    expired_ids.push(n.id);
                }
            }
        }
        if !expired_ids.is_empty() {
            self.notices.retain(|n| !expired_ids.contains(&n.id));
            dirty = true;
        }
        if self.phase7.minibar_open && self.minibar_target_size() != self.phase7.last_minibar_size {
            self.sync_minibar_window_geometry();
            dirty = true;
        }

        dirty
    }

    /// Formats a reminder `due_iso` (epoch ms or ISO string) as a clean human countdown.
    pub fn format_reminder_due_label(due_iso: &str, now_ms: i64) -> String {
        let trimmed = due_iso.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        if let Ok(due_ms) = trimmed.parse::<i64>() {
            let diff_ms = due_ms - now_ms;
            if diff_ms <= -60_000 {
                let mins = (-diff_ms) / 60_000;
                if mins >= 60 {
                    format!("Overdue {}h {}m", mins / 60, mins % 60)
                } else {
                    format!("Overdue {mins}m")
                }
            } else if diff_ms <= 30_000 {
                "Due now".to_string()
            } else {
                let mins = (diff_ms + 59_999) / 60_000;
                if mins >= 60 {
                    let h = mins / 60;
                    let m = mins % 60;
                    if m == 0 {
                        format!("Due in {h}h")
                    } else {
                        format!("Due in {h}h {m}m")
                    }
                } else {
                    format!("Due in {mins}m")
                }
            }
        } else {
            trimmed.to_string()
        }
    }

    /// Returns the active (uncompleted) reminder linked to the current session, if any.
    /// Reads only in-memory `self.host.reminders` so `view()` never performs disk I/O.
    pub fn active_session_reminder(&self) -> Option<watchman_engine::ReminderItem> {
        let sid = self.current_session().map(|s| s.id.as_str()).unwrap_or("");
        let cwd = self.active_workspace_cwd();
        let tag = if sid.is_empty() {
            String::new()
        } else {
            format!("[sid:{sid}]")
        };
        self.host
            .reminders
            .iter()
            .find(|r| {
                !r.completed
                    && ((!tag.is_empty() && r.notes.contains(&tag))
                        || (!cwd.is_empty() && r.notes.eq_ignore_ascii_case(&cwd)))
            })
            .cloned()
    }

    /// On/Off toggle for the current session's reminder (On arms a 15-min reminder if none is active;
    /// Off clears all active reminders for this session).
    pub fn toggle_session_reminder(&mut self, enable: bool) {
        if enable {
            if self.active_session_reminder().is_none() {
                self.schedule_session_reminder_mins(15, "in 15 min");
            }
        } else {
            self.clear_session_reminders();
        }
    }

    /// Clears any active uncompleted reminders belonging to the current session.
    pub fn clear_session_reminders(&mut self) {
        let sid = self.current_session().map(|s| s.id.clone()).unwrap_or_default();
        let cwd = self.active_workspace_cwd();
        let tag = if sid.is_empty() {
            String::new()
        } else {
            format!("[sid:{sid}]")
        };
        let mut items = if self.notices_ui.reminders_loaded {
            self.host.reminders.clone()
        } else {
            watchman_engine::list_reminders()
        };
        let before = items.len();
        items.retain(|r| {
            let mine = !r.completed
                && ((!tag.is_empty() && r.notes.contains(&tag))
                    || (!cwd.is_empty() && r.notes.eq_ignore_ascii_case(&cwd)));
            !mine
        });
        self.notices_ui.reminders_loaded = true;
        if items.len() != before {
            let _ = watchman_engine::save_reminders(&items);
            self.host.reminders = items;
            self.push_notice(
                NoticeKind::Info,
                "Session reminder turned off",
                None,
                Some("session"),
            );
        }
    }

    pub fn schedule_session_reminder_mins(&mut self, mins: i64, label: &str) {
        self.ws.reminder_menu_open = false;
        let (sid, title) = self
            .current_session()
            .map(|s| (s.id.clone(), format!("Follow up: {}", s.title)))
            .unwrap_or_else(|| (String::new(), "Follow up on Watchman session".into()));
        let now_ms = current_unix_ms();
        let due_ms = now_ms + mins * 60_000;
        let cwd = self.active_workspace_cwd();
        let notes = if sid.is_empty() {
            cwd.clone()
        } else {
            format!("[sid:{sid}] {cwd}")
        };
        let mut items = if self.notices_ui.reminders_loaded {
            self.host.reminders.clone()
        } else {
            watchman_engine::list_reminders()
        };
        // Replace any prior pending reminder for this same session so the toggle stays 1:1.
        if !sid.is_empty() {
            let tag = format!("[sid:{sid}]");
            items.retain(|r| r.completed || !r.notes.contains(&tag));
        }
        items.push(watchman_engine::ReminderItem {
            id: format!("rem-{now_ms}"),
            title: title.clone(),
            due_iso: Some(format!("{due_ms}")),
            completed: false,
            notes,
        });
        let _ = watchman_engine::save_reminders(&items);
        self.host.reminders = items;
        self.notices_ui.reminders_loaded = true;
        self.push_notice(
            NoticeKind::Success,
            format!("Reminder set ({label})"),
            Some(format!(
                "{title} · wired to Watchman, OS & Owner Notifications"
            )),
            Some("session"),
        );
    }

    /// Checks scheduled reminders and fires any due reminder into:
    /// 1. Watchman's live `NoticeStack` toast
    /// 2. Notifications Center Recent Activity Feed (`notification_history`)
    /// 3. Native OS notification + sound/voice (`dispatch_app_notification_for_project`)
    /// 4. Owner Notifications feed (`POST /v1/owner/post`, `kind="status"`)
    pub fn poll_due_reminders(&mut self) -> bool {
        if !self.notices_ui.reminders_loaded {
            self.notices_ui.reminders_loaded = true;
            if self.host.reminders.is_empty() {
                self.host.reminders = watchman_engine::list_reminders();
            }
        }
        if self.host.reminders.is_empty() {
            return false;
        }
        let items = self.host.reminders.clone();
        let now_ms = current_unix_ms();
        let mut fired_any = false;
        for rem in items {
            if rem.completed || self.notices_ui.fired_reminder_ids.contains(&rem.id) {
                continue;
            }
            let Some(due_ms) = rem
                .due_iso
                .as_deref()
                .and_then(|s| s.trim().parse::<i64>().ok())
            else {
                continue;
            };
            if due_ms > now_ms {
                continue;
            }
            self.notices_ui.fired_reminder_ids.insert(rem.id.clone());
            if let Some(slot) = self.host.reminders.iter_mut().find(|r| r.id == rem.id) {
                slot.completed = true;
            }
            fired_any = true;
            // Strip optional `[sid:...]` prefix from notes to recover project path
            let project = rem
                .notes
                .split_once(']')
                .map(|(_, rest)| rest.trim())
                .unwrap_or(rem.notes.trim())
                .to_string();
            let title = format!("Reminder: {}", rem.title);
            let detail = if project.is_empty() {
                "Scheduled Watchman reminder is due.".to_string()
            } else {
                format!("Project: {}", project_short_label(&project))
            };
            // `push_notice` inserts into BOTH live NoticeStack and Notifications Center history.
            self.push_notice(
                NoticeKind::Info,
                title.clone(),
                Some(detail.clone()),
                Some("reminder"),
            );
            self.dispatch_app_notification_for_project(
                &format!("reminder:{}", rem.id),
                &title,
                &detail,
                true,
                &project,
            );
            if self.engine.inmem.online && self.app_handle.is_some() {
                let post_txt = format!("⏰ {title}");
                let post_proj = project.clone();
                std::thread::spawn(move || {
                    let _ = watchman_engine::post_to_proxy_live(
                        &post_txt,
                        &post_proj,
                        "status",
                        "",
                    );
                });
            }
        }
        if fired_any && self.app_handle.is_some() {
            let _ = watchman_engine::save_reminders(&self.host.reminders);
        }
        fired_any
    }
}

#[cfg(test)]
mod reminder_wiring_tests {
    use super::*;

    #[test]
    fn reminder_due_label_formats_countdowns_and_poll_fires_once_into_notices_and_history() {
        let now_ms: i64 = 1_750_000_000_000;
        assert_eq!(
            WatchmanState::format_reminder_due_label(&(now_ms + 15 * 60_000).to_string(), now_ms),
            "Due in 15m"
        );
        assert_eq!(
            WatchmanState::format_reminder_due_label(&(now_ms + 120 * 60_000).to_string(), now_ms),
            "Due in 2h"
        );
        assert_eq!(
            WatchmanState::format_reminder_due_label(&(now_ms + 90 * 60_000).to_string(), now_ms),
            "Due in 1h 30m"
        );
        assert_eq!(
            WatchmanState::format_reminder_due_label(&(now_ms + 10_000).to_string(), now_ms),
            "Due now"
        );
        assert_eq!(
            WatchmanState::format_reminder_due_label(&(now_ms - 5 * 60_000).to_string(), now_ms),
            "Overdue 5m"
        );
        assert_eq!(
            WatchmanState::format_reminder_due_label("2026-12-26 09:00", now_ms),
            "2026-12-26 09:00"
        );

        let mut s = WatchmanState::default();
        s.inbox_ext.notify_prefs.enabled = false; // keep unit test silent on OS desktop
        s.notices_ui.reminders_loaded = true;
        let real_now = current_unix_ms();
        s.host.reminders = vec![
            watchman_engine::ReminderItem {
                id: "rem-due-1".into(),
                title: "Follow up: Ship UI".into(),
                due_iso: Some((real_now - 5_000).to_string()),
                completed: false,
                notes: "[sid:s1] D:\\Projects\\Watchman-RUST".into(),
            },
            watchman_engine::ReminderItem {
                id: "rem-future-1".into(),
                title: "Later check".into(),
                due_iso: Some((real_now + 600_000).to_string()),
                completed: false,
                notes: "[sid:s1] D:\\Projects\\Watchman-RUST".into(),
            },
        ];

        assert!(s.poll_due_reminders(), "due reminder should fire");
        assert!(s.notices_ui.fired_reminder_ids.contains("rem-due-1"));
        assert!(!s.notices_ui.fired_reminder_ids.contains("rem-future-1"));
        assert!(
            s.notices
                .iter()
                .any(|n| n.title.contains("Follow up: Ship UI")),
            "due reminder must push into NoticeStack"
        );
        let rem_hist_matches = s
            .inbox_ext
            .notification_history
            .iter()
            .filter(|h| h.source == "reminder" && h.title.contains("Follow up: Ship UI"))
            .count();
        assert_eq!(
            rem_hist_matches, 1,
            "due reminder must record into Notifications Center history exactly once"
        );
        assert!(
            s.host
                .reminders
                .iter()
                .find(|r| r.id == "rem-due-1")
                .is_some_and(|r| r.completed),
            "fired reminder must be marked completed so restart never re-fires it"
        );
        let hist_count = s.inbox_ext.notification_history.len();
        assert!(
            !s.poll_due_reminders(),
            "already-fired reminder must not double-fire"
        );
        assert_eq!(s.inbox_ext.notification_history.len(), hist_count);
    }

    #[test]
    fn popups_show_on_every_page_minibar_sizes_without_clipping_and_no_dup_os_toast() {
        let mut s = WatchmanState::default();
        s.notices_ui.now_unix_secs = 2_000_000_000;
        let card = OwnerCard {
            token: "tok-global-1".into(),
            title: "Agent needs confirmation for deployment step".into(),
            detail: "Waiting for your approval on Watchman-RUST.".into(),
            source: "agent".into(),
            project: "D:\\Projects\\Watchman-RUST".into(),
            severity: 3,
            created_at: 1_999_999_990,
            expires_at: 2_000_000_600,
            ..Default::default()
        };
        s.auto.proxy_draft.project = "D:\\Projects\\Watchman-RUST".into();
        s.notices_ui.pending_cards.push(card.clone());

        // Must NOT be suppressed on ANY non-session page (Automations, Chat, Memory, Design, Notes,
        // Agents, Company, Network, Inbox, Settings) OR on Workspace when Project Board is open!
        for page in [
            crate::state::Page::Chat,
            crate::state::Page::Inbox,
            crate::state::Page::Memory,
            crate::state::Page::Notes,
            crate::state::Page::Automations,
            crate::state::Page::Agents,
            crate::state::Page::Company,
            crate::state::Page::Network,
            crate::state::Page::Design,
        ] {
            s.page = page;
            assert!(
                !s.is_card_claimed_inline(&card),
                "owner card must remain visible in NoticeStack on page {page:?}"
            );
        }
        s.page = crate::state::Page::Workspace;
        s.project_board.open = true;
        assert!(
            !s.is_card_claimed_inline(&card),
            "owner card must remain visible when Project Board is open"
        );

        // Single-place notification check (`noticePlace.ts` 1:1):
        // When MiniBar is open showing the full card, `window_in_view()` is true -> NO duplicate OS toast.
        s.phase7.main_hidden_to_bar = true;
        s.phase7.minibar_open = true;
        assert!(s.window_in_view());

        // MiniBar target geometry expands wide enough for 408px cards (`>= 424px`) and grows for details.
        let (w_closed, h_closed) = s.minibar_target_size();
        assert!(
            w_closed >= 424.0,
            "MiniBar popup width ({w_closed}) must fit 408px cards without clipping"
        );
        s.toggle_card_detail("tok-global-1".into());
        let (_w_open, h_open) = s.minibar_target_size();
        assert!(
            h_open > h_closed,
            "expanding card details must grow MiniBar window height ({h_closed} -> {h_open})"
        );

        // When hidden and MiniBar closed, `window_in_view()` is false -> OS toast allowed.
        s.phase7.minibar_open = false;
        assert!(!s.window_in_view());
    }
}
