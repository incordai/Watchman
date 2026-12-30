//! Settings › Appearance (`SettingsAppearancePage.tsx` + `PetPicker.tsx` 1:1 pure-Rust GPU port).
//!
//! 5 compact left-aligned icon tabs:
//! 1. **Theme** (`PALETTE`) — Theme (System/Dark/Light), Accent color, **Pet** (Size + live
//!    GPU-animated WebP sprite cards for built-in **Ravi** + installed GitHub pets + expandable
//!    **GitHub Pet Gallery** from `github.com/incordai/watchman-pets` with SHA-256 verified
//!    download/update/remove), and Background dots (Off/Still/Moving).
//! 2. **Color** (`SLIDERS`) — Hue (`0°..=360°`), Saturation (`0%..=100%`), Dark-mode lightness (`0%..=30%`).
//! 3. **Translucency** (`LAYERS`) — Sidebar opacity (`15%..=100%`), Blur radius (`1..=64`), Window transparency.
//! 4. **Background** (`IMAGE`) — Global Chat background image picker + live GPU preview, Background effect
//!    (`None`, `Dither`, `ASCII`, `Halftone`, `Scanlines`, `Haze`), Show on (`Empty only`/`All sessions`),
//!    Empty chat visibility, and Session visibility.
//! 5. **Layout** (`APP_WINDOW`) — Collapsed project rail, Interface scale dropdown (`75%..=150%`),
//!    Show excluded files, and Restore defaults.

#![forbid(unsafe_code)]

use rune::{ColorScheme, El, Image, SurfaceFit, Tx, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    BUILTIN_PET_DESC, BUILTIN_PET_ID, BUILTIN_PET_NAME, PET_ATLAS_COLS, PET_ATLAS_ROWS,
    PET_FRAME_H, PET_FRAME_W, PET_GALLERY_REPO_URL, PET_SIZES,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, color_swatches,
    dropdown, glass_divider, glass_icon, icon_button, segment_button, segmented_tray,
    settings_group, settings_row, settings_tabs, slider_row, toggle,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::appearance::{AppearanceTab, CHAT_BG_EFFECTS};
use crate::state::{CollapsedRailMode, DotGridMode, SCALE_CHOICES, WatchmanState};

const APPEARANCE_TABS: [SettingsTabDef; 5] = [
    SettingsTabDef {
        id: "theme",
        label: "Theme",
        icon: &ic::PALETTE,
        description: Some("Dark and light share the same tint, so the color settings apply to both."),
    },
    SettingsTabDef {
        id: "color",
        label: "Color",
        icon: &ic::SLIDERS,
        description: Some("Hue and saturation tint every surface. Lightness only moves the dark theme."),
    },
    SettingsTabDef {
        id: "translucency",
        label: "Translucency",
        icon: &ic::LAYERS,
        description: Some("How much of the desktop shows through Watchman, in both themes."),
    },
    SettingsTabDef {
        id: "background",
        label: "Background",
        icon: &ic::IMAGE,
        description: Some("An image behind your chat panes. It stays on this device."),
    },
    SettingsTabDef {
        id: "layout",
        label: "Layout",
        icon: &ic::APP_WINDOW,
        description: Some("Project rail behavior, interface zoom, and explorer visibility."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let active_tab = s.app_ui.tab;
    let tab_bar = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(12.0)
        .child(settings_tabs(
            t,
            "appearance",
            &APPEARANCE_TABS,
            active_tab.id(),
            |st: &mut WatchmanState, id| {
                st.app_ui.tab = AppearanceTab::from_id(id);
                st.app_ui.ui_scale_dd_open = false;
            },
        ))
        .child(button(
            t,
            "appearance-restore-btn",
            "Restore defaults",
            ButtonKind::Ghost,
            ButtonSize::Xs,
            Some(&ic::ROTATE_CCW),
            None,
            Some("Reset Theme, Color, Translucency, Background, Pet, and Layout back to defaults"),
            |st: &mut WatchmanState| {
                // Full non-Tx state reset; backdrop & scheme sync on next render/toggle
                st.appearance = ColorScheme::Dark;
                st.accent = 0;
                st.theme_hue = 240.0;
                st.theme_saturation = 8.0;
                st.theme_dark_lightness = 9.0;
                st.sidebar_opacity = 0.78;
                st.blur_radius = 18.0;
                st.body_glass = true;
                st.backdrop = rune::WindowBackdrop::Acrylic;
                st.background_dots = DotGridMode::Still;
                st.collapsed_rail_mode = CollapsedRailMode::Compact;
                st.ui_scale_idx = 3;
                st.show_excluded_files = false;
                st.app_ui.pet_id = BUILTIN_PET_ID.into();
                st.app_ui.pet_size = "extra-large".into();
                st.app_ui.chat_bg_scope = "all".into();
                st.app_ui.chat_bg_effect = "none".into();
                st.app_ui.chat_bg_empty_opacity = 0.24;
                st.app_ui.chat_bg_session_opacity = 0.24;
                st.clear_chat_background_action();
                if let Some(h) = &st.app_handle {
                    h.set_color_scheme(ColorScheme::Dark);
                }
                st.persist_appearance_prefs();
            },
        ));

    let body = match active_tab {
        AppearanceTab::Theme => theme_tab(s, t).key("appearance-panel-theme"),
        AppearanceTab::Color => color_tab(s, t, kit).key("appearance-panel-color"),
        AppearanceTab::Translucency => translucency_tab(s, t, kit).key("appearance-panel-translucency"),
        AppearanceTab::Background => background_tab(s, t, kit).key("appearance-panel-background"),
        AppearanceTab::Layout => layout_tab(s, t, kit, overlays).key("appearance-panel-layout"),
    };

    col()
        .key("settings-appearance-page")
        .w_full()
        .gap(16.0)
        .child(tab_bar)
        .child(body)
}

// ═══════════════════════ TAB 1: THEME & PET (GITHUB GALLERY) ═══════════════════════

/// Renders one animated frame of an 8×9 pet spritesheet natively on the GPU!
/// - Selected pet waves (row 3, 4 frames @ 8 fps)
/// - Unselected pets meditate/idle (row 0, 6 frames @ 5 fps)
fn animated_pet_sprite(sheet: Option<&Image>, anim_ms: u64, selected: bool, height: f32, t: &WatchmanTheme) -> El {
    let cell_w = (height * PET_FRAME_W / PET_FRAME_H).round();
    let cell_h = height;
    if let Some(img) = sheet {
        let (row_idx, frames, fps) = if selected { (3usize, 4u64, 8u64) } else { (0usize, 6u64, 5u64) };
        let col_idx = ((anim_ms * fps) / 1000) % frames;
        let sheet_w = cell_w * PET_ATLAS_COLS as f32;
        let sheet_h = cell_h * PET_ATLAS_ROWS as f32;
        let ox = -(col_idx as f32) * cell_w;
        let oy = -(row_idx as f32) * cell_h;
        el().size(cell_w, cell_h)
            .clip_rounded(0.0)
            .child(
                el().size(sheet_w, sheet_h)
                    .absolute(ox, oy)
                    .pixels_fit(img.pixels(), SurfaceFit::Fill),
            )
    } else {
        el().size(cell_w, cell_h)
            .center()
            .radius(6.0)
            .fill(t.selection_subtle)
            .child(glass_icon(t, &ic::SPARKLES, 18.0, t.accent))
    }
}

/// Renders the pet size selector, installed pet cards, and responsive closeable GitHub Pet Gallery.
/// Topic: pet gallery
fn pet_picker_control(s: &WatchmanState, t: &WatchmanTheme) -> El {
    // 1. Pet size selector (Normal / Large / Extra large)
    let size_row = row()
        .center_y()
        .gap(8.0)
        .child(text("Size").font(typo::small()).color(t.content_muted))
        .child(segmented_tray(
            t,
            PET_SIZES
                .iter()
                .map(|opt| {
                    let sid = opt.id;
                    segment_button(
                        t,
                        format!("pet-size-{sid}"),
                        opt.label,
                        s.app_ui.pet_size == sid,
                        move |st: &mut WatchmanState, _| st.select_pet_size(sid),
                    )
                })
                .collect(),
        ));

    // 2. Installed pet cards (Built-in Ravi + downloaded GitHub gallery pets)
    let mut pet_cards_data: Vec<(String, String, String)> = vec![(
        BUILTIN_PET_ID.into(),
        BUILTIN_PET_NAME.into(),
        BUILTIN_PET_DESC.into(),
    )];
    for inst in &s.app_ui.installed_pets {
        if inst.id != BUILTIN_PET_ID {
            pet_cards_data.push((
                inst.id.clone(),
                inst.display_name.clone(),
                inst.description.clone(),
            ));
        }
    }

    let mut cards_row = row().center_y().gap(8.0);
    for (pid, pname, pdesc) in pet_cards_data {
        let on = s.app_ui.pet_id == pid;
        let sheet = s.app_ui.pet_sheets.get(&pid);
        let pid_pick = pid.clone();
        cards_row = cards_row.child(
            col()
                .key(format!("pet-card-{pid}"))
                .role("radio")
                .label(pname.clone())
                .help(pdesc)
                .checked(on)
                .w(82.0)
                .px(6.0)
                .py(7.0)
                .items_center()
                .gap(4.0)
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(if on { t.accent.alpha(0.14) } else { t.content.alpha(0.03) })
                .hover(t.selection_subtle)
                .border(t.hair, if on { t.accent } else { t.stroke_strong })
                .on_press(move |st: &mut WatchmanState| st.select_pet_id(pid_pick.clone()))
                .child(animated_pet_sprite(sheet, s.app_ui.pet_anim_ms, on, 44.0, t))
                .child(
                    text(pname)
                        .font(if on { typo::label() } else { typo::small() })
                        .color(if on { t.content } else { t.content_secondary })
                        .truncate(),
                ),
        );
    }

    // 3. Expandable GitHub Pet Gallery (`github.com/incordai/watchman-pets`)
    let gallery_el = if !s.app_ui.gallery_open {
        row().justify_end().child(button(
            t,
            "pet-gallery-open-btn",
            "More pets from GitHub…",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::GITHUB),
            None,
            Some("Browse & download verified pets from github.com/incordai/watchman-pets"),
            |st: &mut WatchmanState| st.open_pet_gallery_action(),
        ))
    } else {
        // Keep GitHub Pet Gallery responsive inside its pane (no right-side clipping) with an explicit Close button.
        let mut gcol = col()
            .key("pet-github-gallery")
            .w_full()
            .max_w(490.0)
            .min_w(0.0)
            .padding(12.0)
            .gap(10.0)
            .radius(dim::RADIUS_CHIP)
            .fill(t.selection_subtle)
            .border(t.hair, t.stroke)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .flex_wrap()
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        row()
                            .min_w(0.0)
                            .grow(1.0)
                            .center_y()
                            .gap(6.0)
                            .child(glass_icon(t, &ic::GITHUB, 14.0, t.accent))
                            .child(
                                text("GitHub Pet Gallery (incordai/watchman-pets)")
                                    .font(typo::label())
                                    .color(t.content)
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .truncate(),
                            ),
                    )
                    .child(
                        row()
                            .shrink_by(0.0)
                            .center_y()
                            .gap(4.0)
                            .child(button(
                                t,
                                "pet-gallery-update-btn",
                                if s.app_ui.gallery_updating {
                                    "Checking…"
                                } else {
                                    "Check updates"
                                },
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                Some(&ic::REFRESH_CW),
                                None,
                                Some("Check if downloaded pet sheets changed on GitHub"),
                                |st: &mut WatchmanState| st.update_gallery_pets_action(),
                            ))
                            .child(button(
                                t,
                                "pet-gallery-about-btn",
                                "Repo",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                Some(&ic::EXTERNAL_LINK),
                                None,
                                Some("Open github.com/incordai/watchman-pets"),
                                |st: &mut WatchmanState| {
                                    st.close_settings();
                                    st.open_link_in_watchman_browser(PET_GALLERY_REPO_URL.to_string());
                                },
                            ))
                            .child(icon_button(
                                t,
                                "pet-gallery-close-btn",
                                &ic::CLOSE,
                                "Close GitHub Pet Gallery",
                                24.0,
                                false,
                                false,
                                |st: &mut WatchmanState| {
                                    st.app_ui.gallery_open = false;
                                },
                            )),
                    ),
            )
            .child(
                text("Third-party fan-made pets downloaded on demand to this computer only. Every spritesheet is verified by exact byte size and SHA-256 hash against catalog.json.")
                    .font(typo::badge())
                    .color(t.content_muted)
                    .wrap(),
            );

        if let Some(ref err) = s.app_ui.gallery_error {
            gcol = gcol.child(text(err.clone()).font(typo::small()).color(t.danger).wrap());
        }
        if let Some(ref msg) = s.app_ui.gallery_notice {
            gcol = gcol.child(text(msg.clone()).font(typo::small()).color(t.sage).wrap());
        }

        if s.app_ui.gallery_loading {
            gcol = gcol.child(
                text("Loading catalog.json from GitHub…")
                    .font(typo::small())
                    .color(t.content_muted),
            );
        } else if s.app_ui.gallery_pets.is_empty() {
            gcol = gcol.child(
                text("No gallery pets loaded yet. Check your connection and click Check updates.")
                    .font(typo::small())
                    .color(t.content_faint),
            );
        } else {
            let mut list = col().w_full();
            for (idx, gpet) in s.app_ui.gallery_pets.iter().enumerate() {
                if idx > 0 {
                    list = list.child(glass_divider(t));
                }
                let have = gpet.id == BUILTIN_PET_ID
                    || s.app_ui.installed_pets.iter().any(|p| p.id == gpet.id);
                let is_picked = s.app_ui.pet_id == gpet.id;
                let is_busy = s.app_ui.gallery_busy_id.as_deref() == Some(gpet.id.as_str());
                let mb = gpet.bytes as f64 / 1_048_576.0;
                let pid_act = gpet.id.clone();
                let pname_act = gpet.display_name.clone();

                let action_btn = if have {
                    if is_picked {
                        badge(t, "Active", t.accent)
                    } else {
                        button(
                            t,
                            format!("pet-gallery-rm-{}", gpet.id),
                            "Remove",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            Some(&ic::TRASH2),
                            None,
                            Some("Delete downloaded pet from this computer"),
                            move |st: &mut WatchmanState| st.remove_gallery_pet_action(pid_act.clone()),
                        )
                    }
                } else {
                    button(
                        t,
                        format!("pet-gallery-dl-{}", gpet.id),
                        if is_busy {
                            "Downloading…".into()
                        } else {
                            format!("Download · {mb:.1} MB")
                        },
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Download & SHA-256 verify spritesheet from GitHub"),
                        move |st: &mut WatchmanState| {
                            st.download_gallery_pet_action(pid_act.clone(), pname_act.clone());
                        },
                    )
                };

                list = list.child(
                    row()
                        .key(format!("pet-gal-row-{}", gpet.id))
                        .w_full()
                        .py(6.0)
                        .center_y()
                        .justify_between()
                        .gap(10.0)
                        .child(
                            col()
                                .grow(1.0)
                                .min_w(0.0)
                                .gap(1.0)
                                .child(
                                    text(gpet.display_name.clone())
                                        .font(typo::label())
                                        .color(t.content)
                                        .truncate(),
                                )
                                .child(
                                    text(gpet.description.clone())
                                        .font(typo::badge())
                                        .color(t.content_muted)
                                        .truncate(),
                                ),
                        )
                        .child(action_btn),
                );
            }
            gcol = gcol.child(list);
        }
        gcol
    };

    col()
        .items_end()
        .gap(10.0)
        .child(size_row)
        .child(cards_row)
        .child(gallery_el)
}

fn theme_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    settings_group(
        t,
        None,
        vec![
            settings_row(
                t,
                "Theme",
                Some("System follows the OS appearance. Dark and light share the same tint."),
                segmented_tray(
                    t,
                    vec![
                        segment_button(
                            t,
                            "theme-sys",
                            "System",
                            s.appearance == ColorScheme::System,
                            |st: &mut WatchmanState, tx: &mut Tx| {
                                st.set_appearance(ColorScheme::System, tx);
                                st.persist_appearance_prefs();
                            },
                        ),
                        segment_button(
                            t,
                            "theme-dark",
                            "Dark",
                            s.appearance == ColorScheme::Dark,
                            |st: &mut WatchmanState, tx: &mut Tx| {
                                st.set_appearance(ColorScheme::Dark, tx);
                                st.persist_appearance_prefs();
                            },
                        ),
                        segment_button(
                            t,
                            "theme-light",
                            "Light",
                            s.appearance == ColorScheme::Light,
                            |st: &mut WatchmanState, tx: &mut Tx| {
                                st.set_appearance(ColorScheme::Light, tx);
                                st.persist_appearance_prefs();
                            },
                        ),
                    ],
                ),
            ),
            settings_row(
                t,
                "Accent color",
                Some("Used for the composer send button, active accents, and brand highlights."),
                color_swatches(t, s.accent, |st: &mut WatchmanState, idx| {
                    st.accent = idx;
                    st.persist_appearance_prefs();
                }),
            ),
            settings_row(
                t,
                "Pet",
                Some("Runs along the chat box while an agent works, keeps you company on breaks, and helps with the code puzzle. Download more pets from GitHub below."),
                pet_picker_control(s, t),
            ),
            settings_row(
                t,
                "Background dots",
                Some("A faint grid of dots over the window in the accent color. Moving dots spring away from the pointer."),
                segmented_tray(
                    t,
                    vec![
                        segment_button(
                            t,
                            "dots-off",
                            "Off",
                            s.background_dots == DotGridMode::Off,
                            |st: &mut WatchmanState, _| {
                                st.background_dots = DotGridMode::Off;
                                st.persist_appearance_prefs();
                            },
                        ),
                        segment_button(
                            t,
                            "dots-still",
                            "Still",
                            s.background_dots == DotGridMode::Still,
                            |st: &mut WatchmanState, _| {
                                st.background_dots = DotGridMode::Still;
                                st.persist_appearance_prefs();
                            },
                        ),
                        segment_button(
                            t,
                            "dots-moving",
                            "Moving",
                            s.background_dots == DotGridMode::Moving,
                            |st: &mut WatchmanState, _| {
                                st.background_dots = DotGridMode::Moving;
                                st.persist_appearance_prefs();
                            },
                        ),
                    ],
                ),
            ),
        ],
    )
}

// ═══════════════════════ TAB 2: COLOR ═══════════════════════

fn color_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    settings_group(
        t,
        None,
        vec![
            slider_row(
                t,
                kit,
                "sl-hue",
                "Hue",
                Some("Base hue for accents and tinted surfaces."),
                s.theme_hue,
                0.0..=360.0,
                1.0,
                format!("{}°", s.theme_hue.round() as i32),
                |st: &mut WatchmanState, v| {
                    st.theme_hue = v;
                    st.persist_appearance_prefs();
                },
            ),
            slider_row(
                t,
                kit,
                "sl-sat",
                "Saturation",
                Some("How strongly the hue tints the interface. Zero keeps it neutral."),
                s.theme_saturation,
                0.0..=100.0,
                1.0,
                format!("{}%", s.theme_saturation.round() as i32),
                |st: &mut WatchmanState, v| {
                    st.theme_saturation = v;
                    st.persist_appearance_prefs();
                },
            ),
            slider_row(
                t,
                kit,
                "sl-light",
                "Dark-mode lightness",
                Some("Base brightness of the dark theme. Lower values are darker; zero is true black."),
                s.theme_dark_lightness,
                0.0..=30.0,
                1.0,
                format!("{}%", s.theme_dark_lightness.round() as i32),
                |st: &mut WatchmanState, v| {
                    st.theme_dark_lightness = v;
                    st.persist_appearance_prefs();
                },
            ),
        ],
    )
}

// ═══════════════════════ TAB 3: TRANSLUCENCY ═══════════════════════

fn translucency_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let op_pct = (s.sidebar_opacity * 100.0).round() as i32;
    settings_group(
        t,
        None,
        vec![
            slider_row(
                t,
                kit,
                "sl-opacity",
                "Sidebar opacity",
                Some("Applies to the project rail and the other glass panes."),
                op_pct as f32,
                15.0..=100.0,
                1.0,
                format!("{op_pct}%"),
                |st: &mut WatchmanState, v| {
                    st.sidebar_opacity = (v / 100.0).clamp(0.15, 1.0);
                    st.persist_appearance_prefs();
                },
            ),
            slider_row(
                t,
                kit,
                "sl-blur",
                "Blur radius",
                Some("Background blur behind the window. Higher values cost more GPU compositing."),
                s.blur_radius,
                1.0..=64.0,
                1.0,
                format!("{}px", s.blur_radius.round() as i32),
                |st: &mut WatchmanState, v| {
                    st.blur_radius = v;
                    st.persist_appearance_prefs();
                },
            ),
            settings_row(
                t,
                "Window transparency",
                Some("Apply translucent liquid-glass Acrylic transparency across the entire app, including the sidebar and main pane."),
                toggle(
                    t,
                    "sw-body-glass",
                    "Window transparency",
                    s.body_glass,
                    |st: &mut WatchmanState, tx| {
                        let next = !st.body_glass;
                        st.set_body_glass(next, tx);
                        st.persist_appearance_prefs();
                        st.play_switch_cue_if_enabled();
                    },
                ),
            ),
        ],
    )
}

// ═══════════════════════ TAB 4: BACKGROUND ═══════════════════════

/// Renders the Chat Background settings tab with wallpaper presets and visibility sliders.
/// Topic: appearance settings ui
fn background_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let has_image = s
        .app_ui
        .chat_bg_path
        .as_deref()
        .is_some_and(|p| !p.trim().is_empty());
    let empty_pct = (s.app_ui.chat_bg_empty_opacity * 100.0).round() as i32;
    let session_pct = (s.app_ui.chat_bg_session_opacity * 100.0).round() as i32;
    let busy = s.app_ui.chat_bg_busy;

    let preview_box = if let Some(bg_path) = s
        .app_ui
        .chat_bg_path
        .as_ref()
        .filter(|p| !p.trim().is_empty())
    {
        let preview_visual = if let Some(img) = s.proj.media_images.get(bg_path.as_str()) {
            el().w_full()
                .h(144.0)
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(t.base)
                .border(t.hair, t.stroke_strong)
                .child(
                    el().w_full()
                        .h(144.0)
                        .opacity(s.app_ui.chat_bg_empty_opacity.clamp(0.05, 0.65))
                        .pixels_fit(img.pixels(), SurfaceFit::Fill),
                )
        } else {
            el().w_full()
                .h(144.0)
                .center()
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(t.selection_subtle)
                .border(t.hair, t.stroke_strong)
                .child(glass_icon(t, &ic::IMAGE, 24.0, t.content_muted))
        };

        col()
            .w_full()
            .padding(14.0)
            .gap(10.0)
            .child(preview_visual)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(2.0)
                            .child(
                                text(format!("Empty chat preview at {empty_pct}%"))
                                    .font(typo::small())
                                    .color(t.content_secondary),
                            )
                            .child(
                                text(bg_path.clone())
                                    .font(typo::badge())
                                    .color(t.content_faint)
                                    .truncate(),
                            ),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(button(
                                t,
                                "chat-bg-change-btn",
                                if busy { "Loading…" } else { "Change" },
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::IMAGE),
                                None,
                                Some("Pick another chat background image"),
                                |st: &mut WatchmanState| st.choose_chat_background_action(),
                            ))
                            .child(button(
                                t,
                                "chat-bg-remove-btn",
                                "Remove",
                                ButtonKind::Danger,
                                ButtonSize::Xs,
                                Some(&ic::TRASH2),
                                None,
                                Some("Remove chat background image"),
                                |st: &mut WatchmanState| st.clear_chat_background_action(),
                            )),
                    ),
            )
    } else {
        col()
            .w_full()
            .padding(14.0)
            .gap(8.0)
            .child(
                col()
                    .key("chat-bg-choose-btn")
                    .role("button")
                    .label("Choose an image")
                    .w_full()
                    .h(144.0)
                    .center()
                    .gap(8.0)
                    .radius(dim::RADIUS_CHIP)
                    .clip_rounded(dim::RADIUS_CHIP)
                    .fill(t.content.alpha(0.03))
                    .hover(t.selection_subtle)
                    .border(t.hair, t.stroke_strong)
                    .on_press(|st: &mut WatchmanState| st.choose_chat_background_action())
                    .child(glass_icon(t, &ic::IMAGE, 22.0, t.content_muted))
                    .child(
                        text(if busy {
                            "Opening file picker…"
                        } else {
                            "Choose an image"
                        })
                        .font(typo::small())
                        .color(t.content_secondary),
                    ),
            )
    };

    let effect_desc = CHAT_BG_EFFECTS
        .iter()
        .find(|(id, _, _)| *id == s.app_ui.chat_bg_effect)
        .map(|(_, _, d)| *d)
        .unwrap_or("Shows the original artwork.");

    let gallery_row = settings_row(
        t,
        "Built-in wallpaper gallery",
        Some("One-click curated ambient backgrounds rendered locally as PNG."),
        row()
            .center_y()
            .gap(6.0)
            .children(watchman_engine::BUILTIN_BG_PRESETS.iter().map(|&(pid, label, c0, _, glow)| {
                let swatch_col = rune::Color::srgb_u8(
                    ((c0[0] as u16 + glow[0] as u16) / 2) as u8,
                    ((c0[1] as u16 + glow[1] as u16) / 2) as u8,
                    ((c0[2] as u16 + glow[2] as u16) / 2) as u8,
                );
                el().key(format!("bg-preset-{pid}"))
                    .role("button")
                    .label(label)
                    .help(format!("Apply {label} background"))
                    .px(8.0)
                    .py(4.0)
                    .radius(dim::RADIUS_CHIP)
                    .fill(swatch_col.alpha(0.30))
                    .border(t.hair, swatch_col.alpha(0.75))
                    .hover(swatch_col.alpha(0.45))
                    .on_press(move |st: &mut WatchmanState| {
                        match watchman_engine::generate_builtin_background_preset(pid) {
                            Ok(saved) => {
                                st.app_ui.chat_bg_path = Some(saved.clone());
                                st.app_ui.chat_bg_error = None;
                                st.proj.media_images.remove(&saved);
                                st.ensure_media_image(&saved);
                                st.persist_appearance_prefs();
                            }
                            Err(err) => {
                                st.app_ui.chat_bg_error = Some(err);
                            }
                        }
                    })
                    .child(text(label).font(typo::badge()).color(t.content))
            })),
    );

    let mut rows = vec![preview_box, gallery_row];
    // Wrap background error messages inside a vertical container so long paths never clip.
    if let Some(ref err) = s.app_ui.chat_bg_error {
        rows.push(
            col().w_full().min_w(0.0).px(14.0).py(6.0).child(
                text(err.clone())
                    .font(typo::small())
                    .color(t.danger)
                    .w_full()
                    .min_w(0.0)
                    .shrink()
                    .wrap(),
            ),
        );
    }
    rows.push(settings_row(
        t,
        "Background effect",
        Some(if has_image {
            effect_desc
        } else {
            "Choose an image above to preview effects on your chat background."
        }),
        segmented_tray(
            t,
            CHAT_BG_EFFECTS
                .iter()
                .map(|&(eid, elbl, _)| {
                    segment_button(
                        t,
                        format!("chat-bg-fx-{eid}"),
                        elbl,
                        s.app_ui.chat_bg_effect == eid,
                        move |st: &mut WatchmanState, _| {
                            st.app_ui.chat_bg_effect = eid.into();
                            st.persist_appearance_prefs();
                        },
                    )
                })
                .collect(),
        ),
    ));
    rows.push(settings_row(
        t,
        "Show on",
        Some("Empty sessions only, or every conversation."),
        segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    "chat-bg-scope-empty",
                    "Empty only",
                    s.app_ui.chat_bg_scope == "empty",
                    |st: &mut WatchmanState, _| {
                        st.app_ui.chat_bg_scope = "empty".into();
                        st.persist_appearance_prefs();
                    },
                ),
                segment_button(
                    t,
                    "chat-bg-scope-all",
                    "All sessions",
                    s.app_ui.chat_bg_scope != "empty",
                    |st: &mut WatchmanState, _| {
                        st.app_ui.chat_bg_scope = "all".into();
                        st.persist_appearance_prefs();
                    },
                ),
            ],
        ),
    ));
    rows.push(slider_row(
        t,
        kit,
        "sl-chat-bg-empty",
        "Empty chat visibility",
        Some("Background strength before a chat has messages."),
        empty_pct as f32,
        5.0..=65.0,
        1.0,
        format!("{empty_pct}%"),
        |st: &mut WatchmanState, v| {
            st.app_ui.chat_bg_empty_opacity = (v / 100.0).clamp(0.05, 0.65);
            st.persist_appearance_prefs();
        },
    ));
    rows.push(slider_row(
        t,
        kit,
        "sl-chat-bg-session",
        "Session visibility",
        Some("Background strength once the conversation has messages."),
        session_pct as f32,
        5.0..=65.0,
        1.0,
        format!("{session_pct}%"),
        |st: &mut WatchmanState, v| {
            st.app_ui.chat_bg_session_opacity = (v / 100.0).clamp(0.05, 0.65);
            st.persist_appearance_prefs();
        },
    ));

    settings_group(t, Some("Chat background"), rows)
}

// ═══════════════════════ TAB 5: LAYOUT ═══════════════════════

fn layout_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let scale_opts: Vec<DropdownOption> = SCALE_CHOICES
        .iter()
        .enumerate()
        .map(|(i, pct)| DropdownOption::simple(i.to_string(), format!("{pct}%")))
        .collect();
    let cur_scale_label = format!(
        "{}%",
        SCALE_CHOICES.get(s.ui_scale_idx).copied().unwrap_or(100)
    );
    let scale_dd = dropdown(
        "appearance-ui-scale",
        t,
        kit,
        overlays,
        s.app_ui.ui_scale_dd_open,
        Placement::BottomEnd,
        120.0,
        None,
        cur_scale_label,
        None,
        false,
        Some("Interface zoom scale"),
        &scale_opts,
        &s.ui_scale_idx.to_string(),
        None,
        |st: &mut WatchmanState| st.app_ui.ui_scale_dd_open = !st.app_ui.ui_scale_dd_open,
        |st: &mut WatchmanState| st.app_ui.ui_scale_dd_open = false,
        |st: &mut WatchmanState, idx_s| {
            if let Ok(idx) = idx_s.parse::<usize>() {
                st.ui_scale_idx = idx.min(SCALE_CHOICES.len().saturating_sub(1));
                st.persist_appearance_prefs();
            }
            st.app_ui.ui_scale_dd_open = false;
        },
    );

    settings_group(
        t,
        None,
        vec![
            settings_row(
                t,
                "Collapsed project rail",
                Some("Keep project navigation available as a compact icon rail, or hide the rail completely."),
                segmented_tray(
                    t,
                    vec![
                        segment_button(
                            t,
                            "rail-compact",
                            "Icon rail",
                            s.collapsed_rail_mode == CollapsedRailMode::Compact,
                            |st: &mut WatchmanState, _| {
                                st.collapsed_rail_mode = CollapsedRailMode::Compact;
                                st.persist_appearance_prefs();
                            },
                        ),
                        segment_button(
                            t,
                            "rail-hidden",
                            "Hidden",
                            s.collapsed_rail_mode == CollapsedRailMode::Hidden,
                            |st: &mut WatchmanState, _| {
                                st.collapsed_rail_mode = CollapsedRailMode::Hidden;
                                st.persist_appearance_prefs();
                            },
                        ),
                    ],
                ),
            ),
            settings_row(
                t,
                "Interface scale",
                Some("Zoom the whole interface (75%–150%)."),
                scale_dd,
            ),
            settings_row(
                t,
                "Show excluded files",
                Some("Show files and folders Git excludes, such as build output and dependencies, in the explorer."),
                toggle(
                    t,
                    "sw-excluded",
                    "Show excluded files",
                    s.show_excluded_files,
                    |st: &mut WatchmanState, _| {
                        st.show_excluded_files = !st.show_excluded_files;
                        st.persist_appearance_prefs();
                        st.play_switch_cue_if_enabled();
                    },
                ),
            ),
        ],
    )
}

#[cfg(test)]
mod pet_gallery_tests {
    use crate::state::{SettingsSection, WatchmanState};
    use rune::{Env, Runtime};

    /// Verifies GitHub Pet Gallery fits inside the viewport without right-side clipping and closes via X.
    /// Topic: tests
    #[test]
    fn pet_gallery_close_button_renders_in_bounds_and_closes_gallery() {
        // Initialize state directly on Settings › Appearance with GitHub Pet Gallery open.
        let mut st = WatchmanState {
            settings_open: true,
            settings_section: SettingsSection::Appearance,
            ..WatchmanState::default()
        };
        st.app_ui.gallery_open = true;
        let mut rt = Runtime::new(st, crate::shell::view, (1100.0, 780.0), Env::new(true, 1.0));
        rt.frame(0.0);
        let (cx, _) = rt
            .find("pet-gallery-close-btn")
            .expect("close button must render in GitHub Pet Gallery header");
        assert!(cx < 1096.0, "pet-gallery-close-btn clipped right edge: x={cx}");
        rt.click("pet-gallery-close-btn");
        rt.frame(0.016);
        assert!(!rt.state.app_ui.gallery_open, "clicking X must close GitHub Pet Gallery");
    }
}
