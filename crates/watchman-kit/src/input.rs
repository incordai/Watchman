//! Single canonical Watchman transparent glass inputs (`glass_input` & `glass_textarea`).
//! Always uses `.plain()` so Rune never paints an opaque dark rectangle inside glass containers.

#![forbid(unsafe_code)]

use rune::{El, Icon, KeyEvent, TextEdit, Tx, el, row};
use rune_kit::{Kit, TextArea, TextInput};
use watchman_theme::{WatchmanTheme, dim};

use crate::button::glass_icon;
use crate::glass::with_glass_pressed_edge;

/// Canonical single-line neumorphic-glass concave input (`$inner-shadow` well) with optional leading icon.
pub fn glass_input<S: 'static>(
    t: &WatchmanTheme,
    kit: &Kit,
    key: impl Into<String>,
    edit: &TextEdit,
    placeholder: impl Into<String>,
    leading_icon: Option<&'static Icon>,
    on_edit: impl Fn(&mut S) -> &mut TextEdit + 'static,
) -> El {
    let ph = placeholder.into();
    let mut wrap = with_glass_pressed_edge(
        row()
            .key(key.into())
            .w_full()
            .min_w(0.0)
            .h(30.0)
            .px(9.0)
            .gap(7.0)
            .center_y(),
        t,
        dim::RADIUS_CHIP,
    );

    if let Some(g) = leading_icon {
        wrap = wrap.child(glass_icon(t, g, 13.0, t.content_faint));
    }

    wrap.child(
        el().grow(1.0).shrink().min_w(0.0).child(
            TextInput::new(edit)
                .plain()
                .width(None)
                .label(ph.clone())
                .placeholder(ph)
                .on_edit(on_edit)
                .build(kit),
        ),
    )
}

/// Canonical multi-line transparent borderless auto-growing textarea (for Session & Chat composers).
pub fn glass_textarea<S: 'static>(
    kit: &Kit,
    edit: &TextEdit,
    placeholder: impl Into<String>,
    min_lines: usize,
    max_lines: usize,
    on_edit: fn(&mut S) -> &mut TextEdit,
    on_key_preview: impl Fn(&mut S, &KeyEvent, &mut Tx) -> bool + 'static,
) -> El {
    let ph = placeholder.into();
    TextArea::new(edit)
        .plain()
        .auto_grow(min_lines, max_lines)
        .width(None)
        .label(ph.clone())
        .placeholder(ph)
        .on_edit(on_edit)
        .on_key_preview(on_key_preview)
        .build(kit)
}
