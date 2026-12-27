//! 1:1 Pure-Rust reactive state, `hang.live` Jelly Physics, Fit-All/Scroll Grid Layout,
//! live native Camera (`nokhwa`) + Screen/Window (`xcap`) capture -> `rune::Pixels` GPU textures,
//! single-mic `cpal` audio/VAD/recording bus, Uma Meeting Scribe + Auto-Notes, and
//! `live.incord.ai` Room Security & Guest Moderation control plane.

#![forbid(unsafe_code)]

use std::collections::HashMap;
use std::sync::Arc;

use rune::{Pixels, TextEdit};
use watchman_engine::app::{
    ACTIVE_DICTATION_PROMPT, LiveVoiceOptions, VoiceLiveEvent, has_clear_ai_work_cue,
    has_phone_call_cue, has_side_conversation_cue, is_ambient_stt_junk, is_direct_ai_address,
    is_filler_only, is_non_speech,
};
use watchman_engine::{
    DecodedMeetingReport, LiveCameraDevice, LiveCameraHandle, LiveFrameRgba, LiveMeetingSession,
    LiveMeetingUtterance, LiveRoomAudioMode, LiveRoomPolicySnapshot, LiveScreenSource,
    LiveVoiceSession, UmaMeetingVoiceMode, WatchmanLiveMode, capture_live_screen_rgba,
    cleanup_live_vision_temp_frames, copy_to_clipboard, current_unix_ms,
    decode_pcm16k_meeting_for_uma, fetch_live_room_policy, format_live_screen_source_label,
    format_recent_meeting_context, generate_live_secret, get_watchman_live_origin,
    is_addressed_to_uma, list_live_cameras, list_live_screen_sources, load_notes,
    request_live_room_join, resolve_moq_room_name, save_live_meeting_note,
    save_live_recording_wav, save_live_vision_temp_frame, send_live_speak_decision,
    stop_speaking_now, team_live_share_url, uma_live_share_url, update_live_room_security,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

// ═══════════════════════════════════════════════════════════════════════════
// 1. `hang.live` JELLY PHYSICS (`hangJellyPhysics.ts` 1:1 port)
// ═══════════════════════════════════════════════════════════════════════════

const SPRING_STIFFNESS: f32 = 0.24;
const SPRING_DAMPING: f32 = 0.74;
const ZOOM_DAMPING: f32 = 0.78;
const REST_EPSILON: f32 = 0.01;
const ZOOM_FALLOFF_DISTANCE: f32 = 0.70;
const ZOOM_DEFORM_STRENGTH: f32 = 0.34;
const DRAG_FALLOFF_DISTANCE: f32 = 0.58;
const DRAG_STRENGTH: f32 = 1.65;

#[derive(Clone, Debug)]
pub struct JellyDeform {
    pub drag_point_x: f32,
    pub drag_point_y: f32,
    pub pull_x: f32,
    pub pull_y: f32,
    pub recoil_x: f32,
    pub recoil_y: f32,
    pub zoom_deform: f32,
    pub zoom_center_x: f32,
    pub zoom_center_y: f32,
}

impl Default for JellyDeform {
    /// Initializes default Watchman Live video/audio stage state (closed, zero active meeting).
    ///
    /// Topic: notes spam isolation
    fn default() -> Self {
        Self {
            drag_point_x: 0.5,
            drag_point_y: 0.5,
            pull_x: 0.0,
            pull_y: 0.0,
            recoil_x: 0.0,
            recoil_y: 0.0,
            zoom_deform: 0.0,
            zoom_center_x: 0.5,
            zoom_center_y: 0.5,
        }
    }
}

impl JellyDeform {
    pub fn impulse_drag(&mut self, dx: f32, dy: f32, norm_x: f32, norm_y: f32) {
        self.drag_point_x = norm_x.clamp(0.0, 1.0);
        self.drag_point_y = norm_y.clamp(0.0, 1.0);
        self.pull_x = (self.pull_x * 0.55 + dx * 2.2).clamp(-140.0, 140.0);
        self.pull_y = (self.pull_y * 0.55 + dy * 2.2).clamp(-140.0, 140.0);
    }

    pub fn impulse_zoom(&mut self, delta: f32, norm_x: f32, norm_y: f32) {
        self.zoom_center_x = norm_x.clamp(0.0, 1.0);
        self.zoom_center_y = norm_y.clamp(0.0, 1.0);
        self.zoom_deform = (self.zoom_deform + delta).clamp(-1.6, 1.6);
    }

    pub fn step(&mut self, is_dragging: bool) {
        if is_dragging {
            self.pull_x *= 0.82;
            self.pull_y *= 0.82;
            self.recoil_x = 0.0;
            self.recoil_y = 0.0;
        } else {
            let ax = -self.pull_x * SPRING_STIFFNESS;
            let ay = -self.pull_y * SPRING_STIFFNESS;
            self.recoil_x = (self.recoil_x + ax) * SPRING_DAMPING;
            self.recoil_y = (self.recoil_y + ay) * SPRING_DAMPING;
            self.pull_x += self.recoil_x;
            self.pull_y += self.recoil_y;
            if self.pull_x.hypot(self.pull_y) < REST_EPSILON
                && self.recoil_x.hypot(self.recoil_y) < REST_EPSILON
            {
                self.pull_x = 0.0;
                self.pull_y = 0.0;
                self.recoil_x = 0.0;
                self.recoil_y = 0.0;
            }
        }
        self.zoom_deform = if self.zoom_deform.abs() > REST_EPSILON {
            self.zoom_deform * ZOOM_DAMPING
        } else {
            0.0
        };
    }

    pub fn is_active(&self) -> bool {
        self.pull_x.hypot(self.pull_y) > 0.45 || self.zoom_deform.abs() > 0.04
    }

    pub fn apply(&self, u: f32, v: f32, width: f32, height: f32) -> (f32, f32) {
        let mut vx = u;
        let mut vy = v;
        if self.zoom_deform.abs() > 0.001 {
            let fx = vx - self.zoom_center_x;
            let fy = vy - self.zoom_center_y;
            let dist = fx.hypot(fy);
            let falloff = 1.0 - smoothstep(0.0, ZOOM_FALLOFF_DISTANCE, dist);
            let k = self.zoom_deform * falloff * ZOOM_DEFORM_STRENGTH;
            vx += fx * k;
            vy += fy * k;
        }
        if self.pull_x.hypot(self.pull_y) > 0.001 {
            let dist = (vx - self.drag_point_x).hypot(vy - self.drag_point_y);
            let falloff = 1.0 - smoothstep(0.0, DRAG_FALLOFF_DISTANCE, dist);
            let max_dim = width.max(height).max(1.0);
            let lag = (falloff - 0.35) * DRAG_STRENGTH;
            vx += (self.pull_x / max_dim) * lag;
            vy += (self.pull_y / max_dim) * lag;
        }
        (vx * width, vy * height)
    }
}

fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0).max(1e-5)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. NON-OVERLAPPING GRID LAYOUT (`liveGridLayout.ts` 1:1 port)
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Copy, Debug)]
pub struct LiveTileRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Clone, Debug)]
pub struct LiveGridLayoutResult {
    pub slots: Vec<LiveTileRect>,
    pub max_scroll_y: f32,
    pub clamped_scroll_y: f32,
}

pub fn compute_live_grid_layout(
    count: usize,
    stage_w: f32,
    stage_h: f32,
    fit_all: bool,
    scroll_y: f32,
) -> LiveGridLayoutResult {
    if count == 0 {
        return LiveGridLayoutResult {
            slots: Vec::new(),
            max_scroll_y: 0.0,
            clamped_scroll_y: 0.0,
        };
    }
    let gap = 12.0;
    let pad_x = 14.0;
    let pad_top = 46.0;
    let pad_bottom = 60.0;
    let usable_w = (stage_w - pad_x * 2.0).max(160.0);
    let usable_h = (stage_h - pad_top - pad_bottom).max(150.0);

    let (cols, rows) = if fit_all {
        if count == 1 {
            (1, 1)
        } else if count == 2 {
            (2, 1)
        } else {
            let mut best = (1usize, count);
            let mut best_score = f32::NEG_INFINITY;
            for c in 1..=count {
                let r = count.div_ceil(c);
                let cw = usable_w / c as f32;
                let ch = usable_h / r as f32;
                if cw < 60.0 || ch < 60.0 {
                    continue;
                }
                let area = cw * ch;
                let aspect = cw / ch.max(1.0);
                let target = 1.33_f32;
                let pen = (aspect / target).max(target / aspect);
                let empty = (c * r - count) as f32;
                let score = area / (pen * (1.0 + empty * 0.12));
                if score > best_score {
                    best_score = score;
                    best = (c, r);
                }
            }
            best
        }
    } else {
        let c = if count == 1 {
            1
        } else if count <= 4 {
            2
        } else {
            3
        };
        (c, count.div_ceil(c))
    };

    let raw_cell_w = ((usable_w - gap * (cols.saturating_sub(1)) as f32) / cols as f32).max(100.0);
    let cell_w = if !fit_all && count == 1 {
        raw_cell_w.min((usable_h * 1.65).round())
    } else {
        raw_cell_w
    };
    let cell_h = if fit_all {
        ((usable_h - gap * (rows.saturating_sub(1)) as f32) / rows as f32).max(80.0)
    } else if count == 1 {
        usable_h
    } else {
        (cell_w * 0.68).clamp(150.0, usable_h)
    };
    let grid_h = rows as f32 * cell_h + rows.saturating_sub(1) as f32 * gap;
    let content_h = pad_top + grid_h + pad_bottom;
    let max_scroll_y = if fit_all {
        0.0
    } else {
        (content_h - stage_h).max(0.0)
    };
    let clamped_scroll_y = scroll_y.clamp(0.0, max_scroll_y);
    let origin_x = if !fit_all && count == 1 {
        pad_x + (usable_w - cell_w) * 0.5
    } else {
        pad_x
    };
    let origin_y = if max_scroll_y == 0.0 && grid_h < usable_h {
        pad_top + (usable_h - grid_h) * 0.5
    } else {
        pad_top
    };

    let slots = (0..count)
        .map(|i| {
            let col = i % cols;
            let row = i / cols;
            LiveTileRect {
                x: origin_x + col as f32 * (cell_w + gap),
                y: origin_y + row as f32 * (cell_h + gap) - clamped_scroll_y,
                w: cell_w,
                h: cell_h,
            }
        })
        .collect();
    LiveGridLayoutResult {
        slots,
        max_scroll_y,
        clamped_scroll_y,
    }
}

/// Finds which slot center is closest to `(px, py)` for drag-to-reorder (`liveGridLayout.ts`).
pub fn find_nearest_slot_index(slots: &[LiveTileRect], px: f32, py: f32) -> Option<usize> {
    let mut best_idx = None;
    let mut best_dist = f32::INFINITY;
    for (i, s) in slots.iter().enumerate() {
        let cx = s.x + s.w * 0.5;
        let cy = s.y + s.h * 0.5;
        let d = (px - cx).hypot(py - cy);
        if d < best_dist {
            best_dist = d;
            best_idx = Some(i);
        }
    }
    best_idx
}

/// Reorders a tile from `from_idx` to `to_idx` in place cleanly.
pub fn reorder_live_tiles<T>(items: &mut Vec<T>, from_idx: usize, to_idx: usize) {
    if from_idx == to_idx || from_idx >= items.len() || to_idx >= items.len() {
        return;
    }
    let moved = items.remove(from_idx);
    items.insert(to_idx, moved);
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. LIVE STAGE STATE
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum UmaBlobVisualState {
    #[default]
    Idle,
    Listening,
    Thinking,
    Speaking,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LiveTileKind {
    Uma,
    Local,
    Screen,
    Peer,
}

#[derive(Clone, Debug)]
pub struct LiveTile {
    pub id: String,
    pub label: String,
    pub kind: LiveTileKind,
    pub accent_rgb: [u8; 3],
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub volume: f32,
    pub deform: JellyDeform,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ScreenPickerTab {
    #[default]
    Window,
    Display,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LiveConnectionState {
    #[default]
    Idle,
    Connecting,
    Connected,
    Offline,
}

#[derive(Clone, Debug)]
pub struct LiveBubble {
    pub id: String,
    pub sender: String,
    pub text: String,
    pub expires_at_secs: f64,
}

#[derive(Clone, Debug)]
pub struct LiveStageChatEntry {
    pub id: String,
    pub sender: String,
    pub text: String,
    pub at_ms: i64,
}

pub struct WatchmanLiveState {
    pub open: bool,
    pub mode: WatchmanLiveMode,
    pub room_id: String,
    pub title: String,
    pub local_label: String,
    pub expanded: bool,
    pub fit_all: bool,
    pub anim_secs: f64,

    // Audio / Mic (`cpal` shared single-mic bus)
    pub mic_on: bool,
    pub mic_level: f32,
    pub mic_speaking: bool,
    pub voice_session: Option<LiveVoiceSession>,
    pub paused_composer_hands_free: bool,
    pub paused_composer_dictating: bool,

    // Native Webcam (`nokhwa` -> `rune::Pixels`)
    pub cam_on: bool,
    pub cam_handle: Option<LiveCameraHandle>,
    pub cam_pixels: Pixels,
    pub cam_has_frame: bool,
    pub cam_last_gen: u64,
    pub cam_devices: Vec<LiveCameraDevice>,
    pub selected_cam_idx: u32,
    pub cam_picker_open: bool,
    pub latest_cam_frame: Option<LiveFrameRgba>,

    // Native Screen / Window Share (`xcap` -> `rune::Pixels`)
    pub screen_on: bool,
    pub screen_source_id: String,
    pub screen_source_label: String,
    pub screen_pixels: Pixels,
    pub screen_has_frame: bool,
    pub screen_sources: Vec<LiveScreenSource>,
    pub screen_thumb_pixels: HashMap<String, Pixels>,
    pub screen_picker_open: bool,
    pub screen_picker_loading: bool,
    pub screen_picker_tab: ScreenPickerTab,
    pub latest_screen_frame: Option<LiveFrameRgba>,
    pub screen_poll_busy: bool,
    pub screen_last_poll_secs: f64,

    // Recording & Uma Meeting Decoder
    pub recording: bool,
    pub rec_started_ms: i64,
    pub rec_elapsed_ms: u64,
    pub decode_status: Option<String>,
    pub last_saved_recording: Option<String>,
    pub last_report: Option<DecodedMeetingReport>,

    // Uma Meeting Scribe & Modes (Talk / OnDemand / Silent)
    pub uma_voice_mode: UmaMeetingVoiceMode,
    pub meeting: Option<LiveMeetingSession>,
    pub meeting_notes_saved: usize,

    // Ephemeral hang.live-style in-stage chat bubbles
    pub chat_input: TextEdit,
    pub local_bubble: Option<LiveBubble>,
    pub uma_bubble: Option<LiveBubble>,
    pub remote_bubble: Option<LiveBubble>,
    pub stage_chat: Vec<LiveStageChatEntry>,

    // `live.incord.ai` Room Control Plane (Join Grant, Password Lock, Guest Moderation)
    pub room_origin: String,
    pub host_secret: String,
    pub host_token: String,
    pub conn_state: LiveConnectionState,
    pub policy: LiveRoomPolicySnapshot,
    pub security_panel_open: bool,
    pub room_password_input: TextEdit,
    pub security_saving: bool,
    pub copied_link: bool,
    pub copied_link_until_secs: f64,
    pub last_policy_poll_secs: f64,
    pub teammates: Vec<(String, String)>,

    // Spatial Tiles + Responsive Stage + Jelly Drag-to-Reorder + Scroll
    pub stage_w: f32,
    pub stage_h: f32,
    pub scroll_y: f32,
    pub max_scroll_y: f32,
    pub bg_scroll_dragging: bool,
    pub bg_scroll_start_y: f32,
    pub bg_scroll_start_val: f32,
    pub last_live_user_prompt: String,
    pub tiles: Vec<LiveTile>,
    pub dragging_tile_id: Option<String>,
    pub drag_offset: [f32; 2],
    pub drag_last: [f32; 2],
    pub media_error: Option<String>,
    pub transport: Option<watchman_engine::LiveRoomTransportHandle>,
}

impl Default for WatchmanLiveState {
    /// Initializes default Watchman Live video/audio stage state (closed, zero active meeting).
    ///
    /// Topic: notes spam isolation
    fn default() -> Self {
        Self {
            open: false,
            mode: WatchmanLiveMode::Uma,
            room_id: "uma-personal".into(),
            title: "Uma Live".into(),
            local_label: "You".into(),
            expanded: false,
            fit_all: false,
            anim_secs: 0.0,
            mic_on: false,
            mic_level: 0.0,
            mic_speaking: false,
            voice_session: None,
            paused_composer_hands_free: false,
            paused_composer_dictating: false,
            cam_on: false,
            cam_handle: None,
            cam_pixels: Pixels::new(),
            cam_has_frame: false,
            cam_last_gen: 0,
            cam_devices: Vec::new(),
            selected_cam_idx: 0,
            cam_picker_open: false,
            latest_cam_frame: None,
            screen_on: false,
            screen_source_id: "display:1".into(),
            screen_source_label: "Entire Screen".into(),
            screen_pixels: Pixels::new(),
            screen_has_frame: false,
            screen_sources: Vec::new(),
            screen_thumb_pixels: HashMap::new(),
            screen_picker_open: false,
            screen_picker_loading: false,
            screen_picker_tab: ScreenPickerTab::Window,
            latest_screen_frame: None,
            screen_poll_busy: false,
            screen_last_poll_secs: 0.0,
            recording: false,
            rec_started_ms: 0,
            rec_elapsed_ms: 0,
            decode_status: None,
            last_saved_recording: None,
            last_report: None,
            // Restore `WatchmanLiveState::default().uma_voice_mode` field name.
            uma_voice_mode: UmaMeetingVoiceMode::Talk,
            meeting: None,
            meeting_notes_saved: 0,
            chat_input: TextEdit::default(),
            local_bubble: None,
            uma_bubble: None,
            remote_bubble: None,
            stage_chat: Vec::new(),
            room_origin: get_watchman_live_origin(),
            host_secret: generate_live_secret(),
            host_token: generate_live_secret(),
            conn_state: LiveConnectionState::Idle,
            policy: LiveRoomPolicySnapshot::default(),
            security_panel_open: false,
            room_password_input: TextEdit::default(),
            security_saving: false,
            copied_link: false,
            copied_link_until_secs: 0.0,
            last_policy_poll_secs: 0.0,
            teammates: Vec::new(),
            stage_w: 760.0,
            stage_h: 372.0,
            scroll_y: 0.0,
            max_scroll_y: 0.0,
            bg_scroll_dragging: false,
            bg_scroll_start_y: 0.0,
            bg_scroll_start_val: 0.0,
            last_live_user_prompt: String::new(),
            tiles: Vec::new(),
            dragging_tile_id: None,
            drag_offset: [0.0, 0.0],
            drag_last: [0.0, 0.0],
            media_error: None,
            transport: None,
        }
    }
}

impl WatchmanLiveState {
    pub fn share_url(&self) -> String {
        match self.mode {
            WatchmanLiveMode::Team => team_live_share_url(&self.room_id, Some(&self.room_origin)),
            WatchmanLiveMode::Uma => uma_live_share_url(&self.room_id, Some(&self.room_origin)),
        }
    }

    pub fn moq_room_name(&self) -> String {
        resolve_moq_room_name(self.mode, &self.room_id)
    }

    pub fn uma_visual_state(&self, uma_busy: bool) -> UmaBlobVisualState {
        if uma_busy {
            UmaBlobVisualState::Thinking
        } else if self.uma_bubble.is_some() {
            UmaBlobVisualState::Speaking
        } else if self.mic_on {
            UmaBlobVisualState::Listening
        } else {
            UmaBlobVisualState::Idle
        }
    }

    pub fn sync_tiles(&mut self) {
        let mut desired: Vec<LiveTile> = Vec::new();
        if self.mode == WatchmanLiveMode::Uma {
            desired.push(LiveTile {
                id: "uma".into(),
                label: "Uma".into(),
                kind: LiveTileKind::Uma,
                accent_rgb: [224, 115, 74],
                x: 24.0,
                y: 54.0,
                w: 224.0,
                h: 224.0,
                volume: 0.16,
                deform: JellyDeform::default(),
            });
        }
        if self.screen_on {
            desired.push(LiveTile {
                id: "screen".into(),
                label: self.screen_source_label.clone(),
                kind: LiveTileKind::Screen,
                accent_rgb: [56, 189, 248],
                x: 266.0,
                y: 58.0,
                w: 260.0,
                h: 170.0,
                volume: 0.0,
                deform: JellyDeform::default(),
            });
        }
        desired.push(LiveTile {
            id: "local".into(),
            label: self.local_label.clone(),
            kind: LiveTileKind::Local,
            accent_rgb: [52, 211, 153],
            x: 300.0,
            y: 54.0,
            w: 256.0,
            h: 192.0,
            volume: 0.0,
            deform: JellyDeform::default(),
        });
        if self.mode == WatchmanLiveMode::Team {
            let palette: [[u8; 3]; 4] = [
                [96, 165, 250],
                [192, 132, 252],
                [245, 158, 11],
                [244, 114, 182],
            ];
            for (idx, (pid, plbl)) in self.teammates.iter().take(6).enumerate() {
                desired.push(LiveTile {
                    id: format!("peer:{pid}"),
                    label: plbl.clone(),
                    kind: LiveTileKind::Peer,
                    accent_rgb: palette[idx % palette.len()],
                    x: 40.0 + (idx % 3) as f32 * 220.0,
                    y: 260.0 + (idx / 3) as f32 * 168.0,
                    w: 204.0,
                    h: 158.0,
                    volume: 0.0,
                    deform: JellyDeform::default(),
                });
            }
        }

        // Preserve user's drag-swapped slot order for existing tiles, updating only labels,
        // and append any newly added tiles cleanly!
        let mut desired_map: HashMap<String, LiveTile> =
            desired.iter().cloned().map(|t| (t.id.clone(), t)).collect();
        let mut next: Vec<LiveTile> = Vec::with_capacity(desired.len());
        for mut old in self.tiles.drain(..) {
            if let Some(fresh) = desired_map.remove(&old.id) {
                old.label = fresh.label;
                next.push(old);
            }
        }
        let had_any = !next.is_empty();
        for fresh in desired {
            if let Some(t) = desired_map.remove(&fresh.id) {
                next.push(t);
            }
        }
        self.tiles = next;

        // Place tiles onto their initial non-overlapping grid slots immediately when opening
        let layout = compute_live_grid_layout(
            self.tiles.len(),
            self.stage_w.max(320.0),
            self.stage_h.max(220.0),
            self.fit_all,
            self.scroll_y,
        );
        self.max_scroll_y = layout.max_scroll_y;
        self.scroll_y = layout.clamped_scroll_y;
        if !had_any {
            for (tile, slot) in self.tiles.iter_mut().zip(layout.slots.iter()) {
                tile.x = slot.x;
                tile.y = slot.y;
                tile.w = slot.w;
                tile.h = slot.h;
            }
        }
    }

    pub fn stage_chat_context(&self) -> String {
        if self.stage_chat.is_empty() {
            return String::new();
        }
        let start = self.stage_chat.len().saturating_sub(15);
        let mut lines = vec![
            "EPHEMERAL LIVE STAGE CHAT (typed inside Watchman Live — you CAN read these directly):"
                .to_string(),
        ];
        for e in &self.stage_chat[start..] {
            lines.push(format!("- {}: {}", e.sender, e.text));
        }
        lines.join("\n")
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. WATCHMAN STATE LIVE ACTIONS
// ═══════════════════════════════════════════════════════════════════════════

impl WatchmanState {
    pub fn open_watchman_live(&mut self, mode: WatchmanLiveMode, room_id: String, title: String) {
        let local_name = self.profile.name_input.text.trim().to_string();
        let host_label = if local_name.is_empty() {
            "You".to_string()
        } else {
            local_name
        };
        self.live.open = true;
        self.live.mode = mode;
        self.live.room_id = room_id.clone();
        self.live.title = title.clone();
        self.live.local_label = host_label.clone();
        self.live.room_origin = get_watchman_live_origin();
        self.live.host_secret = generate_live_secret();
        self.live.host_token = generate_live_secret();
        self.live.media_error = None;
        self.live.decode_status = None;
        self.live.stage_chat.clear();
        self.live.local_bubble = None;
        self.live.uma_bubble = None;
        self.live.remote_bubble = None;
        self.live.uma_voice_mode = UmaMeetingVoiceMode::Talk;
        self.live.meeting = Some(LiveMeetingSession {
            note_id: format!("uma-meeting-{}", current_unix_ms()),
            room_id: room_id.clone(),
            mode,
            title: title.clone(),
            started_at_ms: current_unix_ms(),
            ended_at_ms: None,
            voice_mode: UmaMeetingVoiceMode::Talk,
            is_public: false,
            share_url: Some(self.live.share_url()),
            participants: vec![host_label],
            utterances: Vec::new(),
        });
        if mode == WatchmanLiveMode::Uma {
            self.uma.uma_live_on = true;
        }
        self.live.sync_tiles();

        // Connect REST control plane to `live.incord.ai` & probe OS cameras when running live
        self.live_connect_room_control();
        self.live_refresh_cameras();

        // Match old WatchmanLiveStage.tsx: entering Uma Live on desktop auto-starts the
        // selfie-mirrored webcam AND hands-free voice mic immediately!
        if self.app_handle.is_some() && mode == WatchmanLiveMode::Uma {
            self.pause_composer_mic_for_live();
            self.live_start_camera(self.live.selected_cam_idx);
            self.live_toggle_mic();
        }
    }

    fn pause_composer_mic_for_live(&mut self) {
        if self.composer_voice.session.is_some() {
            if self.voice.hands_free {
                self.live.paused_composer_hands_free = true;
            } else if self.voice.dictating {
                self.live.paused_composer_dictating = true;
            }
            self.stop_composer_voice_session();
        }
        if let Some(wake) = self.composer_voice.wake_session.take() {
            wake.stop();
        }
    }

    fn resume_composer_mic_after_live(&mut self) {
        let resume_hf = self.live.paused_composer_hands_free;
        let resume_dict = self.live.paused_composer_dictating;
        self.live.paused_composer_hands_free = false;
        self.live.paused_composer_dictating = false;
        if resume_hf && self.voice.hands_free {
            self.resume_composer_voice_from_live(true);
        } else if resume_dict && self.voice.dictating {
            self.resume_composer_voice_from_live(false);
        } else {
            self.sync_wake_word_standby();
        }
    }

    /// Closes Watchman Live cleanly, saving meeting notes ONLY if Live was open with utterances
    /// and clearing `self.live.meeting` so closed Live sessions never write notes later.
    ///
    /// Topic: notes spam isolation
    pub fn close_watchman_live(&mut self) {
        if let Some(mut tr) = self.live.transport.take() {
            tr.disconnect();
        }
        // Auto-save Meeting Note ONLY when Watchman Live was genuinely open with utterances,
        // then clear `self.live.meeting` so closed Live sessions can NEVER write notes later.
        if self.live.recording {
            self.live_toggle_recording();
        }
        if self.live.open
            && let Some(mut sess) = self.live.meeting.take()
            && !sess.utterances.is_empty()
        {
            sess.ended_at_ms = Some(current_unix_ms());
            let proj = self.active_workspace_cwd();
            if let Ok((saved, _)) = save_live_meeting_note(&sess, &proj, self.app_handle.is_some()) {
                self.host.notes = load_notes();
                self.push_notice(
                    NoticeKind::Success,
                    "Meeting notes saved",
                    Some(format!("Saved \"{}\" to Notes.", saved.title)),
                    Some("live"),
                );
            }
        } else {
            self.live.meeting = None;
        }
        if let Some(vs) = self.live.voice_session.take() {
            vs.stop();
        }
        if let Some(ch) = self.live.cam_handle.take() {
            ch.stop();
        }
        let _ = cleanup_live_vision_temp_frames();
        self.live.mic_on = false;
        self.live.mic_level = 0.0;
        self.live.cam_on = false;
        self.live.cam_has_frame = false;
        self.live.screen_on = false;
        self.live.screen_has_frame = false;
        self.live.screen_picker_open = false;
        self.live.cam_picker_open = false;
        self.live.security_panel_open = false;
        self.live.open = false;
        self.live.expanded = false;
        self.live.conn_state = LiveConnectionState::Idle;
        self.uma.uma_live_on = false;
        self.resume_composer_mic_after_live();
    }

    fn live_connect_room_control(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            self.live.conn_state = LiveConnectionState::Connected;
            return;
        };
        let origin = self.live.room_origin.clone();
        let room = self.live.moq_room_name();
        let secret = self.live.host_secret.clone();
        let host_token = self.live.host_token.clone();
        let audio_mode = self.live.policy.audio_mode;
        let local_name = self.live.local_label.clone();
        self.live.conn_state = LiveConnectionState::Connecting;
        std::thread::spawn(move || {
            let pol = update_live_room_security(&origin, &room, &host_token, None, false, Some(audio_mode)).ok();
            let join = request_live_room_join(&origin, &room, &secret, Some(&host_token));
            let transport = join.as_ref().ok().and_then(|g| {
                if g.relay.trim().is_empty() {
                    None
                } else {
                    watchman_engine::LiveRoomTransportHandle::connect(
                        &g.relay,
                        &room,
                        &g.token,
                        &local_name,
                    )
                    .ok()
                }
            });
            handle.update(move |s, _| {
                if let Some(p) = pol {
                    s.live.policy = p;
                }
                if let Some(tr) = transport {
                    s.live.transport = Some(tr);
                }
                s.live.conn_state = match join {
                    Ok(_) => LiveConnectionState::Connected,
                    Err(_) => LiveConnectionState::Offline,
                };
            });
        });
    }

    pub fn live_refresh_cameras(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let devs = list_live_cameras();
            handle.update(move |s, _| {
                s.live.cam_devices = devs;
            });
        });
    }

    pub fn live_toggle_mic(&mut self) {
        if self.live.mic_on {
            if let Some(vs) = self.live.voice_session.take() {
                vs.stop();
            }
            self.live.mic_on = false;
            self.live.mic_level = 0.0;
            self.live.mic_speaking = false;
            if !self.live.open {
                self.resume_composer_mic_after_live();
            }
            return;
        }
        // Single-mic guard: always pause composer voice / standby wake before opening Live cpal stream.
        self.pause_composer_mic_for_live();
        let Some(handle) = self.app_handle.clone() else {
            self.live.mic_on = true;
            return;
        };
        let h_ev = handle.clone();
        let opts = LiveVoiceOptions {
            language: self.agent_sec.voice_prefs.language.clone(),
            prompt: ACTIVE_DICTATION_PROMPT.into(),
            command_prompt: String::new(),
            cwd: self.active_workspace_cwd(),
            keep_words: Vec::new(),
            wake_standby: false,
            commands_only: false,
            noise_suppression: self.voice.noise_suppression,
            wake_name: self.agent_sec.voice_prefs.wake_name.clone(),
            wake_aliases: Vec::new(),
        };
        let on_event: Arc<dyn Fn(VoiceLiveEvent) + Send + Sync> = Arc::new(move |ev| match ev {
            VoiceLiveEvent::Level { level, speaking } => {
                h_ev.update(move |s, _| {
                    s.live.mic_level = level;
                    s.live.mic_speaking = speaking;
                });
            }
            VoiceLiveEvent::Transcript { text, .. } => {
                h_ev.update(move |s, _| {
                    s.live_handle_voice_transcript(text);
                });
            }
            VoiceLiveEvent::Error(err) => {
                watchman_engine::app_log_line("live.voice.err", &err);
            }
            VoiceLiveEvent::WakeDetected { .. } => {}
        });
        match LiveVoiceSession::start_with_events(opts, on_event) {
            Ok(session) => {
                if self.live.recording {
                    session.set_recording(true);
                }
                self.live.voice_session = Some(session);
                self.live.mic_on = true;
                self.live.media_error = None;
            }
            Err(e) => {
                self.live.media_error = Some(e);
            }
        }
    }

    pub fn live_toggle_camera(&mut self) {
        if self.live.cam_on {
            if let Some(ch) = self.live.cam_handle.take() {
                ch.stop();
            }
            self.live.cam_on = false;
            self.live.cam_has_frame = false;
            self.live.latest_cam_frame = None;
            self.live.cam_picker_open = false;
            return;
        }
        self.live_start_camera(self.live.selected_cam_idx);
    }

    pub fn live_start_camera(&mut self, index: u32) {
        if let Some(ch) = self.live.cam_handle.take() {
            ch.stop();
        }
        self.live.selected_cam_idx = index;
        if self.app_handle.is_none() {
            self.live.cam_on = true;
            return;
        }
        match LiveCameraHandle::start(index, 720) {
            Ok(ch) => {
                self.live.cam_handle = Some(ch);
                self.live.cam_on = true;
                self.live.cam_last_gen = 0;
                self.live.media_error = None;
            }
            Err(e) => {
                self.live.cam_on = false;
                self.live.media_error = Some(e);
            }
        }
    }

    pub fn live_toggle_screen_picker(&mut self) {
        if self.live.screen_on && !self.live.screen_picker_open {
            self.live_stop_screen_share();
            return;
        }
        self.live.screen_picker_open = !self.live.screen_picker_open;
        if self.live.screen_picker_open {
            self.live_refresh_screen_sources();
        }
    }

    pub fn live_refresh_screen_sources(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            if self.live.screen_sources.is_empty() {
                self.live.screen_sources.push(LiveScreenSource {
                    id: "display:1".into(),
                    kind: "display".into(),
                    app: "Entire Screen".into(),
                    title: "1920×1080".into(),
                    x: 0,
                    y: 0,
                    width: 1920,
                    height: 1080,
                    on_screen: true,
                    thumbnail: None,
                });
            }
            return;
        };
        self.live.screen_picker_loading = true;
        std::thread::spawn(move || {
            let sources = list_live_screen_sources(true);
            handle.update(move |s, _| {
                s.live.screen_picker_loading = false;
                s.live.screen_thumb_pixels.clear();
                for src in &sources {
                    if let Some(ref thumb) = src.thumbnail {
                        let px = Pixels::new();
                        px.set(thumb.width, thumb.height, thumb.rgba.clone());
                        s.live.screen_thumb_pixels.insert(src.id.clone(), px);
                    }
                }
                s.live.screen_sources = sources;
            });
        });
    }

    pub fn live_select_screen_source(&mut self, source_id: String) {
        let lbl = self
            .live
            .screen_sources
            .iter()
            .find(|s| s.id == source_id)
            .map(format_live_screen_source_label)
            .unwrap_or_else(|| "Shared Screen".into());
        self.live.screen_source_id = source_id;
        self.live.screen_source_label = lbl;
        self.live.screen_on = true;
        self.live.screen_picker_open = false;
        self.live.screen_last_poll_secs = 0.0;
        self.live.sync_tiles();
    }

    pub fn live_stop_screen_share(&mut self) {
        self.live.screen_on = false;
        self.live.screen_has_frame = false;
        self.live.latest_screen_frame = None;
        self.live.screen_picker_open = false;
        self.live.sync_tiles();
    }

    pub fn live_cycle_uma_voice_mode(&mut self) {
        let next = self.live.uma_voice_mode.next();
        self.live.uma_voice_mode = next;
        if let Some(ref mut m) = self.live.meeting {
            m.voice_mode = next;
        }
        if next == UmaMeetingVoiceMode::Silent {
            stop_speaking_now();
        }
        self.live.decode_status = Some(format!("Uma mode: {}", next.label()));
    }

    pub fn live_toggle_recording(&mut self) {
        if !self.live.recording {
            self.live.recording = true;
            self.live.rec_started_ms = current_unix_ms();
            self.live.rec_elapsed_ms = 0;
            self.live.decode_status = Some("Recording to Watchman Live folder…".into());
            if let Some(ref vs) = self.live.voice_session {
                vs.set_recording(true);
            } else if self.app_handle.is_some() {
                self.live_toggle_mic();
                if let Some(ref vs) = self.live.voice_session {
                    vs.set_recording(true);
                }
            }
            return;
        }

        // Stop recording, write WAV to `Videos/Watchman Live`, decode via `inmem` STT & save Note
        self.live.recording = false;
        let pcm = self
            .live
            .voice_session
            .as_ref()
            .map(|vs| vs.take_recorded_16k())
            .unwrap_or_default();
        let room_id = self.live.room_id.clone();
        let mode = self.live.mode;
        let started_ms = self.live.rec_started_ms;
        let speakers = self
            .live
            .meeting
            .as_ref()
            .map(|m| m.participants.clone())
            .unwrap_or_else(|| vec![self.live.local_label.clone()]);
        let meeting_snap = self.live.meeting.clone();
        let proj = self.active_workspace_cwd();

        let Some(handle) = self.app_handle.clone() else {
            self.live.decode_status = Some("Recording saved & decoded into Notes.".into());
            return;
        };
        self.live.decode_status = Some("Saving recording & decoding for Uma memory…".into());
        std::thread::spawn(move || {
            let saved_path = if !pcm.is_empty() {
                save_live_recording_wav(&pcm, &room_id, mode)
                    .ok()
                    .map(|p| p.to_string_lossy().into_owned())
            } else {
                None
            };
            let report = if !pcm.is_empty() {
                Some(decode_pcm16k_meeting_for_uma(
                    &pcm,
                    &room_id,
                    mode,
                    started_ms,
                    speakers,
                ))
            } else {
                None
            };
            if let Some(mut sess) = meeting_snap
                && !sess.utterances.is_empty()
            {
                sess.ended_at_ms = Some(current_unix_ms());
                let _ = save_live_meeting_note(&sess, &proj, true);
            }
            handle.update(move |s, _| {
                s.host.notes = load_notes();
                s.live.last_saved_recording = saved_path.clone();
                s.live.last_report = report;
                s.live.decode_status = Some(match saved_path {
                    Some(p) => format!("Saved & decoded: {p}"),
                    None => "Meeting notes saved to Watchman Notes & Uma memory.".into(),
                });
            });
        });
    }

    /// Records a live speech/chat utterance ONLY while Watchman Live (video/audio stage) is
    /// actively open; never creates or updates Live notes when no Live session is running.
    ///
    /// Topic: notes spam isolation
    pub fn live_record_utterance(&mut self, speaker: &str, text: &str) {
        if !self.live.open {
            return;
        }
        let clean = text.trim();
        if clean.is_empty() {
            return;
        }
        let who = if speaker.trim().is_empty() {
            "Participant"
        } else {
            speaker.trim()
        };
        if let Some(ref mut m) = self.live.meeting {
            if !m.participants.iter().any(|p| p == who) {
                m.participants.push(who.to_string());
            }
            m.utterances.push(LiveMeetingUtterance {
                at_ms: current_unix_ms(),
                speaker: who.to_string(),
                text: clean.to_string(),
            });
            let snap = m.clone();
            let proj = self.active_workspace_cwd();
            if save_live_meeting_note(&snap, &proj, false).is_ok() {
                self.live.meeting_notes_saved = snap.utterances.len();
                self.host.notes = load_notes();
            }
        }
    }

    pub fn live_submit_stage_chat(&mut self) {
        let msg = self.live.chat_input.text.trim().to_string();
        if msg.is_empty() {
            return;
        }
        self.live.chat_input = TextEdit::default();
        let id = format!("live-chat-{}", self.next_id);
        self.next_id += 1;
        let sender = self.live.local_label.clone();
        self.live.local_bubble = Some(LiveBubble {
            id: id.clone(),
            sender: sender.clone(),
            text: msg.clone(),
            expires_at_secs: self.live.anim_secs + 9.0,
        });
        self.live.stage_chat.push(LiveStageChatEntry {
            id,
            sender: sender.clone(),
            text: msg.clone(),
            at_ms: current_unix_ms(),
        });
        if self.live.stage_chat.len() > 40 {
            self.live.stage_chat.remove(0);
        }
        self.live_record_utterance(&format!("{sender} (live chat)"), &msg);

        // In Uma mode (Talk or OnDemand when addressed), send to Uma with live vision context!
        if self.live.mode == WatchmanLiveMode::Uma
            && (self.live.uma_voice_mode == UmaMeetingVoiceMode::Talk
                || (self.live.uma_voice_mode == UmaMeetingVoiceMode::OnDemand
                    && is_addressed_to_uma(&msg, &self.dna.soul_name.text)))
        {
            self.live_dispatch_uma_turn(msg);
        }
    }

    pub fn live_handle_voice_transcript(&mut self, transcript: String) {
        let clean = transcript.trim().to_string();
        if clean.is_empty() || !self.live.open || is_non_speech(&clean) {
            return;
        }
        // Drop ambient STT junk, filler-only breaths, and Watchman's own TTS echo BEFORE
        // recording into meeting notes or dispatching to Uma!
        if is_ambient_stt_junk(&clean) || is_filler_only(&clean) {
            watchman_engine::app_log_line(
                "live.voice.drop",
                &format!("reason=noise chars={}", clean.len()),
            );
            return;
        }
        if self.is_recent_voice_echo(&clean) || self.is_in_tts_echo_window() {
            watchman_engine::app_log_line(
                "live.voice.drop",
                &format!("reason=echo chars={}", clean.len()),
            );
            return;
        }
        let sender = self.live.local_label.clone();
        self.live_record_utterance(&sender, &clean);
        self.live.local_bubble = Some(LiveBubble {
            id: format!("live-voice-{}", self.next_id),
            sender,
            text: clean.clone(),
            expires_at_secs: self.live.anim_secs + 8.5,
        });
        self.next_id += 1;

        if self.live.mode != WatchmanLiveMode::Uma {
            return;
        }
        let addressed = is_addressed_to_uma(&clean, &self.dna.soul_name.text)
            || is_direct_ai_address(&clean, &self.agent_sec.voice_prefs.wake_name);
        match self.live.uma_voice_mode {
            UmaMeetingVoiceMode::Silent => {
                // STT & Notes only — Uma stays completely silent
            }
            UmaMeetingVoiceMode::OnDemand => {
                if addressed {
                    self.live_dispatch_uma_turn(clean);
                }
            }
            UmaMeetingVoiceMode::Talk => {
                // Haru phone-call & room side-talk guard before disturbing Uma in Live Talk mode
                if self.voice.haru_filter
                    && !addressed
                    && !has_clear_ai_work_cue(&clean)
                    && (has_phone_call_cue(&clean) || has_side_conversation_cue(&clean))
                {
                    watchman_engine::app_log_line(
                        "live.voice.haru_hold",
                        &format!("chars={}", clean.len()),
                    );
                    return;
                }
                self.live_dispatch_uma_turn(clean);
            }
        }
    }

    /// Captures live Camera (primary) + Shared Screen (secondary) JPEG snapshots & meeting context,
    /// attaches them to UMA Chat, and dispatches the turn cleanly.
    fn live_dispatch_uma_turn(&mut self, user_text: String) {
        // Save live camera & screen vision frames to temp vision folder & attach to chat turn
        let mut vision_notes = Vec::new();
        if self.live.cam_on
            && let Some(ref cam_frame) = self.live.latest_cam_frame
            && let Ok(jpeg) = cam_frame.to_jpeg_bytes(1024)
            && let Ok(path) = save_live_vision_temp_frame("live-camera-me.jpg", &jpeg)
        {
            let p_str = path.to_string_lossy().into_owned();
            self.uma.attachments.push(super::ComposerAttachment {
                id: format!("live-cam-{}", self.next_id),
                label: "Live Camera (me)".into(),
                path: p_str,
            });
            self.next_id += 1;
            vision_notes.push("Attached live camera snapshot (live-camera-me.jpg).".to_string());
        }
        if self.live.screen_on
            && let Some(ref scr_frame) = self.live.latest_screen_frame
            && let Ok(jpeg) = scr_frame.to_jpeg_bytes(1280)
            && let Ok(path) = save_live_vision_temp_frame("live-shared-screen.jpg", &jpeg)
        {
            let p_str = path.to_string_lossy().into_owned();
            self.uma.attachments.push(super::ComposerAttachment {
                id: format!("live-scr-{}", self.next_id),
                label: self.live.screen_source_label.clone(),
                path: p_str,
            });
            self.next_id += 1;
            vision_notes.push(format!(
                "Attached shared screen snapshot ({}).",
                self.live.screen_source_label
            ));
        }

        let mut parts = Vec::new();
        if let Some(ref sess) = self.live.meeting {
            let ctx = format_recent_meeting_context(sess, 20);
            if !ctx.is_empty() {
                parts.push(ctx);
            }
        }
        let stage_ctx = self.live.stage_chat_context();
        if !stage_ctx.is_empty() {
            parts.push(stage_ctx);
        }
        if !vision_notes.is_empty() {
            parts.push(vision_notes.join(" "));
        }
        self.live.last_live_user_prompt = user_text.clone();
        parts.push(user_text);
        self.chat_input = TextEdit::new(parts.join("\n\n"));
        self.send_chat();
    }

    // ── Spatial Drag-to-Reorder, Continuous Jelly Wobble & Wheel Scroll ──────

    pub fn live_on_stage_layout(&mut self, w: f32, h: f32) {
        if w < 100.0 || h < 100.0 {
            return;
        }
        let changed = (self.live.stage_w - w).abs() > 1.0 || (self.live.stage_h - h).abs() > 1.0;
        self.live.stage_w = w;
        self.live.stage_h = h;
        if changed && self.live.dragging_tile_id.is_none() {
            let layout = compute_live_grid_layout(
                self.live.tiles.len(),
                w,
                h,
                self.live.fit_all,
                self.live.scroll_y,
            );
            self.live.max_scroll_y = layout.max_scroll_y;
            self.live.scroll_y = layout.clamped_scroll_y;
            for (tile, slot) in self.live.tiles.iter_mut().zip(layout.slots.iter()) {
                tile.x = slot.x;
                tile.y = slot.y;
                tile.w = slot.w;
                tile.h = slot.h;
            }
        }
    }

    pub fn live_on_drag(&mut self, phase: rune::Phase, x: f32, y: f32) {
        match phase {
            rune::Phase::Down => {
                // Hit-test tiles back-to-front (topmost tile wins)
                let hit = self
                    .live
                    .tiles
                    .iter()
                    .rev()
                    .find(|t| x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h)
                    .map(|t| (t.id.clone(), t.kind, t.x, t.y));
                if let Some((tid, kind, tx, ty)) = hit {
                    if kind == LiveTileKind::Uma && self.live.uma_bubble.is_some() {
                        stop_speaking_now();
                        self.live.uma_bubble = None;
                    }
                    self.live.dragging_tile_id = Some(tid);
                    self.live.drag_offset = [x - tx, y - ty];
                    self.live.drag_last = [x, y];
                    self.live.bg_scroll_dragging = false;
                } else if !self.live.fit_all && self.live.max_scroll_y > 0.0 {
                    self.live.bg_scroll_dragging = true;
                    self.live.bg_scroll_start_y = y;
                    self.live.bg_scroll_start_val = self.live.scroll_y;
                }
            }
            rune::Phase::Move => {
                if self.live.bg_scroll_dragging {
                    let dy = self.live.bg_scroll_start_y - y;
                    self.live.scroll_y =
                        (self.live.bg_scroll_start_val + dy).clamp(0.0, self.live.max_scroll_y);
                    return;
                }
                let Some(drag_id) = self.live.dragging_tile_id.clone() else {
                    return;
                };
                let [ox, oy] = self.live.drag_offset;
                let dx = x - self.live.drag_last[0];
                let dy = y - self.live.drag_last[1];
                self.live.drag_last = [x, y];

                let mut dragged_center = None;
                if let Some(tile) = self.live.tiles.iter_mut().find(|t| t.id == drag_id) {
                    tile.x = x - ox;
                    tile.y = y - oy;
                    let norm_x = (ox / tile.w.max(1.0)).clamp(0.0, 1.0);
                    let norm_y = (oy / tile.h.max(1.0)).clamp(0.0, 1.0);
                    tile.deform.impulse_drag(dx, dy, norm_x, norm_y);
                    dragged_center = Some((tile.x + tile.w * 0.5, tile.y + tile.h * 0.5));
                }

                // Immediately swap slots when dragging over another tile's slot!
                if let Some((cx, cy)) = dragged_center {
                    let layout = compute_live_grid_layout(
                        self.live.tiles.len(),
                        self.live.stage_w.max(320.0),
                        self.live.stage_h.max(220.0),
                        self.live.fit_all,
                        self.live.scroll_y,
                    );
                    if let Some(from_idx) = self.live.tiles.iter().position(|t| t.id == drag_id)
                        && let Some(target_idx) = find_nearest_slot_index(&layout.slots, cx, cy)
                        && target_idx != from_idx
                    {
                        reorder_live_tiles(&mut self.live.tiles, from_idx, target_idx);
                    }
                }
            }
            rune::Phase::Up => {
                self.live.dragging_tile_id = None;
                self.live.bg_scroll_dragging = false;
            }
        }
    }

    pub fn live_on_wheel(&mut self, x: f32, y: f32, dy: f32) -> bool {
        if !self.live.fit_all && self.live.max_scroll_y > 0.0 {
            self.live.scroll_y = (self.live.scroll_y + dy).clamp(0.0, self.live.max_scroll_y);
            return true;
        }
        // When no scroll is needed, wheel impulses radial jelly bulge/pinch on hovered tile (hang.live!)
        if let Some(tile) = self
            .live
            .tiles
            .iter_mut()
            .rev()
            .find(|t| x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h)
        {
            let norm_x = ((x - tile.x) / tile.w.max(1.0)).clamp(0.0, 1.0);
            let norm_y = ((y - tile.y) / tile.h.max(1.0)).clamp(0.0, 1.0);
            let delta = (-dy * 0.008).clamp(-0.6, 0.6);
            tile.deform.impulse_zoom(delta, norm_x, norm_y);
            return true;
        }
        false
    }

    pub fn live_copy_share_link(&mut self) {
        let url = self.live.share_url();
        let url_bg = url.clone();
        std::thread::spawn(move || {
            let _ = copy_to_clipboard(&url_bg);
        });
        self.live.copied_link = true;
        self.live.copied_link_until_secs = self.live.anim_secs + 2.5;
        if let Some(ref mut m) = self.live.meeting {
            m.is_public = true;
            m.share_url = Some(url.clone());
            if m.voice_mode == UmaMeetingVoiceMode::Talk {
                m.voice_mode = UmaMeetingVoiceMode::OnDemand;
                self.live.uma_voice_mode = UmaMeetingVoiceMode::OnDemand;
            }
        }
        self.push_notice(
            NoticeKind::Success,
            "Live link copied",
            Some(url),
            Some("live"),
        );
    }

    pub fn live_set_room_password(&mut self, clear: bool) {
        let pw = self.live.room_password_input.text.trim().to_string();
        if !clear && pw.is_empty() {
            return;
        }
        if self.app_handle.is_none() {
            self.live.policy.password_protected = !clear;
            if !clear {
                self.live.room_password_input = TextEdit::default();
            }
            return;
        }
        let origin = self.live.room_origin.clone();
        let room = self.live.moq_room_name();
        let host_token = self.live.host_token.clone();
        let handle = self.app_handle.clone().unwrap();
        self.live.security_saving = true;
        std::thread::spawn(move || {
            let res = update_live_room_security(
                &origin,
                &room,
                &host_token,
                (!clear).then_some(pw.as_str()),
                clear,
                None,
            );
            handle.update(move |s, _| {
                s.live.security_saving = false;
                match res {
                    Ok(p) => {
                        s.live.policy = p;
                        s.live.room_password_input = TextEdit::default();
                    }
                    Err(e) => s.live.media_error = Some(e),
                }
            });
        });
    }

    pub fn live_set_audio_mode(&mut self, mode: LiveRoomAudioMode) {
        self.live.policy.audio_mode = mode;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let origin = self.live.room_origin.clone();
        let room = self.live.moq_room_name();
        let host_token = self.live.host_token.clone();
        self.live.security_saving = true;
        std::thread::spawn(move || {
            let res = update_live_room_security(&origin, &room, &host_token, None, false, Some(mode));
            handle.update(move |s, _| {
                s.live.security_saving = false;
                if let Ok(p) = res {
                    s.live.policy = p;
                }
            });
        });
    }

    pub fn live_send_speak_decision(
        &mut self,
        identity: Option<String>,
        allow: Option<bool>,
        dismiss: bool,
        mute_all: bool,
    ) {
        if self.app_handle.is_none() {
            if mute_all {
                self.live.policy.allowed_speakers.clear();
            } else if let Some(ref id) = identity {
                self.live.policy.speak_requests.retain(|r| &r.identity != id);
                if allow == Some(true) && !self.live.policy.allowed_speakers.contains(id) {
                    self.live.policy.allowed_speakers.push(id.clone());
                } else if allow == Some(false) {
                    self.live.policy.allowed_speakers.retain(|x| x != id);
                }
            }
            return;
        }
        let origin = self.live.room_origin.clone();
        let room = self.live.moq_room_name();
        let host_token = self.live.host_token.clone();
        let handle = self.app_handle.clone().unwrap();
        std::thread::spawn(move || {
            let res = send_live_speak_decision(
                &origin,
                &room,
                &host_token,
                identity.as_deref(),
                allow,
                dismiss,
                mute_all,
            );
            handle.update(move |s, _| {
                if let Ok(p) = res {
                    s.live.policy = p;
                }
            });
        });
    }

    /// 60 FPS Live Stage ticker called from `watchman_ui::poll`.
    pub fn poll_watchman_live(&mut self, now: f64) -> bool {
        if !self.live.open {
            return false;
        }
        self.live.anim_secs = now;

        // 1. Recompute non-overlapping grid slots, smoothly lerp non-dragged tiles (`0.28` factor),
        //    step hang.live underdamped jelly wobble springs, and update live audio ripple levels!
        let drag_id = self.live.dragging_tile_id.clone();
        let layout = compute_live_grid_layout(
            self.live.tiles.len(),
            self.live.stage_w.max(320.0),
            self.live.stage_h.max(220.0),
            self.live.fit_all,
            self.live.scroll_y,
        );
        self.live.max_scroll_y = layout.max_scroll_y;
        self.live.scroll_y = layout.clamped_scroll_y;

        let mic_lvl = if self.live.mic_on { self.live.mic_level } else { 0.0 };
        let uma_lvl = if self.uma.busy {
            0.35 + ((now * 4.5).sin() as f32).abs() * 0.25
        } else if self.live.uma_bubble.is_some() {
            0.45 + ((now * 6.0).sin() as f32).abs() * 0.35
        } else {
            0.14
        };
        for (idx, tile) in self.live.tiles.iter_mut().enumerate() {
            let is_drag = drag_id.as_deref() == Some(tile.id.as_str());
            if !is_drag
                && let Some(slot) = layout.slots.get(idx)
            {
                let dx = slot.x - tile.x;
                let dy = slot.y - tile.y;
                let dw = slot.w - tile.w;
                let dh = slot.h - tile.h;
                tile.x = if dx.abs() < 0.75 { slot.x } else { tile.x + dx * 0.28 };
                tile.y = if dy.abs() < 0.75 { slot.y } else { tile.y + dy * 0.28 };
                tile.w = if dw.abs() < 0.75 { slot.w } else { tile.w + dw * 0.28 };
                tile.h = if dh.abs() < 0.75 { slot.h } else { tile.h + dh * 0.28 };
            }
            tile.deform.step(is_drag);
            let target_vol = match tile.kind {
                LiveTileKind::Local => mic_lvl,
                LiveTileKind::Uma => uma_lvl,
                _ => 0.0,
            };
            tile.volume = tile.volume * 0.72 + target_vol * 0.28;
        }

        // 2. Upload latest webcam RGBA frame into `rune::Pixels` (zero-copy GPU update)
        if self.live.cam_on
            && let Some(ref cam) = self.live.cam_handle
        {
            if let Some(err) = cam.last_error() {
                self.live.media_error = Some(err);
            }
            let frame_gen = cam.generation();
            if frame_gen != self.live.cam_last_gen
                && let Some(frame) = cam.latest_frame()
            {
                self.live.cam_pixels.set(frame.width, frame.height, frame.rgba.clone());
                self.live.latest_cam_frame = Some(frame);
                self.live.cam_has_frame = true;
                self.live.cam_last_gen = frame_gen;
            }
        }

        // 3. Poll native screen/window capture every ~0.85s on background thread
        if self.live.screen_on
            && !self.live.screen_poll_busy
            && (self.live.screen_last_poll_secs == 0.0 || now - self.live.screen_last_poll_secs >= 0.85)
            && let Some(handle) = self.app_handle.clone()
        {
            self.live.screen_poll_busy = true;
            self.live.screen_last_poll_secs = now;
            let src_id = self.live.screen_source_id.clone();
            std::thread::spawn(move || {
                let res = capture_live_screen_rgba(&src_id, 960);
                handle.update(move |s, _| {
                    s.live.screen_poll_busy = false;
                    if let Ok(frame) = res {
                        s.live
                            .screen_pixels
                            .set(frame.width, frame.height, frame.rgba.clone());
                        s.live.latest_screen_frame = Some(frame);
                        s.live.screen_has_frame = true;
                    }
                });
            });
        }

        // 4. Poll `live.incord.ai` Room Policy every 2.5s for guest speak requests
        if self.live.conn_state == LiveConnectionState::Connected
            && (self.live.last_policy_poll_secs == 0.0 || now - self.live.last_policy_poll_secs >= 2.5)
            && let Some(handle) = self.app_handle.clone()
        {
            self.live.last_policy_poll_secs = now;
            let origin = self.live.room_origin.clone();
            let room = self.live.moq_room_name();
            let host_token = self.live.host_token.clone();
            std::thread::spawn(move || {
                if let Ok(pol) = fetch_live_room_policy(&origin, &room, &host_token) {
                    handle.update(move |s, _| {
                        s.live.policy = pol;
                    });
                }
            });
        }

        // 4b. Drain real WebSocket/MoQ multi-user live room transport events
        if let Some(events) = self.live.transport.as_ref().map(|tr| tr.poll_events()) {
            for ev in events {
                match ev {
                    watchman_engine::LiveTransportEvent::PeerJoined { peer_id, name } => {
                        if !self.live.teammates.iter().any(|(id, _)| id == &peer_id) {
                            self.live.teammates.push((peer_id, name));
                            self.live.sync_tiles();
                        }
                    }
                    watchman_engine::LiveTransportEvent::PeerLeft { peer_id } => {
                        self.live.teammates.retain(|(id, _)| id != &peer_id);
                        self.live.sync_tiles();
                    }
                    watchman_engine::LiveTransportEvent::PeerChat { name, text, .. } => {
                        let now_ms = current_unix_ms();
                        self.live.remote_bubble = Some(LiveBubble {
                            id: format!("peer-b-{now_ms}"),
                            sender: name.clone(),
                            text: text.clone(),
                            expires_at_secs: now + 7.0,
                        });
                        self.live.stage_chat.push(LiveStageChatEntry {
                            id: format!("peer-{now_ms}"),
                            sender: name,
                            text,
                            at_ms: now_ms,
                        });
                    }
                    _ => {}
                }
            }
        }

        // 5. Recording elapsed clock + bubble / copied-link auto-expiry
        if self.live.recording {
            self.live.rec_elapsed_ms = (current_unix_ms() - self.live.rec_started_ms).max(0) as u64;
        }
        if self.live.copied_link && now >= self.live.copied_link_until_secs {
            self.live.copied_link = false;
        }
        if self
            .live
            .local_bubble
            .as_ref()
            .is_some_and(|b| now >= b.expires_at_secs)
        {
            self.live.local_bubble = None;
        }
        if self
            .live
            .uma_bubble
            .as_ref()
            .is_some_and(|b| now >= b.expires_at_secs)
        {
            self.live.uma_bubble = None;
        }
        if self
            .live
            .remote_bubble
            .as_ref()
            .is_some_and(|b| now >= b.expires_at_secs)
        {
            self.live.remote_bubble = None;
        }

        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies that Watchman Live never creates or updates notes while closed, and
    /// closing a Live session clears `self.live.meeting` cleanly.
    ///
    /// Topic: tests
    #[test]
    fn closed_live_session_never_writes_spam_notes() {
        let mut s = WatchmanState::default();
        assert!(!s.live.open);
        s.live.meeting = Some(LiveMeetingSession {
            note_id: "uma-meeting-closed-guard".into(),
            mode: WatchmanLiveMode::Uma,
            room_id: "uma-closed".into(),
            title: "Uma Live".into(),
            started_at_ms: 1,
            ended_at_ms: None,
            participants: vec!["You".into()],
            utterances: Vec::new(),
            // Use exact `LiveMeetingSession` field types (`voice_mode`, `share_url`, `is_public`).
            voice_mode: UmaMeetingVoiceMode::Talk,
            share_url: None,
            is_public: false,
        });
        s.live_record_utterance("Uma", "Should not save while live is closed");
        assert_eq!(s.live.meeting_notes_saved, 0);
        assert!(s.live.meeting.as_ref().unwrap().utterances.is_empty());

        s.close_watchman_live();
        assert!(s.live.meeting.is_none());
    }
}
