//! Settings › Keybindings (`SettingsKeybindingsPage.tsx` 1:1 port).
//! 4 compact left-aligned icon tabs (`All`, `App`, `Workspace`, `Modified`) with search filter,
//! Command / Keybinding / When columns, inline shortcut editing, Disable/Enable, and Reset.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, glass_input, settings_group,
    settings_tabs,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{KeybindingsTab, WatchmanState};

const KB_TABS: [SettingsTabDef; 4] = [
    SettingsTabDef {
        id: "all",
        label: "All",
        icon: &ic::KEYBOARD,
        description: Some("All application and workspace keyboard shortcuts."),
    },
    SettingsTabDef {
        id: "app",
        label: "App",
        icon: &ic::APP_WINDOW,
        description: Some("Global Watchman navigation, search, and composer hotkeys."),
    },
    SettingsTabDef {
        id: "workspace",
        label: "Workspace",
        icon: &ic::TERMINAL,
        description: Some("Tabs, file editor, and terminal dock shortcuts."),
    },
    SettingsTabDef {
        id: "modified",
        label: "Modified",
        icon: &ic::SLIDERS_HORIZONTAL,
        description: Some("Shortcuts customized or disabled in keybindings.json."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let tab = s.sys.kb_tab;
    let active_id = match tab {
        KeybindingsTab::All => "all",
        KeybindingsTab::App => "app",
        KeybindingsTab::Workspace => "workspace",
        KeybindingsTab::Modified => "modified",
    };

    let tab_bar = settings_tabs(t, "kb", &KB_TABS, active_id, |st: &mut WatchmanState, id| {
        st.sys.kb_tab = match id {
            "app" => KeybindingsTab::App,
            "workspace" => KeybindingsTab::Workspace,
            "modified" => KeybindingsTab::Modified,
            _ => KeybindingsTab::All,
        };
    });

    let panel_key = match tab {
        KeybindingsTab::All => "kb-panel-all",
        KeybindingsTab::App => "kb-panel-app",
        KeybindingsTab::Workspace => "kb-panel-workspace",
        KeybindingsTab::Modified => "kb-panel-modified",
    };

    let q = s.sys.kb_search.text.trim().to_lowercase();
    let filtered: Vec<_> = s
        .sys
        .keybindings
        .iter()
        .filter(|kb| match tab {
            KeybindingsTab::All => true,
            KeybindingsTab::App => kb.category == "app",
            KeybindingsTab::Workspace => kb.category == "workspace",
            KeybindingsTab::Modified => kb.disabled || kb.shortcut != kb.default_shortcut,
        })
        .filter(|kb| {
            if q.is_empty() {
                true
            } else {
                kb.label.to_lowercase().contains(&q)
                    || kb.shortcut.to_lowercase().contains(&q)
                    || kb.when.to_lowercase().contains(&q)
                    || kb.id.to_lowercase().contains(&q)
            }
        })
        .collect();

    let count_label = if filtered.len() == 1 {
        "1 binding".to_string()
    } else {
        format!("{} bindings", filtered.len())
    };

    let toolbar = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(
                    el().w(240.0).child(glass_input(
                        t,
                        kit,
                        "kb-search-input",
                        &s.sys.kb_search,
                        "Filter shortcuts…",
                        None,
                        |st: &mut WatchmanState| &mut st.sys.kb_search,
                    )),
                )
                .child(badge(t, count_label, t.content_muted)),
        )
        .child(button(
            t,
            "kb-reset-all",
            "Reset All",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::ROTATE_CCW),
            None,
            Some("Restore every shortcut in keybindings.json to its default"),
            |st: &mut WatchmanState| st.sys_reset_all_keybindings(),
        ));

    // Exact SettingsKeybindingsPage table header: Command · Keybinding · When
    let header = row()
        .w_full()
        .px(16.0)
        .py(8.0)
        .fill(t.card_hover_bg)
        .center_y()
        .gap(12.0)
        .child(
            el().grow(1.0).min_w(0.0).child(
                text("COMMAND")
                    .font(typo::section_title())
                    .color(t.content_faint),
            ),
        )
        .child(
            el().w(260.0).child(
                text("KEYBINDING")
                    .font(typo::section_title())
                    .color(t.content_faint),
            ),
        )
        .child(
            el().w(90.0).child(
                text("WHEN")
                    .font(typo::section_title())
                    .color(t.content_faint),
            ),
        );

    let mut rows: Vec<El> = vec![header];
    if filtered.is_empty() {
        rows.push(
            el().w_full().px(16.0).py(16.0).child(
                text("No matching bindings")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        );
    } else {
        for kb in filtered {
            let id_edit = kb.id.clone();
            let id_disable = kb.id.clone();
            let id_reset = kb.id.clone();
            let is_editing = s.sys.kb_edit_id.as_deref() == Some(kb.id.as_str());
            let modified = kb.disabled || kb.shortcut != kb.default_shortcut;

            let binding_ctrl = if is_editing {
                row()
                    .w(260.0)
                    .center_y()
                    .gap(6.0)
                    .child(
                        el().w(122.0).child(glass_input(
                            t,
                            kit,
                            format!("kb-in-{}", kb.id),
                            &s.sys.kb_shortcut_input,
                            "Ctrl+K",
                            None,
                            |st: &mut WatchmanState| &mut st.sys.kb_shortcut_input,
                        )),
                    )
                    .child(button(
                        t,
                        "kb-save-btn",
                        "Save",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.sys_save_edit_keybinding(),
                    ))
                    .child(button(
                        t,
                        "kb-cancel-btn",
                        "Cancel",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.sys_cancel_edit_keybinding(),
                    ))
            } else {
                let mut ctrl = row()
                    .w(260.0)
                    .center_y()
                    .gap(6.0)
                    .child(
                        el().px(8.0)
                            .py(4.0)
                            .radius(dim::RADIUS_CHIP)
                            .border(1.0, if kb.disabled { t.stroke } else { t.stroke_strong })
                            .fill(if kb.disabled { t.canvas_bg } else { t.card_bg })
                            .child(
                                text(if kb.disabled {
                                    "Disabled".to_string()
                                } else {
                                    kb.shortcut.clone()
                                })
                                .font(typo::mono())
                                .color(if kb.disabled {
                                    t.content_faint
                                } else {
                                    t.content
                                }),
                            ),
                    )
                    .child(button(
                        t,
                        format!("kb-edit-{}", kb.id),
                        "Edit",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| st.sys_start_edit_keybinding(&id_edit),
                    ))
                    .child(button(
                        t,
                        format!("kb-disable-{}", kb.id),
                        if kb.disabled { "Enable" } else { "Disable" },
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| st.sys_toggle_disable_keybinding(&id_disable),
                    ));
                if modified {
                    ctrl = ctrl.child(button(
                        t,
                        format!("kb-reset-{}", kb.id),
                        "",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::ROTATE_CCW),
                        None,
                        Some("Reset shortcut to default"),
                        move |st: &mut WatchmanState| st.sys_reset_one_keybinding(&id_reset),
                    ));
                }
                ctrl
            };

            let mut label_row = row().center_y().gap(6.0).child(
                text(kb.label.clone())
                    .font(typo::body())
                    .color(if kb.disabled {
                        t.content_faint
                    } else {
                        t.content
                    }),
            );
            if modified {
                label_row = label_row.child(badge(
                    t,
                    if kb.disabled { "Disabled" } else { "Custom" },
                    if kb.disabled { t.content_faint } else { t.accent },
                ));
            }

            rows.push(
                row()
                    .key(format!("kb-row-{}", kb.id))
                    .w_full()
                    .px(16.0)
                    .py(10.0)
                    .center_y()
                    .gap(12.0)
                    .child(el().grow(1.0).min_w(0.0).child(label_row))
                    .child(binding_ctrl)
                    .child(
                        el().w(90.0).child(
                            text(kb.when.clone())
                                .font(typo::mono())
                                .color(t.content_faint),
                        ),
                    ),
            );
        }
    }

    col()
        .key("settings-keybindings-page")
        .w_full()
        .gap(14.0)
        .child(tab_bar)
        .child(
            col()
                .key(panel_key)
                .w_full()
                .gap(12.0)
                .child(toolbar)
                .child(settings_group(t, Some("Shortcuts"), rows)),
        )
}
