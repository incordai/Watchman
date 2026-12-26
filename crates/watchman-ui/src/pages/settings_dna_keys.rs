//! Phase 6/Step 3 Deep Settings:
//! - Owner & Agent DNA per-field table editor (`SettingsSection::Dna`)
//! - Persistent customizable Keybindings remapper (`SettingsSection::Keybindings`, `keybindings.json`)

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, form_surface, glass_input, settings_group, settings_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

pub fn dna_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let header_bar = settings_group(
        t,
        Some("User & Agent DNA (inmem HTTP)"),
        vec![settings_row(
            t,
            "DNA Snapshot & Watchers",
            Some("GET /memory/dna/snapshot · POST /memory/dna/observe/run & /watch/run"),
            row()
                .center_y()
                .gap(6.0)
                .child(badge(
                    t,
                    if s.host.dna_present || !s.deep.dna_fields.is_empty() {
                        format!("{} fields", s.deep.dna_fields.len())
                    } else {
                        "Offline".into()
                    },
                    if s.host.dna_present { t.sage } else { t.content_faint },
                ))
                .child(button(
                    t,
                    "dna-observe-btn",
                    "Run Observer",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.run_host_action("dna_observe"),
                ))
                .child(button(
                    t,
                    "dna-watch-btn",
                    "Run Watchers",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.run_host_action("dna_watch"),
                )),
        )],
    );

    let fields_el = if s.deep.dna_fields.is_empty() {
        form_surface(
            t,
            Some("Recorded DNA Fields"),
            text("No DNA fields loaded yet. Add a field below or click Run Observer with inmem online.")
                .font(typo::small())
                .color(t.content_muted),
        )
    } else {
        settings_group(
            t,
            Some("Recorded DNA Fields"),
            s.deep
                .dna_fields
                .iter()
                .take(30)
                .map(|f| {
                    let sub = format!("{} · {}", f.section, f.value);
                    settings_row(
                        t,
                        f.key.clone(),
                        Some(sub.as_str()),
                        badge(t, f.source.clone(), t.accent),
                    )
                })
                .collect(),
        )
    };

    let edit_form = form_surface(
        t,
        Some("Add / Update DNA Field"),
        row()
            .w_full()
            .gap(8.0)
            .child(
                el().w(200.0).child(glass_input(
                    t,
                    kit,
                    "dna-field-key",
                    &s.deep.dna_key_input,
                    "Field key (e.g. tone)",
                    None,
                    |st: &mut WatchmanState| &mut st.deep.dna_key_input,
                )),
            )
            .child(
                el().grow(1.0).child(glass_input(
                    t,
                    kit,
                    "dna-field-val",
                    &s.deep.dna_val_input,
                    "Value stored in owner/assistant DNA…",
                    None,
                    |st: &mut WatchmanState| &mut st.deep.dna_val_input,
                )),
            )
            .child(button(
                t,
                "dna-field-save",
                "Save Field",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                None,
                |st: &mut WatchmanState| st.save_dna_field_action(),
            )),
    );

    col()
        .key("settings-deep-dna")
        .w_full()
        .gap(14.0)
        .child(header_bar)
        .child(fields_el)
        .child(edit_form)
}

pub fn keybindings_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let rows: Vec<El> = s
        .deep
        .keybindings
        .iter()
        .map(|kb| {
            let id_sel = kb.id.clone();
            let sc_sel = kb.shortcut.clone();
            let active = s.deep.kb_edit_id.as_deref() == Some(kb.id.as_str());
            settings_row(
                t,
                kb.label.clone(),
                Some(kb.id.as_str()),
                row()
                    .center_y()
                    .gap(6.0)
                    .child(badge(t, kb.shortcut.clone(), t.accent))
                    .child(button(
                        t,
                        format!("kb-edit-{}", kb.id),
                        if active { "Editing" } else { "Remap" },
                        if active {
                            ButtonKind::ActiveAccent
                        } else {
                            ButtonKind::Secondary
                        },
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.deep.kb_edit_id = Some(id_sel.clone());
                            st.deep.kb_shortcut_input = rune::TextEdit::new(&sc_sel);
                        },
                    )),
            )
        })
        .collect();

    let edit_bar = s.deep.kb_edit_id.as_ref().map(|id| {
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(text(format!("Shortcut for {id}:")).font(typo::label()).color(t.content))
            .child(
                el().w(200.0).child(glass_input(
                    t,
                    kit,
                    "kb-shortcut-in",
                    &s.deep.kb_shortcut_input,
                    "e.g. Ctrl+Shift+P",
                    Some(&ic::KEYBOARD),
                    |st: &mut WatchmanState| &mut st.deep.kb_shortcut_input,
                )),
            )
            .child(button(
                t,
                "kb-save-btn",
                "Save Keybinding",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::CHECK),
                None,
                None,
                |st: &mut WatchmanState| st.save_selected_keybinding_action(),
            ))
    });

    col()
        .key("settings-deep-keybindings")
        .w_full()
        .gap(14.0)
        .child(
            row().w_full().justify_end().child(button(
                t,
                "kb-reset-all",
                "Reset Defaults",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::REFRESH),
                None,
                None,
                |st: &mut WatchmanState| st.reset_keybindings_action(),
            )),
        )
        .children(edit_bar)
        .child(settings_group(t, Some("Workspace Shortcuts (keybindings.json)"), rows))
}
