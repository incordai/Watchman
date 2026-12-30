//! Reactive 1:1 Watchman startup loader gate (`index.html` `#boot-splash` + `engineGate.ts`).
//!
//! - Starts `dismissed: true` in `Default` so headless unit tests never block on localhost.
//! - When the real desktop app calls `start_boot_gate()`, shows the full-window `#boot-splash`,
//!   runs `ensure_all_backend_services()`, polls `engine-boot.json`, local model status,
//!   and all 11 `ready_paths` ONE AT A TIME until every model is downloaded & warmed and all
//!   11 APIs answer 200, then plays the 60-line green wave + `"All good"` hold + 180ms fade-out!

#![forbid(unsafe_code)]

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use watchman_engine::{
    BootModelInfo, BootProbeClient, default_ready_paths, evaluate_boot_snapshot,
    read_engine_boot_step,
};

use super::WatchmanState;

fn is_boot_model_settled(m: &BootModelInfo) -> bool {
    let optional_failed = m.id == "language"
        && (matches!(m.download_state.as_str(), "failed" | "low_disk" | "blocked")
            || m.warm_state.as_deref() == Some("failed"));
    if optional_failed {
        return true;
    }
    let downloaded = m.download_state == "ready"
        || (m.installed.as_deref().is_some_and(|s| !s.trim().is_empty())
            && m.download_state == "none");
    if !downloaded {
        return false;
    }
    if m.id == "text" {
        return true;
    }
    if m.restart_needed {
        return false;
    }
    matches!(m.warm_state.as_deref(), None | Some("warm") | Some("exempt"))
}

const EASE_STEP_SECS: f64 = 0.018;
const WAVE_TOTAL_SECS: f64 = 0.60; // 60 lines * 10ms (`WAVE_STEP_MS = 10`)
const ALL_GOOD_HOLD_SECS: f64 = 0.35; // `ALL_GOOD_MS = 350`
const FADE_OUT_SECS: f64 = 0.18;
const OVERDUE_SECS: u64 = 120;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum BootPhase {
    #[default]
    Dismissed,
    /// Spinning 112x112 Watchman turbine logo before any check progress is shown (`index.html`).
    Logo,
    /// 60-bar radial ring checking engine, models, and ready APIs (`engineGate.ts`).
    Checking,
    /// Smooth 1pt/18ms ease from current `shown_percent` up to 100% with `"All good"` before the wave (`easeTo(100)`).
    EaseTo100,
    /// Exact 60-bar clockwise emerald green wave (`10ms/bar` + 400ms bar retraction + 350ms `"All good"` hold).
    GreenWave,
    /// Smooth 180ms opacity fade-out revealing the hydrated workspace (`boot-splash-out`).
    FadeOut,
}

pub struct BootSplashState {
    pub phase: BootPhase,
    pub best_percent: u8,
    pub shown_percent: u8,
    pub status_text: String,
    pub overdue: bool,
    pub stopped: bool,
    pub setup_failed: bool,
    pub skip_model: Option<(String, String)>,
    /// Seconds elapsed in `GreenWave` (`0.0..=0.95`, or `< 0.0` before wave starts) for exact 10ms/bar + 400ms retraction.
    pub wave_elapsed: f32,
    /// Leading edge of bar pop-out animation (`0.0..=72.0`) so each newly lit bar grows `4x36 -> 6x54` over 400ms.
    pub lit_anim_pos: f32,
    pub opacity: f32, // 1.0 -> 0.0 during FadeOut
    pub anim_secs: f64,
    pub last_tick_secs: f64,
    pub ease_accum_secs: f64,
    pub phase_elapsed_secs: f64,
    pub hydrated: bool,
    pub skipped_models: Arc<Mutex<HashSet<String>>>,
    pub force_open: Arc<std::sync::atomic::AtomicBool>,
}

impl Default for BootSplashState {
    fn default() -> Self {
        Self {
            phase: BootPhase::Dismissed,
            best_percent: 100,
            shown_percent: 100,
            status_text: String::new(),
            overdue: false,
            stopped: false,
            setup_failed: false,
            skip_model: None,
            wave_elapsed: -1.0,
            lit_anim_pos: 72.0,
            opacity: 0.0,
            anim_secs: 0.0,
            last_tick_secs: 0.0,
            ease_accum_secs: 0.0,
            phase_elapsed_secs: 0.0,
            hydrated: false,
            skipped_models: Arc::new(Mutex::new(HashSet::new())),
            force_open: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        }
    }
}

impl BootSplashState {
    pub fn is_visible(&self) -> bool {
        self.phase != BootPhase::Dismissed
    }
}

impl WatchmanState {
    /// Starts the real 1:1 Watchman boot gate (`ensure_all_backend_services` + 11 `ready_paths` +
    /// local model download & warm verification) and hydrates the workspace once ready.
    pub fn start_boot_gate(&mut self) {
        let _ = watchman_engine::center_window_on_primary_monitor("Watchman");
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.boot.phase = BootPhase::Logo;
        self.boot.best_percent = 0;
        self.boot.shown_percent = 0;
        self.boot.status_text = "checking the memory engine… 1/19".into();
        self.boot.overdue = false;
        self.boot.stopped = false;
        self.boot.setup_failed = false;
        self.boot.skip_model = None;
        self.boot.wave_elapsed = -1.0;
        self.boot.lit_anim_pos = 0.0;
        self.boot.opacity = 1.0;
        self.boot.last_tick_secs = 0.0;
        self.boot.ease_accum_secs = 0.0;
        self.boot.phase_elapsed_secs = 0.0;
        self.boot.hydrated = false;
        self.boot.force_open.store(false, std::sync::atomic::Ordering::SeqCst);

        let skipped_shared = Arc::clone(&self.boot.skipped_models);
        let force_open = Arc::clone(&self.boot.force_open);

        let _ = rune::task::spawn("watchman-boot-gate", move || {
            let boot_started = Instant::now();
            // 1. Spawn all bundled backend services (`inmem` with setup-sources.json + 14 env vars,
            //    `inbrowse`, `inagent`, `incu`, `mailpit`) in parallel on a worker thread so the boot
            //    gate can immediately stream live `engine-boot.json` and download progress!
            let stage_state = Arc::new(Mutex::new(("checking".to_string(), String::new())));
            let st_boot = Arc::clone(&stage_state);
            std::thread::spawn(move || {
                if let Ok(mut g) = st_boot.lock() {
                    *g = ("preparing".into(), String::new());
                }
                let report = watchman_engine::ensure_all_backend_services();
                if let Ok(mut g) = st_boot.lock() {
                    if report.inmem_online {
                        *g = ("ready".into(), String::new());
                    } else {
                        *g = (
                            "error".into(),
                            "Could not start the local inmem memory engine.".into(),
                        );
                    }
                }
            });

            let all_ready_paths = default_ready_paths();
            let health_path = all_ready_paths
                .first()
                .cloned()
                .unwrap_or_else(|| format!("/{}/memory/health", watchman_engine::api_version()));
            let mut waiting: Vec<String> = all_ready_paths;
            let total_paths = waiting.len();
            let mut pre_health_overdue_start: Option<Instant> = None;
            let mut models_unread_since: Option<Instant> = None;
            let mut post_model_overdue_start: Option<Instant> = None;
            let mut first_round = true;
            let mut showed_progress = false;
            let mut restarted_for_search = false;
            let mut pending_skip_notice: Option<String> = None;
            let mut probe_client = BootProbeClient::new(650, 1_500);

            loop {
                if force_open.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }
                probe_client.refresh_token();

                // Step A: Probe health first if still waiting; otherwise probe models & remaining APIs one at a time.
                let health_still_waiting = waiting.iter().any(|p| p == &health_path);
                if health_still_waiting && probe_client.probe_health(&health_path) {
                    waiting.retain(|p| p != &health_path);
                }

                let health_ok = !waiting.iter().any(|p| p == &health_path);
                let boot_step = if health_ok {
                    None
                } else {
                    read_engine_boot_step()
                };
                let raw_models = if health_ok {
                    probe_client.fetch_models()
                } else {
                    None
                };

                let skipped = skipped_shared
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();

                let (stage, stage_msg) = stage_state
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_else(|_| ("starting".into(), String::new()));

                // Check whether models are settled before probing post-health APIs (exact `ready_window.rs` gate).
                let pre_eval = evaluate_boot_snapshot(
                    &waiting,
                    total_paths,
                    &stage,
                    &stage_msg,
                    boot_step.as_ref(),
                    raw_models.as_deref(),
                    &skipped,
                    false,
                    boot_started.elapsed().as_secs_f64(),
                );

                // If `search` finished installing and `inmem` asks for a restart to activate it,
                // do ONE clean automatic restart so the user never gets stuck on `search`!
                if pre_eval.restart_needed_for_search && !restarted_for_search {
                    restarted_for_search = true;
                    watchman_engine::app_log_line(
                        "boot.restart_for_search",
                        "restarting inmem to activate newly downloaded search model",
                    );
                    handle.update_if(|s, _| {
                        s.boot.status_text = "restarting memory engine to activate the search model…".into();
                        true
                    });
                    let _ = watchman_engine::restart_inmem_engine();
                    continue;
                }
                if let Some(ref note) = pre_eval.auto_skipped_notice {
                    pending_skip_notice = Some(note.clone());
                }

                let models_settled = health_ok
                    && !pre_eval.restart_needed_for_search
                    && pre_eval
                        .models
                        .as_ref()
                        .is_some_and(|list| list.iter().all(is_boot_model_settled));

                // Track how long `/models/status` stays unreadable once health is up so we can
                // surface "Open anyway" after OVERDUE_SECS instead of locking on the splash forever.
                if health_ok && raw_models.is_none() {
                    models_unread_since.get_or_insert_with(Instant::now);
                } else {
                    models_unread_since = None;
                }

                // Defer premature pre-health overdue while `inmem install` is actively preparing.
                if !health_ok && stage != "preparing" {
                    pre_health_overdue_start.get_or_insert_with(Instant::now);
                } else {
                    pre_health_overdue_start = None;
                }

                if models_settled {
                    if post_model_overdue_start.is_none() {
                        post_model_overdue_start = Some(Instant::now());
                    }
                    // Probe ONE API per step (or fast-sweep on first round if everything is already hot)
                    let ask_list = waiting.clone();
                    for path in ask_list {
                        if force_open.load(std::sync::atomic::Ordering::SeqCst) {
                            break;
                        }
                        if probe_client.probe_path(&path) {
                            waiting.retain(|p| p != &path);
                            if !first_round {
                                // Emit each API step individually so the radial ring ticks smoothly!
                                let step_snap = evaluate_boot_snapshot(
                                    &waiting,
                                    total_paths,
                                    &stage,
                                    &stage_msg,
                                    None,
                                    raw_models.as_deref(),
                                    &skipped,
                                    false,
                                    boot_started.elapsed().as_secs_f64(),
                                );
                                handle.update_if(move |s, _| {
                                    s.boot.best_percent = s.boot.best_percent.max(step_snap.percent);
                                    s.boot.status_text = step_snap.status_text;
                                    true
                                });
                            }
                        }
                    }
                }

                let overdue = post_model_overdue_start
                    .is_some_and(|t0| t0.elapsed() >= Duration::from_secs(OVERDUE_SECS))
                    || models_unread_since
                        .is_some_and(|t0| t0.elapsed() >= Duration::from_secs(OVERDUE_SECS))
                    || pre_health_overdue_start
                        .is_some_and(|t0| t0.elapsed() >= Duration::from_secs(OVERDUE_SECS));

                let snap = evaluate_boot_snapshot(
                    &waiting,
                    total_paths,
                    &stage,
                    &stage_msg,
                    boot_step.as_ref(),
                    raw_models.as_deref(),
                    &skipped,
                    overdue,
                    boot_started.elapsed().as_secs_f64(),
                );

                if snap.ready {
                    watchman_engine::app_log_line(
                        "boot.ready",
                        &format!(
                            "elapsed_ms={} showed_progress={showed_progress} first_round={first_round}",
                            boot_started.elapsed().as_millis()
                        ),
                    );
                    let play_wave = showed_progress || !first_round;
                    let skip_note = pending_skip_notice.take().or(snap.auto_skipped_notice);
                    handle.update_if(move |s, _| {
                        s.boot.best_percent = 100;
                        s.boot.overdue = false;
                        s.boot.stopped = false;
                        s.boot.skip_model = None;
                        s.boot.status_text = "All good".into();
                        if play_wave || s.boot.phase == BootPhase::Checking {
                            // Exact `engineGate.ts:842-845`: NEVER jump 50% -> 100%!
                            // First ease `shown_percent` up to 100% at 1pt/18ms with `"All good"`,
                            // THEN play the 60-bar emerald wave + retraction + 350ms hold!
                            s.boot.phase = if s.boot.shown_percent < 100 {
                                BootPhase::EaseTo100
                            } else {
                                BootPhase::GreenWave
                            };
                            s.boot.phase_elapsed_secs = 0.0;
                            s.boot.ease_accum_secs = 0.0;
                            if s.boot.phase == BootPhase::GreenWave {
                                s.boot.wave_elapsed = 0.0;
                            }
                            // Hydrate workspace in parallel during the green wave so the UI is ready
                            // the instant FadeOut reveals it (matches `main.tsx` Promise.all).
                            if !s.boot.hydrated {
                                s.boot.hydrated = true;
                                s.hydrate_after_boot();
                            }
                        } else {
                            // Already 100% ready on first instant check (only Logo was shown):
                            // hydrate and smoothly fade out the spinning Watchman logo (`main.tsx`).
                            s.boot.shown_percent = 100;
                            s.boot.phase = BootPhase::FadeOut;
                            s.boot.phase_elapsed_secs = 0.0;
                            if !s.boot.hydrated {
                                s.boot.hydrated = true;
                                s.hydrate_after_boot();
                            }
                        }
                        if let Some(detail) = skip_note {
                            s.push_notice(
                                watchman_kit::NoticeKind::Info,
                                "Local mini LLM skipped",
                                Some(detail),
                                Some("local-models"),
                            );
                        }
                        true
                    });
                    return;
                }

                showed_progress = true;
                first_round = false;
                let stage_failed = stage == "error";
                handle.update_if(move |s, _| {
                    if matches!(s.boot.phase, BootPhase::Logo | BootPhase::Checking) {
                        s.boot.phase = BootPhase::Checking;
                        s.boot.best_percent = s.boot.best_percent.max(snap.percent);
                        s.boot.status_text = snap.status_text;
                        s.boot.overdue = snap.overdue;
                        s.boot.stopped = snap.stopped;
                        s.boot.setup_failed = stage_failed;
                        s.boot.skip_model = snap.skip_model;
                    }
                    true
                });

                std::thread::sleep(Duration::from_millis(180));
            }

            // Force-opened by user ("Open anyway")
            handle.update_if(|s, _| {
                s.boot.phase = BootPhase::Dismissed;
                s.boot.opacity = 0.0;
                s.hydrate_after_boot();
                true
            });
        });
    }

    /// Hydrates all live workspace, board, automations, inbox, memory, agents, network, and
    /// UMA data off-thread immediately after boot so every badge and page is live before opening.
    /// Topic: live background sync
    pub fn hydrate_after_boot(&mut self) {
        self.refresh_engines();
        self.sync_project_groups_from_engine();
        self.refresh_http_host();
        self.refresh_local_models_settings();
        self.sync_research_at_boot();
        self.refresh_research_settings();
        self.refresh_uma_chat();
        self.refresh_usage();
        self.refresh_providers(false);
        self.refresh_account();
        self.refresh_automations();
        self.refresh_project_board_live();
        self.refresh_inbox_live();
        self.refresh_memory_dashboard();
        // Hydrate tool-records token-gain metrics at boot so the footer savings badge is live immediately.
        self.refresh_tool_records_projects_and_data();
        self.refresh_agents_company();
        self.refresh_network_teams_and_roster();
        self.recover_unfinished_orch_runs();
    }

    pub fn boot_restart_installation(&mut self) {
        let repair_engine = self.boot.setup_failed;
        self.boot.stopped = false;
        self.boot.setup_failed = false;
        self.boot.status_text = if repair_engine {
            "repairing and restarting the memory engine…".into()
        } else {
            "restarting model downloads…".into()
        };
        std::thread::spawn(move || {
            let _ = watchman_engine::write_setup_sources();
            if repair_engine {
                if watchman_engine::restart_inmem_engine().is_err() {
                    let _ = watchman_engine::ensure_inmem_running();
                }
                watchman_engine::run_inmem_setup_background();
            } else if watchman_engine::trigger_inmem_models_replan().is_err() {
                let _ = watchman_engine::restart_inmem_engine();
            }
        });
    }

    pub fn boot_skip_model(&mut self, id: String) {
        if let Ok(mut g) = self.boot.skipped_models.lock() {
            g.insert(id);
        }
        self.boot.skip_model = None;
    }

    pub fn boot_open_anyway(&mut self) {
        self.boot
            .force_open
            .store(true, std::sync::atomic::Ordering::SeqCst);
        self.boot.phase = BootPhase::Dismissed;
        self.boot.opacity = 0.0;
        self.hydrate_after_boot();
    }

    /// 60 FPS animation tick for `#boot-splash` (exact 1:1 `engineGate.ts` + `index.html`):
    /// - Uses frame-bounded `dt` (`<= 50ms`) so a slow frame or hydration stall can NEVER skip
    ///   `EaseTo100` or the 100% 60-bar emerald wave!
    /// - `Checking`: eases `shown_percent` toward `best_percent` at `1pt / 18ms` (`EASE_MS = 18`)
    /// - `EaseTo100`: finishes easing `shown_percent` -> `100%` at `1pt / 18ms` with `"All good"`
    /// - `GreenWave`: sweeps all 60 bars clockwise at `10ms/bar` (`600ms`), turning each bar
    ///   emerald green + retracting `6x54px -> 4x36px` over `400ms`, then holds `350ms` (`ALL_GOOD_MS`)
    /// - `FadeOut`: hydrates workspace and fades opacity `1.0 -> 0.0` over `180ms`
    pub fn tick_boot_splash(&mut self, now: f64) -> bool {
        if self.boot.phase == BootPhase::Dismissed {
            return false;
        }
        let dt = if self.boot.last_tick_secs > 0.0 {
            (now - self.boot.last_tick_secs).clamp(0.0, 0.10)
        } else {
            0.016
        };
        self.boot.last_tick_secs = now;
        self.boot.anim_secs = now;

        let target_lit = ((self.boot.shown_percent as f32 / 100.0) * 60.0).floor() + 12.0;
        if self.boot.lit_anim_pos < target_lit {
            self.boot.lit_anim_pos = (self.boot.lit_anim_pos + (dt as f32) * 32.0).min(target_lit);
        }

        match self.boot.phase {
            BootPhase::Logo => true,
            BootPhase::Checking => {
                if self.boot.shown_percent < self.boot.best_percent {
                    self.boot.ease_accum_secs += dt;
                    while self.boot.ease_accum_secs >= EASE_STEP_SECS
                        && self.boot.shown_percent < self.boot.best_percent
                    {
                        self.boot.ease_accum_secs -= EASE_STEP_SECS;
                        self.boot.shown_percent = self.boot.shown_percent.saturating_add(1);
                    }
                } else {
                    self.boot.ease_accum_secs = 0.0;
                }
                true
            }
            BootPhase::EaseTo100 => {
                self.boot.status_text = "All good".into();
                if self.boot.shown_percent < 100 {
                    self.boot.ease_accum_secs += dt;
                    while self.boot.ease_accum_secs >= EASE_STEP_SECS
                        && self.boot.shown_percent < 100
                    {
                        self.boot.ease_accum_secs -= EASE_STEP_SECS;
                        self.boot.shown_percent = self.boot.shown_percent.saturating_add(1);
                    }
                } else {
                    // Wait a tiny beat if the last few bars are still popping out, then fire the green wave!
                    self.boot.phase = BootPhase::GreenWave;
                    self.boot.phase_elapsed_secs = 0.0;
                    self.boot.wave_elapsed = 0.0;
                    self.boot.lit_anim_pos = 72.0;
                }
                true
            }
            BootPhase::GreenWave => {
                self.boot.shown_percent = 100;
                self.boot.status_text = "All good".into();
                self.boot.phase_elapsed_secs += dt;
                self.boot.wave_elapsed = self.boot.phase_elapsed_secs as f32;
                if self.boot.phase_elapsed_secs >= WAVE_TOTAL_SECS + ALL_GOOD_HOLD_SECS {
                    self.boot.phase = BootPhase::FadeOut;
                    self.boot.phase_elapsed_secs = 0.0;
                    if !self.boot.hydrated {
                        self.boot.hydrated = true;
                        self.hydrate_after_boot();
                    }
                }
                true
            }
            BootPhase::FadeOut => {
                self.boot.phase_elapsed_secs += dt;
                let frac = (self.boot.phase_elapsed_secs / FADE_OUT_SECS).clamp(0.0, 1.0) as f32;
                self.boot.opacity = 1.0 - frac;
                if frac >= 1.0 {
                    self.boot.phase = BootPhase::Dismissed;
                    self.boot.opacity = 0.0;
                }
                true
            }
            BootPhase::Dismissed => false,
        }
    }
}

#[cfg(test)]
mod boot_hydration_tests {
    use crate::state::WatchmanState;
    use watchman_engine::ProjectItem;

    /// Verifies `hydrate_after_boot` and `select_project` hydrate Project Board state even when
    /// the Project Board panel is closed so sidebar counts stay live without opening the page.
    /// Topic: tests
    #[test]
    fn hydrate_after_boot_and_project_switch_refresh_board_while_closed() {
        // Seed two projects with the Project Board panel closed.
        let mut st = WatchmanState::default();
        st.project_board.open = false;
        // Construct two realistic ProjectItem records without relying on Default.
        st.engine.projects = vec![
            ProjectItem {
                id: "alpha".into(),
                name: "Alpha".into(),
                path: r"D:\Projects\Alpha".into(),
                branch: "main".into(),
                branches: vec!["main".into()],
                additions: 0,
                deletions: 0,
                pinned: false,
            },
            ProjectItem {
                id: "beta".into(),
                name: "Beta".into(),
                path: r"D:\Projects\Beta".into(),
                branch: "main".into(),
                branches: vec!["main".into()],
                additions: 0,
                deletions: 0,
                pinned: false,
            },
        ];
        st.active_project = 0;

        // Post-boot hydration binds Project Board's loaded project even while Board is closed.
        st.hydrate_after_boot();
        assert_eq!(st.project_board.last_loaded_project, r"D:\Projects\Alpha");

        // Switching to Beta refreshes Project Board tracking immediately without opening Board.
        st.select_project(1);
        assert_eq!(st.project_board.last_loaded_project, r"D:\Projects\Beta");
        assert!(!st.project_board.open);
    }
}
