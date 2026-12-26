//! Single canonical Watchman modal dialog (`glass_modal`).
//! Scrim backdrop + centered `.clip_rounded()` frosted glass panel with header,
//! close button, scrollable body, and optional footer action row.

#![forbid(unsafe_code)]

use rune::{El, ScrollSpec, col, el, row, text};
use watchman_icons as ic;
use watchman_theme::{WatchmanTheme, typo};

use crate::button::icon_button;
use crate::glass::{glass_divider, glass_floating};

/// Mounts a centered Watchman glass modal overlay (push the returned `El` into `overlays`).
#[allow(clippy::too_many_arguments)]
pub fn glass_modal<S: 'static>(
    key: impl Into<String>,
    t: &WatchmanTheme,
    title: impl Into<String>,
    subtitle: Option<&str>,
    width: f32,
    body: El,
    footer: Option<El>,
    on_close: impl Fn(&mut S) + Clone + 'static,
) -> El {
    let key_str = key.into();
    let title_str = title.into();
    let close_scrim = on_close.clone();

    let mut title_col = col().grow(1.0).min_w(0.0).gap(2.0).child(
        text(title_str.clone())
            .font(typo::title())
            .color(t.content)
            .truncate(),
    );
    if let Some(sub) = subtitle {
        title_col = title_col.child(
            text(sub.to_string())
                .font(typo::small())
                .color(t.content_muted)
                .truncate(),
        );
    }

    let header = row()
        .w_full()
        .px(16.0)
        .py(12.0)
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(title_col)
        .child(icon_button(
            t,
            format!("{key_str}-close"),
            &ic::CLOSE,
            "Close (Esc)",
            26.0,
            false,
            false,
            on_close,
        ));

    let mut inner = col()
        .w_full()
        .min_w(0.0)
        .child(header)
        .child(glass_divider(t))
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .max_h(440.0)
                .scroll(ScrollSpec::default())
                .padding(16.0)
                .child(body),
        );

    if let Some(foot) = footer {
        inner = inner.child(glass_divider(t)).child(
            row()
                .w_full()
                .px(16.0)
                .py(11.0)
                .center_y()
                .justify_end()
                .gap(8.0)
                .child(foot),
        );
    }

    let dialog = el()
        .key(format!("{key_str}-dialog"))
        .role("dialog")
        .label(title_str)
        .w(width)
        .max_w(640.0)
        .on_press(|_: &mut S| {}) // absorb clicks on the dialog body so scrim doesn't close it
        .child(glass_floating(t, 12.0, inner));

    el().key(format!("{key_str}-scrim"))
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .fill(t.scrim)
        .center()
        .on_press(close_scrim)
        .child(dialog)
}
