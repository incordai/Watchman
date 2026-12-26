//! Cross-platform tray menu specification & action guard (`app/tray.rs` pure-Rust port).
//! Works identically across macOS menu bar, Windows notification area, and Linux StatusNotifier.

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};

use super::shutdown_guard::{RunningWork, shutdown_block_reason};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TrayAction {
    ShowWindow,
    NewSession,
    ToggleTerminal,
    OpenSettings,
    SyncNow,
    Quit,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrayMenuItem {
    pub id: &'static str,
    pub label: &'static str,
    pub action: TrayAction,
    pub enabled: bool,
}

pub fn build_tray_menu(sync_online: bool) -> Vec<TrayMenuItem> {
    vec![
        TrayMenuItem { id: "tray-show", label: "Show Watchman", action: TrayAction::ShowWindow, enabled: true },
        TrayMenuItem { id: "tray-new-session", label: "New Session", action: TrayAction::NewSession, enabled: true },
        TrayMenuItem { id: "tray-terminal", label: "Toggle Terminal", action: TrayAction::ToggleTerminal, enabled: true },
        TrayMenuItem { id: "tray-sync", label: "Sync Cloud Now", action: TrayAction::SyncNow, enabled: sync_online },
        TrayMenuItem { id: "tray-settings", label: "Settings…", action: TrayAction::OpenSettings, enabled: true },
        TrayMenuItem { id: "tray-quit", label: "Quit Watchman", action: TrayAction::Quit, enabled: true },
    ]
}

/// Evaluates whether Quit from the tray should proceed immediately or ask confirmation first.
pub fn tray_quit_warning(work: RunningWork) -> Option<String> {
    shutdown_block_reason(work)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_tray_menu_and_guards_unsynced_quit() {
        let m = build_tray_menu(false);
        assert!(m.iter().any(|i| i.action == TrayAction::ShowWindow));
        assert!(m.iter().any(|i| i.action == TrayAction::SyncNow && !i.enabled));
        assert!(tray_quit_warning(RunningWork { agents: 1, terminals: 0, unsynced_cloud: false }).is_some());
        assert!(tray_quit_warning(RunningWork::default()).is_none());
    }
}
