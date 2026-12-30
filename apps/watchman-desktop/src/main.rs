//! Native Watchman desktop binary rendered directly on the GPU via Rune
//! with transparent Windows 11 Acrylic liquid-glass windowing (`WindowOptions::transparent(true)`
//! + `WindowBackdrop::Acrylic` + `rune/windows-system-material`).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![forbid(unsafe_code)]

use std::sync::Arc;

use rune::{App, AppSpec, ColorScheme, ImageCache, Titlebar, WindowBackdrop, WindowOptions};
use watchman_ui::{
    on_key, poll,
    shell::view,
    state::{Page, SettingsSection, WatchmanState},
};

mod os_hooks;
#[cfg(test)]
mod phase_tests;
#[cfg(test)]
mod phase_tests_ext;

// Build AppSpec using parsed launch options so `--single-panel` opens a focused 640x720 window.
fn build_spec(launch: os_hooks::DesktopLaunchOptions) -> AppSpec<WatchmanState> {
    AppSpec::<WatchmanState> {
        poll: Some(poll),
        on_key: Some(on_key),
        scenes: &[
            ("session-dark", |s| {
                s.appearance = ColorScheme::Dark;
                s.settings_open = false;
                s.page = Page::Workspace;
            }),
            ("session-light", |s| {
                s.appearance = ColorScheme::Light;
                s.settings_open = false;
                s.page = Page::Workspace;
            }),
            ("chat-dark", |s| {
                s.appearance = ColorScheme::Dark;
                s.settings_open = false;
                s.page = Page::Chat;
            }),
            ("inbox", |s| {
                s.appearance = ColorScheme::Dark;
                s.settings_open = false;
                s.page = Page::Inbox;
            }),
            ("settings-appearance", |s| {
                s.appearance = ColorScheme::Dark;
                s.open_settings(SettingsSection::Appearance);
            }),
            ("settings-general", |s| {
                s.appearance = ColorScheme::Dark;
                s.open_settings(SettingsSection::General);
            }),
            ("settings-providers", |s| {
                s.appearance = ColorScheme::Dark;
                s.open_settings(SettingsSection::Providers);
            }),
        ],
        fonts: watchman_ui::WATCHMAN_FONTS,
        families: watchman_ui::WATCHMAN_FAMILIES,
        ..AppSpec::new("Watchman", launch.window_size(), WatchmanState::default, view)
    }
}

/// Entry point for the native Rune GPU Watchman desktop application (single-instance lock,
/// `--single-panel` launch flag, transparent Acrylic window, and background runtime/SSE startup).
/// Topic: desktop launch
fn main() {
    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let loc = info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_default();
        watchman_ui::record_crash(&info.to_string(), &loc);
        watchman_ui::app_log_line("app.panic", &format!("{loc} {info}"));
        prev_hook(info);
    }));
    let ver = env!("CARGO_PKG_VERSION");
    if let Err(err) = watchman_ui::claim_instance_lock() {
        os_hooks::handle_single_instance_conflict(&err);
        return;
    }

    // Register Watchman's app/taskbar icon BEFORE creating the window so Windows taskbar & Alt+Tab use it.
    os_hooks::apply_desktop_taskbar_icon();
    let launch = os_hooks::parse_launch_flags(std::env::args());
    let init_boot = WatchmanState::default();
    let init_backdrop = if init_boot.body_glass { WindowBackdrop::Acrylic } else { WindowBackdrop::None };
    let app = App::new(build_spec(launch))
        .keep_running()
        .color_scheme(init_boot.appearance)
        .window_options(WindowOptions::default().transparent(true))
        .window_backdrop(init_backdrop)
        .titlebar(Titlebar::new(40.0).controls(false))
        .prewarm_effects(true)
        .compositor(watchman_ui::shell::blob_3d::Blob3dCompositor::new(0.0));

    let handle = app.handle();
    let ready_handle = handle.clone();
    let img_wake_handle = handle.clone();
    let bg_handle = handle.clone();
    app.init(move || WatchmanState {
        app_handle: Some(handle),
        rail_open: !launch.single_panel,
        ..WatchmanState::default()
    })
    .on_ready(move |_| {
        // Move slow disk/socket/SSE/tray startup off the main thread so the first frame paints immediately.
        let bg = bg_handle.clone();
        std::thread::spawn(move || {
            static RUNTIME_GUARDS: std::sync::OnceLock<(
                Option<watchman_ui::LocalRpcServer>,
                watchman_ui::SseHandle,
                watchman_ui::SseHandle,
            )> = std::sync::OnceLock::new();
            if let Some(prev) = watchman_ui::check_upgrade_stamp(ver) {
                watchman_ui::app_log_line("app.upgrade", &format!("{prev} -> {ver}"));
            }
            let _ = watchman_ui::write_install_stamp(ver);
            let rpc_port = std::env::var("WATCHMAN_RPC_PORT")
                .ok()
                .and_then(|s| s.parse::<u16>().ok())
                .unwrap_or(0);
            let rpc_server = watchman_ui::LocalRpcServer::start(rpc_port).ok().inspect(|srv| {
                watchman_ui::app_log_line(
                    "rpc.listen",
                    &format!("http://127.0.0.1:{}/rpc", srv.port),
                );
            });
            os_hooks::start_lan_phone_server_if_enabled();
            watchman_ui::app_log_line(
                "app.start",
                &format!("Watchman {ver} (pure Rust HTTP, 0 MCP)"),
            );
            let sse_owner_handle = bg.clone();
            let sse_owner = watchman_ui::start_owner_stream(move |msg| {
                watchman_ui::app_log_line("sse.owner", &format!("{} {}", msg.event, msg.data));
                let ev = msg.event;
                let detail = msg.data;
                sse_owner_handle.update_if(move |s, _| {
                    s.handle_owner_sse_event(&ev, &detail);
                    true
                });
            });
            let sse_notify_handle = bg.clone();
            let sse_notify = watchman_ui::start_notifications_stream(move |msg| {
                watchman_ui::app_log_line("sse.notify", &format!("{} {}", msg.event, msg.data));
                let ev = msg.event;
                let detail = msg.data;
                sse_notify_handle.update_if(move |s, _| {
                    s.handle_notify_sse_event(&ev, &detail);
                    true
                });
            });
            os_hooks::spawn_os_tray_and_hotkeys(bg);
            let _ = RUNTIME_GUARDS.set((rpc_server, sse_owner, sse_notify));
        });

        let wake = img_wake_handle.clone();
        let cache = ImageCache::new(Arc::new(move || {
            wake.update_if(|_, _| true);
        }));
        ready_handle.update_if(move |s, _| {
            s.init_project_image_cache(cache);
            s.hydrate_startup_background();
            s.bootstrap_engines();
            s.refresh_http_host();
            s.start_resource_monitor();
            s.restore_terminal_layout();
            true
        });
    })
    .run();
    let _ = watchman_ui::perform_clean_shutdown(watchman_ui::RunningWork::default(), true);
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Runtime};

    #[test]
    fn session_composer_popovers_work_end_to_end() {
        let mut rt = Runtime::new(
            WatchmanState::default(),
            view,
            (1360.0, 860.0),
            Env::new(true, 1.0),
        );
        rt.frame(0.0);
        assert_eq!(rt.state.page, Page::Workspace);
        assert!(rt.state.is_orchestration_active() && rt.state.has_mode(watchman_ui::state::MessageMode::Orchestrator));

        // 1. Open ComposerPlusMenu (+) and enable Plan mode
        let (x, y) = rt.find("comp-plus").expect("Plus menu trigger");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(rt.state.active_popover, Some(watchman_ui::state::SessionPopover::Plus));

        let (x, y) = rt.find("plus-mode-Plan").expect("Plan mode option");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.has_mode(watchman_ui::state::MessageMode::Plan));
        assert_eq!(rt.state.active_popover, None);

        // 2. Open Proxy Authority picker and select Proxy 2 (Auto-accept edits)
        let (x, y) = rt.find("comp-proxy").expect("Proxy picker trigger");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        let (x, y) = rt.find("proxy-lv-2").expect("Proxy level 2");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(rt.state.proxy_level, watchman_ui::state::ProxyLevel::AutoEdits);

        // 3. Open Voice hands-free options popover and toggle Auto-send
        let (x, y) = rt.find("comp-voice-opts").expect("Voice options trigger");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.voice.auto_send);
        let (x, y) = rt.find("vf-autosend").expect("Auto-send switch");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(!rt.state.voice.auto_send);

        // 4. Open ModelPicker flyout
        let (x, y) = rt.find("comp-model").expect("Model picker trigger");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(
            rt.state.active_popover,
            Some(watchman_ui::state::SessionPopover::Model)
        );
    }

    #[test]
    fn opens_watchman_settings_rail_and_switches_sections() {
        let mut rt = Runtime::new(
            WatchmanState::default(),
            view,
            (1360.0, 860.0),
            Env::new(true, 1.0),
        );
        rt.frame(0.0);
        assert!(!rt.state.settings_open);

        let (x, y) = rt.find("nav-settings").expect("nav-settings button");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.settings_open);
        assert_eq!(rt.state.settings_section, SettingsSection::General);

        let (x, y) = rt.find("set-sec-Appearance").expect("Appearance settings section");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(rt.state.settings_section, SettingsSection::Appearance);

        let (x, y) = rt.find("settings-back").expect("Settings Back button");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(!rt.state.settings_open);
    }

    #[test]
    fn appearance_window_transparency_toggle_updates_backdrop() {
        let mut state = WatchmanState::default();
        state.open_settings(SettingsSection::Appearance);
        let mut rt = Runtime::new(state, view, (1360.0, 1280.0), Env::new(true, 1.0));
        rt.frame(0.0);
        // 5 compact icon tabs (including Background 1:1 with Watchman) + built-in Ravi pet card + GitHub Pet Gallery launcher
        assert!(rt.find("appearance-tab-theme").is_some());
        assert!(rt.find("appearance-tab-color").is_some());
        assert!(rt.find("appearance-tab-translucency").is_some());
        assert!(rt.find("appearance-tab-background").is_some());
        assert!(rt.find("appearance-tab-layout").is_some());
        assert!(rt.find("pet-card-ravi").is_some());
        assert!(rt.find("pet-size-extra-large").is_some());
        assert!(rt.find("pet-gallery-open-btn").is_some());

        // Open GitHub Pet Gallery inline
        let (gx, gy) = rt.find("pet-gallery-open-btn").expect("GitHub gallery button");
        rt.pointer_down(gx, gy);
        rt.pointer_up(gx, gy);
        rt.frame(0.016);
        assert!(rt.find("pet-github-gallery").is_some());
        assert!(rt.find("pet-gallery-update-btn").is_some());

        // Switch to Color tab and verify unified Neumorphism Soft sliders
        let (cx, cy) = rt.find("appearance-tab-color").expect("Color tab");
        rt.pointer_down(cx, cy);
        rt.pointer_up(cx, cy);
        rt.frame(0.016);
        assert!(rt.find("sl-hue").is_some());
        assert!(rt.find("sl-hue-neu-well").is_some());
        assert!(rt.find("sl-sat-neu-well").is_some());
        assert!(rt.find("sl-light-neu-well").is_some());

        // Switch to Translucency tab & test live Acrylic backdrop toggle
        rt.update(|s, _| {
            s.body_glass = true;
            s.backdrop = WindowBackdrop::Acrylic;
        });
        let (tx, ty) = rt.find("appearance-tab-translucency").expect("Translucency tab");
        rt.pointer_down(tx, ty);
        rt.pointer_up(tx, ty);
        rt.frame(0.016);
        assert!(rt.state.body_glass);
        assert_eq!(rt.state.backdrop, WindowBackdrop::Acrylic);

        let (x, y) = rt.find("sw-body-glass").expect("Window transparency switch");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(!rt.state.body_glass);
        assert_eq!(rt.state.backdrop, WindowBackdrop::None);

        let (x2, y2) = rt.find("sw-body-glass").expect("Window transparency switch on");
        rt.pointer_down(x2, y2);
        rt.pointer_up(x2, y2);
        rt.frame(0.016);
        assert!(rt.state.body_glass);
        assert_eq!(rt.state.backdrop, WindowBackdrop::Acrylic);

        // Switch to Layout tab
        let (lx, ly) = rt.find("appearance-tab-layout").expect("Layout tab");
        rt.pointer_down(lx, ly);
        rt.pointer_up(lx, ly);
        rt.frame(0.016);
        assert!(rt.find("rail-compact").is_some());
        assert!(rt.find("appearance-ui-scale-btn").is_some());
    }

    #[test]
    fn footer_shows_page_specific_controls_and_full_width_metrics() {
        let state = WatchmanState {
            resources: Some(watchman_ui::SystemResources {
                cpu_percent: 24, gpu_percent: Some(12), memory_percent: Some(58),
                free_memory_bytes: Some(14 * 1024 * 1024 * 1024),
                total_memory_bytes: Some(32 * 1024 * 1024 * 1024), cpu_cores: 16,
            }),
            ..Default::default()
        };
        let mut rt = Runtime::new(state, view, (1360.0, 860.0), Env::new(true, 1.0));
        rt.frame(0.0);

        // 1. Session page: AI usage + Social + Privacy mask on left; Power system monitor + Tasks + Terminal on right
        assert!(rt.find("footer-usage-chip").is_some());
        assert!(rt.find("footer-social-links").is_some());
        assert!(rt.find("footer-mask").is_some());
        assert!(rt.find("footer-resource-meter").is_some());
        assert!(rt.find("footer-tasks").is_some());
        assert!(rt.find("footer-terminal").is_some());

        // Verify Show/Hide privacy mask moved cleanly right after the social icons on the left
        let (sx, _) = rt.find("footer-social-links").expect("social links");
        let (mx, _) = rt.find("footer-mask").expect("privacy mask");
        let (px, py) = rt.find("footer-resource-meter").expect("power resource meter");
        assert!(
            mx > sx && mx < 600.0 && px > 1000.0,
            "expected footer-mask ({mx}) right after social ({sx}) and power icon ({px}) on right"
        );

        // Verify clicking the liquid water-fill Power icon opens the IMS System Monitor popover
        rt.pointer_down(px, py);
        rt.pointer_up(px, py);
        rt.frame(0.016);
        assert!(rt.find("sys-meter-popover").is_some());
        assert!(rt.find("sys-gauge-cpu").is_some());
        assert!(rt.find("sys-gauge-gpu").is_some());
        assert!(rt.find("sys-gauge-ram").is_some());
        assert!(rt.find("sys-slider-cpu").is_some());
        rt.pointer_down(px, py);
        rt.pointer_up(px, py);
        rt.frame(0.016);

        // Verify Usage popover mounts Refresh cleanly inside the 320px popup (no overflow!)
        let (x, y) = rt.find("footer-usage-chip").expect("usage chip");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        let (rx, _ry) = rt.find("usage-pop-refresh").expect("refresh inside usage popover");
        assert!(rx < 350.0, "refresh icon overflowed outside usage popover: rx={rx}");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);

        // 2. Chat page (via left ProjectRail nav-chat): AI usage + Social + Resource meter + Terminal (no Tasks)
        let (x, y) = rt.find("nav-chat").expect("Chat rail nav");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(rt.state.page, Page::Chat);
        assert!(rt.find("footer-usage-chip").is_some());
        assert!(rt.find("footer-social-links").is_some());
        assert!(rt.find("footer-resource-meter").is_some());
        assert!(rt.find("footer-tasks").is_none());
        assert!(rt.find("footer-terminal").is_some());

        // 3. Inbox page (via left ProjectRail nav-inbox): Social + Resource meter ONLY
        let (x, y) = rt.find("nav-inbox").expect("Inbox rail nav");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(rt.state.page, Page::Inbox);
        assert!(rt.find("footer-usage-chip").is_none());
        assert!(rt.find("footer-social-links").is_some());
        assert!(rt.find("footer-resource-meter").is_some());
        assert!(rt.find("footer-tasks").is_none());
        assert!(rt.find("footer-terminal").is_none());
    }

    #[test]
    fn providers_page_switches_all_four_tabs_and_controls() {
        let mut rt = Runtime::new(
            WatchmanState::default(),
            view,
            (1360.0, 860.0),
            Env::new(true, 1.0),
        );
        rt.frame(0.0);

        // Open Settings -> Providers via real clicks
        let (x, y) = rt.find("nav-settings").expect("Settings button");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.settings_open);

        let (x, y) = rt.find("set-sec-Providers").expect("Providers nav item");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(rt.state.settings_section, SettingsSection::Providers);

        // Tab 1: Accounts
        assert!(rt.find("prov-tab-accounts-body").is_some());
        assert!(rt.find("prov-acc-section-claude").is_some());
        assert!(rt.find("prov-acc-section-codex").is_some());
        assert!(rt.find("prov-acc-section-antigravity").is_some());

        // Verify real Sign in buttons exist on default subscription accounts
        assert!(rt.find("acc-signin-codex-default").is_some());
        assert!(rt.find("acc-signin-claude-default").is_some());

        // Open Add Account form for Codex and verify Subscription + API key field
        let (x, y) = rt.find("prov-add-acc-codex").expect("Add Codex account");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("acc-label-input").is_some());
        assert!(rt.find("acc-auth-sub").is_some());
        let (x, y) = rt.find("acc-auth-key").expect("API key auth toggle");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("acc-apikey-input").is_some());

        // Tab 2: CLIs
        let (x, y) = rt.find("prov-tab-clis").expect("CLIs tab");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("prov-tab-clis-body").is_some());
        assert!(rt.find("cli-row-claude").is_some());
        assert!(rt.find("cli-row-codex").is_some());
        assert!(rt.find("cli-row-antigravity").is_some());
        assert!(rt.find("cli-bin-btn-claude").is_some());

        // Open Claude CLI binary path popover
        let (x, y) = rt.find("cli-bin-btn-claude").expect("Claude binary folder icon");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("cli-bin-edit-claude").is_some());

        // Tab 3: Keys
        let (x, y) = rt.find("prov-tab-keys").expect("Keys tab");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("prov-tab-keys-body").is_some());
        assert!(rt.find("pool-key-input").is_some());
        assert!(rt.find("pool-add-btn").is_some());
        assert!(rt.find("cat-mod-llm").is_some());
        assert!(rt.find("cat-mod-voice").is_some());
        assert!(rt.find("cat-mod-image").is_some());
        assert!(rt.find("cat-mod-video").is_some());
        assert!(rt.find("csvc-add-btn").is_some());

        // Tab 4: Hooks
        let (x, y) = rt.find("prov-tab-hooks").expect("Hooks tab");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("prov-tab-hooks-body").is_some());
        assert!(rt.find("prov-claude-hooks-sw").is_some());
    }

    #[test]
    fn selectors_render_non_empty_visible_lists() {
        let mut st = WatchmanState::default();
        st.engine.inmem.online = true;
        st.engine.agents = vec![watchman_ui::AgentProviderInfo {
            name: "codex".into(),
            label: "Codex".into(),
            installed: true,
            is_api: false,
            models: vec![
                watchman_ui::AgentModelInfo {
                    value: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                    ..Default::default()
                },
                watchman_ui::AgentModelInfo {
                    value: "gpt-5.3-codex".into(),
                    label: "GPT-5.3 Codex".into(),
                    ..Default::default()
                },
            ],
        }];
        let mut rt = Runtime::new(st, view, (1360.0, 860.0), Env::new(true, 1.0));
        rt.frame(0.0);

        // 1. Model selector popover renders provider rail and model rows
        let (x, y) = rt.find("comp-model").expect("comp-model trigger");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(
            rt.state.active_popover,
            Some(watchman_ui::state::SessionPopover::Model)
        );
        assert!(rt.find("prov-codex").is_some());
        assert!(rt.find("model-row-codex-gpt-5.4").is_some());
        assert!(rt.find("model-row-codex-gpt-5.3-codex").is_some());

        // 2. Providers -> Keys dropdown (`pool-prov-dd`) renders provider list
        let (x, y) = rt.find("nav-settings").expect("nav-settings");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        let (x, y) = rt.find("set-sec-Providers").expect("set-sec-Providers");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        let (x, y) = rt.find("prov-tab-keys").expect("prov-tab-keys");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        let (x, y) = rt.find("pool-prov-dd-btn").expect("pool-prov-dd-btn");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.providers.pool_provider_dd_open);
        assert!(rt.find("pool-prov-dd-opt-gemini").is_some());
        assert!(rt.find("pool-prov-dd-opt-openai").is_some());
    }

    #[test]
    fn footer_usage_popover_scopes_to_selected_provider_only() {
        let mut st = WatchmanState::default();
        st.providers.loaded = true;
        let future_reset_ms = (watchman_ui::current_unix_ms() + (2 * 60 + 15) * 60_000).to_string();
        st.selected_agent = "agy".into();
        st.footer_usage.providers = vec![
            watchman_ui::ProviderUsageItem {
                provider: "antigravity".into(),
                label: "Antigravity".into(),
                status: "ok".into(),
                session: Some(watchman_ui::UsageWindow {
                    label: "5h".into(),
                    used_percent: 38,
                    resets_at: Some(future_reset_ms),
                }),
                weekly: None,
                monthly: None,
                groups: Vec::new(),
                error: None,
            },
            watchman_ui::ProviderUsageItem {
                provider: "codex".into(),
                label: "Codex".into(),
                status: "ok".into(),
                session: Some(watchman_ui::UsageWindow {
                    label: "5h".into(),
                    used_percent: 9,
                    resets_at: None,
                }),
                weekly: None,
                monthly: None,
                groups: Vec::new(),
                error: None,
            },
        ];
        let mut rt = Runtime::new(st, view, (1360.0, 860.0), Env::new(true, 1.0));
        rt.frame(0.0);

        // Footer chip visibly shows live reset countdown duration (`38% 2h 14m`)
        let has_chip_reset = rt
            .elements()
            .into_iter()
            .filter_map(|e| e.text)
            .any(|t| t.contains("38% 2h"));
        assert!(has_chip_reset, "Footer chip text must show live reset countdown");

        let (x, y) = rt.find("footer-usage-chip").expect("footer-usage-chip");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.settle_all();
        rt.frame(0.016);
        assert_eq!(
            rt.state.active_popover,
            Some(watchman_ui::state::SessionPopover::FooterUsage)
        );
        assert!(rt.find("usage-card-antigravity").is_some());
        assert!(
            rt.find("usage-card-codex").is_none(),
            "Single-provider footer popover must NOT show Codex when Antigravity is selected"
        );
        assert!(
            rt.elements()
                .into_iter()
                .filter_map(|e| e.text)
                .any(|t| t.contains("Resets in 2h")),
            "Footer usage popup must render 'Resets in ...' countdown"
        );

        // Providers > Accounts also shows live reset duration
        rt.update(|s, _| {
            s.providers.loaded = true;
            s.open_manage_provider_accounts();
        });
        rt.frame(0.016);
        assert!(
            rt.elements()
                .into_iter()
                .filter_map(|e| e.text)
                .any(|t| t.contains("5h · 2h")),
            "Providers > Accounts must render '5h · <time>' reset countdown"
        );
    }

    #[test]
    fn account_page_switches_all_three_tabs_and_controls() {
        let mut rt = Runtime::new(
            WatchmanState::default(),
            view,
            (1360.0, 860.0),
            Env::new(true, 1.0),
        );
        rt.frame(0.0);

        // Open Settings -> Account
        let (x, y) = rt.find("nav-settings").expect("Settings");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);

        let (x, y) = rt.find("set-sec-Account").expect("Account section");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(rt.state.settings_section, SettingsSection::Account);

        // Tab 1: Account — signed out: Sign in + Cancel works, Cloud Server hidden without plan
        assert!(rt.find("acc-tab-account-body").is_some());
        assert!(rt.find("acc-cloud-signin").is_some());
        assert!(rt.find("acc-cloud-server-card").is_none());
        assert!(rt.find("acc-srv-incord").is_some());
        assert!(rt.find("acc-srv-own").is_some());

        // Clicking Sign in enters waiting state with Cancel button; Cancel returns to Sign in immediately
        let (x, y) = rt.find("acc-cloud-signin").expect("Sign in button");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        let (x, y) = rt.find("acc-cloud-signin-cancel").expect("Cancel sign-in button");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("acc-cloud-signin").is_some());

        // Tab 2: Apps (Manthan API keys + MCP connector URL)
        let (x, y) = rt.find("acc-tab-apps").expect("Apps tab");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("acc-tab-apps-body").is_some());
        assert!(rt.find("acc-copy-mcp-url").is_some());

        // Tab 3: Engine (Memory engine + Embedding model)
        let (x, y) = rt.find("acc-tab-engine").expect("Engine tab");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("acc-tab-engine-body").is_some());
        assert!(rt.find("acc-eng-check").is_some());
    }

    #[test]
    fn active_plan_unlocks_cloud_server_and_enforces_sync_gate() {
        let mut st = WatchmanState {
            close_to_tray: false,
            ..Default::default()
        };
        st.account.snapshot.cloud_signed_in = true;
        st.account.snapshot.cloud_overview = Some(watchman_ui::CloudOverview {
            email: "ravi@incord.ai".into(),
            tier: "Pro".into(),
            has_memory_plan: true,
        });
        st.account.snapshot.cloud_box = Some(watchman_ui::CloudBoxStatus {
            state: "ready".into(),
            detail: String::new(),
            updated_at: None,
        });
        st.account.snapshot.sync_status = Some(watchman_ui::SyncStatus {
            linked: true,
            account: "acc_pro".into(),
            health: None,
            sync_percent: 60,
            pending_items: 4,
        });

        let mut rt = Runtime::new(st, view, (1360.0, 860.0), Env::new(true, 1.0));
        rt.frame(0.0);

        // 1. On Workspace, startup sync gate banner is visible while sync_percent < 100
        assert!(rt.find("ws-sync-gate-banner").is_some());
        assert!(rt.find("ws-sync-now").is_some());

        // 2. Clicking window Close while < 100% opens the unsynced close modal instead of quitting
        let (x, y) = rt.find("win-close").expect("Close button");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.account.confirm_close_unsynced);
        assert!(rt.find("close-sync-cancel").is_some());

        // Dismiss modal and open Settings -> Account -> verify Cloud Server + Sync % card unlocked
        let (x, y) = rt.find("close-sync-cancel").expect("Stay open");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        let (x, y) = rt.find("nav-settings").expect("Settings");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        let (x, y) = rt.find("set-sec-Account").expect("Account section");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("acc-cloud-server-card").is_some());
        assert!(rt.find("acc-sync-progress").is_some());
    }

    #[test]
    fn workspace_sidebar_worktrees_explorer_and_changes_work_without_overflow() {
        let mut st = WatchmanState::default();
        st.engine.projects = vec![watchman_ui::ProjectItem {
            id: "hindi-news-portal".into(),
            name: "hindi-news-portal".into(),
            path: r"D:\PABNA\hindi-news-portal".into(),
            branch: "fix/agy-rewriter-and-typecheck-extra-long-branch-name".into(),
            branches: vec!["main".into(), "fix/agy-rewriter-and-typecheck-extra-long-branch-name".into()],
            pinned: true,
            additions: 14,
            deletions: 3,
        }];
        st.ws.worktrees = vec![
            watchman_ui::WorktreeInfo {
                path: r"D:\PABNA\hindi-news-portal".into(),
                branch: "fix/agy-rewriter-and-typecheck-extra-long-branch-name".into(),
                head_sha: "abc12345".into(),
                is_main: true,
                dirty: true,
                additions: 14,
                deletions: 3,
                changed_files: 2,
                ..Default::default()
            },
            watchman_ui::WorktreeInfo {
                path: r"D:\PABNA\hindi-news-portal\.incord\worktrees\feat-ui".into(),
                branch: "feat/ui-polish".into(),
                head_sha: "def67890".into(),
                is_main: false,
                dirty: false,
                additions: 0,
                deletions: 0,
                changed_files: 0,
                ..Default::default()
            },
        ];
        st.ws.dir_cache.insert(
            String::new(),
            vec![
                watchman_ui::DirEntryInfo {
                    rel_path: "src".into(),
                    full_path: r"D:\PABNA\hindi-news-portal\src".into(),
                    name: "src".into(),
                    is_dir: true,
                    ext: String::new(),
                    excluded: false,
                    size_bytes: 0,
                },
                watchman_ui::DirEntryInfo {
                    rel_path: "package.json".into(),
                    full_path: r"D:\PABNA\hindi-news-portal\package.json".into(),
                    name: "package.json".into(),
                    is_dir: false,
                    ext: "json".into(),
                    excluded: false,
                    size_bytes: 1200,
                },
            ],
        );
        st.ws.git_status_map.insert("src".into(), "M".into());
        st.ws.git_status_map.insert("package.json".into(), "M".into());
        st.ws.git = watchman_ui::GitChangesSnapshot {
            is_repo: true,
            branch: "fix/agy-rewriter-and-typecheck-extra-long-branch-name".into(),
            head: "abc12345".into(),
            upstream: Some("origin/fix/agy-rewriter".into()),
            remote: Some("origin".into()),
            ahead: 1,
            behind: 0,
            staged: vec![watchman_ui::GitDetailedFile {
                path: "package.json".into(),
                status: "M".into(),
                staged: true,
                unstaged: false,
                untracked: false,
                additions: 4,
                deletions: 1,
            }],
            unstaged: vec![watchman_ui::GitDetailedFile {
                path: "src/app.tsx".into(),
                status: "M".into(),
                staged: false,
                unstaged: true,
                untracked: false,
                additions: 10,
                deletions: 2,
            }],
            total_additions: 14,
            total_deletions: 3,
            recent_commits: vec![
                watchman_ui::GitCommitEntry {
                    sha: "abc123456789".into(),
                    short_sha: "abc1234".into(),
                    parents: vec!["def987654321".into(), "999888777666".into()],
                    is_head: true,
                    refs: vec![watchman_ui::GitRefInfo {
                        name: "fix/agy-rewriter".into(),
                        kind: "local".into(),
                    }],
                    subject: "Fix typecheck".into(),
                    author: "Ravi".into(),
                    relative_time: "2 hours ago".into(),
                },
                watchman_ui::GitCommitEntry {
                    sha: "def987654321".into(),
                    short_sha: "def9876".into(),
                    parents: vec![],
                    is_head: false,
                    refs: vec![watchman_ui::GitRefInfo {
                        name: "main".into(),
                        kind: "local".into(),
                    }],
                    subject: "Initial commit".into(),
                    author: "Ravi".into(),
                    relative_time: "1 day ago".into(),
                },
            ],
        };

        let mut rt = Runtime::new(st, view, (1360.0, 860.0), Env::new(true, 1.0));
        rt.frame(0.0);

        // 1. Header switcher + buttons stay cleanly inside sidebar (no spill past 228 + 260 = 488px)
        let (new_x, _) = rt.find("ws-new-session").expect("ws-new-session button");
        assert!(
            new_x < 490.0,
            "workspace sidebar header overflowed past 260px rail boundary: x={new_x}"
        );

        // 2. Worktree switcher popover opens & shows Main + Linked worktree + New worktree
        let (x, y) = rt.find("ws-worktree-switcher").expect("worktree switcher");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.ws.worktree_dd_open);
        assert!(rt.find("wt-switch-main").is_some());
        assert!(rt.find("wt-switch-0").is_some());
        assert!(rt.find("wt-switch-create").is_some());

        // Close switcher & verify Sessions tab Worktrees section + Search + Filter
        let (x, y) = rt.find("ws-worktree-switcher").expect("close switcher");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("ws-session-search").is_some());
        assert!(rt.find("ws-session-filter-btn").is_some());
        assert!(rt.find("ws-wt-card-0").is_some());
        assert!(rt.find("ws-wt-card-1").is_some());
        assert!(rt.find("wt-merge-1").is_some());
        assert!(rt.find("wt-discard-1").is_some());

        // 3. Switch to Explorer tab -> verify toolbar, root header, and file/folder rows
        let (x, y) = rt.find("ws-explorer").expect("Explorer tab");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("exp-new-file").is_some());
        assert!(rt.find("exp-new-folder").is_some());
        assert!(rt.find("exp-collapse-all").is_some());
        assert!(rt.find("exp-search-toggle").is_some());
        assert!(rt.find("exp-node-src").is_some());
        assert!(rt.find("exp-node-package.json").is_some());

        // 4. Switch to Changes tab -> verify Branch actions, side-by-side Commit + Sync, Staged/Unstaged, and GPU Graph
        let (x, y) = rt.find("ws-changes").expect("Changes tab");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        // Header Go-to-File search icon beside Refresh & + opens floating Go to File popup
        let (sx, sy) = rt.find("ws-search-files").expect("ws-search-files icon");
        rt.pointer_down(sx, sy);
        rt.pointer_up(sx, sy);
        rt.frame(0.016);
        assert!(rt.state.ws.quick_open_modal);
        assert!(rt.find("ws-quick-open-input").is_some());
        let (cx, cy) = rt
            .find("ws-quick-open-modal-close")
            .expect("close quick open");
        rt.pointer_down(cx, cy);
        rt.pointer_up(cx, cy);
        rt.frame(0.016);
        assert!(!rt.state.ws.quick_open_modal);

        assert!(rt.find("git-branch-menu-btn").is_some());
        assert!(rt.find("git-gen-commit-msg").is_some());
        // No extra Commit dropdown button — Commit & Push / Amend live in the single branch actions menu
        assert!(rt.find("git-commit-opts-btn").is_none());
        let (commit_x, commit_y) = rt.find("git-commit-btn").expect("git-commit-btn");
        let (sync_x, sync_y) = rt.find("git-sync-btn").expect("git-sync-btn");
        assert!(
            (commit_y - sync_y).abs() < 6.0 && sync_x > commit_x,
            "Commit and Sync buttons must sit side-by-side on the same row: commit=({commit_x},{commit_y}) sync=({sync_x},{sync_y})"
        );
        // Opening branch actions menu reveals Commit & Push + Amend Last Commit
        let (bx, by) = rt.find("git-branch-menu-btn").expect("git-branch-menu-btn");
        rt.pointer_down(bx, by);
        rt.pointer_up(bx, by);
        rt.frame(0.016);
        assert!(rt.find("git-commit-push").is_some());
        assert!(rt.find("git-toggle-amend").is_some());
        rt.pointer_down(bx, by);
        rt.pointer_up(bx, by);
        rt.frame(0.016);
        assert!(rt.find("git-unstage-all").is_some());
        assert!(rt.find("git-stage-all").is_some());
        assert!(rt.find("git-stg-0").is_some());
        assert!(rt.find("git-ustg-0").is_some());
        assert!(rt.find("ws-git-history-toggle").is_some());
        assert!(rt.find("ws-git-graph-section").is_some());
        // Graph is expanded by default and renders multi-lane commit rows immediately
        assert!(rt.find("git-commit-row-0").is_some());
        assert!(rt.find("git-commit-row-1").is_some());
    }

    #[test]
    fn project_rail_three_dots_popup_controls_logo_mascot_color_and_actions() {
        fn click(rt: &mut Runtime<WatchmanState>, key: &str) {
            let (x, y) = rt.find(key).unwrap_or_else(|| panic!("missing {key}"));
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            rt.frame(0.016);
            rt.settle_all();
            rt.frame(0.016);
        }

        let mut st = WatchmanState::default();
        st.proj.prefs = Default::default();
        st.proj.persist_to_disk = false;
        st.engine.projects = vec![watchman_ui::ProjectItem {
            id: "hindi-news-portal".into(),
            name: "hindi-news-portal".into(),
            path: r"D:\PABNA\hindi-news-portal".into(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 5,
            deletions: 2,
        }];
        let mut rt = Runtime::new(st, view, (1360.0, 860.0), Env::new(true, 1.0));
        rt.frame(0.0);

        // Open 3-dots project popup in left ProjectRail
        click(&mut rt, "proj-menu-btn-0");
        assert!(rt.find("proj-menu-body").is_some());
        assert!(rt.find("proj-menu-name").is_some());
        assert!(rt.find("proj-menu-logo-pick").is_some());
        assert!(rt.find("proj-color-0").is_some());
        assert!(rt.find("proj-color-8").is_some());
        assert!(rt.find("proj-color-custom-btn").is_some());
        assert!(rt.find("proj-mascot-invader").is_some());
        assert!(rt.find("proj-mascot-rocket").is_some());
        assert!(rt.find("proj-mascot-frog").is_some());
        assert!(rt.find("proj-act-background").is_some());
        assert!(rt.find("proj-act-theme").is_some());
        assert!(rt.find("proj-act-groups-toggle").is_some());
        assert!(rt.find("proj-act-pin").is_some());
        assert!(rt.find("proj-act-reveal").is_some());
        assert!(rt.find("proj-act-terminal").is_some());
        assert!(rt.find("proj-act-editors-toggle").is_some());
        assert!(rt.find("proj-act-mute-toggle").is_some());
        assert!(rt.find("proj-act-notif-settings").is_some());
        assert!(rt.find("proj-act-archive").is_some());
        assert!(rt.find("proj-act-remove").is_some());

        // Open Mute notifications submenu -> click 1 hour -> verifies timed mute status
        click(&mut rt, "proj-act-mute-toggle");
        click(&mut rt, "proj-mute-1h");
        assert!(rt.state.is_project_muted(r"D:\PABNA\hindi-news-portal"));
        assert!(rt
            .state
            .project_mute_status_label(r"D:\PABNA\hindi-news-portal")
            .is_some());

        // Re-open 3-dots -> verify Resume notifications banner & open Background image modal
        click(&mut rt, "proj-menu-btn-0");
        assert!(rt.find("proj-act-resume-top").is_some());
        click(&mut rt, "proj-act-background");
        assert!(rt.find("proj-bg-dialog-body").is_some());
        assert!(rt.find("proj-bg-choose").is_some());
        click(&mut rt, "proj-bg-done");

        // Re-open 3-dots -> open Theme colours modal & verify live accent/hue/saturation controls
        click(&mut rt, "proj-menu-btn-0");
        click(&mut rt, "proj-act-theme");
        assert!(rt.find("proj-theme-dialog-body").is_some());
        click(&mut rt, "proj-theme-done");

        // Re-open 3-dots -> Notification settings… jumps straight to Settings > Inbox
        click(&mut rt, "proj-menu-btn-0");
        click(&mut rt, "proj-act-notif-settings");
        assert!(rt.state.settings_open);
        assert_eq!(rt.state.settings_section, SettingsSection::Inbox);
        rt.update(|s, _| s.settings_open = false);
        rt.frame(0.016);
        rt.settle_all();
        rt.frame(0.016);

        // Re-open 3-dots -> pick rocket mascot & test Move to group -> New group…
        click(&mut rt, "proj-menu-btn-0");
        click(&mut rt, "proj-mascot-rocket");
        assert_eq!(
            rt.state.project_mascot(r"D:\PABNA\hindi-news-portal").0,
            "rocket"
        );

        // Move to group -> New group… creates a real group, assigns the project, and opens Group 3-dots popup
        click(&mut rt, "proj-act-groups-toggle");
        click(&mut rt, "proj-act-grp-new");
        assert!(rt.find("rail-sec-groups").is_some());
        assert!(rt.find("rail-grp-hdr-0").is_some());
        assert!(rt.find("grp-menu-body").is_some());
        assert!(rt.find("grp-menu-name").is_some());
        assert!(rt.find("grp-mascot-dino").is_some());

        // Delete group -> ungroups project cleanly
        click(&mut rt, "grp-act-delete");
        assert!(rt
            .state
            .project_group_id(r"D:\PABNA\hindi-news-portal")
            .is_none());
    }

    #[test]
    fn unified_model_selector_accounts_incode_apis_effort_and_footer_accounts_work() {
        fn click(rt: &mut Runtime<WatchmanState>, key: &str) {
            let (x, y) = rt.find(key).unwrap_or_else(|| panic!("missing {key}"));
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            rt.frame(0.016);
            rt.settle_all();
            rt.frame(0.016);
        }

        let mut st = WatchmanState::default();
        st.proj.prefs = Default::default();
        st.proj.persist_to_disk = false;
        st.providers.loaded = true;
        st.engine.inmem.online = true;
        st.selected_agent = "antigravity".into();
        st.selected_model = "gemini-4-neon".into();
        st.engine.agents = vec![
            watchman_ui::AgentProviderInfo {
                name: "antigravity".into(),
                label: "Antigravity".into(),
                installed: true,
                is_api: false,
                models: watchman_ui::collapse_effort_model_variants(vec![
                    watchman_ui::AgentModelInfo {
                        value: "gemini-neon-high".into(),
                        label: "Gemini Neon (High)".into(),
                        ..Default::default()
                    },
                    watchman_ui::AgentModelInfo {
                        value: "gemini-neon-xhigh".into(),
                        label: "Gemini Neon (XHigh)".into(),
                        ..Default::default()
                    },
                    watchman_ui::AgentModelInfo {
                        value: "gemini-neon-medium".into(),
                        label: "Gemini Neon (Medium)".into(),
                        ..Default::default()
                    },
                    watchman_ui::AgentModelInfo {
                        value: "gemini-neon-low".into(),
                        label: "Gemini Neon (Low)".into(),
                        ..Default::default()
                    },
                    watchman_ui::AgentModelInfo {
                        value: "orchestrator-neon".into(),
                        label: "Orchestrator (Neon)".into(),
                        ..Default::default()
                    },
                ]),
            },
            watchman_ui::AgentProviderInfo {
                name: "incode".into(),
                label: "Incode".into(),
                installed: true,
                is_api: false,
                models: vec![],
            },
        ];

        // Multi-account Antigravity: Default (exhausted) + Work (healthy with email)
        st.providers.snapshot.accounts.accounts.insert(
            "antigravity".into(),
            vec![
                watchman_ui::ProviderAccountRecord {
                    id: "default".into(),
                    provider: "antigravity".into(),
                    label: "Personal".into(),
                    auth: None,
                },
                watchman_ui::ProviderAccountRecord {
                    id: "work".into(),
                    provider: "antigravity".into(),
                    label: "Work".into(),
                    auth: None,
                },
            ],
        );
        st.providers.snapshot.identities.insert(
            "antigravity:default".into(),
            watchman_ui::AccountIdentity {
                signed_in: true,
                email: Some("personal@incord.ai".into()),
                plan: Some("Pro".into()),
                org: None,
            },
        );
        st.providers.snapshot.identities.insert(
            "antigravity:work".into(),
            watchman_ui::AccountIdentity {
                signed_in: true,
                email: Some("work@incord.ai".into()),
                plan: Some("Team".into()),
                org: None,
            },
        );
        st.providers.snapshot.account_usage.insert(
            "antigravity:default".into(),
            watchman_ui::ProviderUsageItem {
                provider: "antigravity".into(),
                label: "Antigravity".into(),
                status: "ok".into(),
                session: Some(watchman_ui::UsageWindow {
                    label: "5h".into(),
                    used_percent: 100,
                    resets_at: None,
                }),
                weekly: None,
                monthly: None,
                groups: Vec::new(),
                error: None,
            },
        );
        st.providers.snapshot.account_usage.insert(
            "antigravity:work".into(),
            watchman_ui::ProviderUsageItem {
                provider: "antigravity".into(),
                label: "Antigravity".into(),
                status: "ok".into(),
                session: Some(watchman_ui::UsageWindow {
                    label: "5h".into(),
                    used_percent: 14,
                    resets_at: None,
                }),
                weekly: None,
                monthly: None,
                groups: Vec::new(),
                error: None,
            },
        );

        // Live Global API Key Pool providers for Incode tab
        st.providers.snapshot.api_pool = Some(watchman_ui::ApiPoolSnapshot {
            ok: true,
            serial_fallback: true,
            prefer_free_first: true,
            prefer_gemini_tts: false,
            providers: vec![
                watchman_ui::ApiPoolProvider {
                    id: "gemini".into(),
                    name: "Google Gemini API".into(),
                    env_var: "GEMINI_API_KEY".into(),
                    has_free_tier: true,
                    has_free_key: true,
                    has_paid_key: false,
                    catalog_source: Some("live_api".into()),
                    models: vec![watchman_ui::ApiPoolModel {
                        id: "gemini-2.5-flash".into(),
                        label: "Gemini 2.5 Flash".into(),
                        free_available: true,
                        free_rpm: Some(15),
                        free_rpd: Some(250),
                        paid_rpm: 1000,
                        context_window: 1_000_000,
                        available_now: true,
                        ..Default::default()
                    }],
                    ..Default::default()
                },
                watchman_ui::ApiPoolProvider {
                    id: "openai".into(),
                    name: "OpenAI API".into(),
                    env_var: "OPENAI_API_KEY".into(),
                    has_free_tier: false,
                    has_free_key: false,
                    has_paid_key: true,
                    catalog_source: Some("live_api".into()),
                    models: vec![watchman_ui::ApiPoolModel {
                        id: "gpt-5.4".into(),
                        label: "GPT-5.4".into(),
                        free_available: false,
                        paid_rpm: 500,
                        context_window: 400_000,
                        available_now: true,
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            ],
            ..Default::default()
        });

        let mut rt = Runtime::new(st, view, (1360.0, 860.0), Env::new(true, 1.0));
        rt.frame(0.0);

        // 1. NO separate Effort button in composer!
        assert!(rt.find("comp-effort").is_none());

        // 2. Open unified ModelPicker on Antigravity -> dynamic Effort shows ONLY Low|Med|High|XHigh
        //    (NO `Max` and NO `Fast` because Antigravity does not offer them!)
        click(&mut rt, "comp-model");
        assert!(rt.find("model-effort-bar").is_some());
        assert!(rt.find("effort-High").is_some());
        assert!(rt.find("effort-XHigh").is_some());
        assert!(rt.find("effort-Low").is_some());
        assert!(rt.find("effort-Max").is_none(), "Antigravity must NOT show Max effort");
        assert!(rt.find("effort-fast-sw").is_none(), "Antigravity must NOT show Fast toggle");
        assert!(rt.find("model-row-antigravity-gemini-neon").is_some());
        assert!(rt.find("model-row-antigravity-gemini-neon-xhigh").is_none());
        assert!(rt.find("model-row-antigravity-gemini-neon-high").is_none());
        assert!(rt.find("model-row-antigravity-orchestrator-neon").is_some());
        assert!(rt.find("model-account-bar-antigravity").is_some());
        assert!(rt.find("model-acc-antigravity-default").is_some());
        assert!(rt.find("model-acc-antigravity-work").is_some());

        // Select XHigh directly on top bar -> resolves dispatch model to `gemini-neon-xhigh`
        click(&mut rt, "effort-XHigh");
        assert_eq!(rt.state.reasoning_effort, watchman_ui::state::ReasoningEffort::XHigh);
        assert_eq!(
            rt.state.resolved_dispatch_model("antigravity", "gemini-neon"),
            "gemini-neon-xhigh"
        );
        // Even if stale `Max` was set on Claude earlier, Antigravity clamps to `XHigh` (never dispatches `max`)!
        rt.update(|s, _| s.reasoning_effort = watchman_ui::state::ReasoningEffort::Max);
        rt.frame(0.016);
        assert_eq!(
            rt.state.effective_effort_for("antigravity", Some("gemini-neon")),
            Some(watchman_ui::state::ReasoningEffort::XHigh)
        );
        assert_eq!(
            rt.state.resolved_dispatch_model("antigravity", "gemini-neon"),
            "gemini-neon-xhigh"
        );
        assert_eq!(
            rt.state.supported_efforts_for("claude", None),
            vec![
                watchman_ui::state::ReasoningEffort::Low,
                watchman_ui::state::ReasoningEffort::Medium,
                watchman_ui::state::ReasoningEffort::High,
                watchman_ui::state::ReasoningEffort::XHigh,
                watchman_ui::state::ReasoningEffort::Max,
            ]
        );
        assert!(rt.state.supports_fast_for("claude", None));
        assert!(!rt.state.supports_fast_for("antigravity", None));
        rt.update(|s, _| s.reasoning_effort = watchman_ui::state::ReasoningEffort::XHigh);

        // Switch from exhausted Default to healthy Work account inside selector -> unlocks model
        // AND swaps in Work account's own Claude Sonnet & GPT models!
        rt.update(|s, _| {
            s.providers.snapshot.account_models.insert(
                "antigravity:work".into(),
                vec![
                    watchman_ui::AgentModelInfo {
                        value: "gemini-helium".into(),
                        label: "Gemini Helium".into(),
                        supported_efforts: vec!["high".into(), "xhigh".into(), "medium".into(), "low".into()],
                        ..Default::default()
                    },
                    watchman_ui::AgentModelInfo {
                        value: "claude-sonnet-4-6".into(),
                        label: "Claude Sonnet 4.6".into(),
                        ..Default::default()
                    },
                    watchman_ui::AgentModelInfo {
                        value: "gpt-oss-120b".into(),
                        label: "GPT-OSS 120B".into(),
                        ..Default::default()
                    },
                ],
            );
        });
        assert_eq!(
            rt.state.provider_unavailable_reason("antigravity"),
            Some("Limit reached")
        );
        click(&mut rt, "model-acc-antigravity-work");
        assert_eq!(rt.state.active_account_id_for("antigravity"), "work");
        assert_eq!(rt.state.provider_unavailable_reason("antigravity"), None);
        assert!(rt.find("model-row-antigravity-claude-sonnet-4-6").is_some());
        assert!(rt.find("model-row-antigravity-gpt-oss-120b").is_some());

        // Partial-bucket test (Gemini 100% full, Claude/GPT 0%/50% open):
        // Antigravity MUST stay available (no bogus fallback to Codex!) while Gemini rows lock.
        rt.update(|s, _| {
            s.providers.snapshot.account_usage.insert(
                "antigravity:work".into(),
                watchman_ui::ProviderUsageItem {
                    provider: "antigravity".into(),
                    label: "Antigravity".into(),
                    status: "ok".into(),
                    session: Some(watchman_ui::UsageWindow {
                        label: "5h".into(),
                        used_percent: 1,
                        resets_at: None,
                    }),
                    weekly: Some(watchman_ui::UsageWindow {
                        label: "7d".into(),
                        used_percent: 100,
                        resets_at: None,
                    }),
                    monthly: None,
                    groups: vec![
                        watchman_ui::UsageGroup {
                            label: "Gemini Models".into(),
                            session: Some(watchman_ui::UsageWindow {
                                label: "5h".into(),
                                used_percent: 1,
                                resets_at: None,
                            }),
                            weekly: Some(watchman_ui::UsageWindow {
                                label: "7d".into(),
                                used_percent: 100,
                                resets_at: None,
                            }),
                        },
                        watchman_ui::UsageGroup {
                            label: "Claude and GPT models".into(),
                            session: Some(watchman_ui::UsageWindow {
                                label: "5h".into(),
                                used_percent: 0,
                                resets_at: None,
                            }),
                            weekly: Some(watchman_ui::UsageWindow {
                                label: "7d".into(),
                                used_percent: 50,
                                resets_at: None,
                            }),
                        },
                    ],
                    error: None,
                },
            );
        });
        rt.frame(0.016);
        assert_eq!(
            rt.state.provider_unavailable_reason("antigravity"),
            None,
            "Antigravity must remain available when Claude/GPT bucket still has headroom"
        );
        assert_eq!(
            rt.state
                .model_disabled_reason("antigravity", Some("gemini-helium"))
                .map(|r| r.badge),
            Some("Limit reached")
        );
        assert!(
            rt.state
                .model_disabled_reason("antigravity", Some("claude-sonnet-4-6"))
                .is_none()
        );
        // BOTH Google (`Gemini Models`) and `Claude and GPT models` quota rows must render
        // inside the Antigravity account selector card regardless of active model.
        assert!(
            rt.find("model-acc-grp-antigravity-work-gemini-models").is_some(),
            "Google/Gemini quota row must stay visible on Ravi/Work account card"
        );
        assert!(
            rt.find("model-acc-grp-antigravity-work-claude-and-gpt-models").is_some(),
            "Claude & GPT quota row must stay visible on Ravi/Work account card"
        );

        // 3. Switch to Incode tab -> shows ALL API company icons & grouped models, filters by company
        click(&mut rt, "prov-incode");
        assert!(rt.find("model-api-company-bar").is_some());
        assert!(rt.find("api-co-gemini").is_some());
        assert!(rt.find("api-co-openai").is_some());
        assert!(rt.find("incode-grp-gemini").is_some());
        assert!(rt.find("incode-grp-openai").is_some());
        assert!(rt.find("model-row-incode-incode:gemini::gemini-2.5-flash").is_some());
        click(&mut rt, "api-co-openai");
        assert!(rt.find("incode-grp-openai").is_some());
        assert!(rt.find("incode-grp-gemini").is_none());

        // Close selector
        click(&mut rt, "comp-model");

        // 4. Footer AI box -> shows account email switch row, Accounts list, inline Add account, and Manage accounts
        click(&mut rt, "footer-usage-chip");
        assert!(rt.find("footer-acc-switch-row").is_some());
        assert!(rt.find("footer-add-acc-btn").is_some());
        assert!(rt.find("footer-manage-acc-btn").is_some());

        // Open Accounts list inside footer popover -> switch back to Personal
        click(&mut rt, "footer-acc-switch-row");
        assert!(rt.find("footer-accounts-view").is_some());
        assert!(rt.find("footer-acc-row-default").is_some());
        assert!(rt.find("footer-acc-row-work").is_some());

        // Open inline Add account view inside footer popover
        click(&mut rt, "footer-add-acc-btn");
        assert!(rt.find("footer-add-account-view").is_some());
        assert!(rt.find("footer-add-acc-name").is_some());
        assert!(rt.find("footer-add-acc-submit").is_some());
        click(&mut rt, "footer-add-back");

        // Manage accounts -> jumps straight to Settings > Providers > Accounts
        click(&mut rt, "footer-manage-acc-btn");
        assert!(rt.state.settings_open);
        assert_eq!(rt.state.settings_section, SettingsSection::Providers);
        assert_eq!(rt.state.providers.tab, watchman_ui::state::ProvidersTab::Accounts);
    }

    #[test]
    fn topbar_workspace_tabs_side_by_side_files_and_promote_to_top_bar() {
        fn click(rt: &mut Runtime<WatchmanState>, key: &str) {
            let (x, y) = rt.find(key).unwrap_or_else(|| panic!("missing {key}"));
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            rt.frame(0.016);
            rt.settle_all();
            rt.frame(0.016);
        }

        let mut st = WatchmanState::default();
        st.proj.prefs = Default::default();
        st.proj.persist_to_disk = false;
        let mut rt = Runtime::new(st, view, (1360.0, 860.0), Env::new(true, 1.0));
        rt.frame(0.0);

        // 1. WorkspaceTitleActions live in the Workspace Sidebar header (not duplicated on TitleBar while open),
        //    and NO fake Chat/Inbox/Memory tabs appear on the Top Bar!
        assert!(rt.find("ws-rail-header").is_some());
        assert!(rt.find("ws-act-notes").is_some());
        assert!(rt.find("ws-act-browser").is_some());
        assert!(rt.find("ws-act-term").is_some());
        assert!(rt.find("ws-search-files").is_some());
        assert!(rt.find("ws-new-session").is_some());
        assert!(rt.find("tb-workspace-actions").is_none());
        assert!(rt.find("tab-chat").is_none());
        assert!(rt.find("tab-inbox").is_none());
        assert!(rt.find("tab-memory").is_none());
        assert!(rt.find("ws-top-tab-0").is_some());

        // 2. Click `+` (New session) -> opens a second real tab in the Top Bar with `×` to close!
        click(&mut rt, "ws-new-session");
        assert_eq!(rt.state.ws_tabs.tabs.len(), 2);
        assert!(rt.find("ws-top-tab-0").is_some());
        assert!(rt.find("ws-top-tab-1").is_some());
        assert!(rt.find("ws-top-tab-close-1").is_some());

        // 3. Opening a file opens it SIDE-BY-SIDE beside the session with visible drag grip + inline Edit (no open-in-editor!)
        rt.update(|s, _| {
            s.open_file_in_workspace_split(watchman_ui::state::WorkspaceViewer::File(
                watchman_ui::FilePreview {
                    rel_path: "src/main.rs".into(),
                    full_path: r"D:\PABNA\hindi-news-portal\src\main.rs".into(),
                    content: "fn main() {}\n".into(),
                    line_count: 1,
                    is_binary: false,
                    truncated: false,
                },
            ));
        });
        rt.frame(0.016);
        assert!(rt.find("ws-split-panes").is_some());
        assert!(rt.find("session-pane").is_some());
        assert!(rt.find("ws-editor-pane").is_some());
        assert!(rt.find("ed-surface-bar").is_some());
        assert!(rt.find("ed-drag-grip").is_some());
        assert!(rt.find("ed-tab-0").is_some());
        assert!(rt.find("ed-edit-toggle").is_some());
        assert!(rt.find("ed-move-top").is_some());
        assert!(rt.find("viewer-reveal-file").is_none());

        // Clicking inline Edit opens the real inline TextArea + Save icon
        click(&mut rt, "ed-edit-toggle");
        assert!(rt.find("ws-file-editor-surface").is_some());
        assert!(rt.find("ed-save-file").is_some());

        // 4. Promote file to Top Bar -> redundant `ed-surface-bar` is HIDDEN; Edit & Save remain in compact bar!
        click(&mut rt, "ed-move-top");
        assert_eq!(rt.state.ws_tabs.tabs.len(), 3);
        assert!(rt.find("ws-top-tab-2").is_some());
        assert!(rt.find("ws-top-tab-close-2").is_some());
        assert!(rt.find("ws-editor-pane").is_some());
        assert!(rt.find("ed-surface-bar").is_none());
        assert!(rt.find("ed-edit-toggle").is_some());
        assert!(rt.find("ws-split-panes").is_none());

        // 5. Collapse ProjectRail -> `< > [PanelLeft]` move into Workspace header, 5 actions move to TitleBar right (zero duplicates!)
        rt.update(|s, _| s.rail_open = false);
        rt.frame(0.016);
        assert!(rt.find("ws-visit-nav").is_some());
        assert!(rt.find("ws-title-actions").is_none());
        assert!(rt.find("tb-left").is_none());
        assert!(rt.find("tb-workspace-actions").is_some());
        rt.update(|s, _| s.rail_open = true);
        rt.frame(0.016);

        // 6. Close detached file tab via `×` -> back to 2 tabs
        click(&mut rt, "ws-top-tab-close-2");
        assert_eq!(rt.state.ws_tabs.tabs.len(), 2);

        // 7. Close second session tab via `×` -> back to 1 tab
        click(&mut rt, "ws-top-tab-close-1");
        assert_eq!(rt.state.ws_tabs.tabs.len(), 1);
    }

    #[test]
    fn terminal_dock_tabs_sides_agents_and_top_bar_promotion() {
        let mut st = WatchmanState::default();
        st.proj.persist_to_disk = false;
        st.term.persist_history = false;
        st.term.spawn_enabled = false;
        let mut rt = Runtime::new(st, view, (1360.0, 860.0), Env::new(true, 1.0));
        rt.frame(0.0);
        let click = |rt: &mut Runtime<WatchmanState>, key: &str| {
            rt.settle_all();
            rt.frame(0.016);
            let (x, y) = rt.find(key).unwrap_or_else(|| panic!("missing {key}"));
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            rt.settle_all();
            rt.frame(0.016);
        };
        assert!(!rt.state.terminal_dock_open);
        assert!(rt.find("project-terminal-dock").is_none());

        // 1. Click footer Terminal toggle -> opens bottom dock with 1 terminal tab
        click(&mut rt, "footer-terminal");
        assert!(rt.state.terminal_dock_open);
        assert_eq!(rt.state.term.docked_count(), 1);
        assert!(rt.find("project-terminal-dock").is_some());
        assert!(rt.find("term-tab-0").is_some());
        assert!(rt.find("term-dock-sash").is_some());
        let tab0 = rt
            .elements()
            .into_iter()
            .find(|el| el.key.as_deref() == Some("term-tab-0"))
            .expect("term-tab-0 element");
        assert!(
            tab0.rect[2] <= 200.0,
            "dock tab chip must size to tab content, not stretch full width (got {})",
            tab0.rect[2]
        );

        // 2. Add a second terminal tab via `+`
        click(&mut rt, "term-dock-new");
        assert_eq!(rt.state.term.docked_count(), 2);
        assert!(rt.find("term-tab-1").is_some());

        // 3. Open Agent CLI dropdown and verify real catalog loaded
        click(&mut rt, "term-dock-agents");
        assert!(rt.state.term.agent_menu_open);
        assert!(!rt.state.term.agents_catalog.is_empty());
        assert!(rt.find("term-agent-aider").is_some());
        click(&mut rt, "term-dock-agents");
        assert!(!rt.state.term.agent_menu_open);

        // 4. Open Move Terminal menu -> dock Top -> dock Left -> dock Right
        click(&mut rt, "term-dock-move");
        assert!(rt.state.term.side_menu_open);
        click(&mut rt, "term-side-top");
        assert_eq!(rt.state.term.side, watchman_ui::state::TerminalDockSide::Top);
        assert!(rt.find("body-with-term-top").is_some());

        click(&mut rt, "term-dock-move");
        click(&mut rt, "term-side-right");
        assert_eq!(rt.state.term.side, watchman_ui::state::TerminalDockSide::Right);
        assert!(rt.find("body-with-term-right").is_some());

        // 5. Promote active terminal to standalone Top-Bar tab
        let promoted_id = rt.state.term.active_tab_id.clone().expect("active term");
        click(&mut rt, "term-dock-top-bar");
        assert_eq!(rt.state.term.docked_count(), 1);
        assert_eq!(rt.state.ws_tabs.tabs.len(), 2);
        assert!(rt.find("term-pane-term-2").is_some() || rt.find(&format!("term-pane-{promoted_id}")).is_some());

        // 6. Re-dock back from Top Bar into Dock
        click(&mut rt, &format!("term-redock-{promoted_id}"));
        assert_eq!(rt.state.term.docked_count(), 2);
        assert_eq!(rt.state.ws_tabs.tabs.len(), 1);

        // 7. Hide dock via chevron and reopen via `Ctrl+``
        click(&mut rt, "term-dock-hide");
        assert!(!rt.state.terminal_dock_open);
        assert!(rt.find("project-terminal-dock").is_none());

        rt.update(|s, _| s.toggle_terminal_dock());
        rt.frame(0.016);
        assert!(rt.state.terminal_dock_open);

        // 8. Move back to Bottom (so both tabs fit side-by-side without horizontal clipping) and close both tabs
        click(&mut rt, "term-dock-move");
        click(&mut rt, "term-side-bottom");
        assert_eq!(rt.state.term.side, watchman_ui::state::TerminalDockSide::Bottom);
        click(&mut rt, "term-tab-close-1");
        assert_eq!(rt.state.term.docked_count(), 1);
        click(&mut rt, "term-tab-close-0");
        assert_eq!(rt.state.term.docked_count(), 0);
        assert!(!rt.state.terminal_dock_open);

        // 9. Clean title formatting: project name + AI name only (never raw executable paths)
        assert_eq!(
            watchman_ui::state::terminal::clean_dock_title(Some("hindi-news-portal"), None, None),
            "hindi-news-portal"
        );
        assert_eq!(
            watchman_ui::state::terminal::clean_dock_title(
                Some("hindi-news-portal"),
                Some("antigravity"),
                None
            ),
            "Antigravity · hindi-news-portal"
        );

        // 10. Top bar / workspace header terminal icons ALWAYS open in Top Bar (never bottom dock!)
        click(&mut rt, "ws-act-term");
        assert!(!rt.state.terminal_dock_open);
        assert_eq!(rt.state.ws_tabs.tabs.len(), 2);
        assert!(rt.state.ws_tabs.tabs[1].is_terminal_only());
        rt.update(|s, _| s.rail_open = false);
        rt.frame(0.016);
        click(&mut rt, "tb-term");
        assert!(!rt.state.terminal_dock_open);
        assert_eq!(rt.state.ws_tabs.tabs.len(), 3);
        assert!(rt.state.ws_tabs.tabs[2].is_terminal_only());

        // 11. Antigravity login opens in Top Bar and redirects back to Settings › Providers after login
        rt.update(|s, _| {
            s.open_settings(SettingsSection::Providers);
        });
        rt.frame(0.016);
        rt.update(|s, _| {
            s.open_antigravity_login_tab("account-test", "Work", true)
                .expect("agy login tab");
        });
        let login_tid = rt
            .state
            .term
            .login_redirect
            .as_ref()
            .expect("login redirect")
            .term_id
            .clone();
        rt.frame(0.016);
        assert!(!rt.state.settings_open);
        assert_eq!(rt.state.page, Page::Workspace);
        let login_entry = rt.state.term.find(&login_tid).expect("login entry");
        assert_eq!(login_entry.tab_copy(), ("Antigravity".to_string(), Some("Work · Sign in".to_string())));

        rt.update(|s, _| s.complete_antigravity_login_redirect(&login_tid));
        rt.frame(0.016);
        assert!(rt.state.settings_open);
        assert_eq!(rt.state.settings_section, SettingsSection::Providers);
        assert!(rt.state.term.find(&login_tid).is_none());

        // 12. Return from Settings -> find-in-terminal search bar, dock tab reorder, and right-click context menu
        rt.update(|s, _| s.close_settings());
        rt.frame(0.016);
        click(&mut rt, "footer-terminal");
        click(&mut rt, "term-dock-new");
        let docked: Vec<String> = rt.state.term.docked_tabs().map(|t| t.id.clone()).collect();
        assert_eq!(docked.len(), 2);
        let first_id = docked[0].clone();
        let second_id = docked[1].clone();
        rt.update(|s, _| s.reorder_dock_terminal(&second_id, &first_id));
        let reordered: Vec<String> = rt.state.term.docked_tabs().map(|t| t.id.clone()).collect();
        assert_eq!(reordered[0], second_id);

        click(&mut rt, "term-dock-search");
        assert!(rt.state.term.search_open);
        assert!(rt.find(&format!("term-search-bar-{first_id}")).is_some() || rt.find(&format!("term-search-bar-{second_id}")).is_some() || rt.state.term.search_term_id.is_some());
        rt.update(|s, _| s.close_terminal_search());
        assert!(!rt.state.term.search_open);

        rt.update(|s, _| {
            s.term.context_menu = Some(watchman_ui::state::TerminalContextMenu::Tab {
                term_id: second_id.clone(),
                x: 200.0,
                y: 200.0,
            });
        });
        rt.frame(0.016);
        assert!(rt.find("term-ctx-menu").is_some());
        assert!(rt.find("term-ctx-close-others").is_some());
        click(&mut rt, "term-ctx-close-others");
        assert_eq!(rt.state.term.docked_count(), 1);
    }

    #[test]
    fn session_cards_worktrees_agents_and_subagent_stack_match_old_ui() {
        let mut st = WatchmanState::default();
        st.engine.projects.push(watchman_ui::ProjectItem {
            id: "demo".into(),
            path: "D:/repo/demo".into(),
            name: "demo".into(),
            branch: "fix/agy-demo".into(),
            branches: vec!["fix/agy-demo".into()],
            pinned: false,
            additions: 12,
            deletions: 3,
        });
        st.ws.worktrees.push(watchman_ui::WorktreeInfo {
            path: "D:/repo/demo".into(),
            branch: "fix/agy-demo".into(),
            head_sha: "abc1234".into(),
            is_main: true,
            is_detached: false,
            dirty: true,
            is_missing: false,
            changed_files: 2,
            additions: 12,
            deletions: 3,
        });
        st.engine.git_changes.push(watchman_ui::GitFileChange {
            path: "unrelated-dirty.txt".into(),
            status: "M".into(),
            additions: 100,
            deletions: 20,
        });
        st.sessions.push(watchman_ui::state::SessionRecord {
            id: "sess-1".into(),
            title: "Wire CLI runner".into(),
            agent: "antigravity".into(),
            model: "gemini-neon-high".into(),
            project_path: "D:/repo/demo".into(),
            branch: "fix/agy-demo".into(),
            updated: "now".into(),
            busy: true,
            status_done: false,
            active_activity: "Read harness.rs".into(),
            provider_session_id: Some("conv-123".into()),
            context_pct: 12,
            context_tokens: 24_000,
            subagents: vec![watchman_ui::state::SubagentRun {
                id: "sub-1".into(),
                name: "API Auditor".into(),
                type_name: "reviewer".into(),
                model: "gemini-neon-high".into(),
                brief: "Verify Inmem routing".into(),
                active: true,
                failed: false,
                open: false,
                steps: vec![watchman_ui::state::ActivityStep {
                    id: 1,
                    kind: watchman_ui::state::ActivityKind::Research,
                    verb: "Read".into(),
                    target: "chat.rs".into(),
                    stat: None,
                    detail_markdown: None,
                    expanded: false,
                    succeeded: true,
                }],
                report: None,
            }],
            turns: vec![watchman_ui::state::SessionTurn {
                id: 100,
                agent: "antigravity".into(),
                model: "gemini-neon-high".into(),
                user_prompt: "hi".into(),
                attachments: Vec::new(),
                work_summary: "Read harness.rs".into(),
                work_open: false,
                phases: Vec::new(),
                subagents: vec![watchman_ui::state::SubagentRun {
                    id: "sub-1".into(),
                    name: "API Auditor".into(),
                    type_name: "reviewer".into(),
                    model: "gemini-neon-high".into(),
                    brief: "Verify Inmem routing".into(),
                    active: true,
                    failed: false,
                    open: false,
                    steps: vec![watchman_ui::state::ActivityStep {
                        id: 1,
                        kind: watchman_ui::state::ActivityKind::Research,
                        verb: "Read".into(),
                        target: "chat.rs".into(),
                        stat: None,
                        detail_markdown: None,
                        expanded: false,
                        succeeded: true,
                    }],
                    report: None,
                }],
                assistant_markdown: String::new(),
                pending: true,
                timestamp: "now".into(),
                duration: "…".into(),
                metrics_tooltip: "agy".into(),
                copied: false,
            }],
            ..Default::default()
        });

        let mut rt = Runtime::new(st, view, (1360.0, 860.0), Env::new(true, 1.0));
        rt.frame(0.0);

        // Worktrees section stays visible when an agent is active, showing nested agent + subagent rows
        assert!(rt.find("ws-wt-card-0").is_some());
        assert!(rt.find("wt-agent-0-0").is_some());
        assert!(rt.find("wt-sub-0-0-sub-1").is_some());

        // Session card renders in sidebar
        assert!(rt.find("sess-card-0").is_some());

        // Unrelated repo-wide `git_changes` MUST NOT appear inside the session window!
        assert!(
            rt.find("session-review").is_none(),
            "SessionReview must stay hidden when this session edited 0 files"
        );
        rt.update(|s, _| {
            s.sessions[0].busy = false;
            s.sessions[0].edited_files.push("unrelated-dirty.txt".into());
        });
        rt.frame(0.016);
        assert!(
            rt.find("session-review").is_some(),
            "SessionReview must appear once this session itself finishes editing a file"
        );

        // Single clean borderless inline work-fold + SubagentStack stay visible, and subagent expands on press
        assert!(rt.find("work-fold-100").is_some());
        assert!(rt.find("turn-thinking-100").is_none());
        assert!(rt.find("subagent-stack-100").is_some());
        assert!(rt.find("subagent-row-sub-1").is_some());
        let (x, y) = rt.find("subagent-row-sub-1").expect("subagent row");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.find("sub-sub-1-step-0").is_some());
    }

    #[test]
    fn http_only_services_connectors_agents_browser_and_inbox_compose_work() {
        let mut rt = Runtime::new(
            WatchmanState::default(),
            view,
            (1360.0, 860.0),
            Env::new(true, 1.0),
        );
        rt.frame(0.0);

        // Settings › Services shows all 4 HTTP daemons (0 MCP)
        rt.update(|s, _| s.open_settings(SettingsSection::Services));
        rt.frame(0.016);
        assert!(rt.find("svc-start-inmem").is_some());
        assert!(rt.find("svc-start-inagent").is_some());
        assert!(rt.find("svc-start-inbrowse").is_some());
        assert!(rt.find("svc-start-incu").is_some());
        assert!(rt.find("svc-refresh-all").is_some());

        // Settings › Connectors
        rt.update(|s, _| s.open_settings(SettingsSection::Connectors));
        rt.frame(0.016);
        assert!(rt.find("conn-open-add-btn").is_some());
        assert!(rt.find("conn-set-tab-connectors").is_some());

        // Settings › Agents & Skills & Phones
        rt.update(|s, _| s.open_settings(SettingsSection::Agents));
        rt.frame(0.016);
        assert!(rt.find("orch-refresh").is_some());
        rt.update(|s, _| s.open_settings(SettingsSection::Skills));
        rt.frame(0.016);
        assert!(rt.find("skills-refresh").is_some());
        rt.update(|s, _| s.open_settings(SettingsSection::Phones));
        rt.frame(0.016);
        assert!(rt.find("phones-tab-remote").is_some());
        assert!(rt.find("phones-tab-local").is_some());
        rt.update(|s, _| s.sys.phones_tab = watchman_ui::state::PhonesTab::Local);
        rt.frame(0.016);
        assert!(rt.find("phones-dev-add-btn").is_some());

        // Settings › Profile, Rules, Guards, Dna, LocalModels, Companies, ProjectSites
        for (sec, key) in [
            (SettingsSection::Profile, "profile-save-btn"),
            (SettingsSection::Rules, "rule-save-btn"),
            (SettingsSection::Guards, "insi-run-btn"),
            (SettingsSection::Dna, "dna-observe-btn"),
            (SettingsSection::LocalModels, "models-replan-btn"),
            (SettingsSection::Companies, "comp-set-tab-companies"),
            (SettingsSection::ProjectSites, "psites-set-tab-sites"),
        ] {
            rt.update(|s, _| s.open_settings(sec));
            rt.frame(0.016);
            assert!(rt.find(key).is_some(), "missing {key} in {sec:?}");
        }
        rt.update(|s, _| s.workplace.sites_tab = watchman_ui::state::ProjectSitesTab::Manage);
        rt.frame(0.016);
        assert!(rt.find("site-add-btn").is_some(), "missing site-add-btn in ProjectSites Manage tab");

        // Top-level HTTP pages: Watchman Browser (top-bar tab + Site Rules), Network (Team Globe), Automations, Inbox
        rt.update(|s, _| s.open_browser_in_top_bar(None));
        rt.frame(0.016);
        assert!(rt.find("btab-bar-browser-1").is_some());
        let (rx, ry) = rt.find("btab-rules-browser-1").unwrap();
        rt.pointer_down(rx, ry);
        rt.pointer_up(rx, ry);
        rt.frame(0.016);
        assert!(rt.find("rule-add").is_some());

        rt.update(|s, _| s.navigate(Page::Network));
        rt.frame(0.016);
        assert!(rt.find("page-network").is_some());
        assert!(rt.find("net-globe-stage").is_some());

        rt.update(|s, _| s.navigate(Page::Automations));
        rt.frame(0.016);
        assert!(rt.find("auto-sidebar").is_some());
        assert!(rt.find("auto-builtin-picker").is_some());
        assert!(rt.find("auto-pick-proxy").is_some());
        assert!(rt.find("auto-pick-auditor").is_some());
        assert!(rt.find("auto-pick-jobs").is_some());

        rt.update(|s, _| {
            s.navigate(Page::Inbox);
            s.open_email_compose(String::new(), String::new(), String::new());
        });
        rt.frame(0.016);
        assert!(rt.find("mail-from").is_some());
        assert!(rt.find("mail-send-btn").is_some());
    }
}
