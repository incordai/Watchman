//! Project 3-dots (`⋯`) popup (`TabGroupMenu.tsx` + `useProjectMenu.tsx` 1:1 port):
//! - Editable project display name
//! - Real Project Logo picker & preview (PNG/JPG/WebP/SVG) + Remove logo
//! - 9 exact Watchman project color swatches + custom `#RRGGBB` hex picker
//! - All 10 exact Watchman 8×8 pixel mascots (`invader`..`frog`)
//! - Real actions: Pin/Unpin, Move up/down, Move to group, Reveal in File Explorer,
//!   Open in detected editor, Mute notifications, Archive, Remove.

#![forbid(unsafe_code)]

use rune::{Color, El, Key, SurfaceFit, col, el, icon, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{PROJECT_COLOR_HSL, ProjectGroupRecord, ProjectItem};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, button, glass_icon, glass_input, glass_popover, icon_button,
    menu_divider, menu_item, with_glass_pressed_edge,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;
use crate::state::projects::palette_color;

/// Returns true when any active (non-archived) session or orchestration run belonging to `path` is working.
/// Never animates while the boot splash loader is running, and matches the exact project folder
/// (never triggering parent folders like `~/Projects` when a child project like `pool-game` is busy).
pub fn is_project_busy(s: &WatchmanState, path: &str) -> bool {
    if s.boot.is_visible() {
        return false;
    }
    let norm = |p: &str| p.trim().replace('\\', "/").trim_end_matches('/').to_ascii_lowercase();
    let target = norm(path);
    if target.is_empty() {
        return false;
    }
    s.sessions.iter().any(|sess| {
        if sess.is_new_project || s.ws.archived_session_ids.contains(&sess.id) {
            return false;
        }
        let sp = norm(&sess.project_path);
        let matches_proj = !sp.is_empty() && sp == target;
        // Only treat a project as working when a live turn is pending/busy OR an active
        // orchestration run actually has a running worker (never stale historical `turn.subagents`).
        let has_running_orch_worker = sess.orch_run.as_ref().is_some_and(|r| {
            r.status == "active"
                && r.tasks.iter().any(|tk| {
                    matches!(
                        tk.status.to_ascii_lowercase().as_str(),
                        "running" | "starting" | "in_progress"
                    )
                })
        });
        matches_proj
            && (sess.busy
                || sess.turns.iter().any(|tr| tr.pending)
                || has_running_orch_worker)
    })
}

/// Renders an animated 8×8 pixel mascot (1:1 `ProjectMascot.tsx` `.mascot-active`: swaps `rest`
/// <-> `talk` every 230ms + 1px arcade hop while `active == true` and boot loader is dismissed).
pub fn animated_mascot_icon(
    s: &WatchmanState,
    seed: &str,
    explicit_name: Option<&str>,
    color: Color,
    size: f32,
    active: bool,
) -> El {
    let (_, rest_ic, talk_ic) = ic::resolve_project_mascot_pair(seed, explicit_name);
    let talk_phase = !s.boot.is_visible() && active && ((s.app_ui.pet_anim_ms / 230) % 2 == 1);
    let glyph = if talk_phase { talk_ic } else { rest_ic };
    if talk_phase {
        el().size(size, size + 2.0)
            .pb(2.0)
            .center()
            .child(icon(glyph, size).color(color))
    } else {
        el().size(size, size + 2.0)
            .pt(1.0)
            .center()
            .child(icon(glyph, size).color(color))
    }
}

/// Renders a project's mark: custom GPU-decoded Logo image if set, else its colored 8×8 Pixel Mascot
/// (automatically animated with the 2-frame rest/talk arcade hop whenever that project is working!).
pub fn project_mark(s: &WatchmanState, t: &WatchmanTheme, path: &str, size: f32) -> El {
    let busy = is_project_busy(s, path);
    project_mark_active(s, t, path, size, busy)
}

pub fn project_mark_active(
    s: &WatchmanState,
    _t: &WatchmanTheme,
    path: &str,
    size: f32,
    active: bool,
) -> El {
    if let Some(img) = s.project_logo_image(path) {
        let hop = active && ((s.app_ui.pet_anim_ms / 230) % 2 == 1);
        let mark = el()
            .size(size, size)
            .radius(3.0)
            .clip_rounded(3.0)
            .pixels_fit(img.pixels(), SurfaceFit::Fill);
        return if hop {
            el().size(size, size + 2.0).pb(2.0).child(mark)
        } else {
            mark
        };
    }
    let (mascot_name, _) = s.project_mascot(path);
    let col_rgb = s.project_color(path);
    animated_mascot_icon(s, path, Some(mascot_name), col_rgb, size, active)
}

/// Unique per-row key for opening a single project's `⋯` popover so two rows (even if a path is
/// empty or duplicated) can NEVER open stacked duplicate popovers simultaneously.
pub(crate) fn project_menu_key(project: &ProjectItem, idx: usize) -> String {
    let norm_path = watchman_engine::normalize_project_key(&project.path);
    let id = project.id.trim();
    if !norm_path.is_empty() {
        format!("path:{norm_path}::idx:{idx}")
    } else if !id.is_empty() {
        format!("id:{id}::idx:{idx}")
    } else {
        format!("row:{idx}")
    }
}

/// Anchored 3-dots (`⋯`) button + floating glass Project Popup for one project row in ProjectRail.
pub(super) fn trigger_and_popover(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    idx: usize,
    project: &ProjectItem,
) -> El {
    let menu_key = project_menu_key(project, idx);
    let open = s.proj.menu_project_path.as_deref() == Some(menu_key.as_str());
    let key_open = menu_key.clone();
    let path_open = project.path.clone();
    let name_open = s.project_display_name(project);

    let trigger = icon_button(
        t,
        format!("proj-menu-btn-{idx}"),
        &ic::MORE_HORIZONTAL,
        "Project options (logo, mascot, color, actions)",
        20.0,
        open,
        false,
        move |s: &mut WatchmanState| {
            s.open_project_menu(key_open.clone(), path_open.clone(), name_open.clone())
        },
    );

    let body = if open {
        menu_body(s, t, kit, project)
    } else {
        el()
    };

    glass_popover(
        format!("proj-menu-pop-{idx}"),
        t,
        kit,
        overlays,
        open,
        Placement::Right,
        270.0,
        trigger,
        body,
        |s: &mut WatchmanState| s.proj.close_menu(),
    )
}

fn menu_body(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, project: &ProjectItem) -> El {
    let path = project.path.clone();
    let display_name = s.project_display_name(project);
    let active_color = s.project_color(&path);
    let active_color_idx = s.project_color_index(&path);
    let has_custom_color = s
        .proj
        .appearance_for(&path)
        .and_then(|a| a.custom_color.as_ref())
        .is_some();
    let (active_mascot_name, _) = s.project_mascot(&path);
    let has_logo = s.project_logo_path(&path).is_some();
    let pinned = s.is_project_pinned(&path);
    let muted = s.is_project_muted(&path);

    // 1. Editable project label row
    let path_ren = path.clone();
    let path_ren_btn = path.clone();
    let name_row = row()
        .w_full()
        .gap(4.0)
        .center_y()
        .child(el().grow(1.0).min_w(0.0).child(
            glass_input(
                t,
                kit,
                "proj-menu-name",
                &s.proj.menu_name_input,
                "Project name",
                None,
                |s: &mut WatchmanState| &mut s.proj.menu_name_input,
            )
            .on_key(move |s: &mut WatchmanState, ev, _| {
                if ev.key == Key::Enter {
                    s.commit_project_label(path_ren.clone());
                    s.proj.close_menu();
                    true
                } else {
                    false
                }
            }),
        ))
        .child(icon_button(
            t,
            "proj-menu-name-save",
            &ic::CHECK,
            "Save name",
            24.0,
            false,
            true,
            move |s: &mut WatchmanState| {
                s.commit_project_label(path_ren_btn.clone());
                s.proj.close_menu();
            },
        ));

    // 2. Project logo picker row (`TabGroupMenu.tsx`)
    let path_logo = path.clone();
    let path_clear_logo = path.clone();
    let logo_preview = if let Some(img) = s.project_logo_image(&path) {
        el().size(20.0, 20.0)
            .radius(3.0)
            .clip_rounded(3.0)
            .pixels_fit(img.pixels(), SurfaceFit::Fill)
    } else {
        glass_icon(t, &ic::IMAGE_PLUS, 17.0, t.content_muted)
    };

    let logo_btn = el()
        .key("proj-menu-logo-pick")
        .role("button")
        .label(if has_logo {
            "Change project logo"
        } else {
            "Add project logo"
        })
        .help(if has_logo {
            "Click to replace project logo image"
        } else {
            "Choose a PNG, JPG, WebP, or SVG logo"
        })
        .size(34.0, 34.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(t.content.alpha(0.06))
        .border(t.hair, t.stroke_strong)
        .hover(t.selection_subtle)
        .on_press(move |s: &mut WatchmanState| s.pick_project_logo(path_logo.clone()))
        .child(logo_preview);

    let logo_row = row()
        .w_full()
        .px(2.0)
        .gap(8.0)
        .center_y()
        .child(logo_btn)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(1.0)
                .child(
                    text("Project logo")
                        .font(typo::small())
                        .color(t.content_faint),
                )
                .child(
                    text(if has_logo {
                        "Shown in rail & tabs"
                    } else {
                        "Optional — replaces mascot"
                    })
                    .font(typo::small())
                    .color(t.content_secondary)
                    .truncate(),
                ),
        )
        .children(has_logo.then(|| {
            icon_button(
                t,
                "proj-menu-logo-clear",
                &ic::TRASH2,
                "Remove project logo",
                24.0,
                false,
                false,
                move |s: &mut WatchmanState| s.clear_project_logo(path_clear_logo.clone()),
            )
        }));

    // 3. 9 Watchman color swatches + Custom hex toggle
    let mut swatches = row().w_full().px(2.0).center_y().justify_between();
    for i in 0..PROJECT_COLOR_HSL.len() {
        let c = palette_color(i);
        let picked = !has_custom_color
            && ((i == 0 && active_color_idx.is_none()) || active_color_idx == Some(i));
        let p_col = path.clone();
        swatches = swatches.child(
            el().key(format!("proj-color-{i}"))
                .role("button")
                .label(format!("Project color {i}"))
                .size(20.0, 20.0)
                .center()
                .radius(4.0)
                .clip_rounded(4.0)
                .border(
                    if picked { 1.5 } else { 0.0 },
                    if picked { t.content } else { Color::TRANSPARENT },
                )
                .hover(t.selection_subtle)
                .on_press(move |s: &mut WatchmanState| {
                    s.set_project_color_index(p_col.clone(), if i == 0 { None } else { Some(i) });
                })
                .child(el().size(12.0, 12.0).radius(3.0).fill(c)),
        );
    }
    swatches = swatches.child(icon_button(
        t,
        "proj-color-custom-btn",
        &ic::PIPETTE,
        "Custom hex color",
        20.0,
        s.proj.custom_color_open || has_custom_color,
        has_custom_color,
        |s: &mut WatchmanState| s.proj.custom_color_open = !s.proj.custom_color_open,
    ));

    let path_hex = path.clone();
    let path_hex_btn = path.clone();
    let custom_hex_row = s.proj.custom_color_open.then(|| {
        row()
            .w_full()
            .gap(4.0)
            .center_y()
            .child(el().grow(1.0).min_w(0.0).child(
                glass_input(
                    t,
                    kit,
                    "proj-custom-hex-in",
                    &s.proj.custom_color_input,
                    "#d97757",
                    Some(&ic::PALETTE),
                    |s: &mut WatchmanState| &mut s.proj.custom_color_input,
                )
                .on_key(move |s: &mut WatchmanState, ev, _| {
                    if ev.key == Key::Enter {
                        s.commit_project_custom_color(path_hex.clone());
                        true
                    } else {
                        false
                    }
                }),
            ))
            .child(icon_button(
                t,
                "proj-custom-hex-ok",
                &ic::CHECK,
                "Apply custom hex color",
                24.0,
                false,
                true,
                move |s: &mut WatchmanState| s.commit_project_custom_color(path_hex_btn.clone()),
            ))
    });

    // 4. All 10 exact Watchman 8×8 pixel mascots
    let mut mascot_row = row().w_full().center_y().justify_between();
    for name in ic::PROJECT_MASCOT_NAMES {
        let Some(m_ic) = ic::mascot_icon_by_name(name) else {
            continue;
        };
        let picked = name == active_mascot_name;
        let p_mas = path.clone();
        let m_name = name.to_string();
        let base = el()
            .key(format!("proj-mascot-{name}"))
            .role("button")
            .label(format!("Mascot {name}"))
            .help(name)
            .size(22.0, 22.0)
            .center()
            .radius(4.0)
            .clip_rounded(4.0)
            .fill(if picked { t.selection } else { Color::TRANSPARENT })
            .hover(t.selection_subtle)
            .on_press(move |s: &mut WatchmanState| {
                s.set_project_mascot(p_mas.clone(), m_name.clone());
            })
            .child(icon(m_ic, 13.0).color(if picked {
                active_color
            } else {
                active_color.alpha(0.75)
            }));
        mascot_row = mascot_row.child(if picked {
            with_glass_pressed_edge(base, t, 4.0)
        } else {
            base
        });
    }

    let mascot_section = col()
        .w_full()
        .px(2.0)
        .gap(4.0)
        .child(text("Mascot").font(typo::small()).color(t.content_faint))
        .child(mascot_row);

    // 5. Real Project Actions (`useProjectMenu.tsx`)
    let mute_status = s.project_mute_status_label(&path);
    let has_bg = s
        .proj
        .appearance_for(&path)
        .and_then(|a| a.background_path.as_ref())
        .is_some();
    let has_theme = s.project_has_custom_theme(&path);
    let p_bg = path.clone();
    let name_bg = display_name.clone();
    let p_theme = path.clone();
    let name_theme = display_name.clone();
    let p_pin = path.clone();
    let p_up = path.clone();
    let p_dn = path.clone();
    let p_rev = path.clone();
    let p_term = path.clone();
    let p_arch = path.clone();
    let p_rem = path.clone();
    let name_rem = display_name.clone();

    let mut menu = col()
        .key("proj-menu-body")
        .w_full()
        .padding(8.0)
        .gap(3.0);

    if let Some(ref status_txt) = mute_status {
        let p_resume_top = path.clone();
        menu = menu
            .child(menu_item(
                t,
                "proj-act-resume-top",
                "Resume notifications",
                Some(status_txt.as_str()),
                Some(&ic::BELL),
                false,
                true,
                None,
                move |s: &mut WatchmanState| s.resume_project_notifications(p_resume_top.clone()),
            ))
            .child(menu_divider(t));
    }

    menu = menu
        .child(name_row)
        .child(logo_row)
        .child(swatches)
        .children(custom_hex_row)
        .child(mascot_section)
        .child(menu_divider(t))
        .child(
            row()
                .w_full()
                .gap(4.0)
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "proj-act-background",
                    "Background",
                    None,
                    Some(&ic::IMAGE_PLUS),
                    false,
                    has_bg,
                    has_bg.then_some("On"),
                    move |s: &mut WatchmanState| {
                        s.proj.close_menu();
                        s.proj.background_dialog_project = Some((p_bg.clone(), name_bg.clone()));
                    },
                )))
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "proj-act-theme",
                    "Theme…",
                    None,
                    Some(&ic::PALETTE),
                    false,
                    has_theme,
                    has_theme.then_some("On"),
                    move |s: &mut WatchmanState| {
                        s.proj.close_menu();
                        s.proj.theme_dialog_project = Some((p_theme.clone(), name_theme.clone()));
                    },
                ))),
        )
        .child(menu_item(
            t,
            "proj-act-groups-toggle",
            "Move to group",
            None,
            Some(&ic::FOLDER_TREE),
            s.proj.groups_submenu_open,
            s.project_group_id(&path).is_some(),
            None,
            |s: &mut WatchmanState| s.proj.groups_submenu_open = !s.proj.groups_submenu_open,
        ));

    if s.proj.groups_submenu_open {
        let cur_gid = s.project_group_id(&path).map(String::from);
        let p_new_grp = path.clone();
        let p_ungrp = path.clone();
        let mut grps = col().w_full().pl(12.0).gap(2.0).child(menu_item(
            t,
            "proj-act-grp-new",
            "New group…",
            None,
            Some(&ic::FOLDER_PLUS),
            false,
            true,
            None,
            move |s: &mut WatchmanState| s.create_project_group(Some(p_new_grp.clone())),
        ));
        for (gidx, grp) in s.proj.prefs.groups.iter().enumerate() {
            let gid = grp.id.clone();
            let p_assign = path.clone();
            let is_member = cur_gid.as_deref() == Some(grp.id.as_str());
            let (_, m_ic) = s.group_mascot(grp);
            grps = grps.child(menu_item(
                t,
                format!("proj-act-grp-{gidx}"),
                grp.name.clone(),
                None,
                Some(m_ic),
                is_member,
                is_member,
                None,
                move |s: &mut WatchmanState| {
                    s.assign_project_group(p_assign.clone(), Some(gid.clone()))
                },
            ));
        }
        grps = grps.child(menu_item(
            t,
            "proj-act-grp-none",
            "Ungrouped",
            None,
            Some(&ic::UNGROUP),
            cur_gid.is_none(),
            false,
            None,
            move |s: &mut WatchmanState| s.assign_project_group(p_ungrp.clone(), None),
        ));
        menu = menu.child(grps);
    }

    menu = menu
        .child(menu_item(
            t,
            "proj-act-pin",
            if pinned { "Unpin project" } else { "Pin project" },
            None,
            Some(if pinned { &ic::PIN_OFF } else { &ic::PIN }),
            false,
            pinned,
            None,
            move |s: &mut WatchmanState| s.toggle_project_pin(p_pin.clone()),
        ))
        .child(
            row()
                .w_full()
                .gap(4.0)
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "proj-act-move-up",
                    "Move up",
                    None,
                    Some(&ic::CHEVRON_UP),
                    false,
                    false,
                    None,
                    move |s: &mut WatchmanState| s.move_project_in_rail(p_up.clone(), true),
                )))
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "proj-act-move-down",
                    "Move down",
                    None,
                    Some(&ic::CHEVRON_DOWN),
                    false,
                    false,
                    None,
                    move |s: &mut WatchmanState| s.move_project_in_rail(p_dn.clone(), false),
                ))),
        )
        .child({
            let p_top = path.clone();
            let p_bot = path.clone();
            row()
                .w_full()
                .gap(4.0)
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "proj-act-move-top",
                    "Move to top",
                    None,
                    Some(&ic::CHEVRON_UP),
                    false,
                    false,
                    None,
                    move |s: &mut WatchmanState| s.move_project_to_edge(p_top.clone(), true),
                )))
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "proj-act-move-bottom",
                    "Move to bottom",
                    None,
                    Some(&ic::CHEVRON_DOWN),
                    false,
                    false,
                    None,
                    move |s: &mut WatchmanState| s.move_project_to_edge(p_bot.clone(), false),
                )))
        })
        .child(
            row()
                .w_full()
                .gap(4.0)
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "proj-act-reveal",
                    "Explorer",
                    None,
                    Some(&ic::FOLDER_OPEN),
                    false,
                    false,
                    None,
                    move |s: &mut WatchmanState| {
                        s.proj.close_menu();
                        s.reveal_workspace_path(p_rev.clone());
                    },
                )))
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "proj-act-terminal",
                    "Terminal",
                    None,
                    Some(&ic::TERMINAL),
                    false,
                    false,
                    None,
                    move |s: &mut WatchmanState| s.open_project_in_terminal(p_term.clone()),
                ))),
        )
        .child(menu_item(
            t,
            "proj-act-editors-toggle",
            "Open in editor",
            None,
            Some(&ic::APP_WINDOW),
            s.proj.editors_submenu_open,
            false,
            None,
            |s: &mut WatchmanState| s.proj.editors_submenu_open = !s.proj.editors_submenu_open,
        ));

    if s.proj.editors_submenu_open {
        let mut eds = col().w_full().pl(12.0).gap(2.0);
        if s.proj.editors.is_empty() {
            eds = eds.child(
                el().px(8.0).py(4.0).child(
                    text("No installed editors found")
                        .font(typo::small())
                        .color(t.content_faint),
                ),
            );
        } else {
            for ed in &s.proj.editors {
                let cmd = ed.command.clone();
                let p_ed = path.clone();
                eds = eds.child(menu_item(
                    t,
                    format!("proj-act-ed-{}", ed.id),
                    ed.name,
                    None,
                    Some(&ic::EXTERNAL_LINK),
                    false,
                    false,
                    None,
                    move |s: &mut WatchmanState| {
                        s.open_project_in_editor(cmd.clone(), p_ed.clone())
                    },
                ));
            }
        }
        menu = menu.child(eds);
    }

    menu = menu
        .child(menu_divider(t))
        .child(menu_item(
            t,
            "proj-act-mute-toggle",
            "Mute notifications",
            mute_status.as_deref(),
            Some(&ic::BELL_OFF),
            s.proj.mute_submenu_open || muted,
            muted,
            None,
            |s: &mut WatchmanState| s.proj.mute_submenu_open = !s.proj.mute_submenu_open,
        ));

    if s.proj.mute_submenu_open {
        let p_1h = path.clone();
        let p_8h = path.clone();
        let p_24h = path.clone();
        let p_inf = path.clone();
        let p_res = path.clone();
        let mut mute_box = col().key("proj-mute-box").w_full().px(4.0).py(2.0).gap(4.0).child(
            row()
                .w_full()
                .gap(4.0)
                .child(
                    button(
                        t,
                        "proj-mute-1h",
                        "1h",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Mute notifications for 1 hour"),
                        move |s: &mut WatchmanState| s.mute_project_for_hours(p_1h.clone(), Some(1)),
                    )
                    .grow(1.0)
                    .justify_center(),
                )
                .child(
                    button(
                        t,
                        "proj-mute-8h",
                        "8h",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Mute notifications for 8 hours"),
                        move |s: &mut WatchmanState| s.mute_project_for_hours(p_8h.clone(), Some(8)),
                    )
                    .grow(1.0)
                    .justify_center(),
                )
                .child(
                    button(
                        t,
                        "proj-mute-24h",
                        "24h",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Mute notifications for 24 hours"),
                        move |s: &mut WatchmanState| {
                            s.mute_project_for_hours(p_24h.clone(), Some(24))
                        },
                    )
                    .grow(1.0)
                    .justify_center(),
                )
                .child(
                    button(
                        t,
                        "proj-mute-indef",
                        "Always",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Mute until resumed"),
                        move |s: &mut WatchmanState| s.mute_project_for_hours(p_inf.clone(), None),
                    )
                    .grow(1.0)
                    .justify_center(),
                ),
        );
        if muted {
            mute_box = mute_box.child(menu_item(
                t,
                "proj-mute-resume",
                "Resume notifications",
                None,
                Some(&ic::BELL),
                false,
                true,
                None,
                move |s: &mut WatchmanState| s.resume_project_notifications(p_res.clone()),
            ));
        }
        menu = menu.child(mute_box);
    }

    menu = menu
        .child(menu_item(
            t,
            "proj-act-notif-settings",
            "Notification settings…",
            None,
            Some(&ic::SETTINGS),
            false,
            false,
            None,
            |s: &mut WatchmanState| s.open_project_notification_settings(),
        ))
        .child(menu_divider(t))
        .child(
            row()
                .w_full()
                .gap(4.0)
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "proj-act-archive",
                    "Archive",
                    None,
                    Some(&ic::ARCHIVE),
                    false,
                    false,
                    None,
                    move |s: &mut WatchmanState| s.archive_project(p_arch.clone()),
                )))
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "proj-act-remove",
                    "Remove",
                    None,
                    Some(&ic::TRASH2),
                    false,
                    false,
                    None,
                    move |s: &mut WatchmanState| {
                        s.proj.close_menu();
                        s.proj.confirm_remove_project = Some((p_rem.clone(), name_rem.clone()));
                    },
                ))),
        );

    menu
}

/// Anchored 3-dots (`⋯`) button + floating glass Group Options popup (`useProjectMenu.tsx` `renderGroupMenu`).
pub(super) fn group_trigger_and_popover(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    gidx: usize,
    group: &ProjectGroupRecord,
) -> El {
    let open = s.proj.menu_group_id.as_deref() == Some(group.id.as_str());
    let gid_open = group.id.clone();

    let trigger = icon_button(
        t,
        format!("grp-menu-btn-{gidx}"),
        &ic::MORE_HORIZONTAL,
        "Group options (rename, color, mascot, delete)",
        20.0,
        open,
        false,
        move |s: &mut WatchmanState| s.open_group_menu(gid_open.clone()),
    );

    let body = if open {
        group_menu_body(s, t, kit, group)
    } else {
        el()
    };

    glass_popover(
        format!("grp-menu-pop-{gidx}"),
        t,
        kit,
        overlays,
        open,
        Placement::Right,
        264.0,
        trigger,
        body,
        |s: &mut WatchmanState| s.proj.close_menu(),
    )
}

fn group_menu_body(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    group: &ProjectGroupRecord,
) -> El {
    let gid = group.id.clone();
    let active_color = s.group_color(group);
    let has_custom = group.custom_color.is_some();
    let (active_mascot_name, _) = s.group_mascot(group);

    let g_ren = gid.clone();
    let g_ren_btn = gid.clone();
    let name_row = row()
        .w_full()
        .gap(4.0)
        .center_y()
        .child(el().grow(1.0).min_w(0.0).child(
            glass_input(
                t,
                kit,
                "grp-menu-name",
                &s.proj.group_name_input,
                "Group name",
                None,
                |s: &mut WatchmanState| &mut s.proj.group_name_input,
            )
            .on_key(move |s: &mut WatchmanState, ev, _| {
                if ev.key == Key::Enter {
                    s.commit_group_name(g_ren.clone());
                    s.proj.close_menu();
                    true
                } else {
                    false
                }
            }),
        ))
        .child(icon_button(
            t,
            "grp-menu-name-save",
            &ic::CHECK,
            "Save group name",
            24.0,
            false,
            true,
            move |s: &mut WatchmanState| {
                s.commit_group_name(g_ren_btn.clone());
                s.proj.close_menu();
            },
        ));

    let mut swatches = row().w_full().px(2.0).center_y().justify_between();
    for i in 0..PROJECT_COLOR_HSL.len() {
        let c = palette_color(i);
        let picked =
            !has_custom && ((i == 0 && group.color_index.is_none()) || group.color_index == Some(i));
        let g_col = gid.clone();
        swatches = swatches.child(
            el().key(format!("grp-color-{i}"))
                .role("button")
                .label(format!("Group color {i}"))
                .size(20.0, 20.0)
                .center()
                .radius(4.0)
                .clip_rounded(4.0)
                .border(
                    if picked { 1.5 } else { 0.0 },
                    if picked { t.content } else { Color::TRANSPARENT },
                )
                .hover(t.selection_subtle)
                .on_press(move |s: &mut WatchmanState| {
                    s.set_group_color_index(g_col.clone(), if i == 0 { None } else { Some(i) });
                })
                .child(el().size(12.0, 12.0).radius(3.0).fill(c)),
        );
    }
    swatches = swatches.child(icon_button(
        t,
        "grp-color-custom-btn",
        &ic::PIPETTE,
        "Custom hex color",
        20.0,
        s.proj.group_custom_color_open || has_custom,
        has_custom,
        |s: &mut WatchmanState| s.proj.group_custom_color_open = !s.proj.group_custom_color_open,
    ));

    let g_hex = gid.clone();
    let g_hex_btn = gid.clone();
    let custom_hex_row = s.proj.group_custom_color_open.then(|| {
        row()
            .w_full()
            .gap(4.0)
            .center_y()
            .child(el().grow(1.0).min_w(0.0).child(
                glass_input(
                    t,
                    kit,
                    "grp-custom-hex-in",
                    &s.proj.group_custom_color_input,
                    "#d97757",
                    Some(&ic::PALETTE),
                    |s: &mut WatchmanState| &mut s.proj.group_custom_color_input,
                )
                .on_key(move |s: &mut WatchmanState, ev, _| {
                    if ev.key == Key::Enter {
                        s.commit_group_custom_color(g_hex.clone());
                        true
                    } else {
                        false
                    }
                }),
            ))
            .child(icon_button(
                t,
                "grp-custom-hex-ok",
                &ic::CHECK,
                "Apply custom hex color",
                24.0,
                false,
                true,
                move |s: &mut WatchmanState| s.commit_group_custom_color(g_hex_btn.clone()),
            ))
    });

    let mut mascot_row = row().w_full().center_y().justify_between();
    for name in ic::PROJECT_MASCOT_NAMES {
        let Some(m_ic) = ic::mascot_icon_by_name(name) else {
            continue;
        };
        let picked = name == active_mascot_name;
        let g_mas = gid.clone();
        let m_name = name.to_string();
        let base = el()
            .key(format!("grp-mascot-{name}"))
            .role("button")
            .label(format!("Group mascot {name}"))
            .help(name)
            .size(22.0, 22.0)
            .center()
            .radius(4.0)
            .clip_rounded(4.0)
            .fill(if picked { t.selection } else { Color::TRANSPARENT })
            .hover(t.selection_subtle)
            .on_press(move |s: &mut WatchmanState| {
                s.set_group_mascot(g_mas.clone(), m_name.clone());
            })
            .child(icon(m_ic, 13.0).color(if picked {
                active_color
            } else {
                active_color.alpha(0.75)
            }));
        mascot_row = mascot_row.child(if picked {
            with_glass_pressed_edge(base, t, 4.0)
        } else {
            base
        });
    }

    let g_add = gid.clone();
    let g_up = gid.clone();
    let g_dn = gid.clone();
    let g_del = gid.clone();

    col()
        .key("grp-menu-body")
        .w_full()
        .padding(8.0)
        .gap(6.0)
        .child(name_row)
        .child(swatches)
        .children(custom_hex_row)
        .child(
            col()
                .w_full()
                .px(2.0)
                .gap(4.0)
                .child(text("Mascot").font(typo::small()).color(t.content_faint))
                .child(mascot_row),
        )
        .child(menu_divider(t))
        .child(menu_item(
            t,
            "grp-act-add-proj",
            "Add project folder…",
            Some("Pick a folder and place it in this group"),
            Some(&ic::PLUS),
            false,
            false,
            None,
            move |s: &mut WatchmanState| s.add_project_folder_dialog(Some(g_add.clone())),
        ))
        .child(menu_divider(t))
        .child(
            row()
                .w_full()
                .gap(4.0)
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "grp-act-move-up",
                    "Move up",
                    None,
                    Some(&ic::CHEVRON_UP),
                    false,
                    false,
                    None,
                    move |s: &mut WatchmanState| s.move_group_in_rail(g_up.clone(), true),
                )))
                .child(el().grow(1.0).min_w(0.0).child(menu_item(
                    t,
                    "grp-act-move-down",
                    "Move down",
                    None,
                    Some(&ic::CHEVRON_DOWN),
                    false,
                    false,
                    None,
                    move |s: &mut WatchmanState| s.move_group_in_rail(g_dn.clone(), false),
                ))),
        )
        .child(menu_divider(t))
        .child(menu_item(
            t,
            "grp-act-delete",
            "Delete group",
            Some("Projects will become ungrouped"),
            Some(&ic::TRASH2),
            false,
            false,
            None,
            move |s: &mut WatchmanState| s.delete_project_group(g_del.clone()),
        ))
}

#[cfg(test)]
mod project_menu_and_rail_tests {
    use super::*;

    fn mk_project(id: &str, name: &str, path: &str) -> ProjectItem {
        ProjectItem {
            id: id.into(),
            name: name.into(),
            path: path.into(),
            branch: "main".into(),
            branches: vec!["main".into()],
            additions: 0,
            deletions: 0,
            pinned: false,
        }
    }

    #[test]
    fn project_menu_key_never_opens_duplicate_popovers_for_empty_or_duplicate_paths() {
        let p0 = mk_project("e2e-clean-guard", "e2e-clean-guard", "");
        let p1 = mk_project("e2e-new-proj", "e2e-new-proj", "");
        let p2 = mk_project("dup-a", "dup-a", r"D:\Projects\demo");
        let p3 = mk_project("dup-b", "dup-b", r"D:\Projects\demo");

        let keys = [
            project_menu_key(&p0, 0),
            project_menu_key(&p1, 1),
            project_menu_key(&p2, 2),
            project_menu_key(&p3, 3),
        ];
        for i in 0..keys.len() {
            for j in (i + 1)..keys.len() {
                assert_ne!(keys[i], keys[j], "menu keys must be strictly unique per row");
            }
        }

        let mut st = WatchmanState::default();
        st.proj.persist_to_disk = false;
        st.open_project_menu(keys[0].clone(), p0.path.clone(), p0.name.clone());
        let open_count = keys
            .iter()
            .filter(|k| st.proj.menu_project_path.as_deref() == Some(k.as_str()))
            .count();
        assert_eq!(open_count, 1, "at most one project menu popover may open");
    }

    #[test]
    fn rail_and_reconcile_strip_empty_path_retired_ghost_projects() {
        let mut st = WatchmanState::default();
        st.proj.persist_to_disk = false;
        st.engine.projects = vec![
            mk_project("retired-1", "e2e-clean-guard", ""),
            mk_project("retired-2", "pool-game", "   "),
            mk_project("live-1", "real-app", r"D:\Projects\real-app"),
        ];
        let (pinned, others) = st.ordered_rail_project_indices();
        assert!(pinned.is_empty());
        assert_eq!(others, vec![2], "empty-path projects must never appear in rail");

        st.reconcile_live_projects(None);
        assert_eq!(st.engine.projects.len(), 1);
        assert_eq!(st.engine.projects[0].id, "live-1");
    }
}
