//! Empty-Session Arcade Strip (`TerminalGridBackground.tsx` + `PlayGhost.tsx` 1:1 GPU port).
//!
//! Renders all 5 games natively on Rune GPU (`Pac-Man`, `Snake`, `Chess`, `Blocks`, `Code Puzzle`):
//! - Idle top strip on EmptySession with unified `CELL=6, GAP=1` outlined grid, live 60fps AI demo,
//!   smooth horizontal slide track, bottom fade mask (`mask_fade_y(0.0, 0.35)`), magnet cursor-following
//!   56×56 frosted pixel `PlayGhost`, and `6×6` square slide dots
//! - Full-pane interactive Play mode with exact single-line HUD overlaid on top of the full-bleed grid
//!   (`score N •••` left; `low | mid | hard` + Settings, Restart, Detach, Back square icon buttons right;
//!   colour popover with `colour / b&w / pick`)
//! - Detached floating window mode (`"playing in its own window · bring it back"`)

#![forbid(unsafe_code)]

mod board_canvas;
mod code_puzzle;
mod play_ghost;

use rune::{
    Color, ColorScheme, Cx, El, Family, Key, KeyEvent, SharedWindowSpec, TextStyle, Tx,
    WindowOptions, col, el, row, text,
};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, button, glass_icon, glass_modal};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;
use crate::state::arcade::{ArcadeColourMode, ArcadeGameId, ArcadeMode, hex_rgb, to_rgb};

use board_canvas::render_grid_board;
use code_puzzle::{code_puzzle_playing, code_puzzle_preview};
use play_ghost::{GHOST_SIZE, play_ghost};

pub const GAME_WINDOW_KEY: &str = "watchman-game-window";
pub const GAME_WINDOW_TITLE: &str = "Watchman · Games";
const IDLE_STRIP_H: f32 = 196.0;

fn hud_mono() -> TextStyle {
    TextStyle::new(11.0, 400.0)
        .family(Family::Named("Geist Mono"))
        .tracking(1.54)
}

/// Renders the empty-session top strip (when idle), OR the full-pane interactive game
/// (when `s.arcade.playing`), OR the `"playing in its own window · bring it back"` note
/// (when `s.arcade.detached_window`), pushing the detached modal into `overlays`.
pub(super) fn view(s: &WatchmanState, t: &WatchmanTheme, overlays: &mut Vec<El>) -> Option<El> {
    if !s.agent_sec.chat_prefs.empty_games {
        return None;
    }

    if s.arcade.detached_window {
        if s.arcade.game_window.is_none() {
            overlays.push(detached_game_modal(s, t));
        }
        return Some(
            row()
                .key("arcade-detached-note")
                .w_full()
                .h(42.0)
                .center()
                .gap(8.0)
                .child(
                    text("playing in its own window")
                        .font(typo::mono())
                        .color(t.content_faint),
                )
                .child(text("·").font(typo::mono()).color(t.content_faint))
                .child(button(
                    t,
                    "arcade-bring-back",
                    "bring it back",
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    None,
                    None,
                    Some("Close the floating game window and return it here"),
                    |st: &mut WatchmanState| st.arcade.release_control(),
                )),
        );
    }

    if s.arcade.playing {
        return Some(full_playing_view(s, t, false));
    }

    Some(idle_strip_view(s, t))
}

fn render_slide(s: &WatchmanState, t: &WatchmanTheme, idx: usize, w: f32, h: f32) -> El {
    if idx >= 4 {
        code_puzzle_preview(s, t, w, h)
    } else {
        render_grid_board(s, t, idx, w, h, false)
    }
}

fn idle_strip_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let game = s.arcade.current_game();
    let strip_w = s.arcade.strip_w.clamp(320.0, 2400.0);
    let strip_h = s.arcade.strip_h.clamp(96.0, 384.0);
    let anim_x = s.arcade.slide_anim_x;

    // Horizontal slide track (`translateX(-slide_anim_x * strip_w)`): only paint visible slide(s).
    let first_vis = (anim_x.floor() as isize).clamp(0, ArcadeGameId::ALL.len() as isize - 1) as usize;
    let last_vis = (anim_x.ceil() as isize).clamp(0, ArcadeGameId::ALL.len() as isize - 1) as usize;

    let mut track = el()
        .key("arcade-slide-track")
        .size(strip_w, strip_h)
        .clip_rounded(0.0)
        .mask_fade_y(0.0, 0.35);

    for idx in first_vis..=last_vis {
        let offset_x = (idx as f32 - anim_x) * strip_w;
        track = track.child(
            el().key(format!("arcade-slide-{idx}"))
                .absolute(offset_x, 0.0)
                .size(strip_w, strip_h)
                .child(render_slide(s, t, idx, strip_w, strip_h)),
        );
    }

    // Magnet PlayGhost following cursor (`PlayGhost.tsx` + `TerminalGridBackground.tsx`).
    let ghost_overlay = s.arcade.hovered.then(|| {
        let gx = (s.arcade.aim_smooth.0 - GHOST_SIZE * 0.5).clamp(0.0, (strip_w - GHOST_SIZE).max(0.0));
        let gy = (s.arcade.aim_smooth.1 - GHOST_SIZE * 0.5).clamp(0.0, (strip_h - GHOST_SIZE).max(0.0));
        el().key("arcade-hover-ghost")
            .absolute(gx, gy)
            .child(play_ghost(t, s.arcade.anim_ms))
    });

    // Tiny `6×6` square slide dots centered at bottom (`bottom-1.5`, `h-1.5 w-1.5`).
    let dots = row()
        .key("arcade-slide-dots")
        .pin(Some(0.0), None, Some(0.0), Some(6.0))
        .center()
        .gap(0.0)
        .children(ArcadeGameId::ALL.iter().enumerate().map(|(i, g)| {
            let on = i == s.arcade.slide_idx;
            el().key(format!("arcade-dot-{}", g.label()))
                .role("button")
                .label(g.label())
                .help(format!("Show {}", g.label()))
                .size(16.0, 16.0)
                .center()
                .on_press(move |st: &mut WatchmanState| st.arcade.show_slide(i))
                .child(el().size(6.0, 6.0).fill(if on {
                    t.content.alpha(0.45)
                } else {
                    t.content.alpha(0.15)
                }))
        }));

    // Seamless full-bleed top strip (`inset-x-0 top-0`, no box, no border, bottom fade).
    el().key("arcade-idle-strip")
        .w_full()
        .h(IDLE_STRIP_H)
        .clip_rounded(0.0)
        .on_layout(|st: &mut WatchmanState, rect| {
            st.arcade.set_strip_size(rect[2], rect[3]);
        })
        .child(
            el().key("arcade-idle-play-area")
                .role("button")
                .label(format!("Take a rest: play {}", game.label()))
                .help(format!("Play {}", game.label()))
                .w_full()
                .h_full()
                .on_hover_change(|st: &mut WatchmanState, inside, _| {
                    st.arcade.hovered = inside;
                    if !inside {
                        st.arcade.clear_aim();
                    }
                })
                .on_pointer_move_local(|st: &mut WatchmanState, ev, _| {
                    st.arcade.hovered = true;
                    st.arcade.set_aim(ev.x, ev.y);
                })
                .on_press(|st: &mut WatchmanState| st.arcade.take_control())
                .child(track)
                .children(ghost_overlay),
        )
        .child(dots)
}

/// Square bordered icon button matching `TerminalGridBackground.tsx::ICON_ACTION` (`size-7`).
fn arcade_icon_btn(
    t: &WatchmanTheme,
    key: &'static str,
    icon_glyph: &'static rune::Icon,
    tooltip: &'static str,
    active: bool,
    on_press: impl Fn(&mut WatchmanState) + 'static,
) -> El {
    el().key(key)
        .role("button")
        .label(tooltip)
        .help(tooltip)
        .size(28.0, 28.0)
        .center()
        .fill(if active {
            t.content.alpha(0.10)
        } else {
            t.base.alpha(0.70)
        })
        .border(
            1.0,
            if active {
                t.content.alpha(0.40)
            } else {
                t.content.alpha(0.20)
            },
        )
        .hover(t.content.alpha(0.10))
        .on_press(on_press)
        .child(glass_icon(
            t,
            icon_glyph,
            15.0,
            if active { t.content } else { t.content.alpha(0.70) },
        ))
}

fn full_playing_view(s: &WatchmanState, t: &WatchmanTheme, is_detached: bool) -> El {
    let game = s.arcade.current_game();
    let on_code = game == ArcadeGameId::CodePuzzle;
    let score = s.arcade.current_score();
    let lives = s.arcade.current_lives();

    let vw = if is_detached && s.arcade.game_window.is_none() {
        640.0
    } else {
        s.arcade.viewport_w.clamp(280.0, 2400.0)
    };
    let vh = if is_detached && s.arcade.game_window.is_none() {
        460.0
    } else {
        s.arcade.viewport_h.clamp(200.0, 1600.0)
    };

    // Full-bleed board layer (`absolute inset-0`), underneath the overlaid HUD bar.
    let board_layer = if on_code {
        el().key("arcade-code-layer")
            .w_full()
            .h_full()
            .child(code_puzzle_playing(s, t))
    } else {
        el().key("arcade-board-layer")
            .w_full()
            .h_full()
            .clip_rounded(0.0)
            .on_layout(move |st: &mut WatchmanState, rect| {
                if !is_detached || st.arcade.game_window.is_some() {
                    st.arcade.set_viewport_size(rect[2], rect[3]);
                } else {
                    st.arcade.resize_pixels(640.0, 460.0);
                }
            })
            .on_pointer_move_local(|st: &mut WatchmanState, ev, _| {
                st.arcade.set_pointer_local(ev.x, ev.y);
            })
            .press_on_down()
            .on_background_press(|st: &mut WatchmanState| {
                st.arcade.click_at_pointer();
            })
            .child(render_grid_board(s, t, game.index(), vw, vh, true))
    };

    // Exact 1:1 `TerminalGridBackground.tsx` single-line HUD (`score N •••` left; modes + 4 square icon buttons right).
    let hud_left = row()
        .center_y()
        .gap(12.0)
        .child(
            text(format!("score {score}"))
                .font(hud_mono())
                .color(t.content.alpha(0.50)),
        )
        .children(game.has_lives().then(|| {
            let lbl = if lives > 0 {
                "•".repeat(lives as usize)
            } else {
                "game over".to_string()
            };
            text(lbl)
                .font(hud_mono())
                .color(if lives > 0 {
                    t.content.alpha(0.35)
                } else {
                    t.danger
                })
        }));

    let mode_pills = (!on_code).then(|| {
        row()
            .center_y()
            .gap(4.0)
            .children(ArcadeMode::ALL.iter().map(|&m| {
                let on = s.arcade.mode == m;
                el().key(format!("arcade-mode-{}", m.label()))
                    .role("button")
                    .px(8.0)
                    .py(4.0)
                    .fill(if on {
                        t.content.alpha(0.10)
                    } else {
                        Color::TRANSPARENT
                    })
                    .border(
                        1.0,
                        if on {
                            t.content.alpha(0.40)
                        } else {
                            t.content.alpha(0.10)
                        },
                    )
                    .hover(t.content.alpha(0.08))
                    .on_press(move |st: &mut WatchmanState| st.arcade.set_mode(m))
                    .child(
                        text(m.label())
                            .font(hud_mono())
                            .color(if on { t.content } else { t.content.alpha(0.40) }),
                    )
            }))
    });

    let mut hud_right = row()
        .center_y()
        .gap(4.0)
        .children(mode_pills)
        .child(
            el().pl(4.0).child(arcade_icon_btn(
                t,
                "arcade-settings-btn",
                &ic::SETTINGS,
                "Game settings",
                s.arcade.settings_open,
                |st: &mut WatchmanState| st.arcade.settings_open = !st.arcade.settings_open,
            )),
        )
        .child(arcade_icon_btn(
            t,
            "arcade-restart-btn",
            &ic::ROTATE_CCW,
            "Restart: drop this game's save and start over",
            false,
            |st: &mut WatchmanState| st.arcade.restart_current(),
        ));

    if !is_detached {
        hud_right = hud_right.child(arcade_icon_btn(
            t,
            "arcade-detach-btn",
            &ic::EXTERNAL_LINK,
            "Detach: play in its own window",
            false,
            |st: &mut WatchmanState| open_detached_game_window(st),
        ));
    }

    hud_right = hud_right.child(arcade_icon_btn(
        t,
        "arcade-exit-btn",
        &ic::ARROW_LEFT,
        if is_detached {
            "Stop playing"
        } else {
            "Back to work"
        },
        false,
        |st: &mut WatchmanState| st.arcade.release_control(),
    ));

    let hud_bar = row()
        .key("arcade-hud-bar")
        .pin(Some(0.0), Some(0.0), Some(0.0), None)
        .px(12.0)
        .py(8.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(hud_left)
        .child(hud_right);

    let picked_swatch = hex_rgb(&s.arcade.picked_hex).map(|[r, g, b]| Color::srgb_u8(r, g, b));

    let colour_popover = s.arcade.settings_open.then(|| {
        col()
            .key("arcade-colour-popover")
            .pin(None, Some(40.0), Some(12.0), None)
            .w(176.0)
            .padding(4.0)
            .gap(2.0)
            .fill(t.menu_bg)
            .border(1.0, t.stroke_strong)
            .child(
                el().px(8.0).pt(6.0).pb(4.0).child(
                    text("colours")
                        .font(hud_mono())
                        .color(t.content.alpha(0.40)),
                ),
            )
            .children(ArcadeColourMode::ALL.iter().map(|&cm| {
                let on = s.arcade.colour_mode == cm;
                let swatch = (cm == ArcadeColourMode::Pick).then(|| {
                    picked_swatch.map(|c| {
                        el().size(10.0, 10.0)
                            .fill(c)
                            .border(1.0, t.content.alpha(0.20))
                    })
                });
                row()
                    .key(format!("arcade-cm-{}", cm.label()))
                    .role("button")
                    .w_full()
                    .px(8.0)
                    .py(6.0)
                    .gap(8.0)
                    .center_y()
                    .fill(if on {
                        t.content.alpha(0.10)
                    } else {
                        Color::TRANSPARENT
                    })
                    .hover(t.content.alpha(0.05))
                    .on_press(move |st: &mut WatchmanState| st.arcade.set_colour_mode(cm))
                    .child(
                        el().w(8.0).child(
                            text(if on { "•" } else { "" })
                                .font(hud_mono())
                                .color(t.content.alpha(0.60)),
                        ),
                    )
                    .child(
                        el().grow(1.0).child(
                            text(cm.label()).font(hud_mono()).color(if on {
                                t.content
                            } else {
                                t.content.alpha(0.60)
                            }),
                        ),
                    )
                    .children(swatch.flatten())
            }))
            .children((s.arcade.colour_mode == ArcadeColourMode::Pick).then(|| {
                row()
                    .w_full()
                    .px(8.0)
                    .py(6.0)
                    .gap(6.0)
                    .center_y()
                    .children(
                        [0.0f32, 35.0, 90.0, 155.0, 210.0, 270.0, 325.0]
                            .into_iter()
                            .map(|hue| {
                                let [r, g, b] = to_rgb(hue, 0.78, 0.58);
                                let c = Color::srgb_u8(r, g, b);
                                let selected = (s.arcade.picked_hue - hue).abs() < 5.0;
                                el().key(format!("arcade-hue-{}", hue as u32))
                                    .role("button")
                                    .size(16.0, 16.0)
                                    .fill(c)
                                    .border(if selected { 2.0 } else { 1.0 }, t.content)
                                    .on_press(move |st: &mut WatchmanState| {
                                        st.arcade.pick_colour_hue(hue);
                                    })
                            }),
                    )
            }))
    });

    el().key(if is_detached {
        "arcade-detached-play"
    } else {
        "arcade-full-play"
    })
    .w_full()
    .h_full()
    .grow(1.0)
    .min_h(0.0)
    .fill(t.base)
    .clip_rounded(0.0)
    .child(board_layer)
    .child(hud_bar)
    .children(colour_popover)
}

fn detached_game_modal(s: &WatchmanState, t: &WatchmanTheme) -> El {
    glass_modal(
        "detached-game-window",
        t,
        format!("Watchman Arcade · {}", s.arcade.current_game().label()),
        Some("Play while your agents work — press Esc or Close to return."),
        680.0,
        el().w_full().h(460.0).child(full_playing_view(s, t, true)),
        None,
        |st: &mut WatchmanState| st.arcade.release_control(),
    )
}

/// Exact 1:1 `src-tauri/src/app/game_window.rs` + `GameWindow.tsx`:
/// Opens the arcade in its own standalone borderless resizable OS window (`520×420`, min `360×300`)
/// with a slim 32px header (`Keep on top` pin, Minimize, Close), or brings the open window forward.
pub fn open_detached_game_window(s: &mut WatchmanState) {
    s.arcade.detached_window = true;
    s.arcade.settings_open = false;
    if !s.arcade.playing {
        s.arcade.take_control();
    }
    if let Some(win) = &s.arcade.game_window
        && !win.is_closed()
    {
        win.show();
        win.raise();
        return;
    }
    s.arcade.game_window = None;
    let Some(app) = s.app_handle.clone() else {
        s.arcade.resize_pixels(640.0, 460.0);
        return;
    };
    s.arcade.set_viewport_size(520.0, 388.0);
    let opts = WindowOptions::default()
        .borderless(true)
        .resizable(true)
        .always_on_top(s.arcade.game_window_on_top)
        .min_size((360.0, 300.0));

    let spec = SharedWindowSpec::new(
        GAME_WINDOW_KEY,
        GAME_WINDOW_TITLE,
        (520.0, 420.0),
        standalone_game_view,
    )
    .options(opts)
    .color_scheme(s.appearance)
    .poll(standalone_game_poll)
    .on_key(standalone_game_on_key)
    .on_close(|st, _| {
        st.arcade.game_window = None;
        st.arcade.release_control();
    });

    let handle = app.open_shared_window(spec);
    s.arcade.game_window = Some(handle);
}

pub fn toggle_detached_game_on_top(s: &mut WatchmanState) {
    let next = !s.arcade.game_window_on_top;
    s.arcade.game_window_on_top = next;
    if let Some(win) = &s.arcade.game_window
        && !win.is_closed()
    {
        win.set_always_on_top(next);
    }
}

pub fn standalone_game_poll(s: &mut WatchmanState, now: f64, tx: &mut Tx) -> bool {
    if s.arcade.detached_window && s.arcade.playing {
        s.ensure_pet_sprites_loaded();
        s.app_ui.pet_anim_ms = (now * 1000.0) as u64;
        tx.request_poll();
        s.arcade.tick(now)
    } else {
        false
    }
}

pub fn standalone_game_on_key(s: &mut WatchmanState, ev: &KeyEvent, _tx: &mut Tx) -> bool {
    let mod_key = ev.mods.ctrl || ev.mods.cmd;
    match &ev.key {
        Key::Escape => {
            s.arcade.release_control();
            true
        }
        Key::Up => {
            s.arcade.steer(0, -1);
            true
        }
        Key::Down => {
            s.arcade.steer(0, 1);
            true
        }
        Key::Left => {
            s.arcade.steer(-1, 0);
            true
        }
        Key::Right => {
            s.arcade.steer(1, 0);
            true
        }
        Key::Enter => {
            s.arcade.press_action();
            true
        }
        Key::Text(t) if !mod_key && t == " " => {
            s.arcade.press_action();
            true
        }
        Key::Text(t) if !mod_key && t.eq_ignore_ascii_case("w") => {
            s.arcade.steer(0, -1);
            true
        }
        Key::Text(t) if !mod_key && t.eq_ignore_ascii_case("s") => {
            s.arcade.steer(0, 1);
            true
        }
        Key::Text(t) if !mod_key && t.eq_ignore_ascii_case("a") => {
            s.arcade.steer(-1, 0);
            true
        }
        Key::Text(t) if !mod_key && t.eq_ignore_ascii_case("d") => {
            s.arcade.steer(1, 0);
            true
        }
        _ => false,
    }
}

pub fn standalone_game_view(s: &WatchmanState, cx: &mut Cx<WatchmanState>) -> El {
    let dark = match s.appearance {
        ColorScheme::System => cx.system_dark(),
        ColorScheme::Light => false,
        ColorScheme::Dark => true,
    };
    let t = WatchmanTheme::resolve(s.appearance_params(dark, cx.window_backdrop(), cx.env().scale));
    let on_top = s.arcade.game_window_on_top;
    let label = s.arcade.current_game().label();

    let header = row()
        .key("game-win-header")
        .w_full()
        .h(32.0)
        .pl(12.0)
        .center_y()
        .justify_between()
        .fill(t.base)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .h_full()
                .gap(8.0)
                .center_y()
                .window_drag_only()
                .child(glass_icon(&t, &ic::hugeicons::GAMEPAD, 14.0, t.content.alpha(0.65)))
                .child(
                    text(label.to_string())
                        .font(hud_mono())
                        .color(t.content.alpha(0.75))
                        .truncate(),
                ),
        )
        .child(
            row()
                .h_full()
                .shrink_by(0.0)
                .child(
                    el().key("game-win-pin")
                        .role("button")
                        .label(if on_top {
                            "Stop keeping on top"
                        } else {
                            "Keep on top"
                        })
                        .help(if on_top {
                            "Stop keeping on top"
                        } else {
                            "Keep on top of other windows"
                        })
                        .w(36.0)
                        .h_full()
                        .center()
                        .fill(if on_top {
                            t.accent.alpha(0.15)
                        } else {
                            Color::TRANSPARENT
                        })
                        .hover(if on_top {
                            t.accent.alpha(0.25)
                        } else {
                            t.content.alpha(0.10)
                        })
                        .on_press(|st: &mut WatchmanState| toggle_detached_game_on_top(st))
                        .child(glass_icon(
                            &t,
                            &ic::PIN,
                            13.5,
                            if on_top {
                                t.accent
                            } else {
                                t.content.alpha(0.55)
                            },
                        )),
                )
                .child(
                    el().key("game-win-min")
                        .role("button")
                        .label("Minimize window")
                        .help("Minimize")
                        .w(36.0)
                        .h_full()
                        .center()
                        .hover(t.content.alpha(0.10))
                        .on_press(|_: &mut WatchmanState, tx: &mut Tx| tx.minimize())
                        .child(glass_icon(&t, &ic::MINIMIZE, 13.5, t.content.alpha(0.55))),
                )
                .child(
                    el().key("game-win-close")
                        .role("button")
                        .label("Close window")
                        .help("Close")
                        .w(36.0)
                        .h_full()
                        .center()
                        .hover(t.danger.alpha(0.22))
                        .on_press(|st: &mut WatchmanState| st.arcade.release_control())
                        .child(glass_icon(&t, &ic::CLOSE, 13.5, t.content.alpha(0.55))),
                ),
        );

    col()
        .key("game-win-root")
        .w_full()
        .h_full()
        .fill(t.base)
        .child(header)
        .child(el().w_full().h(t.hair).fill(t.stroke))
        .child(
            el().grow(1.0)
                .min_h(0.0)
                .w_full()
                .child(full_playing_view(s, &t, true)),
        )
}

#[cfg(test)]
mod game_window_tests {
    use super::*;

    #[test]
    fn detached_game_window_lifecycle_pin_and_escape_work() {
        let mut s = WatchmanState::default();
        assert!(!s.arcade.detached_window);
        assert!(!s.arcade.playing);
        assert!(!s.arcade.game_window_on_top);

        open_detached_game_window(&mut s);
        assert!(s.arcade.detached_window);
        assert!(s.arcade.playing);

        toggle_detached_game_on_top(&mut s);
        assert!(s.arcade.game_window_on_top);

        let esc = KeyEvent {
            key: Key::Escape,
            mods: rune::Mods::default(),
        };
        let mut rt = rune::Runtime::new(
            s,
            standalone_game_view,
            (520.0, 420.0),
            rune::Env::new(true, 1.0),
        );
        rt.frame(0.0);
        assert!(rt.find("game-win-header").is_some());
        assert!(rt.find("game-win-pin").is_some());
        assert!(rt.find("game-win-close").is_some());
        rt.update(|st, tx| {
            let _ = standalone_game_poll(st, 0.016, tx);
            assert!(standalone_game_on_key(st, &esc, tx));
        });
        assert!(!rt.state.arcade.detached_window);
        assert!(!rt.state.arcade.playing);
        assert!(!rt.state.arcade.game_window_on_top);
    }
}
