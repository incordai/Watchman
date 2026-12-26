//! Slide 5 (`CodePuzzle.tsx`) preview & full interactive view with Ravi/Kai pet buddy.

#![forbid(unsafe_code)]

use rune::{El, SurfaceFit, col, el, row, text};
use watchman_engine::{PET_ATLAS_COLS, PET_ATLAS_ROWS, PET_FRAME_H, PET_FRAME_W};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, badge, button, glass_card, glass_icon, neu_outset};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;
use crate::state::arcade::{CODE_LANGUAGES, PuzzleStatus};

fn pet_buddy_sprite(s: &WatchmanState, t: &WatchmanTheme, height: f32, pose: Option<&str>) -> El {
    let anim_ms = s.app_ui.pet_anim_ms;
    let (row_idx, frames, fps) = match pose {
        Some("wave") => (3usize, 4u64, 8u64),
        Some("review") => (8usize, 6u64, 6u64),
        _ => (0usize, 6u64, 5u64),
    };
    let col_idx = ((anim_ms * fps) / 1000) % frames;
    let cell_w = (height * PET_FRAME_W / PET_FRAME_H).round();
    let sheet = s
        .app_ui
        .pet_sheets
        .get(s.app_ui.pet_id.as_str())
        .or_else(|| s.app_ui.pet_sheets.get(watchman_engine::BUILTIN_PET_ID));
    if let Some(img) = sheet {
        el().size(cell_w, height).clip_rounded(0.0).child(
            el().size(
                cell_w * PET_ATLAS_COLS as f32,
                height * PET_ATLAS_ROWS as f32,
            )
            .absolute(-(col_idx as f32) * cell_w, -(row_idx as f32) * height)
            .pixels_fit(img.pixels(), SurfaceFit::Fill),
        )
    } else {
        glass_icon(t, &ic::SPARKLES, 18.0, t.accent)
    }
}

pub fn code_puzzle_preview(s: &WatchmanState, t: &WatchmanTheme, w: f32, h: f32) -> El {
    let p = s.arcade.code_puzzle.current();
    el().size(w, h).center().child(
        col()
            .w_full()
            .max_w(440.0)
            .px(16.0)
            .gap(6.0)
            .child(
                row()
                    .center_y()
                    .gap(8.0)
                    .child(pet_buddy_sprite(
                        s,
                        t,
                        watchman_engine::pet_px(20.0, &s.app_ui.pet_size),
                        s.arcade.code_puzzle.talk_pose,
                    ))
                    .child(badge(t, p.language, t.accent))
                    .child(
                        text(p.title)
                            .font(typo::small())
                            .color(t.content_muted)
                            .truncate(),
                    ),
            )
            .child(
                col()
                    .w_full()
                    .padding(10.0)
                    .radius(8.0)
                    .fill(t.content.alpha(0.04))
                    .border(t.hair, t.stroke)
                    .gap(2.0)
                    .children(p.lines.iter().map(|ln| {
                        text(*ln)
                            .font(typo::mono())
                            .color(t.content_secondary)
                            .truncate()
                    })),
            ),
    )
}

pub fn code_puzzle_playing(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let cp = &s.arcade.code_puzzle;
    let p = cp.current();

    let filters = row().center_y().gap(4.0).children(CODE_LANGUAGES.iter().map(|&lang| {
        button(
            t,
            format!("cp-lang-{lang}"),
            lang,
            if cp.filter == lang {
                ButtonKind::Primary
            } else {
                ButtonKind::Ghost
            },
            ButtonSize::Xs,
            None,
            None,
            None,
            move |st: &mut WatchmanState| st.arcade.code_puzzle.set_filter(lang),
        )
    }));

    let code_lines: Vec<El> = p
        .lines
        .iter()
        .map(|ln| {
            let rendered = if cp.status == PuzzleStatus::Solved {
                ln.replace("___", p.answer)
            } else {
                (*ln).to_string()
            };
            text(rendered)
                .font(typo::mono())
                .color(if cp.status == PuzzleStatus::Solved && ln.contains("___") {
                    t.sage
                } else {
                    t.content
                })
        })
        .collect();

    let choices_row = row().center().gap(8.0).children(cp.choices().into_iter().map(|ch| {
        let is_wrong = cp.wrong_piece.as_deref() == Some(ch);
        let is_right = cp.status == PuzzleStatus::Solved && ch == p.answer;
        let ch_owned = ch.to_string();
        neu_outset(
            el().key(format!("cp-choice-{ch}"))
                .role("button")
                .px(12.0)
                .py(6.0)
                .border(
                    1.0,
                    if is_right {
                        t.sage
                    } else if is_wrong {
                        t.danger
                    } else {
                        t.stroke
                    },
                )
                .on_press(move |st: &mut WatchmanState| st.arcade.code_puzzle.pick_piece(&ch_owned))
                .child(
                    text(ch)
                        .font(typo::mono())
                        .color(if is_right {
                            t.sage
                        } else if is_wrong {
                            t.danger
                        } else {
                            t.content
                        }),
                ),
            t,
            dim::RADIUS_CHIP,
        )
    }));

    let explanation = (cp.status == PuzzleStatus::Solved).then(|| {
        glass_card(
            t,
            col()
                .w_full()
                .padding(12.0)
                .gap(6.0)
                .child(text(p.what).font(typo::small()).color(t.content).wrap())
                .child(text(p.when).font(typo::small()).color(t.content_muted).wrap())
                .child(row().w_full().justify_end().child(button(
                    t,
                    "cp-next-btn",
                    "Next puzzle →",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.arcade.code_puzzle.next_puzzle(),
                ))),
        )
    });

    col()
        .w_full()
        .h_full()
        .grow(1.0)
        .pt(44.0)
        .px(16.0)
        .items_center()
        .gap(10.0)
        .child(filters)
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(pet_buddy_sprite(
                    s,
                    t,
                    watchman_engine::pet_px(32.0, &s.app_ui.pet_size),
                    cp.talk_pose,
                ))
                .child(
                    el().px(10.0)
                        .py(4.0)
                        .radius(8.0)
                        .fill(t.card_bg)
                        .border(t.hair, t.stroke)
                        .child(
                            text(cp.buddy_line.clone())
                                .font(typo::badge())
                                .color(t.content),
                        ),
                )
                .child(badge(t, format!("{} solved", cp.solved_count), t.sage)),
        )
        .child(
            col()
                .w_full()
                .max_w(540.0)
                .gap(8.0)
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(badge(t, p.language, t.accent))
                        .child(text(p.title).font(typo::label()).color(t.content)),
                )
                .child(
                    col()
                        .w_full()
                        .padding(14.0)
                        .radius(10.0)
                        .fill(t.content.alpha(0.04))
                        .border(t.hair, t.stroke)
                        .gap(4.0)
                        .children(code_lines),
                )
                .child(choices_row)
                .children(explanation),
        )
}
