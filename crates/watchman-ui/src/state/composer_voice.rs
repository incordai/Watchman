//! Real live microphone dictation, Uma Hands-Free voice mode, reply TTS playback with echo
//! muting, pause-timer auto-send, Haru ambient noise filtering, voice commands + personal phrases,
//! and low-CPU Wake Word standby listener (`VoiceButton.tsx` + `wakeWord.ts` + `haruVoiceFilter.ts`
//! 1:1 port).

#![forbid(unsafe_code)]

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::Duration;

use rune::TextEdit;
pub use watchman_engine::app::voice_commands::{
    assess_semantic_end_of_turn, count_topic_overlap, has_clear_ai_work_cue, has_phone_call_cue,
    has_side_conversation_cue, is_ambient_stt_junk, is_direct_ai_address,
    strip_markdown_for_speech,
};
use watchman_engine::app::{
    ACTIVE_DICTATION_PROMPT, HARU_HOLD_CONFIRM_PROMPT, LiveVoiceOptions, VoiceLiveEvent,
    extract_btw_voice_prefix, haru_held_confirmation_action, is_asking_question_text,
    is_filler_only, is_non_speech, is_plain_answer, is_send_word, is_short_in_context_reply,
    is_tts_speaking, match_voice_command_fuzzy, match_wake_word_guarded,
    speak_notification_queued, split_speech_sentences, strip_spoken_send_phrase,
    voice_command_companion_line,
};
use watchman_engine::{
    LiveVoiceSession, VoiceAckKind, classify_voice_with_haru_llm, is_computer_use_prompt,
    normalise_voice_phrase, prewarm_tts_phrases, voice_ack_line, voice_command_def,
    voice_eager_ack_lines, voice_first_name, voice_greeting_line,
};
use watchman_kit::NoticeKind;

use super::{Page, WatchmanState};

const SPEECH_TAIL_MS: u64 = 350;
const MAX_RECENT_USER_TURNS: usize = 4;
/// Exact `voiceEcho.ts::ECHO_SHARE`: fraction of heard words matching recent TTS to drop as echo.
pub const ECHO_SHARE: f32 = 0.7;
/// Exact `voiceEcho.ts` post-TTS echo guard window (`1200 ms`).
pub const ECHO_AFTER_SECS: f64 = 1.2;
const ECHO_RECENT_WINDOW_SECS: f64 = 30.0;
const ECHO_MIN_WORDS: usize = 2;
/// Partial bleed guard: drop when `>= 40%` of content words (at least 2) overlap recent TTS.
const ECHO_PARTIAL_CONTENT_SHARE: f32 = 0.40;
const ECHO_STOP_WORDS: &[&str] = &[
    "this", "that", "with", "from", "have", "what", "when", "where", "which", "would", "could",
    "should", "about", "there", "their", "them", "they", "then", "than", "just", "like", "into",
    "over", "also", "more", "some", "very", "here", "your", "youre", "dont", "cant", "wont",
    "been", "were", "going", "will", "okay", "sure", "yeah", "well",
];

/// Exact 1:1 port of `voiceEcho.ts::isVoiceEcho` plus `>= 40%` content-word overlap partial bleed
/// guard so Watchman's own TTS heard back through the microphone is never typed or sent.
pub fn is_voice_echo(heard: &str, said: &str, saying_now: &str) -> bool {
    let spoken_norm = normalise_voice_phrase(heard);
    let spoken: Vec<&str> = spoken_norm.split_whitespace().collect();
    if spoken.is_empty() {
        return false;
    }
    let now_norm = normalise_voice_phrase(saying_now);
    let now_set: std::collections::HashSet<&str> = now_norm.split_whitespace().collect();
    if spoken.len() < ECHO_MIN_WORDS {
        return spoken.iter().all(|w| now_set.contains(w));
    }
    let said_norm = normalise_voice_phrase(said);
    let mut pool: std::collections::HashSet<&str> = said_norm.split_whitespace().collect();
    pool.extend(now_set.iter().copied());
    if pool.is_empty() {
        return false;
    }
    let found = spoken.iter().filter(|w| pool.contains(*w)).count();
    if (found as f32 / spoken.len() as f32) >= ECHO_SHARE {
        return true;
    }
    // Partial bleed guard: >= 40% content-word overlap (minimum 2 matching content words)
    let content_spoken: Vec<&str> = spoken
        .iter()
        .copied()
        .filter(|w| w.len() >= 4 && !ECHO_STOP_WORDS.contains(w))
        .collect();
    if content_spoken.len() >= 2 {
        let content_hits = content_spoken
            .iter()
            .filter(|w| pool.contains(*w))
            .count();
        if content_hits >= 2
            && (content_hits as f32 / content_spoken.len() as f32) >= ECHO_PARTIAL_CONTENT_SHARE
        {
            return true;
        }
    }
    false
}

/// Active voice surface owning Hands-Free listening and per-page reply TTS queues.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub enum VoiceScope {
    Chat,
    Session(String),
    #[default]
    Other,
}

#[derive(Default)]
pub struct ComposerVoiceRuntime {
    pub session: Option<LiveVoiceSession>,
    pub wake_session: Option<LiveVoiceSession>,
    pub speaking: bool,
    pub level: f32,
    pub last_transcript: String,
    pub wake_word_enabled: bool,
    pub voice_stopped: bool,
    pub pending_send_at: Option<f64>,
    pub queued_send: bool,
    pub clock_secs: f64,
    pub anim_secs: f64,
    pub last_anim_tick: f64,
    pub last_err_notice_secs: f64,
    pub synced_from_prefs: bool,
    pub last_pref_snapshot: (bool, u32, bool, bool, bool, bool, bool),
    pub recent_user_turns: Vec<String>,
    pub haru_hold_label: Option<String>,
    pub haru_eval_gen: u64,
    pub active_surface: VoiceScope,
    pub hands_free_owner: Option<VoiceScope>,
    pub hands_free_muted: bool,
    pub hands_free_minimized: bool,
    pub hands_free_dancing: bool,
    pub hands_free_paused_by_nav: bool,
    pub hands_free_interrupted_until: f64,
    pub hands_free_asking_until: f64,
    pub hands_free_done_until: f64,
    pub hands_free_was_busy: bool,
    pub hands_free_work_started_at: f64,
    pub hands_free_last_activity_at: f64,
    pub hands_free_error: Option<String>,
    pub chat_composer_rect: Option<[f32; 4]>,
    pub session_composer_rect: Option<[f32; 4]>,
    pub window_size: Option<[f32; 2]>,
    pub tts_queues: HashMap<VoiceScope, VecDeque<String>>,
    pub active_tts_scope: Option<VoiceScope>,
    pub active_tts_gen: u64,
    pub active_tts_remaining: Vec<String>,
    pub last_spoken_reply: String,
    pub last_tts_done_secs: f64,
    pub last_tts_was_speaking: bool,
    pub said_recently: VecDeque<(f64, String)>,
    pub saying_now: String,
    pub hands_free_greeted: bool,
    pub ack_turns: [usize; 5],
}

fn append_spoken_text(edit: &mut TextEdit, spoken: &str) {
    let clean = spoken.trim();
    if clean.is_empty() {
        return;
    }
    let next = if edit.text.trim().is_empty() {
        clean.to_string()
    } else {
        format!("{} {clean}", edit.text.trim_end())
    };
    *edit = TextEdit::new(&next);
}

pub(crate) fn strip_send_phrase(raw: &str) -> (String, bool) {
    strip_spoken_send_phrase(raw)
}

fn is_minibar_open_menu_phrase(norm: &str) -> bool {
    matches!(
        norm,
        "open items"
            | "open menu"
            | "show menu"
            | "air menu"
            | "open air menu"
            | "open ai menu"
            | "open apps"
            | "show items"
            | "show apps"
            | "spatial menu"
    )
}

impl WatchmanState {
    fn active_composer_draft(&self) -> String {
        match self.page {
            Page::Chat => self.chat_input.text.trim().to_string(),
            Page::Automations => self.auto.proxy_chat.input.text.trim().to_string(),
            Page::Workspace if self.project_board.open => self.project_board.input.text.trim().to_string(),
            _ => self.session_input.text.trim().to_string(),
        }
    }

    fn record_voice_user_turn(&mut self, text: &str) {
        let clean: String = text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(280)
            .collect();
        if clean.is_empty() {
            return;
        }
        if self.composer_voice.recent_user_turns.last() == Some(&clean) {
            return;
        }
        self.composer_voice.recent_user_turns.push(clean);
        if self.composer_voice.recent_user_turns.len() > MAX_RECENT_USER_TURNS {
            let excess = self.composer_voice.recent_user_turns.len() - MAX_RECENT_USER_TURNS;
            self.composer_voice.recent_user_turns.drain(0..excess);
        }
    }

    /// Seeds `recent_user_turns` from the active Chat or Session history whenever empty so Haru
    /// always has topic grounding even when prior turns were typed rather than spoken.
    fn ensure_recent_user_turns_seeded(&mut self) {
        if !self.composer_voice.recent_user_turns.is_empty() {
            return;
        }
        let seeded: Vec<String> = match self.page {
            Page::Chat => self
                .chat_threads
                .get(self.active_chat)
                .map(|t| {
                    t.messages
                        .iter()
                        .filter(|m| m.from_user && !m.markdown.trim().is_empty())
                        .rev()
                        .take(MAX_RECENT_USER_TURNS)
                        .map(|m| m.markdown.clone())
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect()
                })
                .unwrap_or_default(),
            Page::Workspace => self
                .current_session()
                .map(|s| {
                    s.turns
                        .iter()
                        .filter(|t| !t.user_prompt.trim().is_empty())
                        .rev()
                        .take(MAX_RECENT_USER_TURNS)
                        .map(|t| t.user_prompt.clone())
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect()
                })
                .unwrap_or_default(),
            _ => Vec::new(),
        };
        for turn in seeded {
            self.record_voice_user_turn(&turn);
        }
    }

    /// Records a line Watchman is speaking aloud into the 30s echo-rejection ring buffer.
    pub fn record_tts_spoken_line(&mut self, line: &str) {
        let clean = line.trim();
        if clean.is_empty() {
            return;
        }
        let now = self.composer_voice.clock_secs;
        self.prune_said_recently(now);
        self.composer_voice
            .said_recently
            .push_back((now, clean.to_string()));
        while self.composer_voice.said_recently.len() > 24 {
            self.composer_voice.said_recently.pop_front();
        }
        self.composer_voice.saying_now = clean.to_string();
    }

    fn prune_said_recently(&mut self, now_secs: f64) {
        while let Some((ts, _)) = self.composer_voice.said_recently.front() {
            if now_secs > *ts && (now_secs - *ts) > ECHO_RECENT_WINDOW_SECS {
                self.composer_voice.said_recently.pop_front();
            } else {
                break;
            }
        }
    }

    /// True while Watchman's TTS is actively speaking or within `ECHO_AFTER_SECS` (1200 ms) after.
    pub fn is_in_tts_echo_window(&self) -> bool {
        if is_tts_speaking() || self.phase7.air_tts_speaking {
            return true;
        }
        let done = self.composer_voice.last_tts_done_secs;
        let now = self.composer_voice.clock_secs;
        done > 0.0 && now >= done && (now - done) <= ECHO_AFTER_SECS
    }

    /// True when `heard` matches Watchman's own TTS spoken now or within the last 30s.
    pub fn is_recent_voice_echo(&mut self, heard: &str) -> bool {
        let now = self.composer_voice.clock_secs;
        self.prune_said_recently(now);
        let said = self
            .composer_voice
            .said_recently
            .iter()
            .map(|(_, s)| s.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        is_voice_echo(heard, &said, &self.composer_voice.saying_now)
    }

    fn clear_active_composer_input(&mut self) {
        self.composer_voice.pending_send_at = None;
        self.composer_voice.queued_send = false;
        match self.page {
            Page::Chat => self.chat_input = TextEdit::default(),
            Page::Automations => self.auto.proxy_chat.input = TextEdit::default(),
            Page::Workspace if self.project_board.open => self.project_board.input = TextEdit::default(),
            _ => self.session_input = TextEdit::default(),
        }
    }

    fn composer_has_draft(&self) -> bool {
        !self.active_composer_draft().is_empty()
    }

    fn dispatch_active_composer_send(&mut self) {
        self.composer_voice.pending_send_at = None;
        self.composer_voice.queued_send = false;
        self.composer_voice.haru_hold_label = None;
        if self.current_voice_surface() == VoiceScope::Other
            || self.composer_voice.hands_free_paused_by_nav
            || (self.voice.hands_free && self.composer_voice.hands_free_muted)
        {
            return;
        }
        let draft = self.active_composer_draft();
        if draft.is_empty() {
            return;
        }
        self.record_voice_user_turn(&draft);
        match self.page {
            Page::Chat => self.send_chat(),
            Page::Automations => self.send_proxy_chat_message(),
            Page::Workspace if self.project_board.open => self.send_project_board_message(),
            _ => self.send_session_turn(),
        }
    }

    /// Sends a Haru-held draft immediately (from the inline banner or spoken `"send"`/`"yes"`).
    pub fn send_haru_held_draft(&mut self) {
        self.composer_voice.haru_hold_label = None;
        self.dispatch_active_composer_send();
    }

    /// Clears a Haru-held draft (from the inline banner or spoken `"clear"`/`"no"`).
    pub fn clear_haru_held_draft(&mut self) {
        self.composer_voice.haru_hold_label = None;
        self.clear_active_composer_input();
    }

    fn hold_draft_with_haru(&mut self, label: &str) {
        self.composer_voice.haru_hold_label = Some(label.into());
        self.composer_voice.hands_free_asking_until = self.composer_voice.clock_secs + 12.0;
        self.push_notice(
            NoticeKind::Info,
            label,
            Some("Kept in the composer so nothing is lost; say 'send' or 'clear', or click the banner.".into()),
            Some("voice"),
        );
        if self.voice.hands_free && !self.composer_voice.hands_free_paused_by_nav {
            self.speak_queued_notification(HARU_HOLD_CONFIRM_PROMPT);
        }
    }

    /// 3-stage Haru voice filter (`haruVoiceFilter.ts`) run when the hands-free pause timer fires.
    fn evaluate_and_dispatch_hands_free_autosend(&mut self) {
        let draft = self.active_composer_draft();
        if draft.is_empty() {
            return;
        }
        if !self.voice.haru_filter {
            self.dispatch_active_composer_send();
            return;
        }
        // Stage 0A: Ambient STT hallucination gate — clear junk from the active composer!
        if is_ambient_stt_junk(&draft) {
            watchman_engine::app_log_line(
                "voice.haru",
                &format!("stage0a.cleared chars={}", draft.len()),
            );
            self.clear_active_composer_input();
            self.composer_voice.haru_hold_label = None;
            return;
        }
        self.ensure_recent_user_turns_seeded();
        // Stage 1: 0 ms fast-allow (direct AI address, voice command, computer use, short in-context reply)
        let wake_name = self.agent_sec.voice_prefs.wake_name.clone();
        if is_direct_ai_address(&draft, &wake_name)
            || self.match_voice_command(&draft).is_some()
            || is_computer_use_prompt(&draft)
            || (!self.composer_voice.recent_user_turns.is_empty()
                && is_short_in_context_reply(&draft))
        {
            self.dispatch_active_composer_send();
            return;
        }

        let overlap = count_topic_overlap(&draft, &self.composer_voice.recent_user_turns);
        let has_phone = has_phone_call_cue(&draft);
        let has_side = has_side_conversation_cue(&draft);
        let has_work = has_clear_ai_work_cue(&draft);

        // Stage 2: 0 ms fast-hold for unmistakable phone calls / room side-talk / ambient fragments
        let is_workspace = self.page == Page::Workspace;
        let has_ambient_frag = super::haru_voice_guard::has_ambient_chatter_fragment(&draft);
        let has_tool = super::haru_voice_guard::has_personal_tool_cue(&draft);
        let has_explicit = super::haru_voice_guard::has_explicit_ai_request_cue(&draft);
        if (has_phone || has_side || (has_ambient_frag && !has_explicit && !has_tool))
            && overlap == 0
            && !has_work
        {
            let label = if has_phone {
                "Held — sounds like a phone call"
            } else {
                "Held — sounds like a side conversation"
            };
            watchman_engine::app_log_line(
                "voice.haru",
                &format!("stage2.fast_hold reason={} chars={}", label, draft.len()),
            );
            self.hold_draft_with_haru(label);
            return;
        }

        // Strong lexical overlap, personal tool, or clear AI/work keywords with no phone/side cue: 0 ms allow
        if (overlap >= 2 || has_work || has_tool) && !has_phone && !has_side {
            self.dispatch_active_composer_send();
            return;
        }

        // Stage 3: Optional fast GPU Haru classifier (ONLY when local engine is selected in Settings).
        // When skipped or timed out, NEVER blast unverified ambient chatter straight into a coding agent!
        let Some(handle) = self.app_handle.clone() else {
            if let Some(label) = super::haru_voice_guard::fallback_hold_label_when_stage3_unavailable(
                &draft,
                is_workspace,
                has_phone,
                has_side,
                has_work,
                overlap,
            ) {
                self.hold_draft_with_haru(label);
            } else {
                self.dispatch_active_composer_send();
            }
            return;
        };
        self.composer_voice.haru_eval_gen = self.composer_voice.haru_eval_gen.wrapping_add(1);
        let eval_gen = self.composer_voice.haru_eval_gen;
        let recent_turns = self.composer_voice.recent_user_turns.clone();
        let draft_bg = draft.clone();
        std::thread::spawn(move || {
            let verdict = classify_voice_with_haru_llm(&draft_bg, &recent_turns);
            handle.update_if(move |s, _| {
                if s.composer_voice.haru_eval_gen != eval_gen
                    || s.active_composer_draft() != draft_bg
                {
                    return false;
                }
                match verdict {
                    Some(v) if !v.addressed_to_ai => {
                        let label = if v.reason == "phone_call" {
                            "Held — sounds like a phone call"
                        } else {
                            "Held — sounds like a side conversation"
                        };
                        s.hold_draft_with_haru(label);
                    }
                    None => {
                        if let Some(label) =
                            super::haru_voice_guard::fallback_hold_label_when_stage3_unavailable(
                                &draft_bg,
                                is_workspace,
                                has_phone,
                                has_side,
                                has_work,
                                overlap,
                            )
                        {
                            watchman_engine::app_log_line(
                                "voice.haru",
                                &format!("stage3.fallback_hold reason={label} chars={}", draft_bg.len()),
                            );
                            s.hold_draft_with_haru(label);
                        } else {
                            s.dispatch_active_composer_send();
                        }
                    }
                    _ => {
                        s.dispatch_active_composer_send();
                    }
                }
                true
            });
        });
    }

    /// Syncs `s.voice` <-> `s.agent_sec.voice_prefs` bidirectionally.
    pub fn sync_composer_voice_prefs(&mut self) {
        let p = &self.agent_sec.voice_prefs;
        let pref_snap = (
            p.auto_send,
            p.auto_send_ms,
            p.spoken_send,
            p.wake_word_enabled,
            p.haru_filter,
            p.live_narration,
            p.noise_suppression,
        );
        if !self.composer_voice.synced_from_prefs || pref_snap != self.composer_voice.last_pref_snapshot {
            self.voice.auto_send = p.auto_send;
            self.voice.pause_ms = if p.auto_send_ms == 0 {
                2000
            } else {
                p.auto_send_ms
            };
            self.voice.spoken_send = p.spoken_send;
            self.voice.haru_filter = p.haru_filter;
            self.voice.live_narration = p.live_narration;
            self.voice.noise_suppression = p.noise_suppression;
            self.composer_voice.wake_word_enabled = p.wake_word_enabled;
            if !self.composer_voice.synced_from_prefs {
                self.composer_voice.hands_free_greeted = p.hands_free_greeted;
            }
            self.composer_voice.last_pref_snapshot = pref_snap;
            self.composer_voice.synced_from_prefs = true;
        }
    }

    pub fn set_voice_auto_send(&mut self, on: bool) {
        self.voice.auto_send = on;
        self.agent_sec.voice_prefs.auto_send = on;
        self.composer_voice.last_pref_snapshot.0 = on;
        self.composer_voice.synced_from_prefs = true;
        if !on {
            self.composer_voice.pending_send_at = None;
        }
        self.persist_voice_prefs();
    }

    pub fn set_voice_pause_ms(&mut self, ms: u32) {
        self.voice.pause_ms = ms;
        self.agent_sec.voice_prefs.auto_send_ms = ms;
        self.composer_voice.last_pref_snapshot.1 = ms;
        self.composer_voice.synced_from_prefs = true;
        self.persist_voice_prefs();
    }

    pub fn set_voice_spoken_send(&mut self, on: bool) {
        self.voice.spoken_send = on;
        self.agent_sec.voice_prefs.spoken_send = on;
        self.composer_voice.last_pref_snapshot.2 = on;
        self.composer_voice.synced_from_prefs = true;
        self.persist_voice_prefs();
    }

    pub fn set_voice_haru_filter(&mut self, on: bool) {
        self.voice.haru_filter = on;
        self.agent_sec.voice_prefs.haru_filter = on;
        self.composer_voice.last_pref_snapshot.4 = on;
        self.composer_voice.synced_from_prefs = true;
        if !on {
            self.composer_voice.haru_hold_label = None;
        }
        self.persist_voice_prefs();
    }

    pub fn set_voice_live_narration(&mut self, on: bool) {
        self.voice.live_narration = on;
        self.agent_sec.voice_prefs.live_narration = on;
        self.composer_voice.last_pref_snapshot.5 = on;
        self.composer_voice.synced_from_prefs = true;
        self.persist_voice_prefs();
    }

    pub fn set_voice_noise_suppression(&mut self, on: bool) {
        self.voice.noise_suppression = on;
        self.agent_sec.voice_prefs.noise_suppression = on;
        self.composer_voice.last_pref_snapshot.6 = on;
        self.composer_voice.synced_from_prefs = true;
        self.persist_voice_prefs();
    }

    pub fn set_voice_wake_word(&mut self, on: bool) {
        self.composer_voice.wake_word_enabled = on;
        self.agent_sec.voice_prefs.wake_word_enabled = on;
        self.composer_voice.last_pref_snapshot.3 = on;
        self.composer_voice.synced_from_prefs = true;
        self.persist_voice_prefs();
        self.sync_wake_word_standby();
        let name = if self.agent_sec.voice_prefs.wake_name.trim().is_empty() {
            "Uma".to_string()
        } else {
            self.agent_sec.voice_prefs.wake_name.trim().to_string()
        };
        self.push_notice(
            NoticeKind::Info,
            if on {
                format!("Wake word listening (“Hey {name}”)")
            } else {
                "Wake word standby off".into()
            },
            None,
            Some("voice"),
        );
    }

    /// Returns which voice surface currently owns the screen (`Chat`, `Session(id)`, or `Other`).
    pub fn current_voice_surface(&self) -> VoiceScope {
        if self.settings_open {
            return VoiceScope::Other;
        }
        match self.page {
            Page::Chat => VoiceScope::Chat,
            Page::Workspace => {
                if self.active_workspace_tab().is_some_and(|t| {
                    t.is_browser_only() || t.is_terminal_only() || t.is_file_only()
                }) {
                    VoiceScope::Other
                } else {
                    let sid = self
                        .current_session()
                        .map(|s| s.id.clone())
                        .unwrap_or_else(|| "default".into());
                    VoiceScope::Session(sid)
                }
            }
            _ => VoiceScope::Other,
        }
    }

    /// Synchronizes Hands-Free listening and sentence-aware reply TTS queues whenever the user
    /// navigates pages, switches workspace tabs, or opens/closes Settings.
    pub fn sync_voice_surface(&mut self) {
        let next = self.current_voice_surface();
        let prev = self.composer_voice.active_surface.clone();
        self.composer_voice.hands_free_paused_by_nav =
            self.voice.hands_free && next == VoiceScope::Other;
        if prev == next {
            return;
        }
        self.composer_voice.active_surface = next.clone();
        self.composer_voice.recent_user_turns.clear();
        self.ensure_recent_user_turns_seeded();

        // Suspend departed scope's TTS immediately and push any unsaid sentences back onto the
        // front of that scope's queue so playback continues cleanly when the user returns.
        if self.composer_voice.active_tts_scope.as_ref() == Some(&prev) {
            self.composer_voice.active_tts_gen =
                self.composer_voice.active_tts_gen.wrapping_add(1);
            watchman_engine::stop_speaking_now();
            self.composer_voice.saying_now.clear();
            self.composer_voice.last_tts_done_secs = self.composer_voice.clock_secs;
            let remaining = std::mem::take(&mut self.composer_voice.active_tts_remaining);
            if !remaining.is_empty() {
                let q = self.composer_voice.tts_queues.entry(prev.clone()).or_default();
                for sentence in remaining.into_iter().rev() {
                    q.push_front(sentence);
                }
            }
            self.composer_voice.active_tts_scope = None;
        }

        if self.voice.hands_free {
            if next == VoiceScope::Other {
                self.composer_voice.hands_free_paused_by_nav = true;
                self.composer_voice.pending_send_at = None;
                self.composer_voice.queued_send = false;
                self.composer_voice.speaking = false;
                self.composer_voice.level = 0.0;
                // Keep mic in `commands_only` mode on non-conversation pages so voice commands work
                // without ever dictating into hidden composer inputs!
                if let Some(ref sess) = self.composer_voice.session {
                    sess.set_commands_only(true);
                }
            } else {
                self.composer_voice.hands_free_paused_by_nav = false;
                self.composer_voice.hands_free_owner = Some(next.clone());
                self.composer_voice.hands_free_last_activity_at = self.composer_voice.clock_secs;
                let cmd_only = self.composer_voice.voice_stopped
                    || self.composer_voice.hands_free_minimized
                    || self.composer_voice.hands_free_dancing;
                if let Some(ref sess) = self.composer_voice.session {
                    sess.set_commands_only(cmd_only);
                } else if !self.composer_voice.hands_free_muted
                    && !self.live.open
                    && self.app_handle.is_some()
                {
                    self.start_composer_voice_session_inner(true, true);
                }
                self.pump_tts_queue_for_active_surface();
            }
        } else if matches!(next, VoiceScope::Chat | VoiceScope::Session(_)) {
            self.pump_tts_queue_for_active_surface();
        }
    }

    fn sync_mic_commands_only(&self) {
        if let Some(ref sess) = self.composer_voice.session {
            let cmd_only = self.composer_voice.voice_stopped
                || self.composer_voice.hands_free_minimized
                || self.composer_voice.hands_free_dancing
                || self.composer_voice.hands_free_paused_by_nav;
            sess.set_commands_only(cmd_only);
        }
    }

    pub(crate) fn resume_composer_voice_from_live(&mut self, hands_free: bool) {
        if self.composer_voice.session.is_none()
            && self.app_handle.is_some()
            && (!hands_free || !self.composer_voice.hands_free_muted)
        {
            self.start_composer_voice_session_inner(hands_free, true);
        }
    }

    /// Mutes/unmutes the hands-free microphone while keeping Hands-Free Voice Mode ON.
    pub fn toggle_hands_free_mute(&mut self) {
        if !self.voice.hands_free {
            return;
        }
        self.composer_voice.hands_free_muted = !self.composer_voice.hands_free_muted;
        self.composer_voice.hands_free_last_activity_at = self.composer_voice.clock_secs;
        if self.composer_voice.hands_free_muted {
            self.composer_voice.pending_send_at = None;
            self.composer_voice.queued_send = false;
            self.stop_composer_voice_session();
        } else if !self.composer_voice.hands_free_paused_by_nav
            && self.current_voice_surface() != VoiceScope::Other
        {
            self.composer_voice.hands_free_error = None;
            self.start_composer_voice_session_inner(true, true);
        }
    }

    /// Minimizes/expands the floating 3D Expressive Uma Blob (`PILL_STAGE` <-> `PANEL_STAGE`).
    pub fn toggle_hands_free_minimized(&mut self) {
        self.composer_voice.hands_free_minimized = !self.composer_voice.hands_free_minimized;
        self.composer_voice.hands_free_last_activity_at = self.composer_voice.clock_secs;
    }

    /// Interrupts active TTS speech when the user clicks the 3D blob (triggers `Startled` emotion).
    pub fn interrupt_hands_free_speech(&mut self) {
        self.composer_voice.active_tts_gen = self.composer_voice.active_tts_gen.wrapping_add(1);
        watchman_engine::stop_speaking_now();
        self.composer_voice.saying_now.clear();
        self.composer_voice.last_tts_done_secs = self.composer_voice.clock_secs;
        self.composer_voice.active_tts_scope = None;
        self.composer_voice.active_tts_remaining.clear();
        let cur = self.current_voice_surface();
        self.composer_voice.tts_queues.remove(&cur);
        self.composer_voice.hands_free_interrupted_until = self.composer_voice.clock_secs + 1.2;
        self.composer_voice.hands_free_last_activity_at = self.composer_voice.clock_secs;
        if let Some(sess) = &self.composer_voice.session {
            sess.set_tts_muted(false);
        }
        if let Some(wake) = &self.composer_voice.wake_session {
            wake.set_tts_muted(false);
        }
        if let Some(live_mic) = &self.live.voice_session {
            live_mic.set_tts_muted(false);
        }
    }

    /// Pre-warms short Hands-Free acknowledgement phrases in `inmem` Kokoro TTS in the background
    /// so sending a message acknowledges with 0 ms delay (`acknowledgements.ts::warmAcknowledgements`).
    pub fn prewarm_hands_free_acknowledgements(&self) {
        if self.agent_sec.voice_prefs.voice_source == "system" || self.app_handle.is_none() {
            return;
        }
        let first = voice_first_name(&self.profile.name_input.text);
        let voice = self.agent_sec.voice_prefs.engine_voice.trim();
        let voice_opt = (!voice.is_empty()).then_some(voice);
        prewarm_tts_phrases(voice_opt, voice_eager_ack_lines(&first));
    }

    /// Speaks the exact 1:1 `voiceGreeting.ts::greetingLine` when Hands-Free Voice Mode opens.
    pub fn speak_hands_free_greeting(&mut self, scope: VoiceScope) {
        if scope == VoiceScope::Other {
            return;
        }
        let returning =
            self.composer_voice.hands_free_greeted || self.agent_sec.voice_prefs.hands_free_greeted;
        self.composer_voice.hands_free_greeted = true;
        self.agent_sec.voice_prefs.hands_free_greeted = true;
        self.persist_voice_prefs();
        let first = voice_first_name(&self.profile.name_input.text);
        let is_session = matches!(scope, VoiceScope::Session(_));
        let line = voice_greeting_line(&first, returning, is_session);
        self.speak_reply_if_enabled_for(scope, &line);
    }

    /// Speaks an immediate short acknowledgement right when a message is sent while Hands-Free is ON
    /// (`readAloud.ts::acknowledgeSend` + `acknowledgements.ts`).
    pub fn acknowledge_hands_free_send(&mut self, scope: VoiceScope, kind: VoiceAckKind) {
        if !self.voice.hands_free
            || self.composer_voice.hands_free_paused_by_nav
            || scope == VoiceScope::Other
        {
            return;
        }
        // Clear any earlier queued speech on this scope so the fresh acknowledgement plays at once.
        if self.composer_voice.active_tts_scope.as_ref() == Some(&scope) {
            self.composer_voice.active_tts_gen =
                self.composer_voice.active_tts_gen.wrapping_add(1);
            watchman_engine::stop_speaking_now();
            self.composer_voice.active_tts_scope = None;
            self.composer_voice.active_tts_remaining.clear();
        }
        self.composer_voice.tts_queues.remove(&scope);

        let idx = kind.index();
        let turn = self.composer_voice.ack_turns[idx];
        self.composer_voice.ack_turns[idx] = turn.wrapping_add(1);
        let first = voice_first_name(&self.profile.name_input.text);
        let line = voice_ack_line(kind, &first, turn);
        self.speak_reply_if_enabled_for(scope, &line);
    }

    /// Speaks an AI reply aloud when Hands-Free Voice Mode, Watchman Live, or Read Aloud is ON.
    pub fn speak_reply_if_enabled(&mut self, text: &str) {
        let cur = self.current_voice_surface();
        let target = if cur == VoiceScope::Other {
            self.composer_voice
                .hands_free_owner
                .clone()
                .unwrap_or(VoiceScope::Other)
        } else {
            cur
        };
        self.speak_reply_if_enabled_for(target, text);
    }

    /// Speaks a brief live work-narration update while Hands-Free + "Explain work live" is ON
    /// (drops quietly if the owner is speaking or TTS is already busy).
    pub fn speak_live_narration_update(&mut self, text: &str) {
        if !self.voice.hands_free
            || !self.voice.live_narration
            || self.composer_voice.hands_free_paused_by_nav
            || self.composer_voice.hands_free_muted
            || self.composer_voice.speaking
            || is_tts_speaking()
            || self.composer_voice.active_tts_scope.is_some()
        {
            return;
        }
        let cur = self.current_voice_surface();
        if cur == VoiceScope::Other {
            return;
        }
        let clean = strip_markdown_for_speech(text);
        if clean.is_empty() {
            return;
        }
        self.composer_voice.hands_free_last_activity_at = self.composer_voice.clock_secs;
        let q = self.composer_voice.tts_queues.entry(cur).or_default();
        for s in split_speech_sentences(&clean) {
            q.push_back(s);
        }
        self.pump_tts_queue_for_active_surface();
    }

    /// Streams a single completed sentence to TTS while an AI reply is still generating.
    pub fn stream_speak_sentence(&mut self, scope: VoiceScope, sentence: &str) {
        if !(self.voice.hands_free || self.live.open || self.agent_sec.voice_prefs.read_aloud) {
            return;
        }
        let clean = strip_markdown_for_speech(sentence);
        if clean.is_empty() {
            return;
        }
        if is_asking_question_text(&clean) {
            self.composer_voice.hands_free_asking_until = self.composer_voice.clock_secs + 12.0;
        }
        self.composer_voice.last_spoken_reply = clean.clone();
        self.composer_voice.hands_free_last_activity_at = self.composer_voice.clock_secs;
        let q = self.composer_voice.tts_queues.entry(scope.clone()).or_default();
        q.push_back(clean);
        let cur = self.current_voice_surface();
        if (scope == cur && cur != VoiceScope::Other) || (self.live.open && scope == VoiceScope::Chat)
        {
            self.pump_tts_queue_for_active_surface();
        }
    }

    /// Queues a spoken notification/approval WITHOUT cutting off active speech.
    /// Topic: voice notifications
    pub fn speak_queued_notification(&mut self, text: &str) {
        // Respect the user's `Spoken notifications` setting unless Hands-Free or Watchman Live is active.
        if !self.voice.hands_free && !self.live.open && !self.notify_voice {
            return;
        }
        let clean = strip_markdown_for_speech(text);
        if clean.is_empty() {
            return;
        }
        if is_asking_question_text(&clean) {
            self.composer_voice.hands_free_asking_until = self.composer_voice.clock_secs + 12.0;
        }
        let cur = self.current_voice_surface();
        if (self.voice.hands_free || self.live.open || self.agent_sec.voice_prefs.read_aloud)
            && (cur != VoiceScope::Other || self.live.open)
        {
            let target = if cur == VoiceScope::Other {
                VoiceScope::Chat
            } else {
                cur
            };
            let q = self.composer_voice.tts_queues.entry(target).or_default();
            for s in split_speech_sentences(&clean) {
                q.push_back(s);
            }
            self.pump_tts_queue_for_active_surface();
            return;
        }
        if self.app_handle.is_none() {
            return;
        }
        self.record_tts_spoken_line(&clean);
        let use_system = self.agent_sec.voice_prefs.voice_source == "system";
        let voice = if use_system {
            self.agent_sec.voice_prefs.system_voice.clone()
        } else {
            self.agent_sec.voice_prefs.engine_voice.clone()
        };
        std::thread::spawn(move || {
            let voice_opt = (!voice.trim().is_empty()).then_some(voice.as_str());
            let _ = speak_notification_queued(&clean, use_system, voice_opt);
        });
    }

    /// Queues cleaned reply sentences for `scope`, speaking immediately only when `scope` is
    /// currently visible (or Watchman Live is open on Chat) so off-page replies stay silent until return.
    pub fn speak_reply_if_enabled_for(&mut self, scope: VoiceScope, text: &str) {
        if !(self.voice.hands_free || self.live.open || self.agent_sec.voice_prefs.read_aloud) {
            return;
        }
        let clean = strip_markdown_for_speech(text);
        if clean.is_empty() {
            return;
        }
        let sentences = split_speech_sentences(&clean);
        if sentences.is_empty() {
            return;
        }
        self.composer_voice.last_spoken_reply = clean.clone();
        if is_asking_question_text(&clean) {
            self.composer_voice.hands_free_asking_until = self.composer_voice.clock_secs + 12.0;
        }
        self.composer_voice.hands_free_last_activity_at = self.composer_voice.clock_secs;
        let q = self.composer_voice.tts_queues.entry(scope.clone()).or_default();
        for s in sentences {
            q.push_back(s);
        }

        let cur = self.current_voice_surface();
        if (scope == cur && cur != VoiceScope::Other) || (self.live.open && scope == VoiceScope::Chat)
        {
            self.pump_tts_queue_for_active_surface();
        }
    }

    /// Starts speaking the next queued sentence for the currently visible voice surface.
    pub fn pump_tts_queue_for_active_surface(&mut self) {
        let scope = self.current_voice_surface();
        if scope == VoiceScope::Other && !self.live.open {
            return;
        }
        let play_scope = if scope == VoiceScope::Other && self.live.open {
            VoiceScope::Chat
        } else {
            scope
        };
        if self.composer_voice.active_tts_scope.is_some() {
            return;
        }
        let next_sentence = self
            .composer_voice
            .tts_queues
            .get_mut(&play_scope)
            .and_then(VecDeque::pop_front);
        let Some(sentence) = next_sentence else {
            return;
        };

        self.composer_voice.active_tts_gen = self.composer_voice.active_tts_gen.wrapping_add(1);
        let tts_gen = self.composer_voice.active_tts_gen;
        self.composer_voice.active_tts_scope = Some(play_scope.clone());
        self.composer_voice.active_tts_remaining = vec![sentence.clone()];
        self.record_tts_spoken_line(&sentence);

        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let use_system = self.agent_sec.voice_prefs.voice_source == "system";
        let voice = if use_system {
            self.agent_sec.voice_prefs.system_voice.clone()
        } else {
            self.agent_sec.voice_prefs.engine_voice.clone()
        };

        if let Some(sess) = &self.composer_voice.session {
            sess.set_tts_muted(true);
        }
        if let Some(wake) = &self.composer_voice.wake_session {
            wake.set_tts_muted(true);
        }
        if let Some(live_mic) = &self.live.voice_session {
            live_mic.set_tts_muted(true);
        }

        std::thread::spawn(move || {
            let voice_opt = (!voice.trim().is_empty()).then_some(voice.as_str());
            let res =
                watchman_engine::speak_notification_blocking(&sentence, use_system, voice_opt);
            if let Err(err) = res {
                watchman_engine::app_log_line("voice.tts", &format!("reply.err err={err}"));
            }
            std::thread::sleep(Duration::from_millis(SPEECH_TAIL_MS));
            handle.update_if(move |s, _| {
                if s.composer_voice.active_tts_gen != tts_gen {
                    return false;
                }
                s.composer_voice.active_tts_scope = None;
                s.composer_voice.active_tts_remaining.clear();

                let more_on_scope = s
                    .composer_voice
                    .tts_queues
                    .get(&play_scope)
                    .is_some_and(|q| !q.is_empty());
                let still_visible = s.current_voice_surface() == play_scope
                    || (s.live.open && play_scope == VoiceScope::Chat);

                if more_on_scope && still_visible {
                    s.pump_tts_queue_for_active_surface();
                    return true;
                }

                if is_tts_speaking() {
                    return false;
                }
                s.composer_voice.saying_now.clear();
                s.composer_voice.last_tts_done_secs = s.composer_voice.clock_secs;
                if let Some(sess) = &s.composer_voice.session {
                    sess.set_tts_muted(false);
                }
                if let Some(wake) = &s.composer_voice.wake_session {
                    wake.set_tts_muted(false);
                }
                if let Some(live_mic) = &s.live.voice_session {
                    live_mic.set_tts_muted(false);
                }
                if s.composer_voice.queued_send {
                    s.composer_voice.queued_send = false;
                    s.evaluate_and_dispatch_hands_free_autosend();
                }
                true
            });
        });
    }

    /// Ticked from the main UI frame loop (`notices.rs::tick_notices_and_expiry`):
    /// syncs prefs & active voice surface, drives VoiceWaves/3D animations, tracks busy/idle
    /// timers for emotions, fires pause auto-send, and syncs Wake Word standby.
    pub fn tick_composer_voice(&mut self, now_secs: f64) -> bool {
        let mut dirty = false;
        self.composer_voice.clock_secs = now_secs;
        self.sync_composer_voice_prefs();
        self.sync_voice_surface();
        self.sync_wake_word_standby();

        let tts_speaking = is_tts_speaking() || self.phase7.air_tts_speaking;
        if self.composer_voice.last_tts_was_speaking && !tts_speaking {
            self.composer_voice.last_tts_done_secs = now_secs;
            self.composer_voice.saying_now.clear();
        }
        self.composer_voice.last_tts_was_speaking = tts_speaking;
        let busy = match self.current_voice_surface() {
            VoiceScope::Chat => self.uma.busy,
            VoiceScope::Session(_) => self.current_session().is_some_and(|s| s.busy),
            VoiceScope::Other => false,
        };
        if busy {
            if self.composer_voice.hands_free_work_started_at <= 0.0 {
                self.composer_voice.hands_free_work_started_at = now_secs;
            }
            self.composer_voice.hands_free_last_activity_at = now_secs;
        } else {
            if self.composer_voice.hands_free_was_busy {
                self.composer_voice.hands_free_done_until = now_secs + 4.5;
            }
            self.composer_voice.hands_free_work_started_at = 0.0;
        }
        self.composer_voice.hands_free_was_busy = busy;
        if self.composer_voice.speaking || tts_speaking {
            self.composer_voice.hands_free_last_activity_at = now_secs;
        }

        let active_anim = self.voice.hands_free || self.voice.dictating || tts_speaking;
        if active_anim && (now_secs - self.composer_voice.last_anim_tick) >= 0.033 {
            self.composer_voice.last_anim_tick = now_secs;
            self.composer_voice.anim_secs = now_secs;
            dirty = true;
        }

        // Pause auto-send timer
        if let Some(due) = self.composer_voice.pending_send_at {
            if !self.voice.hands_free
                || !self.voice.auto_send
                || self.composer_voice.voice_stopped
                || self.composer_voice.hands_free_paused_by_nav
                || self.composer_voice.hands_free_muted
            {
                self.composer_voice.pending_send_at = None;
            } else if self.composer_voice.speaking || tts_speaking {
                // Postpone while owner is still talking or AI is speaking
                let delay = (self.voice.pause_ms.max(800) as f64) / 1000.0;
                self.composer_voice.pending_send_at = Some(now_secs + delay);
            } else if now_secs >= due {
                self.composer_voice.pending_send_at = None;
                self.evaluate_and_dispatch_hands_free_autosend();
                dirty = true;
            }
        }

        dirty
    }

    /// Starts or stops the background low-CPU standby Wake Word listener whenever Wake Word is
    /// toggled or active mic sessions open/close.
    pub fn sync_wake_word_standby(&mut self) {
        let another_mic_owns = self.voice.hands_free
            || self.voice.dictating
            || self.composer_voice.session.is_some()
            || self.live.voice_session.is_some()
            || self.voice_teach.teach_live_mic.is_some()
            || self.phase7.air_voice_session.is_some();
        let should_run =
            self.composer_voice.wake_word_enabled && self.app_handle.is_some() && !another_mic_owns;

        if !should_run {
            if let Some(sess) = self.composer_voice.wake_session.take() {
                sess.stop();
            }
            return;
        }
        if self.composer_voice.wake_session.is_some() {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let wake_name = if self.agent_sec.voice_prefs.wake_name.trim().is_empty() {
            "Uma".to_string()
        } else {
            self.agent_sec.voice_prefs.wake_name.trim().to_string()
        };
        let opts = LiveVoiceOptions {
            language: self.agent_sec.voice_prefs.language.clone(),
            prompt: format!("Hey {wake_name}, Uma, Watchman"),
            command_prompt: String::new(),
            cwd: self.active_workspace_cwd(),
            keep_words: vec![
                format!("hey {}", wake_name.to_ascii_lowercase()),
                wake_name.to_ascii_lowercase(),
                "hey uma".into(),
                "uma".into(),
                "watchman".into(),
            ],
            wake_standby: true,
            commands_only: false,
            noise_suppression: self.voice.noise_suppression,
            wake_name,
            wake_aliases: Vec::new(),
        };
        let on_event: Arc<dyn Fn(VoiceLiveEvent) + Send + Sync> = Arc::new(move |ev| match ev {
            VoiceLiveEvent::WakeDetected {
                matched_phrase,
                remainder,
            } => {
                handle.update_if(move |s, _| {
                    s.handle_wake_word_detected(&matched_phrase, &remainder);
                    true
                });
            }
            VoiceLiveEvent::Error(err) => {
                watchman_engine::app_log_line("voice.wake", &format!("standby.err err={err}"));
            }
            _ => {}
        });
        match LiveVoiceSession::start_with_events(opts, on_event) {
            Ok(sess) => {
                self.composer_voice.wake_session = Some(sess);
            }
            Err(err) => {
                self.composer_voice.wake_word_enabled = false;
                self.push_notice(
                    NoticeKind::Warning,
                    "Wake word microphone unavailable",
                    Some(err),
                    Some("voice"),
                );
            }
        }
    }

    fn handle_wake_word_detected(&mut self, matched_phrase: &str, remainder: &str) {
        if let Some(wake) = self.composer_voice.wake_session.take() {
            wake.stop();
        }
        let surf = self.current_voice_surface();
        self.voice.hands_free = true;
        self.voice.dictating = false;
        self.composer_voice.voice_stopped = false;
        self.composer_voice.hands_free_muted = false;
        self.composer_voice.hands_free_error = None;
        self.composer_voice.active_surface = surf.clone();
        self.composer_voice.hands_free_paused_by_nav = surf == VoiceScope::Other;
        self.composer_voice.hands_free_owner = (surf != VoiceScope::Other).then_some(surf.clone());
        self.composer_voice.hands_free_last_activity_at = self.composer_voice.clock_secs;
        self.composer_voice.pending_send_at = None;
        self.composer_voice.queued_send = false;
        if !self.composer_voice.hands_free_paused_by_nav {
            self.start_composer_voice_session(true);
        }
        self.prewarm_hands_free_acknowledgements();
        self.push_notice(
            NoticeKind::Success,
            format!("Wake word heard (“{matched_phrase}”)"),
            None,
            Some("voice"),
        );
        let rem = remainder.trim();
        if !rem.is_empty() {
            self.handle_composer_voice_transcript(rem);
        } else if !self.composer_voice.hands_free_paused_by_nav {
            self.speak_hands_free_greeting(surf);
        }
    }

    pub fn toggle_composer_dictation(&mut self) {
        self.sync_composer_voice_prefs();
        if self.voice.dictating {
            self.voice.dictating = false;
            self.composer_voice.voice_stopped = false;
            self.stop_composer_voice_session();
            self.sync_wake_word_standby();
            return;
        }
        self.voice.dictating = true;
        self.voice.hands_free = false;
        self.composer_voice.voice_stopped = false;
        self.composer_voice.hands_free_muted = false;
        self.composer_voice.hands_free_paused_by_nav = false;
        self.composer_voice.hands_free_owner = None;
        self.composer_voice.pending_send_at = None;
        self.composer_voice.queued_send = false;
        self.start_composer_voice_session(false);
    }

    pub fn toggle_composer_hands_free(&mut self) {
        self.sync_composer_voice_prefs();
        if self.voice.hands_free {
            self.voice.hands_free = false;
            self.composer_voice.voice_stopped = false;
            self.composer_voice.hands_free_muted = false;
            self.composer_voice.hands_free_paused_by_nav = false;
            self.composer_voice.hands_free_owner = None;
            self.composer_voice.hands_free_error = None;
            self.composer_voice.pending_send_at = None;
            self.composer_voice.queued_send = false;
            self.composer_voice.active_tts_gen =
                self.composer_voice.active_tts_gen.wrapping_add(1);
            self.composer_voice.active_tts_scope = None;
            self.composer_voice.active_tts_remaining.clear();
            let cur = self.current_voice_surface();
            self.composer_voice.tts_queues.remove(&cur);
            self.stop_composer_voice_session();
            watchman_engine::stop_speaking_now();
            self.sync_wake_word_standby();
            return;
        }
        let surf = self.current_voice_surface();
        self.voice.hands_free = true;
        self.voice.dictating = false;
        self.composer_voice.voice_stopped = false;
        self.composer_voice.hands_free_muted = false;
        self.composer_voice.hands_free_error = None;
        self.composer_voice.active_surface = surf.clone();
        self.composer_voice.hands_free_paused_by_nav = surf == VoiceScope::Other;
        self.composer_voice.hands_free_owner = (surf != VoiceScope::Other).then_some(surf.clone());
        self.composer_voice.hands_free_last_activity_at = self.composer_voice.clock_secs;
        self.composer_voice.pending_send_at = None;
        self.composer_voice.queued_send = false;
        if !self.composer_voice.hands_free_paused_by_nav {
            self.start_composer_voice_session(true);
            self.speak_hands_free_greeting(surf);
        }
        self.prewarm_hands_free_acknowledgements();
    }

    pub fn stop_composer_voice_session(&mut self) {
        if let Some(sess) = self.composer_voice.session.take() {
            sess.stop();
        }
        self.composer_voice.speaking = false;
        self.composer_voice.level = 0.0;
        self.composer_voice.pending_send_at = None;
        self.composer_voice.queued_send = false;
    }

    fn collect_voice_keep_words(&self) -> Vec<String> {
        let mut words: Vec<String> = vec![
            "go".into(),
            "send".into(),
            "send it".into(),
            "go ahead".into(),
            "submit".into(),
            "stop".into(),
            "start".into(),
            "quiet".into(),
            "be quiet".into(),
            "bye".into(),
            "clear".into(),
            "approve".into(),
            "deny".into(),
            "hey uma".into(),
            "uma".into(),
            "watchman".into(),
        ];
        let wn = self.agent_sec.voice_prefs.wake_name.trim().to_ascii_lowercase();
        if !wn.is_empty() && wn != "uma" {
            words.push(format!("hey {wn}"));
            words.push(wn);
        }
        for stored in self.voice_teach.personal_phrases.values() {
            for p in &stored.phrases {
                if !p.phrase.is_empty() {
                    words.push(p.phrase.clone());
                }
            }
        }
        words
    }

    fn start_composer_voice_session(&mut self, hands_free: bool) {
        self.start_composer_voice_session_inner(hands_free, false);
    }

    fn start_composer_voice_session_inner(&mut self, hands_free: bool, quiet_notice: bool) {
        self.stop_composer_voice_session();
        // Single-mic invariant: release any standalone Spatial Air-HUD mic before opening
        // the shared composer voice mic!
        self.stop_spatial_voice_listener();
        if let Some(wake) = self.composer_voice.wake_session.take() {
            wake.stop();
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };

        // Probe STT readiness asynchronously so the user knows immediately if models are downloading.
        let h_probe = handle.clone();
        std::thread::spawn(move || {
            let stt = watchman_engine::stt_status().ok();
            let stt_avail = stt
                .as_ref()
                .and_then(|v| v.get("available").and_then(|b| b.as_bool()))
                .unwrap_or(false);
            if !stt_avail {
                h_probe.update(move |s, _| {
                    s.push_notice(
                        NoticeKind::Info,
                        "Speech model downloading",
                        Some(
                            "Inmem is downloading the local speech model from incord.ai — check Settings › Local Models for progress."
                                .into(),
                        ),
                        Some("voice"),
                    );
                });
            }
        });

        let keep_words = self.collect_voice_keep_words();
        let wake_name = self.agent_sec.voice_prefs.wake_name.clone();
        let cmd_prompt = format!(
            "Stop. Start. Quiet. Sleep. Wake. Chat. Work. Dance. Repeat. Approve. Deny. Bye. Hey {}.",
            if wake_name.trim().is_empty() {
                "Uma"
            } else {
                wake_name.trim()
            }
        );
        let opts = LiveVoiceOptions {
            language: self.agent_sec.voice_prefs.language.clone(),
            prompt: ACTIVE_DICTATION_PROMPT.into(),
            command_prompt: cmd_prompt,
            cwd: self.active_workspace_cwd(),
            keep_words,
            wake_standby: false,
            commands_only: self.composer_voice.voice_stopped
                || self.composer_voice.hands_free_minimized
                || self.composer_voice.hands_free_paused_by_nav,
            noise_suppression: self.voice.noise_suppression,
            wake_name,
            wake_aliases: Vec::new(),
        };

        let on_event: Arc<dyn Fn(VoiceLiveEvent) + Send + Sync> = Arc::new(move |ev| match ev {
            VoiceLiveEvent::Level { level, speaking } => {
                handle.update_if(move |s, _| {
                    let changed = s.composer_voice.speaking != speaking
                        || (s.composer_voice.level - level).abs() > 0.05;
                    s.composer_voice.speaking = speaking;
                    s.composer_voice.level = level;
                    if s.phase7.minibar_open || s.phase7.air_menu_open {
                        s.phase7.air_voice_level.set(level);
                        s.phase7.air_voice_speaking = speaking;
                    }
                    changed
                });
            }
            VoiceLiveEvent::Transcript { text, short, .. } => {
                handle.update_if(move |s, tx| {
                    if s.phase7.air_menu_open {
                        s.handle_spatial_voice_command(&text, tx);
                    } else {
                        s.handle_composer_voice_transcript_with_meta(&text, short);
                    }
                    true
                });
            }
            VoiceLiveEvent::Error(err) => {
                handle.update_if(move |s, _| {
                    if s.voice.hands_free {
                        s.composer_voice.hands_free_error = Some(err.clone());
                    }
                    let now = s.composer_voice.clock_secs;
                    if now == 0.0 || (now - s.composer_voice.last_err_notice_secs) >= 6.0 {
                        s.composer_voice.last_err_notice_secs = now;
                        s.push_notice(
                            NoticeKind::Warning,
                            "Voice capture issue",
                            Some(err),
                            Some("voice"),
                        );
                    }
                    true
                });
            }
            VoiceLiveEvent::WakeDetected { .. } => {}
        });

        match LiveVoiceSession::start_with_events(opts, on_event) {
            Ok(session) => {
                if is_tts_speaking() {
                    session.set_tts_muted(true);
                }
                self.composer_voice.hands_free_error = None;
                self.composer_voice.session = Some(session);
                if !quiet_notice {
                    self.push_notice(
                        NoticeKind::Success,
                        if hands_free {
                            "Uma hands-free voice listening"
                        } else {
                            "Dictation listening"
                        },
                        Some(if hands_free {
                            "Speak naturally — say 'send' or 'go', or pause to dispatch automatically."
                                .into()
                        } else {
                            "Speak into your microphone; text will appear in the composer.".into()
                        }),
                        Some("voice"),
                    );
                }
            }
            Err(err) => {
                self.voice.dictating = false;
                self.voice.hands_free = false;
                self.composer_voice.hands_free_error = Some(err.clone());
                self.push_notice(
                    NoticeKind::Error,
                    "Microphone unavailable",
                    Some(err),
                    Some("voice"),
                );
                self.sync_wake_word_standby();
            }
        }
    }

    fn match_voice_command(&self, raw: &str) -> Option<&'static str> {
        let norm = normalise_voice_phrase(raw);
        if norm.is_empty() {
            return None;
        }
        if matches!(
            norm.as_str(),
            "clear" | "clear input" | "clear composer" | "clear draft"
        ) {
            return Some("clear");
        }
        // 1. Personal taught phrases (highest priority; approve/deny require explicit confirmation)
        for (cmd_id, stored) in &self.voice_teach.personal_phrases {
            let Some(def) = voice_command_def(cmd_id) else {
                continue;
            };
            if stored.phrases.iter().any(|entry| {
                entry.phrase == norm && (!def.confirmed_only || entry.confirmed)
            }) {
                return Some(def.id);
            }
        }
        // 2. Built-in 12 voice commands + "repeat" with accent normalization + NEAR_MATCH = 0.6 fuzzy match
        match_voice_command_fuzzy(raw)
    }

    pub fn handle_composer_voice_transcript(&mut self, spoken: &str) {
        self.handle_composer_voice_transcript_with_meta(spoken, false);
    }

    pub fn handle_composer_voice_transcript_with_meta(&mut self, spoken: &str, short: bool) {
        let raw = spoken.trim();
        if raw.is_empty() || is_non_speech(raw) {
            return;
        }
        if self.voice.hands_free && self.composer_voice.hands_free_muted {
            return;
        }

        // Text-based TTS echo rejection (`voiceEcho.ts`: ECHO_SHARE = 0.7, ECHO_AFTER_MS = 1200,
        // >= 40% content-word overlap partial bleed guard).
        if self.is_recent_voice_echo(raw) {
            watchman_engine::app_log_line(
                "voice.echo_dropped",
                &format!("chars={} reason=text_match", raw.len()),
            );
            return;
        }
        if self.is_in_tts_echo_window() {
            // Exact `heardOverTheVoice`: while TTS is speaking or within 1200ms after,
            // drop everything EXCEPT a genuine hands-free voice command not spoken by TTS.
            if !(self.voice.hands_free && self.match_voice_command(raw).is_some()) {
                watchman_engine::app_log_line(
                    "voice.echo_dropped",
                    &format!("chars={} reason=tts_window", raw.len()),
                );
                return;
            }
        }

        // Shared-mic MiniBar wake/menu shortcuts when MiniBar is open and Air Menu is closed.
        if self.phase7.minibar_open && !self.phase7.air_menu_open {
            let norm = normalise_voice_phrase(raw);
            if is_minibar_open_menu_phrase(&norm) {
                self.phase7.air_voice_last_transcript = raw.to_string();
                self.open_spatial_air_hud();
                return;
            }
            if matches!(norm.as_str(), "open watchman" | "watchman" | "restore") {
                self.phase7.air_voice_last_transcript = raw.to_string();
                self.restore_from_floating_bar();
                return;
            }
        }

        let on_other_page = self.current_voice_surface() == VoiceScope::Other
            || self.composer_voice.hands_free_paused_by_nav;
        self.composer_voice.last_transcript = raw.to_string();
        if self.phase7.minibar_open {
            self.phase7.air_voice_last_transcript = raw.to_string();
        }
        self.composer_voice.hands_free_last_activity_at = self.composer_voice.clock_secs;

        // Hands-free spoken confirmation for a Haru-held draft ("Should I send that, or clear it?")
        if !on_other_page && self.composer_voice.haru_hold_label.is_some() && !is_tts_speaking() {
            match haru_held_confirmation_action(raw) {
                Some("send") => {
                    self.send_haru_held_draft();
                    return;
                }
                Some("clear") => {
                    self.clear_haru_held_draft();
                    return;
                }
                _ => {}
            }
        }

        // Check all 12 voice commands + repeat (including personal taught phrases) BEFORE ambient filter!
        if let Some(cmd) = self.match_voice_command(raw) {
            match cmd {
                "quiet" => {
                    let was_dancing = self.composer_voice.hands_free_dancing;
                    self.composer_voice.hands_free_dancing = false;
                    watchman_engine::stop_speaking_now();
                    self.composer_voice.queued_send = false;
                    self.composer_voice.pending_send_at = None;
                    self.sync_mic_commands_only();
                    if was_dancing && self.voice.hands_free && !on_other_page {
                        let cur = self.current_voice_surface();
                        self.speak_reply_if_enabled_for(cur, "Okay, done dancing.");
                    }
                    return;
                }
                "stop" => {
                    let norm_heard = normalise_voice_phrase(raw);
                    let stop_dance_only = self.composer_voice.hands_free_dancing
                        && !self.composer_voice.voice_stopped
                        && matches!(norm_heard.as_str(), "stop" | "pause" | "hold on");
                    self.composer_voice.hands_free_dancing = false;
                    self.composer_voice.pending_send_at = None;
                    self.composer_voice.queued_send = false;
                    watchman_engine::stop_speaking_now();
                    if stop_dance_only {
                        self.sync_mic_commands_only();
                        if self.voice.hands_free && !on_other_page {
                            let cur = self.current_voice_surface();
                            self.speak_reply_if_enabled_for(cur, "Okay, done dancing.");
                        }
                        return;
                    }
                    self.composer_voice.voice_stopped = true;
                    self.sync_mic_commands_only();
                    if !on_other_page
                        && let Some(line) = voice_command_companion_line("stop")
                    {
                        let cur = self.current_voice_surface();
                        self.speak_reply_if_enabled_for(cur, line);
                    }
                    self.push_notice(NoticeKind::Info, "Voice paused (say 'start' to resume)", None, Some("voice"));
                    return;
                }
                "start" => {
                    self.composer_voice.voice_stopped = false;
                    self.composer_voice.hands_free_dancing = false;
                    self.sync_mic_commands_only();
                    if !on_other_page
                        && let Some(line) = voice_command_companion_line("start")
                    {
                        let cur = self.current_voice_surface();
                        self.speak_reply_if_enabled_for(cur, line);
                    }
                    self.push_notice(NoticeKind::Success, "Voice listening resumed", None, Some("voice"));
                    return;
                }
                "sleep" => {
                    self.composer_voice.hands_free_dancing = false;
                    self.composer_voice.hands_free_minimized = true;
                    self.sync_mic_commands_only();
                    if !on_other_page
                        && let Some(line) = voice_command_companion_line("sleep")
                    {
                        let cur = self.current_voice_surface();
                        self.speak_reply_if_enabled_for(cur, line);
                    }
                    self.push_notice(NoticeKind::Info, "Uma stepped away (say 'wake' to return)", None, Some("voice"));
                    return;
                }
                "wake" => {
                    self.composer_voice.hands_free_minimized = false;
                    self.composer_voice.voice_stopped = false;
                    self.composer_voice.hands_free_dancing = false;
                    self.sync_mic_commands_only();
                    if !on_other_page
                        && let Some(line) = voice_command_companion_line("wake")
                    {
                        let cur = self.current_voice_surface();
                        self.speak_reply_if_enabled_for(cur, line);
                    }
                    self.push_notice(NoticeKind::Success, "Uma is back", None, Some("voice"));
                    return;
                }
                "chat" => {
                    self.composer_voice.hands_free_dancing = false;
                    self.composer_voice.voice_stopped = false;
                    self.navigate(Page::Chat);
                    self.sync_mic_commands_only();
                    if let Some(line) = voice_command_companion_line("chat") {
                        self.speak_reply_if_enabled_for(VoiceScope::Chat, line);
                    }
                    return;
                }
                "work" => {
                    self.composer_voice.hands_free_dancing = false;
                    self.composer_voice.voice_stopped = false;
                    self.navigate(Page::Workspace);
                    self.sync_mic_commands_only();
                    let cur = self.current_voice_surface();
                    if cur != VoiceScope::Other
                        && let Some(line) = voice_command_companion_line("work")
                    {
                        self.speak_reply_if_enabled_for(cur, line);
                    }
                    return;
                }
                "dance" => {
                    if !self.voice.hands_free || on_other_page {
                        return;
                    }
                    self.composer_voice.hands_free_minimized = false;
                    self.composer_voice.voice_stopped = false;
                    self.composer_voice.hands_free_dancing = true;
                    self.composer_voice.pending_send_at = None;
                    self.composer_voice.queued_send = false;
                    watchman_engine::stop_speaking_now();
                    self.sync_mic_commands_only();
                    self.push_notice(NoticeKind::Info, "Dance mode (say 'stop' to finish)", None, Some("voice"));
                    return;
                }
                "repeat" => {
                    if on_other_page {
                        return;
                    }
                    let cur = self.current_voice_surface();
                    let last = self.composer_voice.last_spoken_reply.clone();
                    if !last.is_empty() {
                        self.speak_reply_if_enabled_for(cur, &last);
                    } else {
                        self.speak_reply_if_enabled_for(cur, "Nothing to repeat yet.");
                    }
                    return;
                }
                "bye" | "end" => {
                    self.voice.hands_free = false;
                    self.voice.dictating = false;
                    self.composer_voice.voice_stopped = false;
                    self.composer_voice.hands_free_muted = false;
                    self.composer_voice.hands_free_dancing = false;
                    self.composer_voice.hands_free_paused_by_nav = false;
                    self.composer_voice.hands_free_owner = None;
                    self.composer_voice.hands_free_error = None;
                    self.composer_voice.active_tts_gen =
                        self.composer_voice.active_tts_gen.wrapping_add(1);
                    self.composer_voice.active_tts_scope = None;
                    self.composer_voice.active_tts_remaining.clear();
                    let cur = self.current_voice_surface();
                    self.composer_voice.tts_queues.remove(&cur);
                    self.stop_composer_voice_session();
                    watchman_engine::stop_speaking_now();
                    self.sync_wake_word_standby();
                    self.push_notice(NoticeKind::Info, "Voice mode closed", None, Some("voice"));
                    return;
                }
                "clear" if !on_other_page => {
                    self.clear_haru_held_draft();
                    return;
                }
                "approve" | "deny" => {
                    if let Some(token) = self
                        .active_owner_cards()
                        .first()
                        .map(|c| c.token.clone())
                    {
                        let verb = if cmd == "approve" { "approve" } else { "dismiss" };
                        self.decide_floating_card_action(token, verb, String::new(), String::new());
                        self.push_notice(
                            NoticeKind::Success,
                            if cmd == "approve" { "Approved by voice" } else { "Denied by voice" },
                            None,
                            Some("voice"),
                        );
                        return;
                    }
                }
                _ => {}
            }
        }

        // Strict page-silence guard: on non-conversation pages, ONLY commands run (never dictate!)
        if on_other_page {
            return;
        }

        // While sleeping or stopped, allow waking by name ("Uma" / "Hey Uma [remainder]")
        if self.composer_voice.voice_stopped || self.composer_voice.hands_free_minimized {
            let wn = self.agent_sec.voice_prefs.wake_name.clone();
            if let Some((_, rem)) = match_wake_word_guarded(raw, &wn, &[], false) {
                self.composer_voice.voice_stopped = false;
                self.composer_voice.hands_free_minimized = false;
                self.composer_voice.hands_free_dancing = false;
                self.sync_mic_commands_only();
                if rem.trim().is_empty() {
                    if let Some(line) = voice_command_companion_line("wake") {
                        let cur = self.current_voice_surface();
                        self.speak_reply_if_enabled_for(cur, line);
                    }
                    return;
                }
                self.handle_composer_voice_transcript(&rem);
                return;
            }
            if self.composer_voice.voice_stopped {
                return;
            }
        }

        if self.composer_voice.hands_free_dancing {
            return;
        }

        // Post-STT noise gates (filler-only, short < 200ms clip, Hands-Free isolated lone-word,
        // and Haru Stage 0A ambient hallucination filter).
        if is_filler_only(raw) {
            watchman_engine::app_log_line(
                "voice.noise_dropped",
                &format!("reason=filler chars={}", raw.len()),
            );
            return;
        }
        let wn = self.agent_sec.voice_prefs.wake_name.clone();
        let is_wake_or_addr = is_direct_ai_address(raw, &wn)
            || match_wake_word_guarded(raw, &wn, &[], false).is_some();
        let is_cu = is_computer_use_prompt(raw);
        let is_send = is_send_word(raw);

        if short && !is_send && !is_wake_or_addr && !is_cu {
            watchman_engine::app_log_line(
                "voice.noise_dropped",
                &format!("reason=short_clip chars={}", raw.len()),
            );
            return;
        }

        if self.voice.hands_free && !self.composer_has_draft() {
            let norm = normalise_voice_phrase(raw);
            let wc = norm.split_whitespace().count();
            if wc > 0
                && wc <= 2
                && !is_send
                && !is_plain_answer(raw)
                && !is_wake_or_addr
                && !is_cu
                && !self.phase7.air_menu_open
            {
                watchman_engine::app_log_line(
                    "voice.noise_dropped",
                    &format!("reason=lone_word words={wc} chars={}", raw.len()),
                );
                return;
            }
        }

        // Haru ambient-noise hallucination filter
        if self.voice.haru_filter && is_ambient_stt_junk(raw) {
            return;
        }

        // One-shot "by the way ..." prefix routes as `/btw <question>` in Workspace sessions
        let effective_raw = if let Some(btw_q) = extract_btw_voice_prefix(raw) {
            if self.page == Page::Workspace {
                format!("/btw {btw_q}")
            } else {
                btw_q
            }
        } else {
            raw.to_string()
        };

        let (text_part, explicit_send) = if self.voice.hands_free && self.voice.spoken_send {
            strip_send_phrase(&effective_raw)
        } else {
            (effective_raw, false)
        };

        // When Hands-Free + Haru filter is ON with `auto_send == false`: run Stage 0A / Stage 2
        // fast-hold BEFORE appending so phone calls & room side-talk never pile up unchecked!
        if self.voice.hands_free
            && self.voice.haru_filter
            && !self.voice.auto_send
            && !explicit_send
            && !text_part.is_empty()
        {
            if is_ambient_stt_junk(&text_part) {
                return;
            }
            self.ensure_recent_user_turns_seeded();
            let fast_allowed = is_direct_ai_address(&text_part, &wn)
                || self.match_voice_command(&text_part).is_some()
                || is_computer_use_prompt(&text_part)
                || (!self.composer_voice.recent_user_turns.is_empty()
                    && is_short_in_context_reply(&text_part));
            if !fast_allowed {
                let overlap =
                    count_topic_overlap(&text_part, &self.composer_voice.recent_user_turns);
                let has_phone = has_phone_call_cue(&text_part);
                let has_side = has_side_conversation_cue(&text_part);
                let has_work = has_clear_ai_work_cue(&text_part);
                if (has_phone || has_side) && overlap == 0 && !has_work {
                    let label = if has_phone {
                        "Held — sounds like a phone call"
                    } else {
                        "Held — sounds like a side conversation"
                    };
                    watchman_engine::app_log_line(
                        "voice.haru",
                        &format!(
                            "manual.fast_hold reason={} chars={}",
                            if has_phone { "phone_call" } else { "side_conversation" },
                            text_part.len()
                        ),
                    );
                    let had_real_draft =
                        self.composer_has_draft() && self.composer_voice.haru_hold_label.is_none();
                    if had_real_draft {
                        // Protect the existing legitimate draft from phone/side-talk contamination.
                        return;
                    }
                    let already_held = self.composer_voice.haru_hold_label.is_some();
                    self.clear_active_composer_input();
                    match self.page {
                        Page::Chat => append_spoken_text(&mut self.chat_input, &text_part),
                        Page::Automations => {
                            append_spoken_text(&mut self.auto.proxy_chat.input, &text_part)
                        }
                        Page::Workspace if self.project_board.open => {
                            append_spoken_text(&mut self.project_board.input, &text_part)
                        }
                        _ => append_spoken_text(&mut self.session_input, &text_part),
                    }
                    if already_held {
                        self.composer_voice.haru_hold_label = Some(label.into());
                    } else {
                        self.hold_draft_with_haru(label);
                    }
                    return;
                }
            }
        }

        if !text_part.is_empty() {
            if self.composer_voice.haru_hold_label.is_some() {
                self.clear_haru_held_draft();
            }
            match self.page {
                Page::Chat => append_spoken_text(&mut self.chat_input, &text_part),
                Page::Automations => {
                    append_spoken_text(&mut self.auto.proxy_chat.input, &text_part)
                }
                Page::Workspace if self.project_board.open => {
                    append_spoken_text(&mut self.project_board.input, &text_part)
                }
                _ => append_spoken_text(&mut self.session_input, &text_part),
            }
        }

        if self.voice.hands_free && explicit_send {
            if is_tts_speaking() {
                self.composer_voice.queued_send = true;
                self.composer_voice.pending_send_at = None;
            } else {
                // Route spoken-send drafts through Haru instead of bypassing the filter!
                self.evaluate_and_dispatch_hands_free_autosend();
            }
        } else if self.voice.hands_free && self.voice.auto_send && self.composer_has_draft() {
            let base_delay = (self.voice.pause_ms.max(800) as f64) / 1000.0;
            let draft_ref = self.active_composer_draft();
            let extra = if self.voice.haru_filter {
                let (_, hold_ms, _) = assess_semantic_end_of_turn(&draft_ref);
                (hold_ms as f64) / 1000.0
            } else {
                0.0
            };
            self.composer_voice.haru_hold_label = None;
            self.composer_voice.pending_send_at =
                Some(self.composer_voice.clock_secs + base_delay + extra);
        }
    }
}

#[cfg(test)]
#[path = "composer_voice_tests.rs"]
mod spoken_notification_tests;
