//! Live cross-platform OS System Tray icon (`tray-icon`) & Global Hotkey (`global-hotkey`)
//! bridge for `watchman-desktop` (Windows / macOS / Linux, `#![forbid(unsafe_code)]`).

#![forbid(unsafe_code)]

use global_hotkey::{
    GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState,
    hotkey::{Code, HotKey, Modifiers},
};
use rune::AppHandle;
use tray_icon::{
    Icon as TrayIconImage, MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent,
    menu::{Menu, MenuEvent, MenuItem},
};
use watchman_ui::{RunningWork, TrayAction, state::WatchmanState};

const WATCHMAN_TRAY_PNG: &[u8] = include_bytes!("../icons/32x32.png");
/// Embedded 512×512 PNG application logo registered with Rune's native taskbar/window icon API.
/// Topic: desktop launch
const WATCHMAN_APP_ICON_PNG: &[u8] = include_bytes!("../icons/icon.png");

/// Registers Watchman's 512×512 PNG logo with Rune's native cross-platform window/taskbar
/// icon hook (`rune::set_app_icon`) BEFORE `App::new(...)` so the Windows taskbar, titlebar,
/// Alt+Tab, macOS Dock, and Linux Wayland/X11 windows display Watchman's logo instead of a blank icon.
/// Topic: desktop launch
pub fn apply_desktop_taskbar_icon() {
    if let Err(err) = rune::set_app_icon(WATCHMAN_APP_ICON_PNG.to_vec()) {
        watchman_ui::app_log_line("app.icon.err", &err);
    }
}

/// Loads the official 32×32 Watchman coral swirl logo (`icons/32x32.png`) for the OS System Tray.
fn build_tray_rgba_icon() -> Option<TrayIconImage> {
    if let Ok(img) = image::load_from_memory(WATCHMAN_TRAY_PNG) {
        let rgba = img.to_rgba8();
        let (w, h) = rgba.dimensions();
        if let Ok(icon) = TrayIconImage::from_rgba(rgba.into_raw(), w, h) {
            return Some(icon);
        }
    }
    None
}

/// Starts the Wi-Fi LAN phone access server (if enabled) and the remote `watchman.incord.ai`
/// loopback WebSocket bridge (`ws://127.0.0.1:9180/v1/link/local`) on boot.
/// Topic: pwa phone link
pub fn start_lan_phone_server_if_enabled() {
    watchman_ui::start_link_local_bridge();
    let phone_prefs = watchman_ui::load_phone_access_prefs();
    if phone_prefs.enabled {
        match watchman_ui::sync_lan_phone_server(true, phone_prefs.port) {
            Ok(Some(p)) => watchman_ui::app_log_line("rpc.lan", &format!("http://0.0.0.0:{p}/rpc")),
            Err(e) => watchman_ui::app_log_line("rpc.lan.err", &e),
            _ => {}
        }
    }
}

/// Hands off CLI open arguments to an existing Watchman desktop instance via loopback RPC.
pub fn handle_single_instance_conflict(err: &str) {
    let args: Vec<String> = std::env::args()
        .skip(1)
        .map(|a| {
            let p = std::path::Path::new(&a);
            if p.exists() {
                std::fs::canonicalize(p)
                    .unwrap_or_else(|_| p.to_path_buf())
                    .display()
                    .to_string()
            } else {
                a
            }
        })
        .collect();
    let handed_off = watchman_ui::try_handoff_to_running_instance(&args);
    watchman_ui::app_log_line(
        "app.single_instance",
        &format!("{err} (ipc_handoff={handed_off})"),
    );
}

/// Mounts the OS System Tray menu and registers the OS-wide Quick Composer hotkey (`Alt+Shift+Space`).
/// Runs on a dedicated thread so tray/hotkey events never block Rune's GPU render loop, and degrades
/// gracefully on headless/CI sessions.
pub fn spawn_os_tray_and_hotkeys(handle: AppHandle<WatchmanState>) {
    let handoff_handle = handle.clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(std::time::Duration::from_millis(250));
            let pending = watchman_ui::take_pending_handoffs();
            if pending.is_empty() {
                continue;
            }
            handoff_handle.update_if(move |s, _| {
                s.restore_from_floating_bar();
                let _ = s.dispatch_tray_action(TrayAction::ShowWindow);
                for args in &pending {
                    for arg in args {
                        let p = std::path::Path::new(arg);
                        if !p.is_file() {
                            continue;
                        }
                        let canon_file = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
                        let cwd = s.active_workspace_cwd();
                        let matched_active = if !cwd.trim().is_empty() {
                            let canon_cwd = std::fs::canonicalize(&cwd)
                                .unwrap_or_else(|_| std::path::PathBuf::from(&cwd));
                            canon_file
                                .strip_prefix(&canon_cwd)
                                .ok()
                                .map(|rel| rel.to_string_lossy().replace('\\', "/"))
                        } else {
                            None
                        };
                        if let Some(rel_str) = matched_active {
                            s.open_workspace_file(rel_str);
                        } else if let Some((idx, rel_str)) =
                            s.engine.projects.iter().enumerate().find_map(|(i, proj)| {
                                if proj.path.trim().is_empty() {
                                    return None;
                                }
                                let pc = std::fs::canonicalize(&proj.path)
                                    .unwrap_or_else(|_| std::path::PathBuf::from(&proj.path));
                                canon_file
                                    .strip_prefix(&pc)
                                    .ok()
                                    .map(|r| (i, r.to_string_lossy().replace('\\', "/")))
                            })
                        {
                            s.select_project(idx);
                            s.open_workspace_file(rel_str);
                        }
                    }
                }
                true
            });
        }
    });

    let hk_handle = handle.clone();
    std::thread::spawn(move || {
        // 1. OS Global Hotkey (Alt+Shift+Space on Windows/Linux, Super+Shift+Space on macOS)
        let _hk_manager = GlobalHotKeyManager::new().ok().and_then(|mgr| {
            let mods = if cfg!(target_os = "macos") {
                Modifiers::SUPER | Modifiers::SHIFT
            } else {
                Modifiers::ALT | Modifiers::SHIFT
            };
            let hk = HotKey::new(Some(mods), Code::Space);
            let hk_id = hk.id();
            if mgr.register(hk).is_ok() {
                watchman_ui::app_log_line("os.hotkey", "Registered global Quick Composer hotkey");
                let h = hk_handle.clone();
                std::thread::spawn(move || {
                    let rx = GlobalHotKeyEvent::receiver();
                    while let Ok(ev) = rx.recv() {
                        if ev.id == hk_id && ev.state == HotKeyState::Pressed {
                            h.update_if(|s, _| {
                                s.open_quick_composer();
                                true
                            });
                        }
                    }
                });
                Some(mgr)
            } else {
                None
            }
        });

        // 2. OS System Tray Icon & Menu
        let menu = Menu::new();
        let show = MenuItem::with_id("tray-show", "Show Watchman", true, None);
        let minibar = MenuItem::with_id("tray-minibar", "Minimize to Floating Bar", true, None);
        let air = MenuItem::with_id("tray-air-menu", "Spatial Air Menu", true, None);
        let quick = MenuItem::with_id("tray-quick", "Quick Composer", true, None);
        let new_s = MenuItem::with_id("tray-new-session", "New Session", true, None);
        let term = MenuItem::with_id("tray-terminal", "Toggle Terminal", true, None);
        let sync = MenuItem::with_id("tray-sync", "Sync Now", true, None);
        let prefs = MenuItem::with_id("tray-settings", "Settings…", true, None);
        let quit = MenuItem::with_id("tray-quit", "Quit Watchman", true, None);
        let _ = menu.append_items(&[&show, &minibar, &air, &quick, &new_s, &term, &sync, &prefs, &quit]);

        let mut builder = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_tooltip("Watchman");
        if let Some(icon) = build_tray_rgba_icon() {
            builder = builder.with_icon(icon);
        }

        let Ok(_tray) = builder.build() else {
            watchman_ui::app_log_line("os.tray", "Tray unavailable in current session");
            return;
        };
        watchman_ui::app_log_line("os.tray", "Mounted native OS system tray icon");

        // Handle direct left-click on the tray icon to restore & focus Watchman
        let click_handle = handle.clone();
        std::thread::spawn(move || {
            let click_rx = TrayIconEvent::receiver();
            while let Ok(ev) = click_rx.recv() {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = ev
                {
                    click_handle.update_if(|s, _| {
                        s.restore_from_floating_bar();
                        let _ = s.dispatch_tray_action(TrayAction::ShowWindow);
                        true
                    });
                }
            }
        });

        let rx = MenuEvent::receiver();
        while let Ok(ev) = rx.recv() {
            let id = ev.id.0.clone();
            handle.update_if(move |s, _| {
                match id.as_str() {
                    "tray-show" => {
                        s.restore_from_floating_bar();
                        let _ = s.dispatch_tray_action(TrayAction::ShowWindow);
                    }
                    "tray-minibar" => s.minimize_to_floating_bar(),
                    "tray-air-menu" => s.toggle_spatial_air_hud(),
                    "tray-quick" => s.open_quick_composer(),
                    "tray-new-session" => {
                        s.restore_from_floating_bar();
                        let _ = s.dispatch_tray_action(TrayAction::ShowWindow);
                        let _ = s.dispatch_tray_action(TrayAction::NewSession);
                    }
                    "tray-terminal" => {
                        s.restore_from_floating_bar();
                        let _ = s.dispatch_tray_action(TrayAction::ShowWindow);
                        let _ = s.dispatch_tray_action(TrayAction::ToggleTerminal);
                    }
                    "tray-sync" => {
                        let _ = s.dispatch_tray_action(TrayAction::SyncNow);
                    }
                    "tray-settings" => {
                        s.restore_from_floating_bar();
                        let _ = s.dispatch_tray_action(TrayAction::ShowWindow);
                        let _ = s.dispatch_tray_action(TrayAction::OpenSettings);
                    }
                    "tray-quit"
                        if s.dispatch_tray_action(TrayAction::Quit).is_none() => {
                            s.persist_all_terminal_histories();
                            s.save_terminal_layout();
                            let _ = watchman_ui::perform_clean_shutdown(RunningWork::default(), true);
                            std::process::exit(0);
                        }
                    _ => {}
                }
                true
            });
        }
    });
}

/// CLI launch flags parsed by `watchman-desktop` (including `--single-panel` quick-window mode).
/// Topic: desktop launch
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DesktopLaunchOptions {
    pub single_panel: bool,
}

impl DesktopLaunchOptions {
    /// Returns the initial logical window size `(width, height)` for the active launch mode.
    /// Topic: desktop launch
    pub fn window_size(self) -> (f32, f32) {
        if self.single_panel {
            (640.0, 720.0)
        } else {
            (1280.0, 800.0)
        }
    }
}

/// Parses `watchman-desktop` CLI launch flags from an iterator of argument strings.
/// Topic: desktop launch
pub fn parse_launch_flags<I, S>(args: I) -> DesktopLaunchOptions
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let single_panel = args
        .into_iter()
        .any(|a| a.as_ref().trim() == "--single-panel");
    DesktopLaunchOptions { single_panel }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies `--single-panel` switches the initial desktop window to compact 640x720 mode.
    /// Topic: tests
    #[test]
    fn parses_single_panel_launch_flag_and_window_size() {
        let default_opts = parse_launch_flags(["watchman.exe"]);
        assert!(!default_opts.single_panel);
        assert_eq!(default_opts.window_size(), (1280.0, 800.0));

        let single_opts = parse_launch_flags(["watchman.exe", "--single-panel"]);
        assert!(single_opts.single_panel);
        assert_eq!(single_opts.window_size(), (640.0, 720.0));
    }
}
