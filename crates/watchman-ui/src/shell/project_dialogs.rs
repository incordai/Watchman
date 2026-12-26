//! Project modals opened from the Project 3-dots (`⋯`) popup:
//! 1. `Background Image` modal (`ProjectBackgroundDialog.tsx`): OS picker, live GPU preview, opacity slider, remove
//! 2. `Theme colours` modal (`ProjectThemeDialog.tsx`): per-project accent swatches, Hue, Saturation, Use app colours
//! 3. `Remove project` confirmation modal (`RemoveProjectDialog.tsx`)

#![forbid(unsafe_code)]

use rune::{El, SurfaceFit, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, button, color_swatches, glass_icon, glass_modal, settings_row,
    slider_row,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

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
}
