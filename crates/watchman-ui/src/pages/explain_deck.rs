//! Real 12-Slide Orchestrator Keynote Deck (`orchestrator.deck.json` + `orchestrator.cues.json`)
//! & Exact 1:1 `SpokenDeck.tsx` + `OrchestratorIntro.tsx` Native GPU Dot-Field Renderer.

#![forbid(unsafe_code)]

use std::sync::OnceLock;

use rune::{Color, El, Family, Shape, SurfaceFit, TextStyle, canvas, col, el, row, text};
use serde::Deserialize;
use serde_json::Value;
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, badge, button, glass_icon, neu_inset};
use watchman_theme::{WatchmanTheme, typo};

use crate::pages::explain_dot_field::{FULL_H, FULL_W, render_static_scene_pixels};
use crate::state::WatchmanState;

const DECK_JSON: &str = include_str!("../../assets/orchestrator.deck.json");
const CUES_JSON: &str = include_str!("../../assets/orchestrator.cues.json");

/// Exact `OrchestratorIntro.tsx` aspect ratio (`640 / 440`).
pub const DECK_RATIO: f32 = 1.4545;
/// Exact `OrchestratorIntro.tsx` controls row reservation under the figure (pause button + gap).
pub const CONTROLS_PX: f32 = 48.0;
/// Exact `SpokenDeck.tsx` play triangle dot columns.
const PLAY_DOT_COLUMNS: [usize; 7] = [7, 6, 5, 4, 3, 2, 1];

/// Exact 1:1 `OrchestratorIntro.tsx::deckWidthFor(width, height)` — widest the deck may be in
/// `width × height` so it fits whole, controls and all, without scrolling.
pub fn deck_width_for(width: f32, height: f32) -> f32 {
    width.min((height - CONTROLS_PX) * DECK_RATIO).max(0.0)
}

#[derive(Clone, Debug, Deserialize)]
pub struct KeynotePart {
    pub frame: String,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct KeynoteScene {
    #[serde(default)]
    pub colors: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    pub draw: Vec<Vec<Value>>,
    #[serde(default)]
    pub labels: Vec<Vec<Value>>,
    #[serde(default)]
    pub pulses: Vec<Vec<f32>>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct KeynoteSlide {
    pub id: String,
    #[serde(default)]
    pub eyebrow: String,
    pub title: String,
    #[serde(default)]
    pub parts: Vec<KeynotePart>,
    #[serde(default)]
    pub scenes: std::collections::BTreeMap<String, KeynoteScene>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct KeynoteDeck {
    #[serde(default)]
    pub voice: String,
    #[serde(default)]
    pub slides: Vec<KeynoteSlide>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct SlideCue {
    #[serde(default)]
    pub duration: f32,
    #[serde(default)]
    pub starts: Vec<f32>,
}

pub fn orchestrator_deck() -> &'static KeynoteDeck {
    static DECK: OnceLock<KeynoteDeck> = OnceLock::new();
    DECK.get_or_init(|| {
        serde_json::from_str(DECK_JSON).unwrap_or(KeynoteDeck {
            voice: "am_onyx".into(),
            slides: Vec::new(),
        })
    })
}

pub fn orchestrator_cues() -> &'static std::collections::BTreeMap<String, SlideCue> {
    static CUES: OnceLock<std::collections::BTreeMap<String, SlideCue>> = OnceLock::new();
    CUES.get_or_init(|| serde_json::from_str(CUES_JSON).unwrap_or_default())
}

fn draw_dot_circle(shape: Shape, cx: f32, cy: f32, r: f32, col: Color) -> Shape {
    shape.rounded_rect([cx - r, cy - r, r * 2.0, r * 2.0], r, col)
}

fn mono_style(size: f32, weight: f32) -> TextStyle {
    TextStyle::new(size, weight).family(Family::Named("Geist Mono"))
}

/// Builds the positioned `SpokenDeck.tsx` labels over a `fig_w × fig_h` figure with ZERO opaque
/// backing box (because `explain_dot_art::label_box` already cleared the dots behind each label).
fn positioned_scene_labels(
    scene: &KeynoteScene,
    t: &WatchmanTheme,
    key_prefix: &str,
    fig_w: f32,
    fig_h: f32,
) -> Vec<El> {
    let scale = (fig_w / FULL_W).clamp(0.42, 1.25);
    let mut out = Vec::with_capacity(scene.labels.len());
    for (li, lbl) in scene.labels.iter().enumerate() {
        let Some(txt) = lbl.first().and_then(Value::as_str) else {
            continue;
        };
        let lx = lbl.get(1).and_then(Value::as_f64).unwrap_or(320.0) as f32 / FULL_W * fig_w;
        let ly = lbl.get(2).and_then(Value::as_f64).unwrap_or(220.0) as f32 / FULL_H * fig_h;
        let big = lbl.get(3).and_then(Value::as_bool) == Some(true);
        let accent = big || lbl.get(3).and_then(Value::as_str) == Some("accent");

        let (font_px, weight, color) = if big {
            ((20.0 * scale).clamp(12.0, 20.0), 500.0, t.accent)
        } else if accent {
            ((11.5 * scale).clamp(8.0, 11.5), 500.0, t.accent)
        } else {
            ((10.5 * scale).clamp(7.5, 10.5), 400.0, t.content.alpha(0.80))
        };

        // Generous centered container so `-translate-x-1/2 -translate-y-1/2` centers on (lx, ly)
        // with zero clipping and zero background box.
        let est_w = (txt.chars().count() as f32 * font_px * 0.66 + 20.0).min(fig_w);
        let est_h = (font_px * 1.35).max(12.0);
        let left = (lx - est_w * 0.5).clamp(0.0, (fig_w - est_w).max(0.0));
        let top = (ly - est_h * 0.5).clamp(0.0, (fig_h - est_h).max(0.0));

        out.push(
            el().key(format!("{key_prefix}-lbl-{li}"))
                .absolute(left, top)
                .size(est_w, est_h)
                .center()
                .child(text(txt.to_string()).font(mono_style(font_px, weight)).color(color)),
        );
    }
    out
}

/// Renders one Keynote slide scene with the real 46-function dot-art rasterizer (`640 × 440` GPU
/// `Pixels` + `SurfaceFit::Fill`) and centered `SpokenDeck` labels.
pub fn keynote_scene_canvas(scene: &KeynoteScene, t: &WatchmanTheme, w: f32, h: f32) -> El {
    let fig_w = w.min(h * DECK_RATIO);
    let fig_h = fig_w / DECK_RATIO;
    let px = render_static_scene_pixels(scene, t.content, t.accent);
    let labels = positioned_scene_labels(scene, t, "keynote-static", fig_w, fig_h);

    neu_inset(
        el().w_full()
            .padding(8.0)
            .center()
            .child(
                el().size(fig_w, fig_h)
                    .child(el().size(fig_w, fig_h).pixels_fit(&px, SurfaceFit::Fill))
                    .children(labels),
            ),
        t,
        10.0,
    )
}

/// Full interactive 12-slide Orchestrator Keynote Walkthrough (`orchestrator.deck.json` + `orchestrator.cues.json`).
pub fn orchestrator_keynote_deck_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let deck = orchestrator_deck();
    let cues = orchestrator_cues();
    if deck.slides.is_empty() {
        return text("Orchestrator walkthrough deck is empty.")
            .font(typo::small())
            .color(t.content_muted);
    }
    let idx = s.phase7.explain_slide % deck.slides.len();
    let slide = &deck.slides[idx];
    let total = deck.slides.len();
    let first_part = slide.parts.first();
    let scene = first_part
        .and_then(|p| slide.scenes.get(&p.frame))
        .or_else(|| slide.scenes.values().next());
    let narration: String = slide
        .parts
        .iter()
        .map(|p| p.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let cue_dur = cues.get(&slide.id).map(|c| c.duration).unwrap_or(0.0);
    let speak_text = narration.clone();
    let ask_title = slide.title.clone();

    col()
        .w_full()
        .gap(10.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(badge(t, format!("{} / {}", idx + 1, total), t.accent))
                        .children((!slide.eyebrow.is_empty()).then(|| {
                            text(slide.eyebrow.to_uppercase())
                                .font(typo::badge())
                                .color(t.content_faint)
                        }))
                        .children((cue_dur > 0.1).then(|| {
                            text(format!("· {:.0}s", cue_dur))
                                .font(typo::mono())
                                .color(t.content_faint)
                        })),
                )
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(button(
                            t,
                            format!("explain-speak-{idx}"),
                            "Listen",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::PLAY),
                            None,
                            Some("Speak this slide aloud"),
                            move |st: &mut WatchmanState| {
                                st.speak_reply_if_enabled(&speak_text);
                            },
                        ))
                        .child(button(
                            t,
                            format!("explain-ask-{idx}"),
                            "Ask",
                            ButtonKind::Ghost,
                            ButtonSize::Xs,
                            Some(&ic::MESSAGE_SQUARE),
                            None,
                            Some("Ask about this slide in session"),
                            move |st: &mut WatchmanState| {
                                st.phase7.live_modal_open = false;
                                st.session_input = rune::TextEdit::new(format!(
                                    "Explain how \"{ask_title}\" works in Watchman's Orchestrator."
                                ));
                            },
                        )),
                ),
        )
        .child(
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(glass_icon(t, &ic::SPARKLES, 15.0, t.accent))
                .child(text(slide.title.clone()).font(typo::title()).color(t.content)),
        )
        .children(scene.map(|sc| keynote_scene_canvas(sc, t, 540.0, 260.0)))
        .child(
            col()
                .w_full()
                .gap(4.0)
                .children(slide.parts.iter().enumerate().map(|(pi, part)| {
                    text(part.text.clone())
                        .key(format!("explain-part-{idx}-{pi}"))
                        .font(typo::body())
                        .color(t.content_secondary)
                        .wrap()
                })),
        )
}

/// Exact 1:1 `SpokenDeck.tsx::GlassPlay` — circular glass play button whose play triangle is made
/// of dots (`PLAY_DOT_COLUMNS = [7, 6, 5, 4, 3, 2, 1]`), matching the dot figure behind it.
fn glass_dot_play_button(t: &WatchmanTheme, compact: bool) -> El {
    let btn_d = if compact { 80.0_f32 } else { 96.0_f32 };
    let icon_d = if compact { 44.0_f32 } else { 52.0_f32 };
    let k = icon_d / 64.0;
    let mut shape = Shape::new();
    for (col_i, &height) in PLAY_DOT_COLUMNS.iter().enumerate() {
        for row_i in 0..height {
            let cx = (19.0 + col_i as f32 * 6.5) * k;
            let cy = (32.0 - ((height as f32 - 1.0) * 6.5) * 0.5 + row_i as f32 * 6.5) * k;
            shape = draw_dot_circle(shape, cx, cy, 2.2 * k, t.accent);
        }
    }
    el().key("orch-intro-glass-play")
        .role("button")
        .label("Play with sound")
        .help("Play Watchman Orchestrator intro")
        .size(btn_d, btn_d)
        .radius(btn_d * 0.5)
        .fill(t.content.alpha(0.07))
        .border(1.0, t.content.alpha(0.25))
        .hover(t.content.alpha(0.12))
        .center()
        .on_press(|st: &mut WatchmanState| st.intro_toggle_play())
        .child(canvas(shape).size(icon_d, icon_d))
}

/// Exact 1:1 `SpokenDeck.tsx` icon-only Pause button (two columns of 4 dots — zero worded buttons!).
fn dot_pause_button(t: &WatchmanTheme) -> El {
    let mut shape = Shape::new();
    for &cx in &[8.0_f32, 16.0_f32] {
        for &cy in &[6.0_f32, 10.0_f32, 14.0_f32, 18.0_f32] {
            shape = draw_dot_circle(shape, cx, cy, 1.6, t.accent);
        }
    }
    el().key("orch-intro-dot-pause")
        .role("button")
        .label("Pause")
        .help("Pause intro")
        .size(36.0, 36.0)
        .radius(12.0)
        .fill(t.content.alpha(0.06))
        .border(1.0, t.content.alpha(0.20))
        .hover(t.content.alpha(0.12))
        .center()
        .on_press(|st: &mut WatchmanState| st.intro_toggle_play())
        .child(canvas(shape).size(24.0, 24.0))
}

/// Exact 1:1 inline `OrchestratorIntro.tsx` + `SpokenDeck.tsx`:
/// Draws directly on Watchman's own background BETWEEN the top games slider and bottom composer —
/// NO popup modal, NO card box, NO frame, NO shadow, NO worded buttons, NO opaque label boxes!
pub fn inline_orchestrator_intro(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let deck = orchestrator_deck();
    if deck.slides.is_empty() {
        return el();
    }
    // Keep the living dot field locked to the active Watchman theme (`--color-content`, `--color-accent`).
    s.phase7
        .intro_dot_field
        .sync_theme_colors(t.content, t.accent);

    let idx = s.phase7.explain_slide % deck.slides.len();
    let slide = &deck.slides[idx];
    let stage = s
        .phase7
        .intro_stage
        .min(slide.parts.len().saturating_sub(1));
    let part = slide.parts.get(stage);
    let scene = part
        .and_then(|p| slide.scenes.get(&p.frame))
        .or_else(|| slide.scenes.values().next());

    // Exact `OrchestratorIntro.tsx::deckWidthFor(width, height)` responsive sizing so it ALWAYS
    // fits whole between the top games slider and bottom composer with zero scrolling.
    let fig_w = if s.phase7.intro_space_w > 1.0 && s.phase7.intro_space_h > 1.0 {
        let fitted = deck_width_for(s.phase7.intro_space_w, s.phase7.intro_space_h);
        fitted.min(768.0).max(s.phase7.intro_space_w.min(180.0))
    } else {
        520.0
    };
    let fig_h = fig_w / DECK_RATIO;

    let dot_surface = if s.phase7.intro_dot_field.current_scene_id().is_some() {
        el().key("orch-intro-dot-pixels")
            .size(fig_w, fig_h)
            .pixels_fit(s.phase7.intro_dot_field.pixels(), SurfaceFit::Fill)
    } else if let Some(sc) = scene {
        // First-frame fallback before initial `tick_orchestrator_intro` runs so there is zero blank flash.
        let px = render_static_scene_pixels(sc, t.content, t.accent);
        el().key("orch-intro-dot-pixels-init")
            .size(fig_w, fig_h)
            .pixels_fit(&px, SurfaceFit::Fill)
    } else {
        el().size(fig_w, fig_h)
    };

    let key_prefix = format!("orch-{idx}-{stage}");
    let positioned_labels = scene
        .map(|sc| positioned_scene_labels(sc, t, &key_prefix, fig_w, fig_h))
        .unwrap_or_default();

    let is_actively_playing = s.phase7.intro_playing && !s.phase7.intro_paused;
    let play_overlay = (!is_actively_playing).then(|| {
        el().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .center()
            .child(glass_dot_play_button(t, fig_h < 220.0))
    });

    let figure = el()
        .key("orch-intro-figure")
        .size(fig_w, fig_h)
        .on_pointer_move_local(|st: &mut WatchmanState, ev, _| {
            let mx = (ev.x / ev.w.max(1.0)).clamp(0.0, 1.0) * FULL_W;
            let my = (ev.y / ev.h.max(1.0)).clamp(0.0, 1.0) * FULL_H;
            st.phase7.intro_dot_field.set_pointer(Some([mx, my]));
        })
        .on_hover_change(|st: &mut WatchmanState, over, _| {
            if !over {
                st.phase7.intro_dot_field.set_pointer(None);
            }
        })
        .child(dot_surface)
        .children(positioned_labels)
        .children(play_overlay);

    // Exact `OrchestratorIntro.tsx:110-118`: tiny circular Skip `×` icon at top-right of the video.
    let skip_btn = el()
        .key("orch-intro-skip-x")
        .pin(None, Some(6.0), Some(6.0), None)
        .role("button")
        .label("Skip")
        .help("Skip intro")
        .size(24.0, 24.0)
        .radius(12.0)
        .fill(Color::BLACK.alpha(0.30))
        .hover(Color::BLACK.alpha(0.50))
        .center()
        .on_press(|st: &mut WatchmanState| st.intro_dismiss())
        .child(glass_icon(t, &ic::CLOSE, 12.0, Color::WHITE.alpha(0.75)));

    // Exact `SpokenDeck.tsx:287-302`: icon-only dot Pause button while playing;
    // NO worded buttons, and caption text ONLY when audio is muted (`!s.sounds_enabled`).
    let show_muted_caption = is_actively_playing && !s.sounds_enabled;
    let deck_col = col()
        .key("orch-spoken-deck")
        .w(fig_w)
        .items_center()
        .gap(12.0)
        .child(figure)
        .children(is_actively_playing.then(|| dot_pause_button(t)))
        .children(show_muted_caption.then(|| {
            part.map(|p| {
                text(p.text.clone())
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap()
            })
        }).flatten());

    let intro_wrap = el()
        .key("orchestrator-inline-intro")
        .w(fig_w)
        .child(deck_col)
        .child(skip_btn);

    el().key("orch-intro-space")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .center()
        .on_layout(|st: &mut WatchmanState, rect| {
            if (st.phase7.intro_space_w - rect[2]).abs() > 0.5
                || (st.phase7.intro_space_h - rect[3]).abs() > 0.5
            {
                st.phase7.intro_space_w = rect[2];
                st.phase7.intro_space_h = rect[3];
            }
        })
        .child(intro_wrap)
}

pub fn orchestrator_deck_len() -> usize {
    orchestrator_deck().slides.len().max(1)
}
