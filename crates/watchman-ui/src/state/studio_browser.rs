//! Reactive state & HTTP actions for Phase 5:
//! - Full Chat Studio (Assistant Modes, thread search, link previews, research inline)
//! - Multi-Tab HTTP Browser (`inbrowse :9187` + `inagent` dork search + device presets)
//! - Design Studio (live Image/Video/Voice models + generation) & Pure-Rust GPU Whiteboard

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{InbrowseSnapshot, LinkPreview, WhiteboardVisualCard};
use watchman_kit::NoticeKind;

use super::WatchmanState;
use crate::pages::chat::dot_field::DotFieldSim;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ChatAssistantMode {
    #[default]
    Chat,
    Research,
    ComputerUse,
    Docs,
}

impl ChatAssistantMode {
    pub const ALL: [ChatAssistantMode; 4] = [
        ChatAssistantMode::Chat,
        ChatAssistantMode::Research,
        ChatAssistantMode::ComputerUse,
        ChatAssistantMode::Docs,
    ];

    pub fn label(self) -> &'static str {
        match self {
            ChatAssistantMode::Chat => "Chat",
            ChatAssistantMode::Research => "Research",
            ChatAssistantMode::ComputerUse => "Computer Use",
            ChatAssistantMode::Docs => "Docs & Links",
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct BrowserTabEntry {
    pub id: String,
    pub title: String,
    pub url: String,
    pub snapshot: Option<InbrowseSnapshot>,
    pub error: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DesignCategory {
    #[default]
    Image,
    Video,
    Other,
}

impl DesignCategory {
    pub const ALL: [DesignCategory; 3] = [
        DesignCategory::Image,
        DesignCategory::Video,
        DesignCategory::Other,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::Image => "Image",
            Self::Video => "Video",
            Self::Other => "Other",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DesignSubType {
    Mascot,
    #[default]
    CreateImage,
    Character,
    Influencer,
    EditImage,
    Cinematic,
    Marketing,
    Viral,
    Model3D,
    Audio,
    Slides,
    Whiteboard,
}

impl DesignSubType {
    pub fn for_category(cat: DesignCategory) -> &'static [DesignSubType] {
        match cat {
            DesignCategory::Image => &[
                Self::Mascot,
                Self::CreateImage,
                Self::Character,
                Self::Influencer,
                Self::EditImage,
            ],
            DesignCategory::Video => &[Self::Cinematic, Self::Marketing, Self::Viral],
            DesignCategory::Other => &[Self::Model3D, Self::Audio, Self::Slides],
        }
    }

    pub fn category(self) -> DesignCategory {
        match self {
            Self::Mascot | Self::CreateImage | Self::Character | Self::Influencer | Self::EditImage => {
                DesignCategory::Image
            }
            Self::Cinematic | Self::Marketing | Self::Viral => DesignCategory::Video,
            Self::Model3D | Self::Audio | Self::Slides | Self::Whiteboard => DesignCategory::Other,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Mascot => "Mascot",
            Self::CreateImage => "Create Image",
            Self::Character => "Character",
            Self::Influencer => "Influencer",
            Self::EditImage => "Edit Image",
            Self::Cinematic => "Cinematic",
            Self::Marketing => "Marketing Ad",
            Self::Viral => "Viral Short",
            Self::Model3D => "3D Model",
            Self::Audio => "Audio",
            Self::Slides => "PPT / Slides",
            Self::Whiteboard => "Whiteboard",
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::Mascot => "Brand mascots, icons, and expressive character figures.",
            Self::CreateImage => "Photorealistic, editorial, illustrative, and product imagery.",
            Self::Character => "Consistent character sheets, turnarounds, and portraits.",
            Self::Influencer => "Virtual persona photography with consistent face and lifestyle sets.",
            Self::EditImage => "Upscale, inpaint masked regions, swap characters, or restyle an image.",
            Self::Cinematic => "Film-grade shots with directed camera motion and keyframe control.",
            Self::Marketing => "Product showcase spots with URL context, hero motion, and clean framing.",
            Self::Viral => "Fast-paced vertical shorts engineered for immediate visual retention.",
            Self::Model3D => "Interactive textured .glb meshes ready for web, games, and scenes.",
            Self::Audio => "Original songs, natural voiceovers, voice cloning, translation, and transcription.",
            Self::Slides => "Pitch decks, product presentations, storyboards, and visual slide layouts.",
            Self::Whiteboard => "Freehand GPU sketchpad with sticky notes, boxes, and connectors.",
        }
    }

    pub fn placeholder(self) -> &'static str {
        match self {
            Self::Mascot => "Describe your mascot character, expression, pose, and props…",
            Self::CreateImage => "Describe the scene, subject, lighting, and framing…",
            Self::Character => "Describe character traits, wardrobe, expression, and angle…",
            Self::Influencer => "Describe persona setting, outfit, camera angle, and mood…",
            Self::EditImage => "Describe the edit, replacement detail, or target style…",
            Self::Cinematic => "Describe the shot action, camera movement, lighting, and atmosphere…",
            Self::Marketing => "Describe the product hook, hero shot, and callout angle…",
            Self::Viral => "Describe the opening hook, subject motion, and visual twist…",
            Self::Model3D => "Describe the 3D object, silhouette, surface materials, and topology…",
            Self::Audio => "Describe the track mood, instrumentation, or voiceover script…",
            Self::Slides => "Describe your presentation topic, audience, key sections, and visual tone…",
            Self::Whiteboard => "Label for next sticky note, box, or header…",
        }
    }

    pub fn default_aspect(self) -> &'static str {
        match self {
            Self::Mascot | Self::Model3D | Self::Audio => "1:1",
            Self::CreateImage | Self::Character => "3:4",
            Self::Influencer => "4:5",
            Self::EditImage => "auto",
            Self::Cinematic | Self::Slides => "16:9",
            Self::Marketing | Self::Viral => "9:16",
            Self::Whiteboard => "16:9",
        }
    }

    pub fn modality(self) -> DesignModality {
        match self {
            Self::Cinematic | Self::Marketing | Self::Viral => DesignModality::Video,
            Self::Audio => DesignModality::Voice,
            _ => DesignModality::Image,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DesignPopover {
    Model,
    AspectRatio,
    Operation,
    Camera,
    Duration,
    Resolution,
    Preset,
    Styles,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DesignMode {
    #[default]
    MediaStudio,
    Whiteboard,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DesignModality {
    #[default]
    Image,
    Video,
    Voice,
}

impl DesignModality {
    pub const ALL: [DesignModality; 3] = [
        DesignModality::Image,
        DesignModality::Video,
        DesignModality::Voice,
    ];

    pub fn label(self) -> &'static str {
        match self {
            DesignModality::Image => "Image",
            DesignModality::Video => "Video",
            DesignModality::Voice => "Voice",
        }
    }

    pub fn api_key(self) -> &'static str {
        match self {
            DesignModality::Image => "image",
            DesignModality::Video => "video",
            DesignModality::Voice => "voice",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DesignAssetCard {
    pub id: String,
    pub modality: &'static str,
    pub model: String,
    pub prompt: String,
    pub aspect: &'static str,
    pub style: &'static str,
    pub output_ref: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum WhiteboardKind {
    #[default]
    Sticky,
    Box,
    Header,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WhiteboardItem {
    pub id: String,
    pub kind: WhiteboardKind,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub text: String,
    pub color_idx: usize,
}

pub struct StudioBrowserState {
    // Chat Studio
    pub chat_search: TextEdit,
    pub chat_mode: ChatAssistantMode,
    pub chat_cu_confirmed: bool,
    pub chat_link_url: TextEdit,
    pub chat_link_preview: Option<LinkPreview>,
    // Multi-tab HTTP Browser (`Page::Network`)
    pub browser_tabs: Vec<BrowserTabEntry>,
    pub active_browser_tab: usize,
    pub browser_device: &'static str,
    pub dork_query: TextEdit,
    pub dork_result: Option<String>,
    pub dork_busy: bool,
    // Design Studio & Whiteboard (`Page::Design` — 1:1 `DesignView.tsx` + `DesignComingSoon.tsx`)
    pub design_mode: DesignMode,
    pub design_category: DesignCategory,
    pub design_sub_type: DesignSubType,
    pub design_modality: DesignModality,
    pub design_search: TextEdit,
    pub design_prompt: TextEdit,
    pub design_product_url: TextEdit,
    pub design_aspect: &'static str,
    pub design_style: &'static str,
    pub design_preset: Option<&'static str>,
    pub design_mascot_style: &'static str,
    pub design_edit_op: &'static str,
    pub design_audio_op: &'static str,
    pub design_camera: &'static str,
    pub design_duration: &'static str,
    pub design_resolution: &'static str,
    pub design_poly_count: &'static str,
    pub design_slide_count: &'static str,
    pub design_pbr_textures: bool,
    pub design_model: String,
    pub design_popover: Option<DesignPopover>,
    pub design_coming_soon_action: Option<String>,
    pub design_coming_soon_dots: Option<DotFieldSim>,
    pub design_busy: bool,
    pub design_auto_direct_busy: bool,
    pub design_auto_direct_gen: u64,
    pub design_ref_paste_busy: bool,
    pub design_gallery: Vec<DesignAssetCard>,
    pub design_ref_images: Vec<String>,
    pub design_sketch_open: bool,
    pub design_sketch_strokes: Vec<Vec<[f32; 2]>>,
    // Whiteboard
    pub wb_items: Vec<WhiteboardItem>,
    pub wb_visual_cards: Vec<WhiteboardVisualCard>,
    pub wb_live_board_url: Option<String>,
    pub wb_ai_prompt: TextEdit,
    pub wb_busy: bool,
    pub wb_selected: Option<String>,
    pub wb_input: TextEdit,
    pub wb_zoom: f32,
    pub wb_pan_x: f32,
    pub wb_pan_y: f32,
    pub wb_draw_mode: bool,
    pub wb_strokes: Vec<Vec<[f32; 2]>>,
    pub wb_undo: Vec<Vec<WhiteboardItem>>,
    pub wb_next_id: usize,
}

impl Default for StudioBrowserState {
    fn default() -> Self {
        Self {
            chat_search: TextEdit::new(""),
            chat_mode: ChatAssistantMode::Chat,
            chat_cu_confirmed: false,
            chat_link_url: TextEdit::new(""),
            chat_link_preview: None,
            browser_tabs: vec![BrowserTabEntry {
                id: "btab-1".into(),
                title: "Start".into(),
                url: String::new(),
                snapshot: None,
                error: None,
            }],
            active_browser_tab: 0,
            browser_device: "desktop",
            dork_query: TextEdit::new(""),
            dork_result: None,
            dork_busy: false,
            design_mode: DesignMode::MediaStudio,
            design_category: DesignCategory::Image,
            design_sub_type: DesignSubType::CreateImage,
            design_modality: DesignModality::Image,
            design_search: TextEdit::new(""),
            design_prompt: TextEdit::new(""),
            design_product_url: TextEdit::new(""),
            design_aspect: "3:4",
            design_style: "Editorial",
            design_preset: None,
            design_mascot_style: "3D Vinyl",
            design_edit_op: "Upscale",
            design_audio_op: "Song",
            design_camera: "Static",
            design_duration: "5s",
            design_resolution: "1080p",
            design_poly_count: "Medium Poly",
            design_slide_count: "10 slides",
            design_pbr_textures: true,
            design_model: "auto".into(),
            design_popover: None,
            design_coming_soon_action: None,
            design_coming_soon_dots: None,
            design_busy: false,
            design_auto_direct_busy: false,
            design_auto_direct_gen: 0,
            design_ref_paste_busy: false,
            design_gallery: Vec::new(),
            design_ref_images: Vec::new(),
            design_sketch_open: false,
            design_sketch_strokes: Vec::new(),
            wb_items: Vec::new(),
            wb_visual_cards: Vec::new(),
            wb_live_board_url: None,
            wb_ai_prompt: TextEdit::new(""),
            wb_busy: false,
            wb_selected: None,
            wb_input: TextEdit::new(""),
            wb_zoom: 1.0,
            wb_pan_x: 0.0,
            wb_pan_y: 0.0,
            wb_draw_mode: false,
            wb_strokes: Vec::new(),
            wb_undo: Vec::new(),
            wb_next_id: 1,
        }
    }
}

impl WatchmanState {
    pub fn fetch_chat_link_preview_action(&mut self) {
        let url = self.studio.chat_link_url.text.trim().to_string();
        if url.is_empty() {
            return;
        }
        match watchman_engine::fetch_link_preview(&url) {
            Ok(prev) => {
                self.studio.chat_link_preview = Some(prev);
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Link preview blocked/failed",
                Some(e),
                Some("chat"),
            ),
        }
    }

    pub fn new_browser_tab(&mut self) {
        let idx = self.studio.browser_tabs.len() + 1;
        self.studio.browser_tabs.push(BrowserTabEntry {
            id: format!("btab-{idx}"),
            title: format!("Tab {idx}"),
            url: String::new(),
            snapshot: None,
            error: None,
        });
        self.studio.active_browser_tab = self.studio.browser_tabs.len() - 1;
        self.host.browser_url_input = TextEdit::new("");
        self.host.browser_snapshot = None;
        self.host.browser_error = None;
    }

    pub fn select_browser_tab(&mut self, idx: usize) {
        if let Some(tab) = self.studio.browser_tabs.get(idx).cloned() {
            self.studio.active_browser_tab = idx;
            self.host.browser_url_input = TextEdit::new(&tab.url);
            self.host.browser_snapshot = tab.snapshot;
            self.host.browser_error = tab.error;
        }
    }

    pub fn close_browser_tab(&mut self, idx: usize) {
        if self.studio.browser_tabs.len() <= 1 {
            return;
        }
        self.studio.browser_tabs.remove(idx);
        let next = idx.min(self.studio.browser_tabs.len() - 1);
        self.select_browser_tab(next);
    }

    pub fn remove_site_rule(&mut self, pattern: String) {
        let mut store = watchman_engine::load_site_rules();
        store.rules.retain(|r| r.pattern != pattern);
        if watchman_engine::save_site_rules(&store).is_ok() {
            self.host.site_rules = store.rules;
            self.push_notice(NoticeKind::Info, "Site rule removed", Some(pattern), Some("inbrowse"));
        }
    }

    pub fn run_inbrowse_dork_action(&mut self) {
        let q = self.studio.dork_query.text.trim().to_string();
        if q.is_empty() || self.studio.dork_busy {
            return;
        }
        self.studio.dork_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.studio.dork_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::inbrowse_dork_text(&q, 12);
            handle.update(move |s, _| {
                s.studio.dork_busy = false;
                match res {
                    Ok(txt) => s.studio.dork_result = Some(txt),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Incord Search failed",
                        Some(e),
                        Some("inbrowse"),
                    ),
                }
            });
        });
    }

    pub fn generate_design_media_action(&mut self) {
        if self.studio.design_busy {
            return;
        }
        let prompt = self.studio.design_prompt.text.trim().to_string();
        if prompt.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Prompt required",
                Some("Describe the image, video, or voice clip to generate.".into()),
                Some("design"),
            );
            return;
        }
        let modality = self.studio.design_modality;
        let aspect = self.studio.design_aspect;
        let style = self.studio.design_style;
        let model = if self.studio.design_model.is_empty() {
            self.providers
                .snapshot
                .api_pool
                .as_ref()
                .and_then(|pool| {
                    pool.providers
                        .iter()
                        .flat_map(|p| p.models.iter())
                        .find(|m| match modality {
                            DesignModality::Image => {
                                m.modality == watchman_engine::ApiModelModality::Image
                            }
                            DesignModality::Video => {
                                m.modality == watchman_engine::ApiModelModality::Video
                            }
                            DesignModality::Voice => {
                                m.modality == watchman_engine::ApiModelModality::Voice
                            }
                        })
                })
                .map(|m| m.id.clone())
                .unwrap_or_else(|| "default".into())
        } else {
            self.studio.design_model.clone()
        };

        self.studio.design_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.studio.design_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::studio_generate_prompt(
                modality.api_key(),
                &model,
                &prompt,
                aspect,
                style,
            )
            .map(|raw_ref| {
                let resolved = if raw_ref.starts_with("http://")
                    || raw_ref.starts_with("https://")
                    || raw_ref.starts_with("data:")
                    || std::path::Path::new(&raw_ref).is_file()
                {
                    raw_ref
                } else {
                    watchman_engine::resolve_studio_file_url(&raw_ref)
                };
                watchman_engine::cache_studio_media_preview(&resolved).unwrap_or(resolved)
            });
            handle.update(move |s, _| {
                s.studio.design_busy = false;
                match res {
                    Ok(output_ref) => {
                        s.ensure_media_image(&output_ref);
                        let id = format!("asset-{}", watchman_engine::current_unix_ms());
                        s.studio.design_gallery.insert(
                            0,
                            DesignAssetCard {
                                id,
                                modality: modality.label(),
                                model,
                                prompt,
                                aspect,
                                style,
                                output_ref,
                            },
                        );
                        s.studio.design_auto_direct_gen =
                            s.studio.design_auto_direct_gen.wrapping_add(1);
                        s.studio.design_prompt = TextEdit::new("");
                        s.push_notice(
                            NoticeKind::Success,
                            "Studio generation submitted",
                            None,
                            Some("design"),
                        );
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Studio generation failed",
                        Some(e),
                        Some("design"),
                    ),
                }
            });
        });
    }

    pub fn wb_add_item(&mut self, kind: WhiteboardKind) {
        let label = self.studio.wb_input.text.trim().to_string();
        let text = if label.is_empty() {
            match kind {
                WhiteboardKind::Sticky => "New idea".into(),
                WhiteboardKind::Box => "Component".into(),
                WhiteboardKind::Header => "Section".into(),
            }
        } else {
            label
        };
        self.studio.wb_undo.push(self.studio.wb_items.clone());
        let id = format!("wb-{}", self.studio.wb_next_id);
        self.studio.wb_next_id += 1;
        let idx = self.studio.wb_items.len();
        let col = (idx % 4) as f32;
        let row = (idx / 4) as f32;
        let (w, h) = match kind {
            WhiteboardKind::Sticky => (150.0, 96.0),
            WhiteboardKind::Box => (168.0, 68.0),
            WhiteboardKind::Header => (210.0, 42.0),
        };
        self.studio.wb_items.push(WhiteboardItem {
            id: id.clone(),
            kind,
            x: 34.0 + col * 185.0,
            y: 32.0 + row * 124.0,
            w,
            h,
            text,
            color_idx: idx % 4,
        });
        self.studio.wb_selected = Some(id);
        self.studio.wb_input = TextEdit::new("");
    }

    pub fn wb_undo_action(&mut self) {
        if let Some(prev) = self.studio.wb_undo.pop() {
            self.studio.wb_items = prev;
        }
    }

    pub fn wb_clear_action(&mut self) {
        if !self.studio.wb_items.is_empty()
            || !self.studio.wb_strokes.is_empty()
            || !self.studio.wb_visual_cards.is_empty()
        {
            self.studio.wb_undo.push(self.studio.wb_items.clone());
            self.studio.wb_items.clear();
            self.studio.wb_strokes.clear();
            self.studio.wb_visual_cards.clear();
            self.studio.wb_selected = None;
        }
    }

    pub fn wb_open_live_board_tab(&mut self) {
        if let Some(url) = self.studio.wb_live_board_url.clone() {
            self.open_or_reuse_board_tab(url);
        } else {
            self.push_notice(
                NoticeKind::Info,
                "No live Whiteboard server open yet",
                Some("Draw on the board from Chat or click AI Draw to start the live board.".into()),
                Some("whiteboard"),
            );
        }
    }

    /// Sends a natural-language drawing request directly to AI with the Whiteboard HTTP API
    /// protocol, executes every returned ```` ```whiteboard ```` block via `inmem`, renders the
    /// native GPU visual cards right here, and opens/reuses the live `wm=1` Board tab if available.
    pub fn wb_run_ai_prompt(&mut self) {
        let prompt = self.studio.wb_ai_prompt.text.trim().to_string();
        if prompt.is_empty() || self.studio.wb_busy {
            return;
        }
        self.studio.wb_busy = true;
        let agent = self.uma_effective_agent();
        let raw_model = self.uma_effective_model();
        let model = self.resolved_dispatch_model(&agent, &raw_model);
        let use_incode = watchman_engine::should_use_incode_chat(&agent, &model);
        let norm_agent = Self::normalize_provider_id(&agent);
        let account_id = self.active_account_id_for(&norm_agent);
        let cwd = self.active_workspace_cwd();
        let Some(handle) = self.app_handle.clone() else {
            self.studio.wb_busy = false;
            return;
        };
        let full_prompt = format!(
            "{}\n\n{}\n\nUser request:\n{prompt}",
            watchman_engine::whiteboard_mode_instructions(),
            watchman_engine::whiteboard_api_protocol_hint(true)
        );
        std::thread::spawn(move || {
            let reply_res = if use_incode {
                watchman_engine::send_engine_chat(
                    &agent,
                    &model,
                    &[("user".into(), full_prompt)],
                )
                .map(|r| r.text)
            } else {
                let req = watchman_engine::HarnessTurnRequest {
                    session_id: format!("wb-{}", watchman_engine::current_unix_ms()),
                    agent,
                    model,
                    effort: None,
                    account_id,
                    cwd,
                    prompt: full_prompt,
                    memory_block: None,
                    proxy_level: 1,
                    planning: false,
                    provider_session_id: None,
                    skip_memory_record: false,
                };
                watchman_engine::run_harness_turn(&req, |_| {}).map(|r| r.text)
            };
            let exec_res = reply_res.map(|reply| {
                let (calls, _clean) = watchman_engine::extract_whiteboard_calls(&reply);
                let run = watchman_engine::run_whiteboard_calls(&calls);
                (calls.len(), run)
            });
            handle.update(move |s, _| {
                s.studio.wb_busy = false;
                match exec_res {
                    Ok((count, run)) => {
                        s.studio.wb_ai_prompt = TextEdit::new("");
                        if !run.visual_cards.is_empty() {
                            s.studio.wb_visual_cards = run.visual_cards;
                        }
                        if let Some(url) = run.board_url {
                            s.open_or_reuse_board_tab(url);
                        }
                        if count == 0 {
                            s.push_notice(
                                NoticeKind::Info,
                                "Whiteboard AI finished",
                                Some("No structured whiteboard blocks were emitted in that reply.".into()),
                                Some("whiteboard"),
                            );
                        } else {
                            s.push_notice(
                                NoticeKind::Success,
                                format!("Whiteboard updated ({count} call(s))"),
                                (!run.failed.is_empty()).then(|| {
                                    format!(
                                        "{} live server call(s) offline — rendered natively on GPU",
                                        run.failed.len()
                                    )
                                }),
                                Some("whiteboard"),
                            );
                        }
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Whiteboard AI request failed",
                        Some(e),
                        Some("whiteboard"),
                    ),
                }
            });
        });
    }

    /// Auto-Directs the current Design Studio prompt using style/preset/aspect metadata and the active AI model.
    pub fn studio_auto_direct_action(&mut self) {
        let raw = self.studio.design_prompt.text.trim().to_string();
        if raw.is_empty() {
            self.push_notice(
                NoticeKind::Info,
                "Write a short idea first",
                Some("Enter a rough concept, then click Auto-Direct to expand it into a production prompt.".into()),
                Some("design"),
            );
            return;
        }
        if self.studio.design_auto_direct_busy {
            return;
        }
        let sub = self.studio.design_sub_type.label();
        let aspect = self.studio.design_aspect;
        let style = self.studio.design_style;
        let preset = self.studio.design_preset.unwrap_or("Balanced Studio");
        let refs_note = if self.studio.design_ref_images.is_empty() {
            String::new()
        } else {
            format!(" ({} reference image(s) attached)", self.studio.design_ref_images.len())
        };
        let directed_local = format!(
            "{raw} — {sub}, {style}, {preset} lighting, aspect {aspect}{refs_note}, crisp composition, high detail"
        );
        self.studio.design_coming_soon_action = None;
        let Some(handle) = self.app_handle.clone() else {
            self.studio.design_prompt = TextEdit::new(&directed_local);
            return;
        };
        self.studio.design_auto_direct_busy = true;
        self.studio.design_auto_direct_gen = self.studio.design_auto_direct_gen.wrapping_add(1);
        let req_gen = self.studio.design_auto_direct_gen;
        let prompt_snapshot = raw.clone();
        let agent = self.uma_effective_agent();
        let raw_model = self.uma_effective_model();
        let model = self.resolved_dispatch_model(&agent, &raw_model);
        let prompt = format!(
            "Rewrite this {sub} creative brief into one concise, production-ready generation prompt \
             (max 70 words, no markdown fences or preamble). Style: {style}, Preset: {preset}, Aspect: {aspect}{refs_note}.\n\nIdea: {raw}"
        );
        std::thread::spawn(move || {
            let expanded = watchman_engine::send_engine_chat(
                &agent,
                &model,
                &[("user".into(), prompt)],
            )
            .ok()
            .map(|r| r.text.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(directed_local);
            handle.update(move |s, _| {
                s.studio.design_auto_direct_busy = false;
                if s.studio.design_auto_direct_gen != req_gen
                    || s.studio.design_prompt.text.trim() != prompt_snapshot
                {
                    return;
                }
                s.studio.design_prompt = TextEdit::new(&expanded);
                s.push_notice(
                    NoticeKind::Success,
                    "Prompt auto-directed",
                    Some(format!("{sub} · {style}")),
                    Some("design"),
                );
            });
        });
    }

    /// Hands off the active Design Studio brief directly to UMA Chat so the assistant can brainstorm or plan assets.
    pub fn studio_ask_agent_action(&mut self) {
        let sub = self.studio.design_sub_type.label();
        let idea = self.studio.design_prompt.text.trim();
        let refs_tail = if self.studio.design_ref_images.is_empty() {
            String::new()
        } else {
            format!(
                "\nReference images attached: {}",
                self.studio.design_ref_images.join(", ")
            )
        };
        let brief = if idea.is_empty() {
            format!(
                "Help me art-direct a {sub} piece (style: {}, aspect: {}). Ask 2 quick questions or propose 3 concrete concepts.{refs_tail}",
                self.studio.design_style, self.studio.design_aspect
            )
        } else {
            format!(
                "Help me refine this {sub} concept (style: {}, aspect: {}):\n{}{refs_tail}",
                self.studio.design_style, self.studio.design_aspect, idea
            )
        };
        self.studio.design_coming_soon_action = None;
        self.chat_input = TextEdit::new(&brief);
        self.navigate(super::Page::Chat);
    }

    /// Attaches a clipboard PNG image as a Design Studio reference image (`GAP-P2-02`).
    pub fn paste_design_ref_image_action(&mut self) {
        if self.studio.design_ref_paste_busy {
            return;
        }
        if self.studio.design_ref_images.len() >= 6 {
            self.push_notice(
                NoticeKind::Warning,
                "Reference limit reached",
                Some("Remove one of the 6 reference images first.".into()),
                Some("design"),
            );
            return;
        }
        static DESIGN_REF_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let save_png = || -> Result<Option<String>, String> {
            let Some(bytes) = watchman_engine::read_clipboard_image_png()? else {
                return Ok(None);
            };
            if bytes.is_empty() {
                return Ok(None);
            }
            let dir = watchman_engine::watchman_data_dir()
                .unwrap_or_else(std::env::temp_dir)
                .join("design-refs");
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let ts = watchman_engine::current_unix_ms();
            let seq = DESIGN_REF_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let out = dir.join(format!("ref-{ts}-{seq}.png"));
            std::fs::write(&out, bytes).map_err(|e| e.to_string())?;
            Ok(Some(out.display().to_string()))
        };
        let attach = |s: &mut WatchmanState, path: String| {
            if s.studio.design_ref_images.len() < 6 {
                s.ensure_media_image(&path);
                s.studio.design_ref_images.push(path.clone());
                s.studio.design_coming_soon_action = None;
                s.push_notice(
                    NoticeKind::Success,
                    "Reference image attached",
                    Some(path),
                    Some("design"),
                );
            } else {
                let _ = std::fs::remove_file(&path);
                s.push_notice(
                    NoticeKind::Warning,
                    "Reference limit reached",
                    Some("Remove one of the 6 reference images first.".into()),
                    Some("design"),
                );
            }
        };
        if let Some(handle) = self.app_handle.clone() {
            self.studio.design_ref_paste_busy = true;
            let _ = rune::task::spawn("watchman-design-ref-clip", move || {
                let res = save_png();
                handle.update_if(move |s, _| {
                    s.studio.design_ref_paste_busy = false;
                    match res {
                        Ok(Some(path)) => attach(s, path),
                        Ok(None) => s.push_notice(
                            NoticeKind::Info,
                            "No image on clipboard",
                            Some("Copy a reference image first, then click Add Reference.".into()),
                            Some("design"),
                        ),
                        Err(e) => s.push_notice(
                            NoticeKind::Error,
                            "Could not read clipboard image",
                            Some(e),
                            Some("design"),
                        ),
                    }
                    true
                });
            });
            return;
        }
        match save_png() {
            Ok(Some(path)) => attach(self, path),
            Ok(None) => self.push_notice(
                NoticeKind::Info,
                "No image on clipboard",
                Some("Copy a reference image first, then click Add Reference.".into()),
                Some("design"),
            ),
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Could not read clipboard image",
                Some(e),
                Some("design"),
            ),
        }
    }

    pub fn remove_design_ref_image_action(&mut self, idx: usize) {
        if idx < self.studio.design_ref_images.len() {
            self.studio.design_ref_images.remove(idx);
        }
    }

    pub fn open_design_sketch_action(&mut self) {
        self.studio.design_popover = None;
        self.studio.design_coming_soon_action = None;
        self.studio.design_sketch_open = true;
    }

    pub fn undo_design_sketch_action(&mut self) {
        self.studio.design_sketch_strokes.pop();
    }

    pub fn clear_design_sketch_action(&mut self) {
        self.studio.design_sketch_strokes.clear();
    }

    pub fn save_design_sketch_as_ref_action(&mut self) {
        if self.studio.design_ref_images.len() >= 6 {
            self.push_notice(
                NoticeKind::Warning,
                "Reference limit reached",
                Some("Remove one of the 6 reference images first.".into()),
                Some("design"),
            );
            return;
        }
        let png = match watchman_engine::rasterize_sketch_png(
            560,
            340,
            &self.studio.design_sketch_strokes,
        ) {
            Ok(bytes) => bytes,
            Err(e) => {
                self.push_notice(NoticeKind::Warning, "Sketch empty", Some(e), Some("design"));
                return;
            }
        };
        static SKETCH_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let dir = watchman_engine::watchman_data_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("design-refs");
        if let Err(e) = std::fs::create_dir_all(&dir) {
            self.push_notice(
                NoticeKind::Error,
                "Sketch save failed",
                Some(e.to_string()),
                Some("design"),
            );
            return;
        }
        let ts = watchman_engine::current_unix_ms();
        let seq = SKETCH_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let out = dir.join(format!("sketch-{ts}-{seq}.png"));
        if let Err(e) = std::fs::write(&out, png) {
            self.push_notice(
                NoticeKind::Error,
                "Sketch save failed",
                Some(e.to_string()),
                Some("design"),
            );
            return;
        }
        let path = out.display().to_string();
        self.ensure_media_image(&path);
        self.studio.design_ref_images.push(path.clone());
        self.studio.design_sketch_strokes.clear();
        self.studio.design_sketch_open = false;
        self.push_notice(
            NoticeKind::Success,
            "Sketch attached as reference",
            Some(path),
            Some("design"),
        );
    }

    pub fn select_design_history_card(&mut self, id: String) {
        if let Some(card) = self.studio.design_gallery.iter().find(|c| c.id == id).cloned() {
            if card.modality.eq_ignore_ascii_case("video") {
                self.studio.design_modality = DesignModality::Video;
                self.studio.design_category = DesignCategory::Video;
                if self.studio.design_sub_type.category() != DesignCategory::Video {
                    self.studio.design_sub_type = DesignSubType::Cinematic;
                }
            } else if card.modality.eq_ignore_ascii_case("voice") {
                self.studio.design_modality = DesignModality::Voice;
                self.studio.design_category = DesignCategory::Other;
                self.studio.design_sub_type = DesignSubType::Audio;
            } else {
                self.studio.design_modality = DesignModality::Image;
                self.studio.design_category = DesignCategory::Image;
                if self.studio.design_sub_type.category() != DesignCategory::Image {
                    self.studio.design_sub_type = DesignSubType::CreateImage;
                }
            }
            self.studio.design_mode = DesignMode::MediaStudio;
            self.studio.design_auto_direct_gen = self.studio.design_auto_direct_gen.wrapping_add(1);
            self.studio.design_prompt = TextEdit::new(&card.prompt);
            self.studio.design_aspect = card.aspect;
            self.studio.design_style = card.style;
            self.studio.design_model = card.model;
            self.studio.design_coming_soon_action = None;
        }
    }

    pub fn wb_export_to_note(&mut self) {
        if self.studio.wb_items.is_empty() && self.studio.wb_visual_cards.is_empty() {
            return;
        }
        let mut md = String::from("# Whiteboard Export\n\n");
        for item in &self.studio.wb_items {
            md.push_str(&format!("- **{:?}**: {}\n", item.kind, item.text));
        }
        for card in &self.studio.wb_visual_cards {
            md.push_str(&format!("\n## {} (`{}`)\n\n", card.title, card.tool));
            if !card.summary.is_empty() {
                md.push_str(&format!("> {}\n\n", card.summary));
            }
            for line in &card.lines {
                md.push_str(&format!("- {line}\n"));
            }
            for (lbl, val) in &card.values {
                md.push_str(&format!("- {lbl}: {val}\n"));
            }
        }
        match watchman_engine::save_note_full(
            None,
            "Whiteboard Snapshot",
            &md,
            false,
            "Design",
            &["whiteboard".into()],
            false,
        ) {
            Ok(_) => {
                self.host.notes = watchman_engine::load_notes();
                self.push_notice(
                    NoticeKind::Success,
                    "Whiteboard saved to Notes",
                    Some("Exported board items & AI visuals into Pages & Notes".into()),
                    Some("design"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Export failed",
                Some(e),
                Some("design"),
            ),
        }
    }
}
