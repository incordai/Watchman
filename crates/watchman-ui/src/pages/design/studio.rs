//! Design Studio 1:1 (`DesignSidebar.tsx` + `DesignStage.tsx` + `DesignComingSoon.tsx`
//! + `DesignComposerBar.tsx` + `designCatalog.ts`):
//! - Left sidebar: `Image / Video / Other` 3-tab switcher, contextual sub-type mode list
//!   (Mascot, Create Image, Character, Influencer, Edit Image, Cinematic, Marketing Ad, Viral Short,
//!   3D Model, Audio, Whiteboard), search + `+ New` row, and history area.
//! - Right stage: top header `Design / {SubType}`, clean centered stage OR animated falling-words
//!   **"Coming Soon"** preview card triggered on any button action (`Generate`, `Auto-Direct`,
//!   `Ask Agent`, `Refs`, `Sketch`, `Lyrics`), OR the live Pure-Rust GPU Whiteboard when selected.
//! - Bottom unified composer (`DesignComposerBar`): Product URL bar (for Marketing Ad), plain
//!   textarea, Model dropdown + contextual subtype controls + Auto-Direct + Ask Agent + Generate.

#![forbid(unsafe_code)]

use rune::{El, Key, LineCap, Phase, ScrollSpec, Shape, SurfaceFit, canvas, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::ApiModelModality;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, chip_button, dropdown_trigger, glass_box, glass_divider,
    glass_icon, glass_input, glass_modal, glass_popover, glass_textarea, icon_button, menu_divider,
    menu_header, menu_item, neu_inset, neu_outset, neu_raised,
};
use watchman_theme::{WatchmanTheme, typo};

use super::whiteboard;
use crate::state::{
    DesignCategory, DesignModality, DesignMode, DesignPopover, DesignSubType, SettingsSection,
    WatchmanState,
};

const ASPECT_RATIOS: [&str; 11] = [
    "auto", "1:1", "3:4", "4:3", "2:3", "3:2", "9:16", "16:9", "5:4", "4:5", "21:9",
];
const MASCOT_STYLES: [&str; 5] = [
    "3D Vinyl",
    "Pixel Art",
    "Flat Vector",
    "Liquid Glass",
    "Voxel",
];
const EDIT_OPS: [&str; 4] = ["Upscale", "Inpaint", "Character Swap", "Restyle"];
const AUDIO_OPS: [&str; 5] = ["Song", "Voiceover", "Voice Clone", "Translate", "Transcribe"];
const CAMERA_MOTIONS: [&str; 9] = [
    "Static",
    "Push In",
    "Pull Out",
    "Pan Left",
    "Pan Right",
    "Orbit",
    "Crane Up",
    "Handheld",
    "FPV",
];
const DURATIONS: [&str; 4] = ["5s", "8s", "10s", "15s"];
const RESOLUTIONS: [&str; 3] = ["720p", "1080p", "4K"];
const POLY_TIERS: [&str; 3] = ["Low Poly", "Medium Poly", "High Poly"];
const SLIDE_COUNTS: [&str; 4] = ["6 slides", "10 slides", "15 slides", "20 slides"];
const PRESETS: [(&str, &str); 8] = [
    ("Studio Keylight", "Product Studio"),
    ("Anamorphic Dusk", "Cinematic"),
    ("Editorial Daylight", "Editorial"),
    ("Designer Toy", "Stylized 3D"),
    ("Kinetic Hook", "Social & Viral"),
    ("Risograph Print", "Graphic Art"),
    ("Refractive Glass", "Product Studio"),
    ("Golden Hour 16mm", "Cinematic"),
];
const VISUAL_STYLES: [&str; 8] = [
    "Volumetric Lighting",
    "35mm Film Grain",
    "Subsurface Scattering",
    "Isometric Diorama",
    "Brutalist Minimal",
    "Soft Studio Rim Light",
    "Editorial Macro",
    "Matte Clay Shader",
];

fn category_icon(cat: DesignCategory) -> &'static rune::Icon {
    match cat {
        DesignCategory::Image => &ic::IMAGE,
        DesignCategory::Video => &ic::PLAY,
        DesignCategory::Other => &ic::SPARKLES,
    }
}

fn subtype_icon(sub: DesignSubType) -> &'static rune::Icon {
    match sub {
        DesignSubType::Mascot => &ic::BOT,
        DesignSubType::CreateImage => &ic::IMAGE,
        DesignSubType::Character => &ic::USER,
        DesignSubType::Influencer => &ic::CAMERA,
        DesignSubType::EditImage => &ic::WAND_SPARKLES,
        DesignSubType::Cinematic => &ic::PLAY,
        DesignSubType::Marketing => &ic::ZAP,
        DesignSubType::Viral => &ic::SPARKLES,
        DesignSubType::Model3D => &ic::LAYERS,
        DesignSubType::Audio => &ic::MIC,
        DesignSubType::Slides => &ic::MONITOR,
        DesignSubType::Whiteboard => &ic::PEN_LINE,
    }
}

fn select_category(st: &mut WatchmanState, cat: DesignCategory) {
    st.studio.design_category = cat;
    st.studio.design_coming_soon_action = None;
    st.studio.design_popover = None;
    let first = DesignSubType::for_category(cat)[0];
    select_subtype(st, first);
}

fn select_subtype(st: &mut WatchmanState, sub: DesignSubType) {
    st.studio.design_sub_type = sub;
    st.studio.design_category = sub.category();
    st.studio.design_modality = sub.modality();
    st.studio.design_aspect = sub.default_aspect();
    st.studio.design_mode = if sub == DesignSubType::Whiteboard {
        DesignMode::Whiteboard
    } else {
        DesignMode::MediaStudio
    };
    st.studio.design_coming_soon_action = None;
    st.studio.design_popover = None;
}

/// Exact 1:1 `DesignSidebar.tsx`: Image / Video / Other tabs, sub-type box, search + New, history.
pub fn sidebar_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let active_cat = s.studio.design_category;
    let active_sub = s.studio.design_sub_type;

    // 1. Top 3-tab category bar (`Image / Video / Other`)
    let mut cat_tabs = row().w_full().gap(4.0);
    for cat in DesignCategory::ALL {
        let selected = cat == active_cat;
        let key = match cat {
            DesignCategory::Image => "studio-mod-image",
            DesignCategory::Video => "studio-mod-video",
            DesignCategory::Other => "studio-mod-other",
        };
        let tab_el = row()
            .key(key)
            .role("button")
            .label(cat.label())
            .grow(1.0)
            .h(28.0)
            .px(6.0)
            .gap(5.0)
            .center()
            .hover(t.selection_subtle)
            .on_press(move |st: &mut WatchmanState| select_category(st, cat))
            .child(glass_icon(
                t,
                category_icon(cat),
                12.5,
                if selected { t.accent } else { t.content_muted },
            ))
            .child(
                text(cat.label())
                    .font(typo::small())
                    .color(if selected { t.content } else { t.content_muted })
                    .truncate(),
            );
        cat_tabs = cat_tabs.child(if selected {
            neu_raised(tab_el, t, 7.0)
        } else {
            tab_el.radius(7.0)
        });
    }

    // 2. Sub-type modes box (`SubMenuTopBox`)
    let mut sub_list = col().w_full().padding(6.0).gap(3.0);
    for &sub in DesignSubType::for_category(active_cat) {
        let selected = sub == active_sub;
        let key = if sub == DesignSubType::Whiteboard {
            "design-mode-whiteboard".to_string()
        } else {
            format!("design-sub-{sub:?}").to_ascii_lowercase()
        };
        let row_el = row()
            .key(key)
            .role("button")
            .label(sub.label())
            .help(sub.description())
            .w_full()
            .h(30.0)
            .px(9.0)
            .gap(8.0)
            .center_y()
            .hover(t.selection_subtle)
            .on_press(move |st: &mut WatchmanState| select_subtype(st, sub))
            .child(glass_icon(
                t,
                subtype_icon(sub),
                13.5,
                if selected { t.accent } else { t.content_secondary },
            ))
            .child(
                text(sub.label())
                    .font(typo::small())
                    .color(if selected { t.content } else { t.content_secondary })
                    .truncate(),
            );
        sub_list = sub_list.child(if selected {
            neu_raised(row_el, t, 7.0)
        } else {
            row_el.radius(7.0)
        });
    }

    // 3. Search + `+ New` row
    let search_row = row()
        .w_full()
        .px(10.0)
        .py(8.0)
        .gap(6.0)
        .center_y()
        .child(el().grow(1.0).min_w(0.0).child(glass_input(
            t,
            kit,
            "design-search-in",
            &s.studio.design_search,
            format!("Search {} history…", active_cat.label().to_ascii_lowercase()),
            Some(&ic::SEARCH),
            |st: &mut WatchmanState| &mut st.studio.design_search,
        )))
        .child(button(
            t,
            "design-new-btn",
            "New",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::PLUS),
            None,
            Some("Start a fresh studio draft"),
            |st: &mut WatchmanState| {
                st.studio.design_auto_direct_gen = st.studio.design_auto_direct_gen.wrapping_add(1);
                st.studio.design_prompt = rune::TextEdit::default();
                st.studio.design_coming_soon_action = None;
            },
        ));

    // 4. Live filtered History area (`GAP-P2-02`)
    let q = s.studio.design_search.text.trim().to_ascii_lowercase();
    let filtered_history: Vec<_> = s
        .studio
        .design_gallery
        .iter()
        .filter(|card| {
            let cat_match = match active_cat {
                DesignCategory::Image => card.modality.eq_ignore_ascii_case("image"),
                DesignCategory::Video => card.modality.eq_ignore_ascii_case("video"),
                DesignCategory::Other => {
                    !card.modality.eq_ignore_ascii_case("image")
                        && !card.modality.eq_ignore_ascii_case("video")
                }
            };
            cat_match
                && (q.is_empty()
                    || card.prompt.to_ascii_lowercase().contains(&q)
                    || card.style.to_ascii_lowercase().contains(&q)
                    || card.model.to_ascii_lowercase().contains(&q))
        })
        .collect();
    let mut history = col()
        .key("design-history-list")
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default())
        .px(12.0)
        .py(10.0)
        .gap(8.0);
    if filtered_history.is_empty() {
        history = history.child(
            text(format!(
                "No {} creations yet.",
                active_cat.label().to_ascii_lowercase()
            ))
            .font(typo::small())
            .color(t.content_faint),
        );
    } else {
        for card in filtered_history {
            let cid = card.id.clone();
            let thumb = s.media_image(&card.output_ref).map(|img| {
                el().w_full()
                    .h(92.0)
                    .radius(6.0)
                    .clip_rounded(6.0)
                    .pixels_fit(img.pixels(), SurfaceFit::Fill)
            });
            history = history.child(neu_outset(
                col()
                    .key(format!("design-hist-{}", card.id))
                    .role("button")
                    .w_full()
                    .padding(8.0)
                    .gap(5.0)
                    .hover(t.selection_subtle)
                    .on_press(move |st: &mut WatchmanState| {
                        st.select_design_history_card(cid.clone());
                    })
                    .children(thumb)
                    .child(
                        text(card.prompt.clone())
                            .font(typo::small())
                            .color(t.content)
                            .truncate(),
                    )
                    .child(
                        row()
                            .w_full()
                            .gap(5.0)
                            .center_y()
                            .child(badge(t, card.style, t.accent))
                            .child(badge(t, card.aspect, t.content_faint)),
                    ),
                t,
                8.0,
            ));
        }
    }

    col()
        .key("design-sidebar")
        .w(268.0)
        .h_full()
        .fill(t.sidebar_bg)
        .child(
            col()
                .w_full()
                .padding(10.0)
                .gap(8.0)
                .child(neu_inset(el().w_full().padding(3.0).child(cat_tabs), t, 9.0))
                .child(neu_outset(sub_list, t, 10.0)),
        )
        .child(glass_divider(t))
        .child(search_row)
        .child(history)
}

/// Right main studio pane: top header + centered stage (or Coming Soon / Whiteboard) + bottom composer.
pub fn main_view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let sub = s.studio.design_sub_type;
    let is_whiteboard =
        sub == DesignSubType::Whiteboard || s.studio.design_mode == DesignMode::Whiteboard;

    let top_header = row()
        .key("design-header")
        .w_full()
        .h(40.0)
        .px(16.0)
        .center_y()
        .justify_between()
        .child(
            row()
                .center_y()
                .gap(7.0)
                .child(text("Design").font(typo::small()).color(t.content_muted))
                .child(text("/").font(typo::small()).color(t.content_faint))
                .child(glass_icon(t, subtype_icon(sub), 14.0, t.accent))
                .child(text(sub.label()).font(typo::label()).color(t.content)),
        )
        .child(badge(t, "Design Studio Preview", t.accent));

    if is_whiteboard {
        return col()
            .key("design-main")
            .grow(1.0)
            .min_w(0.0)
            .h_full()
            .child(top_header)
            .child(glass_divider(t))
            .child(
                col()
                    .grow(1.0)
                    .min_h(0.0)
                    .w_full()
                    .padding(16.0)
                    .child(whiteboard::view(s, t, kit)),
            );
    }

    if s.studio.design_sketch_open {
        overlays.push(sketch_modal(s, t));
    }

    let stage = if let Some(action_lbl) = &s.studio.design_coming_soon_action {
        coming_soon_stage(s, t, sub.label(), action_lbl)
    } else {
        idle_stage(s, t, sub)
    };

    col()
        .key("design-main")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .child(top_header)
        .child(glass_divider(t))
        .child(stage)
        .child(composer_bar(s, t, kit, overlays))
}

fn idle_stage(s: &WatchmanState, t: &WatchmanTheme, sub: DesignSubType) -> El {
    let model_lbl = if s.studio.design_model.is_empty() || s.studio.design_model == "auto" {
        "Auto model"
    } else {
        s.studio.design_model.as_str()
    };
    col()
        .key("design-idle-stage")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .center()
        .px(24.0)
        .gap(10.0)
        .child(
            neu_raised(
                el().size(52.0, 52.0)
                    .center()
                    .child(glass_icon(t, subtype_icon(sub), 24.0, t.accent)),
                t,
                14.0,
            ),
        )
        .child(text(format!("{} Studio", sub.label())).font(typo::title()).color(t.content))
        .child(
            el().max_w(440.0).child(
                text(sub.description())
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
            ),
        )
        .child(
            row()
                .pt(2.0)
                .gap(6.0)
                .center_y()
                .child(badge(t, model_lbl.to_string(), t.content_secondary))
                .child(badge(t, s.studio.design_aspect, t.content_secondary))
                .children(s.studio.design_preset.map(|p| badge(t, p, t.accent))),
        )
}

/// Single clean centered glass-neumorphic "Coming Soon" card featuring interactive
/// touch-reactive Dot Art (zero floating words).
fn coming_soon_stage(
    s: &WatchmanState,
    t: &WatchmanTheme,
    studio_label: &str,
    action_label: &str,
) -> El {
    let art_w = 290.0_f32;
    let art_h = 198.0_f32;
    let shape = if let Some(sim) = &s.studio.design_coming_soon_dots {
        sim.build_shape(t, art_w, art_h)
    } else {
        crate::pages::chat::dot_field::DotFieldSim::design_studio().build_shape(t, art_w, art_h)
    };

    let dot_art = el()
        .key("design-coming-soon-dots")
        .size(art_w, art_h)
        .help("Move pointer or click across the dots")
        .on_pointer_move_local(|st: &mut WatchmanState, ev, _| {
            let mx = (ev.x / ev.w.max(1.0)).clamp(0.0, 1.0) * crate::pages::chat::dot_field::FULL_W;
            let my = (ev.y / ev.h.max(1.0)).clamp(0.0, 1.0) * crate::pages::chat::dot_field::FULL_H;
            let sim = st
                .studio
                .design_coming_soon_dots
                .get_or_insert_with(crate::pages::chat::dot_field::DotFieldSim::design_studio);
            sim.pointer = Some([mx, my]);
        })
        .on_hover_change(|st: &mut WatchmanState, over, _| {
            if !over
                && let Some(sim) = st.studio.design_coming_soon_dots.as_mut()
            {
                sim.pointer = None;
            }
        })
        .on_press(|st: &mut WatchmanState| {
            let sim = st
                .studio
                .design_coming_soon_dots
                .get_or_insert_with(crate::pages::chat::dot_field::DotFieldSim::design_studio);
            let [cx, cy] = sim.pointer.unwrap_or([
                crate::pages::chat::dot_field::FULL_W * 0.5,
                crate::pages::chat::dot_field::FULL_H * 0.5,
            ]);
            sim.impulse(cx, cy);
        })
        .child(canvas(shape).size(art_w, art_h));

    let card = neu_raised(
        col()
            .key("design-coming-soon-card")
            .w(396.0)
            .px(22.0)
            .py(18.0)
            .gap(10.0)
            .items_center()
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(badge(t, "Design Studio Preview", t.accent))
                    .child(icon_button(
                        t,
                        "design-coming-soon-x",
                        &ic::CLOSE,
                        "Close Coming Soon notice",
                        22.0,
                        false,
                        false,
                        |st: &mut WatchmanState| st.studio.design_coming_soon_action = None,
                    )),
            )
            .child(dot_art)
            .child(text("Coming Soon").font(typo::title()).color(t.content))
            .child(
                text(format!(
                    "{studio_label} ({action_label}) is currently in testing and polish. It will unlock here soon."
                ))
                .font(typo::small())
                .color(t.content_muted)
                .wrap(),
            )
            .child(
                el().pt(4.0).child(button(
                    t,
                    "design-coming-soon-dismiss",
                    "Got it",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::CHECK),
                    None,
                    None,
                    |st: &mut WatchmanState| st.studio.design_coming_soon_action = None,
                )),
            ),
        t,
        14.0,
    );

    el().key("design-coming-soon")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .center()
        .child(card)
}

/// Exact 1:1 `DesignComposerBar.tsx`: unified studio input + model/aspect/preset/style controls + Coming Soon triggers.
fn composer_bar(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let sub = s.studio.design_sub_type;
    let is_video = sub.category() == DesignCategory::Video;
    let is_audio = sub == DesignSubType::Audio;
    let is_3d = sub == DesignSubType::Model3D;
    let is_slides = sub == DesignSubType::Slides;
    let stage_w = s.page_main_width(260.0);
    let compact = stage_w < 640.0;
    let very_compact = stage_w < 500.0;

    // Model dropdown (`Auto model` + live API pool models for active modality + Settings link)
    let matching_models: Vec<(String, String)> = s
        .providers
        .snapshot
        .api_pool
        .as_ref()
        .map(|pool| {
            pool.providers
                .iter()
                .flat_map(|p| p.models.iter())
                .filter(|m| match sub.modality() {
                    DesignModality::Image => m.modality == ApiModelModality::Image,
                    DesignModality::Video => m.modality == ApiModelModality::Video,
                    DesignModality::Voice => m.modality == ApiModelModality::Voice,
                })
                .take(10)
                .map(|m| (m.id.clone(), m.label.clone()))
                .collect()
        })
        .unwrap_or_default();

    let cur_model_label = if s.studio.design_model.is_empty() || s.studio.design_model == "auto" {
        "Auto model".to_string()
    } else {
        matching_models
            .iter()
            .find(|(id, _)| id == &s.studio.design_model)
            .map(|(_, l)| l.clone())
            .unwrap_or_else(|| s.studio.design_model.clone())
    };

    let mut model_menu = col()
        .w_full()
        .padding(5.0)
        .gap(1.0)
        .child(menu_header(t, "DESIGN MODEL"))
        .child(menu_item(
            t,
            "design-m-auto",
            "Auto model",
            Some("Best match for this studio mode"),
            Some(&ic::SPARKLES),
            s.studio.design_model.is_empty() || s.studio.design_model == "auto",
            s.studio.design_model.is_empty() || s.studio.design_model == "auto",
            None,
            |st: &mut WatchmanState| {
                st.studio.design_model = "auto".into();
                st.studio.design_popover = None;
            },
        ));
    for (i, (mid, mlbl)) in matching_models.iter().enumerate() {
        let mid_c = mid.clone();
        let active = s.studio.design_model == *mid;
        model_menu = model_menu.child(menu_item(
            t,
            format!("design-m-{i}"),
            mlbl.clone(),
            None,
            Some(&ic::PALETTE),
            active,
            active,
            None,
            move |st: &mut WatchmanState| {
                st.studio.design_model = mid_c.clone();
                st.studio.design_popover = None;
            },
        ));
    }
    model_menu = model_menu.child(menu_divider(t)).child(menu_item(
        t,
        "design-m-manage",
        "Manage Design models…",
        None,
        Some(&ic::SETTINGS),
        false,
        false,
        None,
        |st: &mut WatchmanState| {
            st.studio.design_popover = None;
            st.open_settings(SettingsSection::Design);
        },
    ));

    let model_tip = format!("Model: {cur_model_label} — Select design generation model");
    let model_dd = glass_popover(
        "design-model-pop",
        t,
        kit,
        overlays,
        s.studio.design_popover == Some(DesignPopover::Model),
        Placement::TopStart,
        240.0,
        dropdown_trigger(
            t,
            "design-model-trigger",
            if compact { String::new() } else { cur_model_label },
            Some(&ic::SPARKLES),
            false,
            s.studio.design_popover == Some(DesignPopover::Model),
            Some(model_tip.as_str()),
            |st: &mut WatchmanState| {
                st.studio.design_popover = if st.studio.design_popover == Some(DesignPopover::Model) {
                    None
                } else {
                    Some(DesignPopover::Model)
                };
            },
        ),
        model_menu,
        |st: &mut WatchmanState| st.studio.design_popover = None,
    );

    // Contextual controls row (wraps cleanly & collapses long labels to icons when narrow)
    let mut left_controls = row()
        .flex_wrap()
        .grow(1.0)
        .min_w(0.0)
        .center_y()
        .gap(4.0)
        .child(model_dd);

    // Aspect Ratio popover (for Image & Video)
    if !is_3d && !is_audio {
        let mut ar_menu = col()
            .w_full()
            .padding(5.0)
            .gap(1.0)
            .child(menu_header(t, "ASPECT RATIO"));
        for ar in ASPECT_RATIOS {
            let active = s.studio.design_aspect == ar;
            ar_menu = ar_menu.child(menu_item(
                t,
                format!("studio-ar-{ar}"),
                ar,
                None,
                None,
                active,
                active,
                None,
                move |st: &mut WatchmanState| {
                    st.studio.design_aspect = ar;
                    st.studio.design_popover = None;
                },
            ));
        }
        left_controls = left_controls.child(glass_popover(
            "design-ar-pop",
            t,
            kit,
            overlays,
            s.studio.design_popover == Some(DesignPopover::AspectRatio),
            Placement::TopStart,
            150.0,
            dropdown_trigger(
                t,
                "design-ar-trigger",
                s.studio.design_aspect,
                None,
                false,
                s.studio.design_popover == Some(DesignPopover::AspectRatio),
                Some("Aspect ratio"),
                |st: &mut WatchmanState| {
                    st.studio.design_popover =
                        if st.studio.design_popover == Some(DesignPopover::AspectRatio) {
                            None
                        } else {
                            Some(DesignPopover::AspectRatio)
                        };
                },
            ),
            ar_menu,
            |st: &mut WatchmanState| st.studio.design_popover = None,
        ));
    }

    // Subtype-specific operation menu (Mascot style / Edit op / Audio mode / 3D Poly count / PPT Slide count)
    if sub == DesignSubType::Mascot || sub == DesignSubType::EditImage || is_audio || is_3d || is_slides {
        let (hdr, cur_val, items): (&str, &str, &[&str]) = if sub == DesignSubType::Mascot {
            ("MASCOT STYLE", s.studio.design_mascot_style, &MASCOT_STYLES)
        } else if sub == DesignSubType::EditImage {
            ("EDIT OPERATION", s.studio.design_edit_op, &EDIT_OPS)
        } else if is_audio {
            ("AUDIO MODE", s.studio.design_audio_op, &AUDIO_OPS)
        } else if is_slides {
            ("SLIDE COUNT", s.studio.design_slide_count, &SLIDE_COUNTS)
        } else {
            ("POLYGON DENSITY", s.studio.design_poly_count, &POLY_TIERS)
        };
        let mut op_menu = col().w_full().padding(5.0).gap(1.0).child(menu_header(t, hdr));
        for &opt in items {
            let active = cur_val == opt;
            op_menu = op_menu.child(menu_item(
                t,
                format!("design-op-{opt}"),
                opt,
                None,
                None,
                active,
                active,
                None,
                move |st: &mut WatchmanState| {
                    match sub {
                        DesignSubType::Mascot => st.studio.design_mascot_style = opt,
                        DesignSubType::EditImage => st.studio.design_edit_op = opt,
                        DesignSubType::Audio => st.studio.design_audio_op = opt,
                        DesignSubType::Slides => st.studio.design_slide_count = opt,
                        DesignSubType::Model3D => st.studio.design_poly_count = opt,
                        _ => {}
                    }
                    st.studio.design_popover = None;
                },
            ));
        }
        left_controls = left_controls.child(glass_popover(
            "design-op-pop",
            t,
            kit,
            overlays,
            s.studio.design_popover == Some(DesignPopover::Operation),
            Placement::TopStart,
            180.0,
            dropdown_trigger(
                t,
                "design-op-trigger",
                cur_val,
                None,
                false,
                s.studio.design_popover == Some(DesignPopover::Operation),
                Some(hdr),
                |st: &mut WatchmanState| {
                    st.studio.design_popover =
                        if st.studio.design_popover == Some(DesignPopover::Operation) {
                            None
                        } else {
                            Some(DesignPopover::Operation)
                        };
                },
            ),
            op_menu,
            |st: &mut WatchmanState| st.studio.design_popover = None,
        ));
    }

    if is_3d {
        left_controls = left_controls.child(chip_button(
            t,
            "design-pbr-btn",
            "PBR",
            Some(&ic::SPARKLES),
            s.studio.design_pbr_textures,
            "Toggle PBR textures",
            |st: &mut WatchmanState| st.studio.design_pbr_textures = !st.studio.design_pbr_textures,
        ));
    }

    // Video Camera Motion & Duration
    if is_video {
        let mut cam_menu = col()
            .w_full()
            .padding(5.0)
            .gap(1.0)
            .child(menu_header(t, "CAMERA MOTION"));
        for cam in CAMERA_MOTIONS {
            let active = s.studio.design_camera == cam;
            cam_menu = cam_menu.child(menu_item(
                t,
                format!("design-cam-{cam}"),
                cam,
                None,
                None,
                active,
                active,
                None,
                move |st: &mut WatchmanState| {
                    st.studio.design_camera = cam;
                    st.studio.design_popover = None;
                },
            ));
        }
        let cam_tip = format!("Camera motion: {}", s.studio.design_camera);
        left_controls = left_controls.child(glass_popover(
            "design-cam-pop",
            t,
            kit,
            overlays,
            s.studio.design_popover == Some(DesignPopover::Camera),
            Placement::TopStart,
            170.0,
            dropdown_trigger(
                t,
                "design-cam-trigger",
                if compact { "" } else { s.studio.design_camera },
                Some(&ic::CAMERA),
                false,
                s.studio.design_popover == Some(DesignPopover::Camera),
                Some(cam_tip.as_str()),
                |st: &mut WatchmanState| {
                    st.studio.design_popover =
                        if st.studio.design_popover == Some(DesignPopover::Camera) {
                            None
                        } else {
                            Some(DesignPopover::Camera)
                        };
                },
            ),
            cam_menu,
            |st: &mut WatchmanState| st.studio.design_popover = None,
        ));
    }

    if is_video || is_audio {
        let mut dur_menu = col()
            .w_full()
            .padding(5.0)
            .gap(1.0)
            .child(menu_header(t, "DURATION"));
        for d in DURATIONS {
            let active = s.studio.design_duration == d;
            dur_menu = dur_menu.child(menu_item(
                t,
                format!("design-dur-{d}"),
                d,
                None,
                None,
                active,
                active,
                None,
                move |st: &mut WatchmanState| {
                    st.studio.design_duration = d;
                    st.studio.design_popover = None;
                },
            ));
        }
        let dur_tip = format!("Clip duration: {}", s.studio.design_duration);
        left_controls = left_controls.child(glass_popover(
            "design-dur-pop",
            t,
            kit,
            overlays,
            s.studio.design_popover == Some(DesignPopover::Duration),
            Placement::TopStart,
            130.0,
            dropdown_trigger(
                t,
                "design-dur-trigger",
                if compact { "" } else { s.studio.design_duration },
                Some(&ic::CLOCK),
                false,
                s.studio.design_popover == Some(DesignPopover::Duration),
                Some(dur_tip.as_str()),
                |st: &mut WatchmanState| {
                    st.studio.design_popover =
                        if st.studio.design_popover == Some(DesignPopover::Duration) {
                            None
                        } else {
                            Some(DesignPopover::Duration)
                        };
                },
            ),
            dur_menu,
            |st: &mut WatchmanState| st.studio.design_popover = None,
        ));
    }

    if !is_3d && !is_audio && !is_slides && sub != DesignSubType::Mascot {
        let mut res_menu = col()
            .w_full()
            .padding(5.0)
            .gap(1.0)
            .child(menu_header(t, "RESOLUTION"));
        for r in RESOLUTIONS {
            let active = s.studio.design_resolution == r;
            res_menu = res_menu.child(menu_item(
                t,
                format!("design-res-{r}"),
                r,
                None,
                None,
                active,
                active,
                None,
                move |st: &mut WatchmanState| {
                    st.studio.design_resolution = r;
                    st.studio.design_popover = None;
                },
            ));
        }
        left_controls = left_controls.child(glass_popover(
            "design-res-pop",
            t,
            kit,
            overlays,
            s.studio.design_popover == Some(DesignPopover::Resolution),
            Placement::TopStart,
            130.0,
            dropdown_trigger(
                t,
                "design-res-trigger",
                s.studio.design_resolution,
                None,
                false,
                s.studio.design_popover == Some(DesignPopover::Resolution),
                Some("Output resolution"),
                |st: &mut WatchmanState| {
                    st.studio.design_popover =
                        if st.studio.design_popover == Some(DesignPopover::Resolution) {
                            None
                        } else {
                            Some(DesignPopover::Resolution)
                        };
                },
            ),
            res_menu,
            |st: &mut WatchmanState| st.studio.design_popover = None,
        ));
    }

    // Presets popover
    if !is_3d && !is_audio {
        let mut preset_menu = col()
            .w_full()
            .padding(5.0)
            .gap(1.0)
            .child(menu_header(t, "STUDIO PRESETS"));
        for (pname, pcat) in PRESETS {
            let active = s.studio.design_preset == Some(pname);
            preset_menu = preset_menu.child(menu_item(
                t,
                format!("design-pre-{pname}"),
                pname,
                Some(pcat),
                Some(&ic::SLIDERS),
                active,
                active,
                None,
                move |st: &mut WatchmanState| {
                    st.studio.design_preset = if st.studio.design_preset == Some(pname) {
                        None
                    } else {
                        Some(pname)
                    };
                    st.studio.design_popover = None;
                },
            ));
        }
        left_controls = left_controls.child(glass_popover(
            "design-preset-pop",
            t,
            kit,
            overlays,
            s.studio.design_popover == Some(DesignPopover::Preset),
            Placement::TopStart,
            230.0,
            icon_button(
                t,
                "design-preset-btn",
                &ic::SLIDERS,
                s.studio.design_preset.unwrap_or("Presets"),
                26.0,
                s.studio.design_preset.is_some()
                    || s.studio.design_popover == Some(DesignPopover::Preset),
                false,
                |st: &mut WatchmanState| {
                    st.studio.design_popover =
                        if st.studio.design_popover == Some(DesignPopover::Preset) {
                            None
                        } else {
                            Some(DesignPopover::Preset)
                        };
                },
            ),
            preset_menu,
            |st: &mut WatchmanState| st.studio.design_popover = None,
        ));
    }

    // Styles popover
    let mut style_menu = col()
        .w_full()
        .padding(5.0)
        .gap(1.0)
        .child(menu_header(t, "VISUAL STYLES"));
    for st_lbl in VISUAL_STYLES {
        let active = s.studio.design_style == st_lbl;
        style_menu = style_menu.child(menu_item(
            t,
            format!("studio-style-{st_lbl}"),
            st_lbl,
            None,
            Some(&ic::PALETTE),
            active,
            active,
            None,
            move |st: &mut WatchmanState| {
                st.studio.design_style = st_lbl;
                st.studio.design_popover = None;
            },
        ));
    }
    left_controls = left_controls
        .child(glass_popover(
            "design-style-pop",
            t,
            kit,
            overlays,
            s.studio.design_popover == Some(DesignPopover::Styles),
            Placement::TopStart,
            220.0,
            icon_button(
                t,
                "design-style-btn",
                &ic::PALETTE,
                s.studio.design_style,
                26.0,
                s.studio.design_popover == Some(DesignPopover::Styles),
                false,
                |st: &mut WatchmanState| {
                    st.studio.design_popover =
                        if st.studio.design_popover == Some(DesignPopover::Styles) {
                            None
                        } else {
                            Some(DesignPopover::Styles)
                        };
                },
            ),
            style_menu,
            |st: &mut WatchmanState| st.studio.design_popover = None,
        ))
        .children((!is_audio).then(|| {
            icon_button(
                t,
                "design-refs-btn",
                &ic::IMAGE,
                "Paste reference image from clipboard",
                26.0,
                !s.studio.design_ref_images.is_empty(),
                false,
                |st: &mut WatchmanState| st.paste_design_ref_image_action(),
            )
        }))
        .children((!is_audio).then(|| {
            icon_button(
                t,
                "design-sketch-btn",
                &ic::PEN_LINE,
                "Draw composition sketch",
                26.0,
                s.studio.design_sketch_open,
                false,
                |st: &mut WatchmanState| st.open_design_sketch_action(),
            )
        }));

    // Optional Product URL bar for Marketing Ad
    let product_url_row = (sub == DesignSubType::Marketing).then(|| {
        row()
            .w_full()
            .px(10.0)
            .pt(8.0)
            .pb(4.0)
            .child(el().grow(1.0).child(glass_input(
                t,
                kit,
                "design-product-url-in",
                &s.studio.design_product_url,
                "Paste product https:// URL for automated ad hook & context…",
                Some(&ic::GLOBE),
                |st: &mut WatchmanState| &mut st.studio.design_product_url,
            )))
    });

    // Top row inside Design composer box:
    // Left: Reference Image / Sketch tiles (when not Audio)
    // Right: Compact `28×28` inline Voice Help Blob (never covering the Generate button!)
    let vh_orb = crate::shell::voice_help::composer_orb(
        s,
        t,
        kit,
        overlays,
        "settings/design",
        "design-voice-help-btn",
    );

    let ref_hint = match sub {
        DesignSubType::EditImage => "Add Source Image / Inpaint Mask",
        DesignSubType::Cinematic | DesignSubType::Marketing | DesignSubType::Viral => {
            "Add First Frame / Last Frame / Character Lock"
        }
        DesignSubType::Slides => "Add Brand Logo / Reference Deck / Outline",
        _ => "Add Character / Style Lock or Reference Image",
    };

    let composer_top_row = row()
        .key("design-inline-ref-strip")
        .w_full()
        .px(10.0)
        .pt(8.0)
        .pb(2.0)
        .gap(6.0)
        .items_start()
        .justify_between()
        .child(if !is_audio {
            row()
                .grow(1.0)
                .min_w(0.0)
                .gap(6.0)
                .center_y()
                .child(
                    el().key("design-add-ref-tile")
                        .role("button")
                        .label(ref_hint)
                        .help("Paste reference image from clipboard")
                        .size(40.0, 40.0)
                        .center()
                        .radius(8.0)
                        .fill(t.content.alpha(0.03))
                        .border(t.hair, t.content.alpha(0.24))
                        .border_dash(3.0, 3.0)
                        .hover(t.selection_subtle)
                        .on_press(|st: &mut WatchmanState| st.paste_design_ref_image_action())
                        .child(glass_icon(t, &ic::IMAGE, 16.0, t.content_muted)),
                )
                .children(s.studio.design_ref_images.iter().enumerate().map(|(ridx, rpath)| {
                    let preview = s.media_image(rpath).map(|img| {
                        el().size(40.0, 40.0)
                            .radius(8.0)
                            .clip_rounded(8.0)
                            .pixels_fit(img.pixels(), SurfaceFit::Fill)
                    });
                    el().key(format!("design-ref-thumb-{ridx}"))
                        .role("button")
                        .label(format!("Remove reference image {}", ridx + 1))
                        .help("Click to remove reference image")
                        .size(40.0, 40.0)
                        .center()
                        .radius(8.0)
                        .border(1.0, t.accent)
                        .on_press(move |st: &mut WatchmanState| {
                            st.remove_design_ref_image_action(ridx);
                        })
                        .children(preview)
                }))
                .child(
                    el().key("design-add-sketch-tile")
                        .role("button")
                        .label("Draw composition sketch")
                        .help("Draw a freehand composition sketch and attach it as a reference PNG")
                        .size(40.0, 40.0)
                        .center()
                        .radius(8.0)
                        .fill(t.content.alpha(0.03))
                        .border(t.hair, t.content.alpha(0.24))
                        .border_dash(3.0, 3.0)
                        .hover(t.selection_subtle)
                        .on_press(|st: &mut WatchmanState| st.open_design_sketch_action())
                        .child(glass_icon(t, &ic::PEN_LINE, 15.0, t.content_muted)),
                )
                .children((!compact).then(|| {
                    text(ref_hint)
                        .font(typo::small())
                        .color(t.content_faint)
                        .truncate()
                }))
        } else {
            el().grow(1.0).min_w(0.0)
        })
        .child(vh_orb);

    let editor = el().w_full().px(10.0).pt(4.0).pb(4.0).child(glass_textarea(
        kit,
        &s.studio.design_prompt,
        sub.placeholder(),
        2,
        5,
        |st: &mut WatchmanState| &mut st.studio.design_prompt,
        |st: &mut WatchmanState, ev, _| {
            if ev.key == Key::Enter && !ev.mods.shift {
                st.generate_design_media_action();
                return true;
            }
            false
        },
    ));

    let toolbar = row()
        .w_full()
        .px(10.0)
        .pb(8.0)
        .pt(2.0)
        .center_y()
        .justify_between()
        .gap(6.0)
        .child(left_controls)
        .child(
            row()
                .shrink_by(0.0)
                .center_y()
                .gap(5.0)
                .child(icon_button(
                    t,
                    "design-autodirect-btn",
                    &ic::WAND_SPARKLES,
                    "Auto-Direct prompt with AI art direction",
                    26.0,
                    false,
                    false,
                    |st: &mut WatchmanState| st.studio_auto_direct_action(),
                ))
                .child(icon_button(
                    t,
                    "design-ask-agent-btn",
                    &ic::MESSAGE_SQUARE_PLUS,
                    "Ask Agent in Chat with this design brief",
                    26.0,
                    false,
                    false,
                    |st: &mut WatchmanState| st.studio_ask_agent_action(),
                ))
                .child(button(
                    t,
                    "design-generate-btn",
                    if very_compact {
                        ""
                    } else if s.studio.design_busy {
                        "Generating…"
                    } else {
                        "Generate"
                    },
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::SPARKLES),
                    None,
                    Some("Generate with the selected Design Studio model"),
                    |st: &mut WatchmanState| st.generate_design_media_action(),
                )),
        );

    col()
        .key("design-studio-composer")
        .w_full()
        .min_w(0.0)
        .items_center()
        .px(if compact { 10.0 } else { 24.0 })
        .pb(14.0)
        .pt(4.0)
        .child(
            el().w_full().max_w(860.0).child(glass_box(
                t,
                12.0,
                col()
                    .w_full()
                    .children(product_url_row)
                    .child(composer_top_row)
                    .child(editor)
                    .child(toolbar),
            )),
        )
}

/// Interactive freehand composition sketch modal (`DrawCanvasModal.tsx` 1:1 -> PNG ref attachment).
fn sketch_modal(s: &WatchmanState, t: &WatchmanTheme) -> El {
    const SKETCH_W: f32 = 560.0;
    const SKETCH_H: f32 = 340.0;
    let mut shape = Shape::new();
    for stroke in &s.studio.design_sketch_strokes {
        if stroke.len() >= 2 {
            shape = shape.stroke_with(stroke.clone(), false, 3.0, LineCap::Round, t.content);
        } else if let Some(&[x, y]) = stroke.first() {
            shape = shape.stroke_with(vec![[x, y], [x + 1.0, y + 1.0]], false, 3.0, LineCap::Round, t.content);
        }
    }
    let stage = el()
        .key("design-sketch-canvas")
        .w(SKETCH_W)
        .h(SKETCH_H)
        .radius(10.0)
        .clip_rounded(10.0)
        .fill(t.canvas_bg)
        .border(1.0, t.stroke)
        .on_drag(|st: &mut WatchmanState, drag, _| {
            let pt = [drag.x.clamp(0.0, SKETCH_W), drag.y.clamp(0.0, SKETCH_H)];
            match drag.phase {
                Phase::Down => st.studio.design_sketch_strokes.push(vec![pt]),
                Phase::Move => {
                    if let Some(last) = st.studio.design_sketch_strokes.last_mut() {
                        last.push(pt);
                    }
                }
                _ => {}
            }
        })
        .child(canvas(shape).size(SKETCH_W, SKETCH_H));

    let body = col()
        .w_full()
        .gap(10.0)
        .child(stage)
        .child(
            row()
                .w_full()
                .justify_between()
                .center_y()
                .child(
                    text(format!("{} stroke(s) drawn", s.studio.design_sketch_strokes.len()))
                        .font(typo::small())
                        .color(t.content_muted),
                )
                .child(
                    row()
                        .gap(6.0)
                        .child(button(
                            t,
                            "design-sketch-undo",
                            "Undo",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| st.undo_design_sketch_action(),
                        ))
                        .child(button(
                            t,
                            "design-sketch-clear",
                            "Clear",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            Some(&ic::TRASH2),
                            None,
                            None,
                            |st: &mut WatchmanState| st.clear_design_sketch_action(),
                        )),
                ),
        );

    let footer = row()
        .w_full()
        .justify_end()
        .gap(8.0)
        .child(button(
            t,
            "design-sketch-cancel",
            "Cancel",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.studio.design_sketch_open = false,
        ))
        .child(button(
            t,
            "design-sketch-attach",
            "Attach as Reference PNG",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::CHECK),
            None,
            None,
            |st: &mut WatchmanState| st.save_design_sketch_as_ref_action(),
        ));

    glass_modal(
        "design-sketch-modal",
        t,
        "Composition Sketch",
        Some("Draw a rough layout to attach as a reference image for generation."),
        608.0,
        body,
        Some(footer),
        |st: &mut WatchmanState| st.studio.design_sketch_open = false,
    )
}
