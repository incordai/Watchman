//! Single canonical Watchman settings & form controls
//! (`settings_group`, `settings_row`, `toggle`, `segmented_tray`, `segment_button`,
//! `slider_row`, `color_swatches`) matching `settingsControls.tsx`.

#![forbid(unsafe_code)]

use rune::{Color, El, GridTrack, Icon, ScrollSpec, Shadow, Tx, col, el, row, text};
use rune_kit::{Kit, headless};
use watchman_icons as ic;
use watchman_theme::{ACCENT_PRESETS, WatchmanTheme, dim, srgb, typo};

use crate::button::glass_icon;
use crate::glass::{
    glass_card, glass_divider, glass_tray, neu_inset, neu_outset, neu_ridge,
    with_glass_pressed_edge,
};
use crate::tooltip::info_tooltip;

/// Single global page container for every scrollable Watchman page.
/// Enforces consistent left/right horizontal bounds (`dim::PAGE_PAD_X`), prevents any
/// child from overflowing past the viewport edge (`.w(0.0).grow(1.0).min_w(0.0).clip_x()`),
/// and pads the inner column so the scrollbar stays flush to the right viewport edge.
/// Topic: layout containment
pub fn page_shell(key: impl Into<String>, child: El) -> El {
    col()
        .key(key.into())
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .min_h(0.0)
        .w_full()
        .h_full()
        .clip_x()
        .scroll(ScrollSpec::default())
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .clip_x()
                .px(dim::PAGE_PAD_X)
                .py(dim::PAGE_PAD_Y)
                .gap(dim::PAGE_GAP)
                .child(child),
        )
}

/// Single global flex-wrapping horizontal row (`FlexWrap::Wrap`).
/// Guarantees horizontal chips, tags, and filter buttons wrap cleanly inside their
/// parent's left/right bounds instead of clipping off the right edge.
pub fn wrap_row(gap: f32) -> El {
    row().w_full().min_w(0.0).center_y().gap(gap).flex_wrap()
}

/// Single global responsive wrapped text element.
/// Uses `.grow(1.0).shrink().min_w(0.0).wrap()` (NEVER `.w_full().wrap()`, which overflows
/// horizontal flex rows by the width of any sibling icon or badge).
pub fn wrapped_text(content: impl Into<String>, font: rune::TextStyle, color: Color) -> El {
    text(content.into())
        .font(font)
        .color(color)
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .wrap()
}

/// Single global responsive icon + multi-line note row inside a settings card.
/// Keeps the icon fixed (`shrink_by(0.0)`) and constrains the wrapped text to the exact
/// remaining width so prose NEVER crosses or clips against the right border of any box.
pub fn icon_note_row(
    icon: &'static Icon,
    icon_size: f32,
    icon_color: Color,
    message: impl Into<String>,
    text_color: Color,
) -> El {
    row()
        .w_full()
        .min_w(0.0)
        .px(14.0)
        .py(9.0)
        .center_y()
        .gap(8.0)
        .child(el().shrink_by(0.0).child(rune::icon(icon, icon_size).color(icon_color)))
        .child(wrapped_text(message, typo::small(), text_color))
}

/// Settings card group with uppercase header + hairline-divided rows inside a curved `glass_card`.
pub fn settings_group(t: &WatchmanTheme, title: Option<&str>, rows: Vec<El>) -> El {
    let mut inner = col().w_full().min_w(0.0);
    for (idx, item) in rows.into_iter().enumerate() {
        if idx > 0 {
            inner = inner.child(glass_divider(t));
        }
        inner = inner.child(item);
    }

    let mut out = col().w_full().min_w(0.0).gap(8.0);
    if let Some(title) = title {
        out = out.child(
            text(title.to_uppercase())
                .font(typo::section_title())
                .color(t.content_faint),
        );
    }
    out.child(glass_card(t, inner))
}

/// Single Watchman settings row: label + optional `(i)` `info_tooltip` + right-aligned control.
/// Always wraps cleanly when label + control exceed the available card width, and constrains
/// both sides with `.min_w(0.0)` so right-side controls and inputs never clip past the card edge.
/// Topic: layout containment
pub fn settings_row(
    t: &WatchmanTheme,
    label: impl Into<String>,
    tooltip: Option<&str>,
    control: El,
) -> El {
    let mut left = row()
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .center_y()
        .gap(5.0)
        .child(
            text(label.into())
                .font(typo::body_medium())
                .color(t.content)
                .min_w(0.0)
                .shrink()
                .truncate(),
        );
    if let Some(tip) = tooltip {
        left = left.child(el().shrink_by(0.0).child(info_tooltip(t, tip)));
    }

    row()
        .w_full()
        .min_w(0.0)
        .px(14.0)
        .py(10.0)
        .center_y()
        .justify_between()
        .gap(12.0)
        .flex_wrap()
        .child(left)
        .child(
            row()
                .shrink()
                .min_w(0.0)
                .center_y()
                .justify_end()
                .flex_wrap()
                .child(control),
        )
}

/// Canonical Watchman neumorphic toggle switch (`.switch-alt` from `neumorphic-design-elements`:
/// same UI surface color `ridge-shadow` track + raised thumb with subtle sage indicator dot when
/// On — NO loud orange rectangle).
pub fn toggle<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: impl Into<String>,
    checked: bool,
    on_press: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let dot = el()
        .size(5.0, 5.0)
        .radius(2.5)
        .fill(if checked { t.sage } else { t.content_faint.alpha(0.45) });

    let knob = neu_outset(
        el().size(15.0, 15.0).center().child(dot),
        t,
        dim::RADIUS_BADGE,
    );

    let track_base = row()
        .key(key.into())
        .role("switch")
        .label(label.into())
        .checked(checked)
        .size(36.0, 20.0)
        .px(2.5)
        .center_y()
        .on_press(on_press);

    let mut track = if checked {
        neu_ridge(track_base, t, dim::RADIUS_CHIP)
    } else {
        neu_inset(track_base, t, dim::RADIUS_CHIP)
    };

    track = if checked {
        track.justify_end().child(knob)
    } else {
        track.justify_start().child(knob)
    };
    track
}

/// Convenience wrapper for `toggle` when the handler does not need `&mut Tx`.
pub fn toggle_switch<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: impl Into<String>,
    checked: bool,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    toggle(t, key, label, checked, move |st, _| on_press(st))
}

/// Canonical recessed tray for segmented options.
/// Automatically wraps cleanly inside narrow viewports so no segment ever clips off-screen.
pub fn segmented_tray(t: &WatchmanTheme, items: Vec<El>) -> El {
    let mut r = row().min_w(0.0).padding(2.0).gap(2.0).center_y().flex_wrap();
    for it in items {
        r = r.child(it);
    }
    glass_tray(t, 8.0, r)
}

/// Single option button inside `segmented_tray`.
pub fn segment_button<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: impl Into<String>,
    active: bool,
    on_press: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let label_str = label.into();
    let btn = el()
        .key(key.into())
        .role("button")
        .label(label_str.clone())
        .checked(active)
        .h(24.0)
        .px(10.0)
        .center()
        .hover(t.selection_subtle)
        .on_press(on_press)
        .child(
            text(label_str)
                .font(typo::small())
                .color(if active { t.content } else { t.content_muted }),
        );
    if active {
        neu_outset(btn, t, 6.0)
    } else {
        btn.radius(6.0).clip_rounded(6.0).fill(Color::TRANSPARENT)
    }
}

/// Shared tactile **Neumorphism Soft** horizontal drag bar used by BOTH [`slider_row`] and
/// [`neumorphic_slider_row`] so every slider in Watchman shares one consistent soft-neumorphic
/// recessed track + glowing accent progress bar + raised extruded thumb with center dot.
#[allow(clippy::too_many_arguments)]
fn neumorphic_slider_control<S: 'static>(
    t: &WatchmanTheme,
    kit: &Kit,
    key: &'static str,
    label: &'static str,
    value: f32,
    range: std::ops::RangeInclusive<f32>,
    step: f32,
    track_w: f32,
    on_change: impl Fn(&mut S, f32) + 'static,
) -> El {
    let hit_h = 28.0;
    let bar_h = 10.0;
    let knob_d = 20.0;
    let track_y = (hit_h - bar_h) * 0.5;
    let knob_y = (hit_h - knob_d) * 0.5;

    let h = headless::Slider::new(key, value)
        .range(range)
        .step(step)
        .knob_size(knob_d)
        .label(label)
        .on_change(move |s: &mut S, v: f32, _| on_change(s, v));
    let spec = h.spec();
    let frac = spec.frac(spec.value).clamp(0.0, 1.0);
    let lead_share = frac * 2.0;
    let trail_share = (1.0 - frac).max(0.0) * 2.0;

    let well_bg = if t.dark {
        Color::srgba_u8(12, 14, 20, 175)
    } else {
        Color::srgba_u8(218, 224, 236, 170)
    };
    let inset_dark = if t.dark {
        Color::BLACK.alpha(0.55)
    } else {
        Color::srgba_u8(148, 160, 182, 128)
    };
    let inset_light = if t.dark {
        Color::WHITE.alpha(0.11)
    } else {
        Color::WHITE.alpha(0.88)
    };
    let thumb_bg = if t.dark {
        Color::srgb_u8(44, 48, 60)
    } else {
        Color::srgb_u8(242, 245, 250)
    };

    let well = el()
        .key(format!("{key}-neu-well"))
        .grid_place(0, 3, 0, 1)
        .h(bar_h)
        .mt(track_y)
        .radius(5.0)
        .fill(well_bg)
        .border(t.hair, if t.dark { Color::WHITE.alpha(0.06) } else { Color::WHITE.alpha(0.6) })
        .box_shadow(Shadow {
            x: 2.0,
            y: 2.0,
            blur: 4.0,
            spread: 0.0,
            color: inset_dark,
            inset: true,
        })
        .box_shadow(Shadow {
            x: -2.0,
            y: -2.0,
            blur: 4.0,
            spread: 0.0,
            color: inset_light,
            inset: true,
        })
        .a11y_hidden();

    let fill_bar = el()
        .key(format!("{key}-neu-fill"))
        .grid_place(0, 2, 0, 1)
        .h(bar_h - 2.0)
        .mt(track_y + 1.0)
        .mr(knob_d * 0.5)
        .ml(1.0)
        .radius(4.0)
        .fill(t.accent.alpha(0.78))
        .gradient(t.accent.alpha(0.95), t.accent.alpha(0.55))
        .a11y_hidden();

    let thumb = el()
        .key(format!("{key}-neu-thumb"))
        .grid_place(1, 1, 0, 1)
        .size(knob_d, knob_d)
        .mt(knob_y)
        .center()
        .radius(6.0)
        .fill(thumb_bg)
        .border(t.hair, inset_light)
        .box_shadow(Shadow {
            x: 2.5,
            y: 3.0,
            blur: 6.0,
            spread: 0.0,
            color: inset_dark,
            inset: false,
        })
        .box_shadow(Shadow {
            x: -1.5,
            y: -1.5,
            blur: 4.0,
            spread: 0.0,
            color: inset_light,
            inset: false,
        })
        .child(el().size(6.0, 6.0).radius(3.0).fill(t.accent))
        .a11y_hidden();

    let slider_visual = el()
        .w(track_w)
        .h(hit_h)
        .motion(kit.motion.control)
        .grid_columns(&[
            GridTrack::new(0.0, lead_share),
            GridTrack::fixed(knob_d),
            GridTrack::new(0.0, trail_share),
        ])
        .child(well)
        .child(fill_bar)
        .child(thumb);

    h.content(slider_visual).build()
}

/// Canonical global slider row using the tactile **Neumorphism Soft** drag bar + mono readout.
#[allow(clippy::too_many_arguments)]
pub fn slider_row<S: 'static>(
    t: &WatchmanTheme,
    kit: &Kit,
    key: &'static str,
    label: &'static str,
    tooltip: Option<&str>,
    value: f32,
    range: std::ops::RangeInclusive<f32>,
    step: f32,
    display: String,
    on_change: impl Fn(&mut S, f32) + 'static,
) -> El {
    let track_w = if watchman_theme::is_narrow_viewport() {
        144.0
    } else {
        210.0
    };
    let slider = row()
        .center_y()
        .gap(12.0)
        .child(neumorphic_slider_control(
            t, kit, key, label, value, range, step, track_w, on_change,
        ))
        .child(
            el().w(58.0).justify_end().child(
                text(display)
                    .font(typo::mono())
                    .color(t.content_secondary),
            ),
        );

    settings_row(t, label, tooltip, slider)
}

/// Metadata for a single tab inside [`settings_tabs`].
#[derive(Clone, Copy)]
pub struct SettingsTabDef {
    pub id: &'static str,
    pub label: &'static str,
    pub icon: &'static Icon,
    pub description: Option<&'static str>,
}

/// Left-aligned globally responsive icon tab bar (`SettingsTabs` from `settingsControls.tsx`
/// and `.settings-tab-btn` from `styles/index.css:55-82`).
///
/// Global responsive behaviour (identical across EVERY settings page — never per-page):
/// - Normal / wide viewports: every tab shows icon + label consistently and wraps cleanly if needed.
/// - Narrow responsive viewports (`is_narrow_viewport()`): inactive tabs collapse uniformly to
///   crisp icon-only buttons with full hover tooltips while keeping the active tab's label visible.
pub fn settings_tabs<S: 'static>(
    t: &WatchmanTheme,
    prefix: &'static str,
    tabs: &[SettingsTabDef],
    active_id: &str,
    on_pick: impl Fn(&mut S, &'static str) + Clone + 'static,
) -> El {
    let icon_only_inactive = watchman_theme::is_narrow_viewport();
    let compact = watchman_theme::is_compact_viewport();
    let icon_sz = if compact { 13.0 } else { 14.0 };
    let mut active_desc: Option<&'static str> = None;
    let mut strip = row()
        .min_w(0.0)
        .shrink()
        .padding(3.0)
        .gap(2.0)
        .center_y()
        .flex_wrap();

    for tab in tabs {
        let active = tab.id == active_id;
        if active {
            active_desc = tab.description;
        }
        let show_label = active || !icon_only_inactive;
        let tab_px = if show_label {
            if compact { 7.0 } else { 8.0 }
        } else {
            7.0
        };
        let tab_id = tab.id;
        let pick = on_pick.clone();
        let tip = match tab.description {
            Some(d) => format!("{} — {d}", tab.label),
            None => tab.label.to_string(),
        };
        let mut btn = row()
            .key(format!("{prefix}-tab-{tab_id}"))
            .role("tab")
            .label(tab.label)
            .help(tip)
            .checked(active)
            .shrink_by(0.0)
            .h(28.0)
            .px(tab_px)
            .center_y()
            .gap(if show_label { if compact { 4.0 } else { 5.0 } } else { 0.0 })
            .radius(6.0)
            .clip_rounded(6.0)
            .fill(if active {
                t.selection_strong
            } else {
                Color::TRANSPARENT
            })
            .hover(t.selection_subtle)
            .on_press(move |s: &mut S| pick(s, tab_id))
            .child(glass_icon(
                t,
                tab.icon,
                icon_sz,
                if active { t.accent } else { t.content_muted },
            ));
        if show_label {
            btn = btn.child(
                text(tab.label)
                    .font(if active && !compact {
                        typo::label()
                    } else {
                        typo::small()
                    })
                    .color(if active { t.content } else { t.content_muted }),
            );
        }
        strip = strip.child(if active {
            with_glass_pressed_edge(btn, t, 6.0)
        } else {
            btn
        });
    }

    let mut bar = row()
        .key(format!("{prefix}-tablist"))
        .min_w(0.0)
        .shrink()
        .justify_start()
        .center_y()
        .gap(6.0)
        .child(glass_tray(t, 8.0, strip));
    if let Some(desc) = active_desc {
        bar = bar.child(el().shrink_by(0.0).child(info_tooltip(t, desc)));
    }
    bar
}

/// Tactile **Neumorphism Soft** horizontal drag bar (`neumorphic_slider_row`):
/// - Soft recessed channel with dual inset light/dark shadows
/// - Center `0%` normal tick marker (left = smaller, center = normal, right = bigger)
/// - Soft extruded raised thumb with outer drop + top-left inner highlight
/// - Full pointer drag, track-click jump, keyboard arrow stepping, and mono readout!
#[allow(clippy::too_many_arguments)]
pub fn neumorphic_slider_row<S: 'static>(
    t: &WatchmanTheme,
    kit: &Kit,
    key: &'static str,
    label: &'static str,
    tooltip: Option<&str>,
    value: f32,
    range: std::ops::RangeInclusive<f32>,
    step: f32,
    left_caption: &'static str,
    center_caption: &'static str,
    right_caption: &'static str,
    display: String,
    on_change: impl Fn(&mut S, f32) + 'static,
) -> El {
    let min_v = *range.start();
    let max_v = *range.end();
    let track_w = if watchman_theme::is_narrow_viewport() {
        152.0
    } else {
        240.0
    };
    let interactive_slider = neumorphic_slider_control(
        t, kit, key, label, value, range, step, track_w, on_change,
    );

    // Subtle center 0% marker indicator + left/center/right captions
    let zero_frac = if (max_v - min_v).abs() > 0.001 {
        ((0.0 - min_v) / (max_v - min_v)).clamp(0.0, 1.0)
    } else {
        0.5
    };
    let center_tick = el()
        .w(track_w)
        .h(6.0)
        .child(
            el().absolute(zero_frac * (track_w - 2.0), 0.0)
                .size(2.0, 5.0)
                .radius(1.0)
                .fill(if value.abs() < 0.5 { t.accent } else { t.stroke_strong }),
        );

    let captions = row()
        .w(track_w)
        .justify_between()
        .center_y()
        .child(text(left_caption).font(typo::badge()).color(t.content_faint))
        .child(
            text(center_caption)
                .font(typo::badge())
                .color(if value.abs() < 0.5 { t.accent } else { t.content_muted }),
        )
        .child(text(right_caption).font(typo::badge()).color(t.content_faint));

    let slider_col = col()
        .gap(1.0)
        .child(interactive_slider)
        .child(center_tick)
        .child(captions);

    let right_control = row()
        .center_y()
        .gap(12.0)
        .child(slider_col)
        .child(
            el().w(50.0).justify_end().child(
                text(display)
                    .font(typo::mono())
                    .color(if value.abs() < 0.5 { t.content_secondary } else { t.accent }),
            ),
        );

    settings_row(t, label, tooltip, right_control)
}

/// Compact glass checkbox row used in Settings › General › About › Disconnect & Uninstall.
pub fn checkbox_row<S: 'static>(
    t: &WatchmanTheme,
    key: &'static str,
    label: &'static str,
    checked: bool,
    on_toggle: impl Fn(&mut S) + 'static,
) -> El {
    row()
        .key(key)
        .role("checkbox")
        .label(label)
        .checked(checked)
        .center_y()
        .gap(8.0)
        .py(2.0)
        .on_press(on_toggle)
        .child(
            el().size(15.0, 15.0)
                .center()
                .radius(3.5)
                .fill(if checked { t.accent } else { t.selection_subtle })
                .border(t.hair, if checked { t.accent } else { t.stroke_strong })
                .children(checked.then(|| glass_icon(t, &ic::CHECK, 10.0, t.accent_fg))),
        )
        .child(text(label).font(typo::small()).color(t.content_secondary))
}

/// Canonical Watchman 7-preset accent swatch bar.
pub fn color_swatches<S: 'static>(
    t: &WatchmanTheme,
    selected: usize,
    on_pick: impl Fn(&mut S, usize) + Clone + 'static,
) -> El {
    let mut r = row().center_y().gap(6.0);
    for (idx, preset) in ACCENT_PRESETS.iter().enumerate() {
        let active = idx == selected;
        let pick = on_pick.clone();
        r = r.child(
            el().key(format!("accent-swatch-{idx}"))
                .role("button")
                .label(preset.name)
                .help(format!("{} ({})", preset.name, preset.hex))
                .size(22.0, 22.0)
                .center()
                .radius(dim::RADIUS_CHIP)
                .border(
                    if active { 2.0 } else { t.hair },
                    if active { t.content } else { Color::TRANSPARENT },
                )
                .on_press(move |s: &mut S| pick(s, idx))
                .child(
                    el().size(14.0, 14.0)
                        .radius(3.0)
                        .fill(srgb(preset.rgb[0], preset.rgb[1], preset.rgb[2])),
                ),
        );
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies `page_shell` and `settings_row` wrap right-side controls inside a 480px viewport.
    /// Topic: tests
    #[test]
    fn controls_page_shell_and_settings_row_clip_safely() {
        let mut rt = rune::Runtime::new(
            (),
            |_s: &(), _cx: &mut rune::Cx<()>| {
                let t = WatchmanTheme::resolve(watchman_theme::AppearanceParams::default());
                page_shell(
                    "ctrl-shell",
                    settings_group(
                        &t,
                        Some("Bounds"),
                        vec![settings_row(
                            &t,
                            "Long Label For Narrow Viewport Containment Check",
                            None,
                            el().key("ctrl-right").w(260.0).h(24.0),
                        )],
                    ),
                )
            },
            (480.0, 320.0),
            rune::Env::new(true, 1.0),
        );
        rt.frame(0.0);
        let (rx, _) = rt.find("ctrl-right").expect("right control laid out");
        assert!(rx > 0.0 && rx < 480.0, "control overflowed right edge: {rx}");
    }
}
