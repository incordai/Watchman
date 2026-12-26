//! Cross-platform application menu bar specification (`app/menu.rs` port — macOS/Windows/Linux).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppMenuCommand {
    pub id: &'static str,
    pub label: &'static str,
    pub shortcut: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppMenuGroup {
    pub title: &'static str,
    pub items: Vec<AppMenuCommand>,
}

fn mod_label() -> &'static str {
    if cfg!(target_os = "macos") { "Cmd" } else { "Ctrl" }
}

pub fn build_app_menu() -> Vec<AppMenuGroup> {
    let m = mod_label();
    vec![
        AppMenuGroup {
            title: "File",
            items: vec![
                AppMenuCommand { id: "new-tab", label: "New Session Tab", shortcut: if m == "Cmd" { "Cmd+T" } else { "Ctrl+T" } },
                AppMenuCommand { id: "quick-open", label: "Quick Open File…", shortcut: if m == "Cmd" { "Cmd+P" } else { "Ctrl+P" } },
                AppMenuCommand { id: "save-file", label: "Save File", shortcut: if m == "Cmd" { "Cmd+S" } else { "Ctrl+S" } },
                AppMenuCommand { id: "close-tab", label: "Close Tab", shortcut: if m == "Cmd" { "Cmd+W" } else { "Ctrl+W" } },
            ],
        },
        AppMenuGroup {
            title: "View",
            items: vec![
                AppMenuCommand { id: "quick-search", label: "Quick Search", shortcut: if m == "Cmd" { "Cmd+K" } else { "Ctrl+K" } },
                AppMenuCommand { id: "toggle-rail", label: "Toggle Project Rail", shortcut: if m == "Cmd" { "Cmd+B" } else { "Ctrl+B" } },
                AppMenuCommand { id: "toggle-terminal", label: "Toggle Terminal", shortcut: if m == "Cmd" { "Cmd+`" } else { "Ctrl+`" } },
                AppMenuCommand { id: "settings", label: "Settings…", shortcut: if m == "Cmd" { "Cmd+," } else { "Ctrl+," } },
            ],
        },
    ]
}
