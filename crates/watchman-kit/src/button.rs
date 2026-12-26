//! Single canonical Watchman button & icon-action primitives:
//! - Real action buttons (`button`, `chip_button`) have liquid-glassmorphism edges & sheen.
//! - Bare icon actions (`icon_button`) have NO surrounding button box; instead the icon vector
//!   itself gets a subtle alpha-cast glass-edge `drop_shadow` so the glyph lifts cleanly off glass.

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, el, icon, row, text};
use watchman_icons as ic;
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::glass::{neu_inset, neu_outset, neu_raised, neu_surface_fill};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ButtonKind {
    Primary,
    #[default]
    Secondary,
    Ghost,
    Danger,
    ActiveAccent,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ButtonSize {
    Xs,
    #[default]
    Sm,
    Md,
}

impl ButtonSize {
    fn height(self) -> f32 {
        match self {
            ButtonSize::Xs => 23.0,
            ButtonSize::Sm => 27.0,
            ButtonSize::Md => 32.0,
        }
    }

    fn px(self) -> f32 {
        match self {
            ButtonSize::Xs => 8.0,
            ButtonSize::Sm => 10.0,
            ButtonSize::Md => 13.0,
        }
    }

    fn icon_px(self) -> f32 {
        match self {
            ButtonSize::Xs => 12.5,
            ButtonSize::Sm => 13.5,
            ButtonSize::Md => 15.0,
        }
    }
}

/// Renders every Watchman vector icon with a sculpted 3D beveled glass edge directly on
/// the glyph itself (NO surrounding button box):
/// 1. Crisp top-left specular rim highlight catching overhead light
/// 2. Tight lower-right extruded 3D bevel undercut
/// 3. Soft floating ambient depth shadow
pub fn glass_icon(t: &WatchmanTheme, glyph: &'static Icon, size: f32, color: Color) -> El {
    let (rim_hi, bevel_lo, float_shadow) = if t.dark {
        (
            Color::WHITE.alpha(0.44),
            Color::BLACK.alpha(0.88),
            Color::BLACK.alpha(0.58),
        )
    } else {
        (
            Color::WHITE.alpha(0.95),
            Color::BLACK.alpha(0.32),
            Color::BLACK.alpha(0.18),
        )
    };
    icon(glyph, size)
        .color(color)
        .icon_stroke_scale(1.12)
        .drop_shadow(-0.5, -0.75, 0.55, rim_hi)
        .drop_shadow(0.65, 1.05, 0.65, bevel_lo)
        .drop_shadow(0.0, 2.4, 4.2, float_shadow)
}

/// Renders the exact full-color Material Icon Theme file, project-doc, or folder icon
/// (`FileTypeIcon.tsx` 1:1 port) natively on the GPU with crisp edges and subtle depth.
pub fn file_type_icon(
    t: &WatchmanTheme,
    name_or_path: &str,
    is_dir: bool,
    is_open: bool,
    is_root: bool,
    size: f32,
) -> El {
    let glyph = if is_dir {
        ic::resolve_folder_icon(name_or_path, is_open, is_root)
    } else {
        ic::resolve_file_icon(name_or_path)
    };
    let shadow = if t.dark {
        Color::BLACK.alpha(0.45)
    } else {
        Color::BLACK.alpha(0.14)
    };
    icon(glyph, size)
        .color(t.content_secondary)
        .drop_shadow(0.0, 1.0, 2.0, shadow)
}

/// Canonical Watchman real action button (glassmorphism edge on Primary/Secondary/Danger/ActiveAccent;
/// clean flat hover on Ghost).
#[allow(clippy::too_many_arguments)]
pub fn button<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: impl Into<String>,
    kind: ButtonKind,
    size: ButtonSize,
    leading: Option<&'static Icon>,
    trailing: Option<&'static Icon>,
    tooltip: Option<&str>,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let label_str = label.into();
    let neu_bg = neu_surface_fill(t);
    let (hover_bg, fg, icon_fg, style_mode) = match kind {
        // Default Neumorphic Raised button: exact same UI surface color (NO orange fill!)
        ButtonKind::Primary => (t.selection, t.content, t.content, 1u8),
        // Default Neumorphic Outset button: exact same UI surface color
        ButtonKind::Secondary => (t.selection_subtle, t.content_secondary, t.content_muted, 0u8),
        ButtonKind::Ghost => (t.selection_subtle, t.content_secondary, t.content_muted, 2u8),
        ButtonKind::Danger => (t.danger.alpha(0.16), t.danger, t.danger, 3u8),
        ButtonKind::ActiveAccent => (t.selection, t.content, t.accent, 4u8),
    };

    let icon_only = label_str.is_empty() && leading.is_some() && trailing.is_none();
    let mut btn = row()
        .key(key.into())
        .role("button")
        .label(if icon_only {
            tooltip.unwrap_or("").to_string()
        } else {
            label_str.clone()
        })
        .shrink_by(0.0)
        .h(size.height())
        .px(if icon_only { 7.0 } else { size.px() })
        .gap(if icon_only { 0.0 } else { 5.5 })
        .center_y()
        .hover(hover_bg)
        .press(t.selection_strong)
        .on_press(on_press);

    btn = match style_mode {
        1 => neu_raised(btn, t, 8.0),
        0 => neu_outset(btn, t, 8.0),
        4 => neu_inset(btn, t, 8.0),
        3 => neu_outset(btn, t, 8.0).fill(if t.dark {
            t.danger.alpha(0.12)
        } else {
            neu_bg
        }),
        _ => btn
            .fill(Color::TRANSPARENT)
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP),
    };

    if let Some(tip) = tooltip {
        btn = btn.help(tip.to_string());
    }
    if let Some(ic) = leading {
        btn = btn.child(glass_icon(t, ic, size.icon_px(), icon_fg));
    }
    if !label_str.is_empty() {
        let style = match size {
            ButtonSize::Xs | ButtonSize::Sm => typo::small(),
            ButtonSize::Md => typo::label(),
        };
        btn = btn.child(text(label_str).font(style).color(fg));
    }
    if let Some(ic) = trailing {
        btn = btn.child(glass_icon(t, ic, size.icon_px() - 1.5, fg.alpha(0.8)));
    }
    btn
}

/// Canonical bare icon action — NO surrounding button border or box!
/// Only the icon glyph itself has a subtle glass-edge drop-shadow lift; hover shows a gentle tint.
#[allow(clippy::too_many_arguments)]
pub fn icon_button<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    glyph: &'static Icon,
    tooltip: impl Into<String>,
    size: f32,
    active: bool,
    _prominent: bool,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let tip = tooltip.into();
    let bg = if active {
        t.accent.alpha(0.15)
    } else {
        Color::TRANSPARENT
    };
    let fg = if active { t.accent } else { t.content_muted };
    let icon_size = (size * 0.56).clamp(12.0, 18.0);

    el().key(key.into())
        .role("button")
        .label(tip.clone())
        .help(tip)
        .size(size, size)
        .shrink_by(0.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(bg)
        .hover(t.selection_subtle)
        .press(t.selection)
        .on_press(on_press)
        .child(glass_icon(t, glyph, icon_size, fg))
}

/// Canonical glassmorphism rounded-corner chip button (removable active mode chips in composer).
pub fn chip_button<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: impl Into<String>,
    glyph: Option<&'static Icon>,
    active: bool,
    tooltip: impl Into<String>,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let label_str = label.into();
    let tip = tooltip.into();
    let fg = if active { t.content } else { t.content_secondary };
    let icon_fg = if active { t.accent } else { t.content_muted };
    let icon_only = label_str.is_empty() && glyph.is_some();

    let mut chip = if icon_only {
        row()
            .key(key.into())
            .role("button")
            .label(tip.clone())
            .help(tip)
            .shrink_by(0.0)
            .size(26.0, 24.0)
            .center()
            .hover(t.selection_subtle)
            .press(t.selection_strong)
            .on_press(on_press)
    } else {
        row()
            .key(key.into())
            .role("button")
            .label(label_str.clone())
            .help(tip)
            .shrink_by(0.0)
            .h(24.0)
            .px(8.5)
            .gap(4.5)
            .center_y()
            .hover(t.selection_subtle)
            .press(t.selection_strong)
            .on_press(on_press)
    };

    chip = if active {
        neu_inset(chip, t, dim::RADIUS_CHIP)
    } else {
        neu_outset(chip, t, dim::RADIUS_CHIP)
    };

    if let Some(g) = glyph {
        chip = chip.child(glass_icon(t, g, if icon_only { 13.0 } else { 12.0 }, icon_fg));
    }
    if icon_only {
        chip
    } else {
        chip.child(text(label_str).font(typo::small()).color(fg))
    }
}
