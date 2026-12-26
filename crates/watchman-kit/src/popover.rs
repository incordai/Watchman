//! Single canonical Watchman anchored glass popover primitive (`GlassPopover`)
//! and unified popup menu building blocks (`menu_header`, `menu_item`, `menu_divider`).

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, col, el, row, text};
use rune_kit::{Kit, Placement, Popover};
use watchman_icons as ic;
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::button::glass_icon;
use crate::glass::{neu_inset, neu_raised};

/// Anchored translucent Watchman glass popover.
/// Mounts `trigger` in place and pushes the floating blurred surface + dismiss handler into `overlays`.
#[allow(clippy::too_many_arguments)]
pub fn glass_popover<S: 'static>(
    key: impl Into<String>,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    open: bool,
    placement: Placement,
    width: f32,
    trigger: El,
    body: El,
    on_close: impl Fn(&mut S) + Clone + 'static,
) -> El {
    let max_pop_w = (watchman_theme::viewport_width() - 24.0).max(200.0);
    let clamped_w = width.min(max_pop_w);
    let mut pop = Popover::new(key)
        .trigger(trigger)
        .open(open)
        .placement(placement)
        .gutter(6.0)
        .padding(0.0)
        .width(clamped_w)
        .close_on_escape(true)
        .non_blocking_dismiss(true)
        .exclude_anchor_press(true)
        .surface_fill(t.menu_bg)
        .on_close(on_close)
        .child(
            neu_raised(
                col()
                    .w_full()
                    .min_w(0.0)
                    .clip_x()
                    .gradient(t.glass_sheen, Color::TRANSPARENT)
                    .child(body),
                t,
                10.0,
            )
            .fill(Color::TRANSPARENT),
        );

    if t.body_glass && t.blur_sigma > 0.5 {
        pop = pop.backdrop_blur(t.blur_sigma * 1.2);
    }
    pop.build(kit, overlays)
}

/// Uppercase subtle section label inside any popover or dropdown.
pub fn menu_header(t: &WatchmanTheme, title: impl Into<String>) -> El {
    row()
        .w_full()
        .min_w(0.0)
        .px(10.0)
        .pt(8.0)
        .pb(4.0)
        .center_y()
        .child(
            text(title.into())
                .font(typo::section_title())
                .color(t.content_faint)
                .truncate(),
        )
}

/// Hairline horizontal separator inside popovers and dropdowns.
pub fn menu_divider(t: &WatchmanTheme) -> El {
    el().w_full().my(3.0).h(t.hair).fill(t.stroke)
}

/// Single canonical menu row inside popovers, dropdowns, plus-menu, proxy-picker, and upload menus.
#[allow(clippy::too_many_arguments)]
pub fn menu_item<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: impl Into<String>,
    subtitle: Option<&str>,
    glyph: Option<&'static Icon>,
    selected: bool,
    accent_icon: bool,
    badge: Option<&str>,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let label_str = label.into();
    let icon_color = if accent_icon || selected {
        t.accent
    } else {
        t.content_muted
    };

    let mut label_col = col().grow(1.0).min_w(0.0).gap(1.0).child(
        text(label_str.clone())
            .font(typo::label())
            .color(if selected { t.content } else { t.content_secondary })
            .truncate(),
    );
    if let Some(sub) = subtitle {
        label_col = label_col.child(
            text(sub.to_string())
                .font(typo::small())
                .color(t.content_faint)
                .truncate(),
        );
    }

    let mut item = row()
        .key(key.into())
        .role("menuitem")
        .label(label_str)
        .w_full()
        .px(9.0)
        .py(if subtitle.is_some() { 7.0 } else { 6.0 })
        .gap(8.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(Color::TRANSPARENT)
        .hover(t.selection_subtle)
        .on_press(on_press);

    if selected {
        item = neu_inset(item, t, dim::RADIUS_CHIP);
    }

    if let Some(g) = glyph {
        item = item.child(glass_icon(t, g, 14.0, icon_color));
    }
    item = item.child(label_col);

    if let Some(b) = badge {
        item = item.child(crate::badge::badge(t, b, t.content_muted));
    }
    if selected {
        item = item.child(glass_icon(t, &ic::CHECK, 13.0, t.accent));
    }
    item
}
