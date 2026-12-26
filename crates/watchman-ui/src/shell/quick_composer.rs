//! Floating Spotlight Quick Composer (`QuickComposer.tsx` + `QuickGitPopup.tsx` port):
//! Project switcher, Agent harness switcher, expandable `QuickGitPopup`, prompt input,
//! Clipboard Image paste, Screen Capture, Save Quick Note, and Dispatch to Session.

#![forbid(unsafe_code)]

use rune::{
    ColorScheme, Cx, El, Key, KeyEvent, ScrollSpec, SharedWindowSpec, SurfaceFit, Tx,
    WindowBackdrop, WindowOptions, col, el, row, text,
};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_input, glass_modal, icon_button,
    with_glass_surface_edge,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

pub const QUICK_COMPOSER_WINDOW_KEY: &str = "watchman-quick-composer";
pub const QUICK_COMPOSER_WINDOW_TITLE: &str = "Watchman Quick Composer";
const QC_WIN_W: f32 = 590.0;
const QC_WIN_H: f32 = 390.0;

pub fn open_standalone_window(s: &mut WatchmanState) {
    if let Some(win) = &s.phase7.quick_composer_window
        && !win.is_closed()
    {
        win.set_always_on_top(true);
        win.show();
        win.raise();
        return;
    }
    let Some(app) = s.app_handle.clone() else {
        return;
    };
    let opts = WindowOptions::default()
        .transparent(true)
        .borderless(true)
        .always_on_top(true)
        .resizable(false)
        .min_size((QC_WIN_W, 240.0))
        .windows(|w| w.tool_window(true).skip_taskbar(true))
        .linux(|l| l.skip_taskbar(true));

    let spec = SharedWindowSpec::new(
        QUICK_COMPOSER_WINDOW_KEY,
        QUICK_COMPOSER_WINDOW_TITLE,
        (QC_WIN_W, QC_WIN_H),
        standalone_view,
    )
    .options(opts)
    .window_backdrop(WindowBackdrop::None)
    .color_scheme(s.appearance)
    .on_key(on_key)
    .on_close(|st, _| {
        st.phase7.quick_composer_open = false;
        st.phase7.quick_git_popup_open = false;
        st.phase7.quick_composer_window = None;
    });

    let handle = app.open_shared_window(spec);
    s.phase7.quick_composer_window = Some(handle);
}

pub fn close_standalone_window(s: &mut WatchmanState) {
    if let Some(win) = s.phase7.quick_composer_window.take() {
        win.close();
    }
}

pub fn on_key(s: &mut WatchmanState, ev: &KeyEvent, _tx: &mut Tx) -> bool {
    if ev.key == Key::Escape {
        s.close_quick_composer();
        return true;
    }
    if ev.key == Key::Enter && (ev.mods.ctrl || ev.mods.cmd) {
        s.send_quick_composer_to_session();
        return true;
    }
    false
}

pub fn standalone_view(s: &WatchmanState, cx: &mut Cx<WatchmanState>) -> El {
    let dark = match s.appearance {
        ColorScheme::System => cx.system_dark(),
        ColorScheme::Light => false,
        ColorScheme::Dark => true,
    };
    let t = WatchmanTheme::resolve(s.appearance_params(dark, cx.window_backdrop(), cx.env().scale));
    let kit = t.kit();
    let (body, footer) = quick_composer_parts(s, &t, &kit);

    let header = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .window_drag_only()
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .child(text("Quick Composer").font(typo::title()).color(t.content))
                .child(
                    text("Capture a thought, dispatch to Workspace, or snap a screen frame.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .truncate(),
                ),
        )
        .child(icon_button(
            &t,
            "qc-standalone-close",
            &ic::CLOSE,
            "Close Quick Composer (Esc)",
            24.0,
            false,
            false,
            |st: &mut WatchmanState| st.close_quick_composer(),
        ));

    let card = with_glass_surface_edge(
        col()
            .key("quick-composer-standalone-card")
            .w_full()
            .h_full()
            .padding(16.0)
            .gap(12.0)
            .radius(dim::RADIUS_CARD)
            .clip_rounded(dim::RADIUS_CARD)
            .fill(t.window_bg)
            .border(1.0, t.stroke)
            .child(header)
            .child(
                col()
                    .w_full()
                    .grow(1.0)
                    .min_h(0.0)
                    .scroll(ScrollSpec::default())
                    .child(body),
            )
            .child(footer),
        &t,
        dim::RADIUS_CARD,
        true,
    );

    el().w_full().h_full().padding(8.0).child(card)
}

pub fn overlay(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let (body, footer) = quick_composer_parts(s, t, kit);
    glass_modal(
        "quick-composer-modal",
        t,
        "Quick Composer",
        Some("Capture a thought, dispatch a task to Workspace, or snap a screen frame."),
        560.0,
        body,
        Some(footer),
        |st: &mut WatchmanState| st.close_quick_composer(),
    )
}

fn quick_composer_parts(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> (El, El) {
    let proj_name = s
        .current_project()
        .map(|p| p.name.clone())
        .unwrap_or_else(|| "Workspace".into());
    let active_agent = s
        .sessions
        .get(s.active_session)
        .map(|sess| watchman_engine::harness_title(&sess.agent).to_string())
        .unwrap_or_else(|| "Claude Code".into());

    let git_btn = s.phase7.quick_git.as_ref().map(|g| {
        let lbl = if g.changed_files > 0 {
            format!("{} · {} changed", g.branch, g.changed_files)
        } else {
            g.branch.clone()
        };
        button(
            t,
            "qc-git-popup-toggle",
            lbl,
            if s.phase7.quick_git_popup_open {
                ButtonKind::ActiveAccent
            } else {
                ButtonKind::Secondary
            },
            ButtonSize::Xs,
            Some(&ic::GIT_BRANCH),
            None,
            Some("Inspect Git branch & changed files"),
            |st: &mut WatchmanState| st.phase7.quick_git_popup_open = !st.phase7.quick_git_popup_open,
        )
    });

    let git_popup = s.phase7.quick_git_popup_open.then(|| {
        let mut list = col()
            .key("qc-git-popup-panel")
            .w_full()
            .padding(10.0)
            .gap(4.0)
            .radius(dim::RADIUS_CARD)
            .fill(t.sidebar_bg)
            .border(1.0, t.stroke);
        if let Some(ref g) = s.phase7.quick_git {
            list = list.child(
                row()
                    .w_full()
                    .justify_between()
                    .center_y()
                    .child(
                        text(format!("Branch: {}", g.branch))
                            .font(typo::label())
                            .color(t.content),
                    )
                    .child(badge(
                        t,
                        format!("{} changed", g.changed_files),
                        if g.changed_files > 0 { t.skill } else { t.sage },
                    )),
            );
            if g.files.is_empty() {
                list = list.child(
                    text("Working tree clean.")
                        .font(typo::small())
                        .color(t.content_faint),
                );
            } else {
                for line in g.files.iter().take(8) {
                    list = list.child(
                        text(line.clone())
                            .font(typo::mono())
                            .color(t.content_secondary)
                            .truncate(),
                    );
                }
            }
        }
        list
    });

    let body = col()
        .w_full()
        .gap(10.0)
        .child(
            row()
                .w_full()
                .flex_wrap()
                .center_y()
                .gap(6.0)
                .child(button(
                    t,
                    "qc-project-cycle",
                    proj_name,
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::FOLDER),
                    None,
                    Some("Cycle target project"),
                    |st: &mut WatchmanState| st.cycle_quick_composer_project(),
                ))
                .child(button(
                    t,
                    "qc-agent-cycle",
                    active_agent,
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::SPARKLES),
                    None,
                    Some("Cycle agent harness"),
                    |st: &mut WatchmanState| st.cycle_quick_composer_agent(),
                ))
                .children(git_btn),
        )
        .children(git_popup)
        .child(glass_input(
            t,
            kit,
            "qc-prompt-in",
            &s.phase7.quick_prompt,
            "Type a task prompt or quick workspace note…",
            Some(&ic::SPARKLES),
            |st: &mut WatchmanState| &mut st.phase7.quick_prompt,
        ))
        .children(s.phase7.quick_last_capture.as_ref().map(|path| {
            let thumb = s.media_image(path).map(|img| {
                el().size(220.0, 124.0)
                    .radius(6.0)
                    .clip_rounded(6.0)
                    .border(1.0, t.stroke)
                    .pixels_fit(img.pixels(), SurfaceFit::Fill)
            });
            col()
                .gap(6.0)
                .children(thumb)
                .child(
                    text(format!("Attached image: {path}"))
                        .font(typo::mono())
                        .color(t.sage)
                        .wrap(),
                )
        }));

    let footer = row()
        .w_full()
        .justify_between()
        .flex_wrap()
        .gap(8.0)
        .child(
            row()
                .gap(6.0)
                .child(button(
                    t,
                    "qc-capture-btn",
                    "Screenshot",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::IMAGE),
                    None,
                    None,
                    |st: &mut WatchmanState| st.capture_quick_screenshot_action(),
                ))
                .child(button(
                    t,
                    "qc-paste-img-btn",
                    "Paste Image",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::COPY),
                    None,
                    Some("Attach PNG image from clipboard"),
                    |st: &mut WatchmanState| st.paste_quick_clipboard_image(),
                )),
        )
        .child(
            row()
                .gap(8.0)
                .child(button(
                    t,
                    "qc-save-note-btn",
                    "Save Note",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::FILE_TEXT),
                    None,
                    None,
                    |st: &mut WatchmanState| st.save_quick_composer_as_note(),
                ))
                .child(button(
                    t,
                    "qc-send-session-btn",
                    "Send to Session",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::SEND),
                    None,
                    None,
                    |st: &mut WatchmanState| st.send_quick_composer_to_session(),
                )),
        );

    (body, footer)
}
