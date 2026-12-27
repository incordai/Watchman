//! Project modals opened from the Project 3-dots (`⋯`) popup:
//! 1. `Background Image` modal (`ProjectBackgroundDialog.tsx`): OS picker, live GPU preview, opacity slider, remove
//! 2. `Theme colours` modal (`ProjectThemeDialog.tsx`): per-project accent swatches, Hue, Saturation, Use app colours
//! 3. `Remove project` confirmation modal (`RemoveProjectDialog.tsx`)

#![forbid(unsafe_code)]

// Imports keyboard handling, GitHub clone validation, and inset/input widgets for Add Project modal.
use rune::{El, Key, SurfaceFit, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{parse_github_clone_url, valid_project_name};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, button, color_swatches, glass_icon, glass_input, glass_modal,
    neu_inset, settings_row, slider_row,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{AddProjectMode, WatchmanState};

/// Appends active project dialogs (background, theme, remove, and Add Project) onto overlays.
/// Topic: project dialogs ui
pub fn push_modals(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) {
    // 1. Project Background Image Dialog (`ProjectBackgroundDialog.tsx`)
    if let Some((path, name)) = s.proj.background_dialog_project.clone() {
        let bg_info = s.project_background_image(&path);
        let has_bg = s
            .proj
            .appearance_for(&path)
            .and_then(|a| a.background_path.as_ref())
            .is_some();
        let opacity = s
            .proj
            .appearance_for(&path)
            .and_then(|a| a.background_opacity)
            .unwrap_or(0.22)
            .clamp(0.05, 0.75);

        let preview = if let Some((img, op)) = bg_info {
            el().w_full()
                .h(120.0)
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(t.base)
                .border(t.hair, t.stroke_strong)
                .child(
                    el().w_full()
                        .h_full()
                        .opacity(op)
                        .pixels_fit(img.pixels(), SurfaceFit::Fill),
                )
        } else {
            col()
                .w_full()
                .h(120.0)
                .center()
                .gap(6.0)
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(t.content.alpha(0.04))
                .border(t.hair, t.stroke)
                .child(glass_icon(t, &ic::IMAGE_PLUS, 22.0, t.content_faint))
                .child(
                    text("No project background image set")
                        .font(typo::small())
                        .color(t.content_faint),
                )
        };

        let p_pick = path.clone();
        let p_clear = path.clone();
        let p_op = path.clone();

        let actions = row()
            .w_full()
            .gap(8.0)
            .center_y()
            .child(button(
                t,
                "proj-bg-choose",
                if has_bg {
                    "Change image…"
                } else {
                    "Choose image…"
                },
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::IMAGE_PLUS),
                None,
                None,
                move |s: &mut WatchmanState| s.pick_project_background(p_pick.clone()),
            ))
            .children(has_bg.then(|| {
                button(
                    t,
                    "proj-bg-remove",
                    "Remove image",
                    ButtonKind::Danger,
                    ButtonSize::Sm,
                    Some(&ic::TRASH2),
                    None,
                    None,
                    move |s: &mut WatchmanState| s.clear_project_background(p_clear.clone()),
                )
            }));

        let body = col()
            .key("proj-bg-dialog-body")
            .w_full()
            .gap(12.0)
            .child(preview)
            .child(actions)
            .child(slider_row(
                t,
                kit,
                "proj-bg-opacity-slider",
                "Opacity",
                Some("Image visibility behind the glass workspace"),
                opacity * 100.0,
                5.0..=75.0,
                1.0,
                format!("{}%", (opacity * 100.0).round() as u32),
                move |s: &mut WatchmanState, pct| {
                    s.set_project_background_opacity(p_op.clone(), pct / 100.0);
                },
            ));

        let footer = button(
            t,
            "proj-bg-done",
            "Done",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::CHECK),
            None,
            None,
            |s: &mut WatchmanState| s.proj.background_dialog_project = None,
        );

        let sub = format!("Choose a background image for {name}");
        overlays.push(glass_modal(
            "proj-bg-modal",
            t,
            "Background image",
            Some(sub.as_str()),
            430.0,
            body,
            Some(footer),
            |s: &mut WatchmanState| s.proj.background_dialog_project = None,
        ));
    }

    // 2. Project Theme Colours Dialog (`ProjectThemeDialog.tsx`)
    if let Some((path, name)) = s.proj.theme_dialog_project.clone() {
        let app = s.proj.appearance_for(&path);
        let has_custom = s.project_has_custom_theme(&path);
        let cur_accent = app.and_then(|a| a.theme_accent_index).unwrap_or(s.accent);
        let cur_hue = app.and_then(|a| a.theme_hue).unwrap_or(s.theme_hue);
        let cur_sat = app
            .and_then(|a| a.theme_saturation)
            .unwrap_or(s.theme_saturation);

        let p_acc = path.clone();
        let p_hue = path.clone();
        let p_sat = path.clone();
        let p_reset = path.clone();

        let body = col()
            .key("proj-theme-dialog-body")
            .w_full()
            .gap(10.0)
            .child(settings_row(
                t,
                "Accent colour",
                Some("Overrides the app accent while this project is open"),
                color_swatches(t, cur_accent, move |s: &mut WatchmanState, idx| {
                    s.set_project_theme_accent(p_acc.clone(), idx);
                }),
            ))
            .child(slider_row(
                t,
                kit,
                "proj-theme-hue-slider",
                "Hue",
                Some("Surface glass tint angle (0°–360°)"),
                cur_hue,
                0.0..=360.0,
                1.0,
                format!("{}°", cur_hue.round() as u32),
                move |s: &mut WatchmanState, val| s.set_project_theme_hue(p_hue.clone(), val),
            ))
            .child(slider_row(
                t,
                kit,
                "proj-theme-sat-slider",
                "Saturation",
                Some("Glass tint saturation (0%–35%)"),
                cur_sat,
                0.0..=35.0,
                1.0,
                format!("{}%", cur_sat.round() as u32),
                move |s: &mut WatchmanState, val| {
                    s.set_project_theme_saturation(p_sat.clone(), val)
                },
            ));

        let footer = row()
            .w_full()
            .justify_between()
            .center_y()
            .gap(8.0)
            .child(
                if has_custom {
                    button(
                        t,
                        "proj-theme-reset",
                        "Use app colours",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        Some(&ic::UNDO2),
                        None,
                        None,
                        move |s: &mut WatchmanState| s.reset_project_theme(p_reset.clone()),
                    )
                } else {
                    text("Using app colours")
                        .font(typo::small())
                        .color(t.content_faint)
                },
            )
            .child(button(
                t,
                "proj-theme-done",
                "Done",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::CHECK),
                None,
                None,
                |s: &mut WatchmanState| s.proj.theme_dialog_project = None,
            ));

        let sub = format!("Colours for {name} while it is open");
        overlays.push(glass_modal(
            "proj-theme-modal",
            t,
            "Theme colours",
            Some(sub.as_str()),
            430.0,
            body,
            Some(footer),
            |s: &mut WatchmanState| s.proj.theme_dialog_project = None,
        ));
    }

    // 3. Confirm Remove Project Modal
    if let Some((path, name)) = s.proj.confirm_remove_project.clone() {
        let p_go = path.clone();
        let body = col()
            .gap(8.0)
            .child(
                text(format!("Remove '{name}' from your Watchman sidebar?"))
                    .font(typo::label())
                    .color(t.content)
                    .wrap(),
            )
            .child(text(path).font(typo::mono()).color(t.content_faint).wrap())
            .child(
                text("Its Proxy and Auditor automations will also be removed. Files on disk are never deleted.")
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
            );
        let footer = row()
            .gap(8.0)
            .child(button(
                t,
                "proj-rem-cancel",
                "Cancel",
                ButtonKind::Ghost,
                ButtonSize::Sm,
                None,
                None,
                None,
                |s: &mut WatchmanState| s.proj.confirm_remove_project = None,
            ))
            .child(button(
                t,
                "proj-rem-go",
                "Remove",
                ButtonKind::Danger,
                ButtonSize::Sm,
                Some(&ic::TRASH2),
                None,
                None,
                move |s: &mut WatchmanState| s.confirm_remove_project(p_go.clone()),
            ));
        overlays.push(glass_modal(
            "proj-remove-modal",
            t,
            "Remove project",
            None,
            380.0,
            body,
            Some(footer),
            |s: &mut WatchmanState| s.proj.confirm_remove_project = None,
        ));
    }

    // 4. Add Project Modal (Local folder or Clone from GitHub)
    push_add_project_modal(s, t, kit, overlays);
}

/// Renders the Add Project modal with Local folder and From GitHub tabs.
/// Topic: add project dialog
fn push_add_project_modal(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) {
    let Some(dlg) = s.proj.add_project_dialog.as_ref() else {
        return;
    };

    let tabs = row()
        .w_full()
        .gap(8.0)
        .child(button(
            t,
            "add-proj-tab-local",
            "Local folder",
            if dlg.mode == AddProjectMode::Local {
                ButtonKind::Primary
            } else {
                ButtonKind::Secondary
            },
            ButtonSize::Sm,
            Some(&ic::FOLDER),
            None,
            None,
            |st: &mut WatchmanState| st.set_add_project_mode(AddProjectMode::Local),
        ))
        .child(button(
            t,
            "add-proj-tab-github",
            "From GitHub",
            if dlg.mode == AddProjectMode::GitHub {
                ButtonKind::Primary
            } else {
                ButtonKind::Secondary
            },
            ButtonSize::Sm,
            Some(&ic::GITHUB),
            None,
            None,
            |st: &mut WatchmanState| st.set_add_project_mode(AddProjectMode::GitHub),
        ));

    let (body, footer) = match dlg.mode {
        AddProjectMode::Local => build_local_add_project_tab(dlg, t, tabs),
        AddProjectMode::GitHub => build_github_add_project_tab(dlg, t, kit, tabs),
    };

    overlays.push(glass_modal(
        "add-project-modal",
        t,
        "Add project",
        Some("Open a local folder or clone from GitHub"),
        490.0,
        body,
        Some(footer),
        |st: &mut WatchmanState| st.close_add_project_dialog(),
    ));
}

/// Builds the Local folder tab body and footer for the Add Project modal.
/// Topic: add project dialog
fn build_local_add_project_tab(
    dlg: &crate::state::AddProjectDialogState,
    t: &WatchmanTheme,
    tabs: El,
) -> (El, El) {
    let mut body = col()
        .w_full()
        .min_w(0.0)
        .gap(12.0)
        .child(tabs)
        .child(
            text("Open an existing project folder on this computer and add it to your Watchman sidebar.")
                .font(typo::small())
                .color(t.content_secondary)
                .w_full()
                .min_w(0.0)
                .wrap(),
        );
    if let Some(ref err) = dlg.error {
        body = body.child(
            text(err.clone())
                .font(typo::badge())
                .color(t.danger)
                .w_full()
                .min_w(0.0)
                .wrap(),
        );
    }
    let footer = row()
        .w_full()
        .justify_end()
        .gap(8.0)
        .child(button(
            t,
            "add-proj-local-cancel",
            "Cancel",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.close_add_project_dialog(),
        ))
        .child(button(
            t,
            "add-proj-local-browse",
            "Choose folder…",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::FOLDER),
            None,
            None,
            |st: &mut WatchmanState| st.browse_and_add_local_project(),
        ));
    (body, footer)
}

/// Descriptor for a labeled input row inside the From GitHub tab.
/// Topic: add project dialog
struct GithubInputField<'a> {
    label: &'static str,
    input_key: &'static str,
    value: &'a rune::TextEdit,
    placeholder: &'a str,
    icon: &'static rune::Icon,
    err: Option<String>,
    accessor: fn(&mut WatchmanState) -> &mut rune::TextEdit,
}

/// Renders a labeled text input inside the From GitHub tab with Enter/Escape shortcuts and optional inline error.
/// Topic: add project dialog
fn github_labeled_input(t: &WatchmanTheme, kit: &Kit, field: GithubInputField<'_>) -> El {
    col()
        .w_full()
        .min_w(0.0)
        .gap(4.0)
        .child(text(field.label).font(typo::badge()).color(t.content_muted))
        .child(
            el().w_full()
                .min_w(0.0)
                .on_key(|st: &mut WatchmanState, ev, _| {
                    if ev.key == Key::Enter {
                        st.confirm_clone_github_project();
                        return true;
                    }
                    if ev.key == Key::Escape {
                        st.close_add_project_dialog();
                        return true;
                    }
                    false
                })
                .child(glass_input(
                    t,
                    kit,
                    field.input_key,
                    field.value,
                    field.placeholder,
                    Some(field.icon),
                    field.accessor,
                )),
        )
        .children(field.err.map(|e| {
            text(e)
                .font(typo::badge())
                .color(t.danger)
                .w_full()
                .min_w(0.0)
                .wrap()
        }))
}

/// Renders the destination parent folder picker and live clone-path preview for From GitHub.
/// Topic: add project dialog
fn github_location_field(t: &WatchmanTheme, place: &str, preview_path: Option<String>) -> El {
    col()
        .w_full()
        .min_w(0.0)
        .gap(4.0)
        .child(
            text("Folder location")
                .font(typo::badge())
                .color(t.content_muted),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .gap(8.0)
                .child(neu_inset(
                    el().grow(1.0).shrink().min_w(0.0).px(8.0).py(6.0).child(
                        text(place.to_string())
                            .font(typo::mono())
                            .color(t.content_secondary)
                            .truncate(),
                    ),
                    t,
                    6.0,
                ))
                .child(button(
                    t,
                    "add-proj-change-place",
                    "Choose folder…",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::FOLDER),
                    None,
                    None,
                    |st: &mut WatchmanState| st.pick_add_project_place_dialog(),
                )),
        )
        .children(preview_path.map(|p| {
            text(format!("It will be cloned to {p}"))
                .font(typo::badge())
                .color(t.content_faint)
                .w_full()
                .min_w(0.0)
                .wrap()
        }))
}

/// Derived validation state for the From GitHub clone form.
/// Topic: add project dialog
struct GithubClonePreview {
    url_err: Option<String>,
    name_err: Option<String>,
    preview_path: Option<String>,
    folder_placeholder: String,
    can_clone: bool,
}

/// Computes live URL/folder validation errors and destination preview path for From GitHub.
/// Topic: add project dialog
fn evaluate_github_clone_preview(dlg: &crate::state::AddProjectDialogState) -> GithubClonePreview {
    let raw_url = dlg.repo_url_input.text.trim();
    let parsed = (!raw_url.is_empty()).then(|| parse_github_clone_url(raw_url));
    let parsed_ok = parsed.as_ref().and_then(|r| r.as_ref().ok());
    let url_err = parsed.as_ref().and_then(|r| r.as_ref().err()).cloned();
    let custom_name = dlg.folder_name_input.text.trim();
    let effective_name = if !custom_name.is_empty() {
        Some(custom_name.to_string())
    } else {
        parsed_ok.map(|p| p.suggested_folder_name.clone())
    };
    let name_err = if !custom_name.is_empty() {
        valid_project_name(custom_name).err()
    } else {
        None
    };
    let preview_path = effective_name.as_ref().and_then(|name| {
        if name_err.is_none() && !dlg.place.trim().is_empty() {
            let sep = if dlg.place.ends_with(['/', '\\']) { "" } else { "\\" };
            Some(format!("{}{}{}", dlg.place.trim(), sep, name))
        } else {
            None
        }
    });
    let folder_placeholder = parsed_ok
        .map(|p| format!("Auto: {}", p.suggested_folder_name))
        .unwrap_or_else(|| "Folder name (auto from repo)…".into());
    let can_clone = parsed_ok.is_some() && name_err.is_none() && !dlg.busy;
    GithubClonePreview {
        url_err,
        name_err,
        preview_path,
        folder_placeholder,
        can_clone,
    }
}

/// Builds the From GitHub tab footer with Cancel and Clone & add project actions.
/// Topic: add project dialog
fn github_clone_footer(t: &WatchmanTheme, busy: bool, can_clone: bool) -> El {
    row()
        .w_full()
        .justify_end()
        .gap(8.0)
        .child(button(
            t,
            "add-proj-gh-cancel",
            "Cancel",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.close_add_project_dialog(),
        ))
        .child(button(
            t,
            "add-proj-gh-clone",
            if busy { "Cloning…" } else { "Clone & add project" },
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::CHECK),
            None,
            None,
            move |st: &mut WatchmanState| {
                if can_clone {
                    st.confirm_clone_github_project();
                }
            },
        ))
}

/// Builds the From GitHub tab body and footer for cloning a repository into a selected folder.
/// Topic: add project dialog
fn build_github_add_project_tab(
    dlg: &crate::state::AddProjectDialogState,
    t: &WatchmanTheme,
    kit: &Kit,
    tabs: El,
) -> (El, El) {
    let pv = evaluate_github_clone_preview(dlg);
    let mut body = col()
        .w_full()
        .min_w(0.0)
        .gap(12.0)
        .child(tabs)
        .child(
            text("Paste a GitHub repository URL or owner/repo. Watchman will clone it into the folder you choose and add it as a project.")
                .font(typo::small())
                .color(t.content_secondary)
                .w_full()
                .min_w(0.0)
                .wrap(),
        )
        .child(github_labeled_input(
            t,
            kit,
            GithubInputField {
                label: "GitHub or Git URL",
                input_key: "add-proj-url-in",
                value: &dlg.repo_url_input,
                placeholder: "https://github.com/owner/repo or owner/repo",
                icon: &ic::GITHUB,
                err: pv.url_err,
                accessor: |st: &mut WatchmanState| {
                    &mut st
                        .proj
                        .add_project_dialog
                        .as_mut()
                        .expect("add project dialog open")
                        .repo_url_input
                },
            },
        ))
        .child(github_labeled_input(
            t,
            kit,
            GithubInputField {
                label: "Folder name (optional)",
                input_key: "add-proj-folder-in",
                value: &dlg.folder_name_input,
                placeholder: pv.folder_placeholder.as_str(),
                icon: &ic::FOLDER_PLUS,
                err: pv.name_err,
                accessor: |st: &mut WatchmanState| {
                    &mut st
                        .proj
                        .add_project_dialog
                        .as_mut()
                        .expect("add project dialog open")
                        .folder_name_input
                },
            },
        ))
        .child(github_location_field(t, &dlg.place, pv.preview_path));

    if let Some(ref err) = dlg.error {
        body = body.child(
            text(err.clone())
                .font(typo::badge())
                .color(t.danger)
                .w_full()
                .min_w(0.0)
                .wrap(),
        );
    }

    (body, github_clone_footer(t, dlg.busy, pv.can_clone))
}
