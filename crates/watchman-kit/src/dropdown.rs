//! Single canonical Watchman dropdown selector (`dropdown` & `searchable_dropdown`).
//! Replaces every ad-hoc select / picker across the app with one consistent glass dropdown.

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, ScrollSpec, TextEdit, col, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::button::glass_icon;
use crate::glass::{neu_inset, neu_outset};
use crate::input::glass_input;
use crate::popover::{glass_popover, menu_header, menu_item};

#[derive(Clone, Debug)]
pub struct DropdownOption {
    pub id: String,
    pub label: String,
    pub subtitle: Option<String>,
    pub badge: Option<String>,
    pub icon: Option<&'static Icon>,
}

impl DropdownOption {
    pub fn simple(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            subtitle: None,
            badge: None,
            icon: None,
        }
    }

    pub fn with_subtitle(mut self, sub: impl Into<String>) -> Self {
        self.subtitle = Some(sub.into());
        self
    }

    pub fn with_badge(mut self, badge: impl Into<String>) -> Self {
        self.badge = Some(badge.into());
        self
    }

    pub fn with_icon(mut self, icon: &'static Icon) -> Self {
        self.icon = Some(icon);
        self
    }
}

/// Canonical Watchman dropdown trigger pill (optional leading icon + label + ChevronDown).
/// Canonical Watchman selector trigger:
/// - At rest: ghost button with faint dotted outline (`with_glass_ghost_dotted`)
/// - When pressed / open: recessed inward into the glass (`with_glass_pressed_edge`)
#[allow(clippy::too_many_arguments)]
pub fn dropdown_trigger<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: impl Into<String>,
    leading: Option<&'static Icon>,
    accent_icon: bool,
    open: bool,
    tooltip: Option<&str>,
    on_toggle: impl Fn(&mut S) + 'static,
) -> El {
    let label_str = label.into();
    let icon_only = label_str.is_empty() && leading.is_some();
    let mut trigger = if icon_only {
        row()
            .key(key.into())
            .role("button")
            .label(tooltip.unwrap_or("").to_string())
            .shrink_by(0.0)
            .size(26.0, 25.0)
            .center()
            .hover(t.selection_subtle)
            .press(Color::BLACK.alpha(0.28))
            .on_press(on_toggle)
    } else {
        // Widen max_w to 260px so full provider+model labels (`Antigravity · gemini-helium`) stay unclipped.
        row()
            .key(key.into())
            .role("button")
            .label(label_str.clone())
            .shrink_by(0.0)
            .max_w(260.0)
            .h(25.0)
            .px(7.5)
            .gap(5.0)
            .center_y()
            .hover(t.selection_subtle)
            .press(Color::BLACK.alpha(0.28))
            .on_press(on_toggle)
    };

    trigger = if open {
        neu_inset(trigger, t, dim::RADIUS_CHIP)
    } else {
        neu_outset(trigger, t, dim::RADIUS_CHIP)
    };

    if let Some(tip) = tooltip {
        trigger = trigger.help(tip.to_string());
    }
    if let Some(g) = leading {
        trigger = trigger.child(glass_icon(
            t,
            g,
            13.5,
            if accent_icon {
                t.accent
            } else {
                t.content_secondary
            },
        ));
    }
    if icon_only {
        trigger
    } else {
        trigger
            .child(
                text(label_str)
                    .font(typo::small())
                    .color(if open { t.content } else { t.content_secondary })
                    .truncate(),
            )
            .child(glass_icon(t, &ic::CHEVRON_DOWN, 11.0, t.content_faint))
    }
}

/// Canonical Watchman dropdown: trigger pill + anchored glass popover + optional live search filter.
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
pub fn dropdown<S: 'static>(
    key: impl Into<String>,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    open: bool,
    placement: Placement,
    width: f32,
    header: Option<&str>,
    trigger_label: impl Into<String>,
    leading_icon: Option<&'static Icon>,
    accent_icon: bool,
    tooltip: Option<&str>,
    options: &[DropdownOption],
    selected_id: &str,
    search: Option<(&TextEdit, fn(&mut S) -> &mut TextEdit)>,
    on_toggle: impl Fn(&mut S) + 'static,
    on_close: impl Fn(&mut S) + Clone + 'static,
    on_select: impl Fn(&mut S, String) + Clone + 'static,
) -> El {
    let key_str = key.into();
    let trigger = dropdown_trigger(
        t,
        format!("{key_str}-btn"),
        trigger_label,
        leading_icon,
        accent_icon,
        open,
        tooltip,
        on_toggle,
    );

    let query = search
        .as_ref()
        .map(|(ed, _)| ed.text.trim().to_lowercase())
        .unwrap_or_default();

    let mut content = col().w_full().padding(5.0).gap(2.0);
    if let Some(h) = header {
        content = content.child(menu_header(t, h));
    }
    if let Some((ed, accessor)) = search {
        content = content.child(
            col().px(4.0).pb(4.0).child(glass_input(
                t,
                kit,
                format!("{key_str}-search"),
                ed,
                "Filter...",
                Some(&ic::SEARCH),
                accessor,
            )),
        );
    }

    let mut list = col()
        .w_full()
        .max_h(260.0)
        .scroll(ScrollSpec::default())
        .gap(1.0);

    let mut matched = 0usize;
    for opt in options {
        if !query.is_empty()
            && !opt.label.to_lowercase().contains(&query)
            && !opt
                .subtitle
                .as_deref()
                .unwrap_or("")
                .to_lowercase()
                .contains(&query)
        {
            continue;
        }
        matched += 1;
        let is_selected = opt.id == selected_id;
        let id_clone = opt.id.clone();
        let select_cb = on_select.clone();
        let close_cb = on_close.clone();
        list = list.child(menu_item(
            t,
            format!("{key_str}-opt-{}", opt.id),
            opt.label.clone(),
            opt.subtitle.as_deref(),
            opt.icon,
            is_selected,
            false,
            opt.badge.as_deref(),
            move |s: &mut S| {
                select_cb(s, id_clone.clone());
                close_cb(s);
            },
        ));
    }

    if matched == 0 {
        list = list.child(
            row().w_full().px(10.0).py(10.0).center().child(
                text("No matching items")
                    .font(typo::small())
                    .color(t.content_faint),
            ),
        );
    }

    content = content.child(list);

    glass_popover(
        key_str,
        t,
        kit,
        overlays,
        open,
        placement,
        width,
        trigger,
        content,
        on_close,
    )
}
