//! Exact 1:1 port of Watchman's HSL tint, Windows Acrylic translucency, and
//! liquid-glass surface system (`src/styles/index.css`) into Rune GPU primitives.

#![forbid(unsafe_code)]

use rune::{BackdropBlur, Color, El, HelpLook, Shadow, WindowBackdrop, col};
use rune_kit::{Kit, PaletteFocus, PaletteSeed};

/// Built-in Watchman pet spritesheet (`Ravi`, 8×9 atlas of 192×208 WebP frames).
pub const RAVI_SPRITESHEET_WEBP: &[u8] = include_bytes!("../assets/sprites/ravi_spritesheet.webp");

/// Exact layout dimensions from Watchman's desktop shell.
pub mod dim {
    pub const TITLEBAR_H: f32 = 40.0;
    pub const FOOTER_H: f32 = 30.0;
    pub const COMPACT_RAIL_W: f32 = 48.0;
    pub const PROJECT_RAIL_W: f32 = 240.0;
    pub const WORKSPACE_SIDEBAR_W: f32 = 260.0;
    /// Global horizontal & vertical page bounds enforced by `watchman_kit::page_shell`.
    pub const PAGE_PAD_X: f32 = 24.0;
    pub const PAGE_PAD_Y: f32 = 18.0;
    pub const PAGE_GAP: f32 = 16.0;
    /// Universal corner radii — crisp rounded corners ONLY (NO full-capsule pills anywhere).
    pub const RADIUS_BADGE: f32 = 3.5;
    pub const RADIUS_CHIP: f32 = 5.0;
    pub const RADIUS_CARD: f32 = 12.0;
    /// Hard upper bound enforced across `watchman-kit` so pills can never be created.
    pub const MAX_CORNER_RADIUS: f32 = RADIUS_CARD;
    pub const ICON_SM: f32 = 14.0;
    pub const ICON_MD: f32 = 16.0;
    pub const ICON_LG: f32 = 20.0;
}

/// Curated Watchman accent presets; index 0 is Incord's default Clay (`#d97757`).
#[derive(Clone, Copy, Debug)]
pub struct AccentPreset {
    pub name: &'static str,
    pub hex: &'static str,
    pub rgb: [u8; 3],
}

pub const ACCENT_PRESETS: [AccentPreset; 7] = [
    AccentPreset { name: "Clay", hex: "#d97757", rgb: [0xd9, 0x77, 0x57] },
    AccentPreset { name: "Sage", hex: "#6fa37a", rgb: [0x6f, 0xa3, 0x7a] },
    AccentPreset { name: "Amber", hex: "#e8c547", rgb: [0xe8, 0xc5, 0x47] },
    AccentPreset { name: "Sky", hex: "#5b8def", rgb: [0x5b, 0x8d, 0xef] },
    AccentPreset { name: "Indigo", hex: "#7c73e6", rgb: [0x7c, 0x73, 0xe6] },
    AccentPreset { name: "Violet", hex: "#a772f2", rgb: [0xa7, 0x72, 0xf2] },
    AccentPreset { name: "Rose", hex: "#e06c88", rgb: [0xe0, 0x6c, 0x88] },
];

/// Live user appearance parameters matching Watchman's `SettingsAppearancePage.tsx`.
#[derive(Clone, Copy, Debug)]
pub struct AppearanceParams {
    pub dark: bool,
    pub accent_index: usize,
    /// `--theme-hue`: 0..=360 (default 250).
    pub hue: f32,
    /// `--theme-saturation`: 0..=35 (default 8).
    pub saturation: f32,
    /// `--theme-dark-lightness`: 0..=16 (default 8).
    pub dark_lightness: f32,
    /// `--sidebar-opacity` / `--glass-surface-opacity`: 0.40..=1.00 (default 0.78).
    pub sidebar_opacity: f32,
    /// Backdrop blur sigma in logical points: 0..=40 (default 18).
    pub blur_radius: f32,
    /// `glass-body`: translucent liquid-glass across entire window vs opaque.
    pub body_glass: bool,
    pub backdrop: WindowBackdrop,
    pub scale: f32,
}

impl Default for AppearanceParams {
    fn default() -> Self {
        Self {
            dark: true,
            accent_index: 0,
            hue: 250.0,
            saturation: 8.0,
            dark_lightness: 8.0,
            sidebar_opacity: 0.78,
            blur_radius: 18.0,
            body_glass: true,
            backdrop: WindowBackdrop::Acrylic,
            scale: 1.0,
        }
    }
}

pub fn srgb(r: u8, g: u8, b: u8) -> Color {
    Color::srgb_u8(r, g, b)
}

pub fn srgba(r: u8, g: u8, b: u8, a: f32) -> Color {
    Color::srgb_u8(r, g, b).alpha(a)
}

/// Convert CSS HSL (`h`: 0..360, `s`: 0..100, `l`: 0..100) into Rune `Color`.
pub fn hsl(h: f32, s: f32, l: f32) -> Color {
    let h = ((h % 360.0) + 360.0) % 360.0;
    let s = (s / 100.0).clamp(0.0, 1.0);
    let l = (l / 100.0).clamp(0.0, 1.0);
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = l - c * 0.5;
    let (r1, g1, b1) = match h {
        h if h < 60.0 => (c, x, 0.0),
        h if h < 120.0 => (x, c, 0.0),
        h if h < 180.0 => (0.0, c, x),
        h if h < 240.0 => (0.0, x, c),
        h if h < 300.0 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    Color::srgb_u8(
        ((r1 + m).clamp(0.0, 1.0) * 255.0).round() as u8,
        ((g1 + m).clamp(0.0, 1.0) * 255.0).round() as u8,
        ((b1 + m).clamp(0.0, 1.0) * 255.0).round() as u8,
    )
}

pub fn mix_srgb(a: Color, b: Color, t: f32) -> Color {
    let t = t.clamp(0.0, 1.0);
    Color {
        r: a.r + (b.r - a.r) * t,
        g: a.g + (b.g - a.g) * t,
        b: a.b + (b.b - a.b) * t,
        a: a.a + (b.a - a.a) * t,
    }
}

/// Complete resolved Watchman liquid-glass palette for one frame.
#[derive(Clone, Copy, Debug)]
pub struct WatchmanTheme {
    pub dark: bool,
    pub hair: f32,
    pub body_glass: bool,
    pub blur_sigma: f32,
    pub glass_opacity: f32,
    /// `--theme-base`: `hsl(hue, sat, lightness)`.
    pub base: Color,
    /// Outer window shell background (`--window-shell-alpha: 40%` over Acrylic when glass is active).
    pub window_bg: Color,
    /// Translucent glass ProjectRail surface (`sidebar-glass`).
    pub rail_bg: Color,
    /// Translucent secondary sidebar surface (Chat list, Inbox list, Workspace sidebar).
    pub sidebar_bg: Color,
    /// Main content surface (`body-glass`).
    pub canvas_bg: Color,
    /// Liquid-glass card fill (`--ui-control-bg` translucent with blur).
    pub card_bg: Color,
    /// Card hover surface (`--ui-control-bg-hover`).
    pub card_hover_bg: Color,
    /// Floating menu / dialog / composer glass surface (`--ui-menu-bg`).
    pub menu_bg: Color,
    pub composer_bg: Color,
    pub composer_border: Color,
    pub user_bubble_bg: Color,
    /// Control well / segmented tray recessed fill.
    pub tray_bg: Color,
    /// `--color-content`: `hsl(hue, sat, 92% | 18%)`.
    pub content: Color,
    pub content_secondary: Color,
    pub content_muted: Color,
    pub content_faint: Color,
    /// `--color-stroke` structural border.
    pub stroke: Color,
    pub stroke_strong: Color,
    /// `--ui-edge-top` luminous liquid-glass specular top rim.
    pub edge_top: Color,
    /// `--ui-edge-bottom` subtle recessed bottom edge.
    pub edge_bottom: Color,
    /// Vertical liquid-glass sheen tint.
    pub glass_sheen: Color,
    /// `--color-selection-*` strength ramp.
    pub selection_subtle: Color,
    pub selection: Color,
    pub selection_strong: Color,
    pub selection_hover: Color,
    /// `--color-accent`: default `#d97757`.
    pub accent: Color,
    /// `--color-logo`: 85% accent + 15% white (`#df8b70`).
    pub logo: Color,
    pub accent_fg: Color,
    /// Watchman matte sage green.
    pub sage: Color,
    /// `--color-skill`.
    pub skill: Color,
    pub danger: Color,
    pub scrim: Color,
    pub shadow: Color,
}

impl WatchmanTheme {
    /// Resolves the full Watchman GPU theme palette (dark/light glass surfaces, opaque menus,
    /// strokes, and accent tokens) from user appearance parameters.
    /// Topic: theme tokens
    pub fn resolve(p: AppearanceParams) -> Self {
        let preset = ACCENT_PRESETS[p.accent_index % ACCENT_PRESETS.len()];
        let accent = srgb(preset.rgb[0], preset.rgb[1], preset.rgb[2]);
        let logo = mix_srgb(accent, Color::WHITE, 0.15);
        let hair = (1.0 / p.scale.max(1.0)).max(0.5);
        let glass_alpha = p.sidebar_opacity.clamp(0.40, 1.0);
        let blur_sigma = if p.body_glass { p.blur_radius.clamp(0.0, 40.0) } else { 0.0 };

        if p.dark {
            let base = hsl(p.hue, p.saturation, p.dark_lightness.clamp(0.0, 16.0));
            let content = hsl(p.hue, p.saturation, 92.0);

            let (window_bg, rail_bg, sidebar_bg, canvas_bg) = if p.body_glass {
                // ONE single global background painted ONLY on `watchman-window`.
                // Every column (ProjectRail, WorkspaceSidebar, Inbox/Automations/Chat/Memory sidebars,
                // Main Pane, Titlebar, and UsageFooter) is `Color::TRANSPARENT` over `window_bg`,
                // making it mathematically impossible for any page or column to have a different background.
                let global_bg = base.alpha((glass_alpha * 0.78).clamp(0.32, 0.90));
                (
                    global_bg,
                    Color::TRANSPARENT,
                    Color::TRANSPARENT,
                    Color::TRANSPARENT,
                )
            } else {
                (
                    base,
                    Color::TRANSPARENT,
                    Color::TRANSPARENT,
                    Color::TRANSPARENT,
                )
            };

            let card_solid = mix_srgb(base, content, 0.04);
            let card_hover = mix_srgb(base, content, 0.08);
            // Keep floating menus, popovers, and right-click context menus crisp and opaque (never transparent bleed-through).
            let menu_bg = if p.body_glass {
                mix_srgb(base, content, 0.03).alpha(0.96)
            } else {
                mix_srgb(base, content, 0.03)
            };

            Self {
                dark: true,
                hair,
                body_glass: p.body_glass,
                blur_sigma,
                glass_opacity: glass_alpha,
                base,
                window_bg,
                rail_bg,
                sidebar_bg,
                canvas_bg,
                card_bg: if p.body_glass { Color::WHITE.alpha(0.025) } else { card_solid },
                card_hover_bg: if p.body_glass { Color::WHITE.alpha(0.055) } else { card_hover },
                menu_bg,
                composer_bg: if p.body_glass { Color::WHITE.alpha(0.025) } else { content.alpha(0.045) },
                composer_border: content.alpha(0.11),
                user_bubble_bg: content.alpha(0.08),
                tray_bg: if p.body_glass { Color::TRANSPARENT } else { content.alpha(0.04) },
                content,
                content_secondary: content.alpha(0.74),
                content_muted: content.alpha(0.52),
                content_faint: content.alpha(0.34),
                stroke: content.alpha(0.09),
                stroke_strong: content.alpha(0.16),
                edge_top: Color::WHITE.alpha(0.14),
                edge_bottom: Color::BLACK.alpha(0.32),
                glass_sheen: Color::WHITE.alpha(0.045),
                selection_subtle: content.alpha(0.07),
                selection: content.alpha(0.11),
                selection_strong: content.alpha(0.15),
                selection_hover: content.alpha(0.18),
                accent,
                logo,
                accent_fg: srgb(18, 18, 20),
                sage: srgb(111, 163, 122),
                skill: srgb(232, 197, 71),
                danger: srgb(224, 108, 117),
                scrim: Color::BLACK.alpha(0.45),
                shadow: Color::BLACK.alpha(0.42),
            }
        } else {
            let base = hsl(p.hue, p.saturation, 97.0);
            let content = hsl(p.hue, p.saturation, 18.0);
            let acrylic_ref = srgb(249, 249, 249);
            let _shell_composite = mix_srgb(acrylic_ref, base, 0.40);

            let (window_bg, rail_bg, sidebar_bg, canvas_bg) = if p.body_glass {
                let global_bg = Color::WHITE.alpha((glass_alpha * 0.76).clamp(0.34, 0.90));
                (
                    global_bg,
                    Color::TRANSPARENT,
                    Color::TRANSPARENT,
                    Color::TRANSPARENT,
                )
            } else {
                (
                    Color::WHITE,
                    Color::TRANSPARENT,
                    Color::TRANSPARENT,
                    Color::TRANSPARENT,
                )
            };

            let card_solid = mix_srgb(base, Color::WHITE, 0.65);
            let card_hover = mix_srgb(base, content, 0.045);

            Self {
                dark: false,
                hair,
                body_glass: p.body_glass,
                blur_sigma,
                glass_opacity: glass_alpha,
                base,
                window_bg,
                rail_bg,
                sidebar_bg,
                canvas_bg,
                card_bg: if p.body_glass { Color::WHITE.alpha(0.14) } else { card_solid },
                card_hover_bg: if p.body_glass { Color::WHITE.alpha(0.24) } else { card_hover },
                // Keep floating menus, popovers, and right-click context menus crisp and opaque in light mode too.
                menu_bg: if p.body_glass { Color::WHITE.alpha(0.97) } else { Color::WHITE },
                composer_bg: if p.body_glass { Color::WHITE.alpha(0.16) } else { content.alpha(0.04) },
                composer_border: content.alpha(0.12),
                user_bubble_bg: content.alpha(0.08),
                tray_bg: if p.body_glass { Color::TRANSPARENT } else { content.alpha(0.045) },
                content,
                content_secondary: content.alpha(0.72),
                content_muted: content.alpha(0.52),
                content_faint: content.alpha(0.36),
                stroke: content.alpha(0.10),
                stroke_strong: content.alpha(0.17),
                edge_top: Color::WHITE.alpha(0.92),
                edge_bottom: Color::BLACK.alpha(0.07),
                glass_sheen: Color::WHITE.alpha(0.42),
                selection_subtle: content.alpha(0.05),
                selection: content.alpha(0.08),
                selection_strong: content.alpha(0.11),
                selection_hover: content.alpha(0.14),
                accent,
                logo,
                accent_fg: Color::WHITE,
                sage: srgb(76, 134, 90),
                skill: srgb(160, 124, 16),
                danger: srgb(198, 68, 76),
                scrim: Color::BLACK.alpha(0.22),
                shadow: Color::BLACK.alpha(0.14),
            }
        }
    }

    pub fn kit(&self) -> Kit {
        let mut kit = Kit::from_palette_focus(
            PaletteSeed {
                bg: if self.dark { self.base } else { srgb(247, 247, 249) },
                fg: self.content,
                accent: self.accent,
            },
            PaletteFocus::Accent,
        );
        kit.c.bg_accent = self.accent;
        kit.c.border_focus = self.accent;
        kit
    }

    /// Global Watchman glass-neumorphic tooltip look (`Cx::help_look`) so every `.help(...)`
    /// tooltip across the main window, MiniBar, and Air-HUD follows the exact same translucent
    /// glass surface, font family, border, and soft lift shadows as popovers and notifications.
    pub fn help_look(&self) -> HelpLook {
        let fill = if self.dark {
            if self.body_glass {
                mix_srgb(self.base, Color::WHITE, 0.04).alpha((self.glass_opacity * 0.90).clamp(0.72, 0.92))
            } else {
                mix_srgb(self.base, Color::WHITE, 0.06)
            }
        } else if self.body_glass {
            Color::WHITE.alpha((self.glass_opacity * 0.92).clamp(0.78, 0.95))
        } else {
            Color::WHITE
        };
        let ring_col = if self.dark {
            Color::WHITE.alpha(0.16)
        } else {
            Color::BLACK.alpha(0.12)
        };
        let hi_shadow = if self.dark {
            Color::WHITE.alpha(0.05)
        } else {
            Color::WHITE.alpha(0.75)
        };
        let lo_shadow = if self.dark {
            Color::BLACK.alpha(0.55)
        } else {
            Color::BLACK.alpha(0.16)
        };
        HelpLook::system(self.dark)
            .fill(fill)
            .ink(self.content)
            .ring(1.0, ring_col)
            .radius(7.0)
            .padding(9.0, 5.5)
            .font(typo::small())
            .max_width(Some(300.0))
            .gap(6.0)
            .margin(8.0)
            .fade(0.12, 0.08, 0.96)
            .shadows([
                Shadow {
                    x: -1.5,
                    y: -1.5,
                    blur: 4.0,
                    spread: 0.0,
                    color: hi_shadow,
                    inset: false,
                },
                Shadow {
                    x: 3.0,
                    y: 6.0,
                    blur: 14.0,
                    spread: 0.0,
                    color: lo_shadow,
                    inset: false,
                },
            ])
            .keycaps(
                self.content.alpha(0.10),
                self.content_secondary,
                typo::badge(),
                false,
            )
    }

    /// Liquid-glass surface card matching Watchman's `.ui-edge-card`:
    /// continuous curved corners, specular top-to-bottom `border_gradient`, inset bevel, and blur.
    pub fn glass_card(&self, inner: El) -> El {
        let top_rim = if self.dark { Color::WHITE.alpha(0.18) } else { Color::WHITE.alpha(0.92) };
        let bot_rim = if self.dark { Color::WHITE.alpha(0.05) } else { Color::BLACK.alpha(0.10) };
        let mut card = col()
            .w_full()
            .radius(dim::RADIUS_CARD)
            .continuous_corners()
            .clip_rounded(dim::RADIUS_CARD)
            .fill(self.card_bg)
            .border_gradient(self.hair, top_rim, bot_rim)
            .box_shadow(Shadow {
                x: 0.0,
                y: 1.0,
                blur: 0.0,
                spread: 0.0,
                color: self.edge_top,
                inset: true,
            })
            .box_shadow(Shadow {
                x: 0.0,
                y: -1.0,
                blur: 0.0,
                spread: 0.0,
                color: self.edge_bottom,
                inset: true,
            })
            .shadow(8.0, 24.0, self.shadow);
        if self.body_glass && self.blur_sigma > 0.5 {
            card = card.backdrop_blur(BackdropBlur::new(self.blur_sigma * 0.65).saturate(1.25));
        }
        card.child(inner)
    }

    /// Floating glass container (composer, command palette, popovers) with continuous curved
    /// specular `border_gradient`, inset bevel, backdrop blur, and system glass backing.
    pub fn floating_glass(&self, inner: El) -> El {
        let top_rim = if self.dark { Color::WHITE.alpha(0.22) } else { Color::WHITE.alpha(0.95) };
        let bot_rim = if self.dark { Color::WHITE.alpha(0.06) } else { Color::BLACK.alpha(0.12) };
        let mut box_el = col()
            .w_full()
            .radius(dim::RADIUS_CARD)
            .continuous_corners()
            .clip_rounded(dim::RADIUS_CARD)
            .fill(self.menu_bg)
            .border_gradient(self.hair, top_rim, bot_rim)
            .box_shadow(Shadow {
                x: 0.0,
                y: 1.0,
                blur: 0.0,
                spread: 0.0,
                color: self.edge_top,
                inset: true,
            })
            .box_shadow(Shadow {
                x: 0.0,
                y: -1.0,
                blur: 0.0,
                spread: 0.0,
                color: self.edge_bottom,
                inset: true,
            })
            .shadow(12.0, 32.0, self.shadow);
        if self.body_glass && self.blur_sigma > 0.5 {
            box_el = box_el
                .backdrop_blur(BackdropBlur::new(self.blur_sigma * 1.15).saturate(1.4));
        }
        box_el.child(inner)
    }
}

/// Bundled brand wordmark font (`Zen Dots`, SIL OFL — exact match for `--font-brand` in `index.css`).
pub const ZEN_DOTS_FONT: &[u8] = include_bytes!("../assets/fonts/ZenDots-Regular.ttf");

/// Bundled official Vercel Geist font family (`https://github.com/vercel/geist-font` v1.10.0, SIL OFL).
pub const GEIST_MONO_REGULAR: &[u8] = include_bytes!("../assets/fonts/GeistMono-Regular.ttf");
pub const GEIST_MONO_MEDIUM: &[u8] = include_bytes!("../assets/fonts/GeistMono-Medium.ttf");
pub const GEIST_MONO_SEMIBOLD: &[u8] = include_bytes!("../assets/fonts/GeistMono-SemiBold.ttf");
pub const GEIST_MONO_BOLD: &[u8] = include_bytes!("../assets/fonts/GeistMono-Bold.ttf");

pub const GEIST_REGULAR: &[u8] = include_bytes!("../assets/fonts/Geist-Regular.ttf");
pub const GEIST_MEDIUM: &[u8] = include_bytes!("../assets/fonts/Geist-Medium.ttf");
pub const GEIST_SEMIBOLD: &[u8] = include_bytes!("../assets/fonts/Geist-SemiBold.ttf");
pub const GEIST_BOLD: &[u8] = include_bytes!("../assets/fonts/Geist-Bold.ttf");

pub const GEIST_SERIF_REGULAR: &[u8] = include_bytes!("../assets/fonts/GeistSerif-Regular.ttf");
pub const GEIST_PIXEL_SQUARE: &[u8] = include_bytes!("../assets/fonts/GeistPixel-Square.ttf");
pub const GEIST_PIXEL_GRID: &[u8] = include_bytes!("../assets/fonts/GeistPixel-Grid.ttf");
pub const GEIST_PIXEL_CIRCLE: &[u8] = include_bytes!("../assets/fonts/GeistPixel-Circle.ttf");
pub const GEIST_PIXEL_TRIANGLE: &[u8] = include_bytes!("../assets/fonts/GeistPixel-Triangle.ttf");
pub const GEIST_PIXEL_LINE: &[u8] = include_bytes!("../assets/fonts/GeistPixel-Line.ttf");

/// Font files registered on Watchman's `AppSpec` so every window (main, MiniBar, Air Menu)
/// renders `"INCORD"` / `"WATCHMAN"` in `"Zen Dots"` and all UI/button text in Geist Mono
/// (default) or any user-selected Geist / system font family.
pub const WATCHMAN_FONTS: &[&[u8]] = &[
    ZEN_DOTS_FONT,
    GEIST_MONO_REGULAR,
    GEIST_MONO_MEDIUM,
    GEIST_MONO_SEMIBOLD,
    GEIST_MONO_BOLD,
    GEIST_REGULAR,
    GEIST_MEDIUM,
    GEIST_SEMIBOLD,
    GEIST_BOLD,
    GEIST_SERIF_REGULAR,
    GEIST_PIXEL_SQUARE,
    GEIST_PIXEL_GRID,
    GEIST_PIXEL_CIRCLE,
    GEIST_PIXEL_TRIANGLE,
    GEIST_PIXEL_LINE,
];

/// Global UI font presets selectable in Settings › General › Text.
/// Applies to all UI text and button labels across Watchman (never changes the `"Zen Dots"` brand logo).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum UiFontPreset {
    #[default]
    GeistMono = 0,
    Geist = 1,
    GeistSerif = 2,
    GeistPixelSquare = 3,
    GeistPixelGrid = 4,
    GeistPixelCircle = 5,
    GeistPixelTriangle = 6,
    GeistPixelLine = 7,
    SystemSans = 8,
}

impl UiFontPreset {
    pub const ALL: [UiFontPreset; 9] = [
        Self::GeistMono,
        Self::Geist,
        Self::GeistSerif,
        Self::GeistPixelSquare,
        Self::GeistPixelGrid,
        Self::GeistPixelCircle,
        Self::GeistPixelTriangle,
        Self::GeistPixelLine,
        Self::SystemSans,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::GeistMono => "geist-mono",
            Self::Geist => "geist",
            Self::GeistSerif => "geist-serif",
            Self::GeistPixelSquare => "geist-pixel-square",
            Self::GeistPixelGrid => "geist-pixel-grid",
            Self::GeistPixelCircle => "geist-pixel-circle",
            Self::GeistPixelTriangle => "geist-pixel-triangle",
            Self::GeistPixelLine => "geist-pixel-line",
            Self::SystemSans => "system",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id.trim().to_ascii_lowercase().as_str() {
            "geist" | "geist-sans" => Self::Geist,
            "geist-serif" => Self::GeistSerif,
            "geist-pixel-square" | "geist-pixel" => Self::GeistPixelSquare,
            "geist-pixel-grid" => Self::GeistPixelGrid,
            "geist-pixel-circle" => Self::GeistPixelCircle,
            "geist-pixel-triangle" => Self::GeistPixelTriangle,
            "geist-pixel-line" => Self::GeistPixelLine,
            "system" | "system-sans" => Self::SystemSans,
            _ => Self::GeistMono,
        }
    }

    pub fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::Geist,
            2 => Self::GeistSerif,
            3 => Self::GeistPixelSquare,
            4 => Self::GeistPixelGrid,
            5 => Self::GeistPixelCircle,
            6 => Self::GeistPixelTriangle,
            7 => Self::GeistPixelLine,
            8 => Self::SystemSans,
            _ => Self::GeistMono,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::GeistMono => "Geist Mono",
            Self::Geist => "Geist Sans",
            Self::GeistSerif => "Geist Serif",
            Self::GeistPixelSquare => "Geist Pixel Square",
            Self::GeistPixelGrid => "Geist Pixel Grid",
            Self::GeistPixelCircle => "Geist Pixel Circle",
            Self::GeistPixelTriangle => "Geist Pixel Triangle",
            Self::GeistPixelLine => "Geist Pixel Line",
            Self::SystemSans => "System UI",
        }
    }

    pub fn tagline(self) -> &'static str {
        match self {
            Self::GeistMono => "Default · Technical monospace",
            Self::Geist => "Clean geometric sans",
            Self::GeistSerif => "Editorial serif",
            Self::GeistPixelSquare => "Square pixel display",
            Self::GeistPixelGrid => "Grid matrix pixel",
            Self::GeistPixelCircle => "Round dot pixel",
            Self::GeistPixelTriangle => "Triangle cut pixel",
            Self::GeistPixelLine => "Scanline pixel",
            Self::SystemSans => "Native OS font",
        }
    }

    /// Exact TrueType family name for `Family::Named(...)` (`None` = native system sans).
    pub fn family_name(self) -> Option<&'static str> {
        match self {
            Self::GeistMono => Some("Geist Mono"),
            Self::Geist => Some("Geist"),
            Self::GeistSerif => Some("Geist Serif"),
            Self::GeistPixelSquare => Some("Geist Pixel Square"),
            Self::GeistPixelGrid => Some("Geist Pixel Grid"),
            Self::GeistPixelCircle => Some("Geist Pixel Circle"),
            Self::GeistPixelTriangle => Some("Geist Pixel Triangle"),
            Self::GeistPixelLine => Some("Geist Pixel Line"),
            Self::SystemSans => None,
        }
    }

    /// Rune `set_font_families` sans stack so inputs and default elements follow the chosen font.
    pub fn sans_stack(self) -> &'static str {
        match self {
            Self::GeistMono => "Geist Mono, Geist, Segoe UI, Inter, -apple-system, sans-serif",
            Self::Geist => "Geist, Segoe UI, Inter, -apple-system, sans-serif",
            Self::GeistSerif => "Geist Serif, Geist, Georgia, serif",
            Self::GeistPixelSquare => "Geist Pixel Square, Geist Mono, sans-serif",
            Self::GeistPixelGrid => "Geist Pixel Grid, Geist Mono, sans-serif",
            Self::GeistPixelCircle => "Geist Pixel Circle, Geist Mono, sans-serif",
            Self::GeistPixelTriangle => "Geist Pixel Triangle, Geist Mono, sans-serif",
            Self::GeistPixelLine => "Geist Pixel Line, Geist Mono, sans-serif",
            Self::SystemSans => "Segoe UI, Inter, -apple-system, Helvetica Neue, sans-serif",
        }
    }

    /// Rune `set_font_families` monospace stack (always crisp Geist Mono).
    pub fn mono_stack(self) -> &'static str {
        "Geist Mono, ui-monospace, Consolas, monospace"
    }
}

/// Default UI & monospace font stacks (`Geist Mono` by default; user can switch in Settings › General › Text).
pub const WATCHMAN_FAMILIES: (&str, &str) = (
    "Geist Mono, Geist, Segoe UI, Inter, -apple-system, sans-serif",
    "Geist Mono, ui-monospace, Consolas, monospace",
);

/// Global live font-size offset percentage (`-50..=50`, step `10`, `0` = normal baseline),
/// synced with Settings › General › Text (`FontSizeSetting` / `fontScale.ts`).
static FONT_SIZE_PCT: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);

/// Global active UI font family (`UiFontPreset::GeistMono` by default).
static UI_FONT_PRESET: std::sync::atomic::AtomicU8 =
    std::sync::atomic::AtomicU8::new(UiFontPreset::GeistMono as u8);

// Global live desktop window dimensions (updated every frame by `shell::view_with_window_key`
// and `on_layout`) so every shared `watchman-kit` component (tab strips, segmented trays,
// buttons, sliders, cards) responds globally to window resizes without per-page wiring.
// Stored thread-locally so parallel headless UI tests never race each other on the UI thread.
thread_local! {
    static VIEWPORT_SIZE: std::cell::Cell<(f32, f32)> = const { std::cell::Cell::new((1280.0, 800.0)) };
}

pub fn set_viewport_size(width: f32, height: f32) {
    VIEWPORT_SIZE.with(|cell| {
        let (cur_w, cur_h) = cell.get();
        let next_w = if width.is_finite() && width > 100.0 {
            width.clamp(100.0, 10_000.0)
        } else {
            cur_w
        };
        let next_h = if height.is_finite() && height > 100.0 {
            height.clamp(100.0, 10_000.0)
        } else {
            cur_h
        };
        cell.set((next_w, next_h));
    });
}

pub fn viewport_width() -> f32 {
    VIEWPORT_SIZE.with(|cell| cell.get().0)
}

pub fn viewport_height() -> f32 {
    VIEWPORT_SIZE.with(|cell| cell.get().1)
}

/// True when the window is compact (`< 1120px`) — tab strips collapse inactive tabs to
/// icon-only with tooltips and sidebars slim down automatically.
pub fn is_compact_viewport() -> bool {
    viewport_width() < 1120.0
}

/// True when the window is narrow (`<= 980px`, including half-screen 960px desktop snaps) —
/// toolbars, headers, sliders, and footer controls switch to compact/icon-only layout globally.
pub fn is_narrow_viewport() -> bool {
    viewport_width() <= 980.0
}

pub fn set_font_size_pct(pct: i32) {
    let snapped = ((pct as f32 / 10.0).round() as i32 * 10).clamp(-50, 50);
    FONT_SIZE_PCT.store(snapped, std::sync::atomic::Ordering::Relaxed);
}

pub fn font_size_pct() -> i32 {
    FONT_SIZE_PCT.load(std::sync::atomic::Ordering::Relaxed)
}

pub fn set_ui_font(preset: UiFontPreset) {
    UI_FONT_PRESET.store(preset as u8, std::sync::atomic::Ordering::Relaxed);
}

pub fn ui_font() -> UiFontPreset {
    UiFontPreset::from_u8(UI_FONT_PRESET.load(std::sync::atomic::Ordering::Relaxed))
}

pub fn font_scale_factor() -> f32 {
    ((100 + font_size_pct()) as f32 / 100.0).clamp(0.5, 1.5)
}

/// Shared Watchman typography ramp (live-scaled by `font_size_pct` and styled by `ui_font()`).
/// Brand wordmark helpers (`brand`, `brand_bar`, `brand_sub`) stay permanently locked to `"Zen Dots"`.
pub mod typo {
    use rune::{Family, TextStyle};

    use super::UiFontPreset;

    #[inline]
    fn sz(base: f32) -> f32 {
        (base * super::font_scale_factor()).clamp(8.5, 30.0)
    }

    #[inline]
    fn with_ui_family(style: TextStyle) -> TextStyle {
        match super::ui_font().family_name() {
            Some(name) => style.family(Family::Named(name)),
            None => style,
        }
    }

    /// Preview a specific [`UiFontPreset`] independently of the currently active global font.
    pub fn sample(preset: UiFontPreset, base_size: f32, weight: f32) -> TextStyle {
        let style = TextStyle::new(sz(base_size), weight);
        match preset.family_name() {
            Some(name) => style.family(Family::Named(name)),
            None => style,
        }
    }

    pub fn brand() -> TextStyle {
        TextStyle::new(15.0, 400.0)
            .family(Family::Named("Zen Dots"))
            .tracking(1.6)
    }

    pub fn brand_bar() -> TextStyle {
        TextStyle::new(12.0, 400.0)
            .family(Family::Named("Zen Dots"))
            .tracking(0.6)
    }

    pub fn brand_sub() -> TextStyle {
        TextStyle::new(9.5, 400.0)
            .family(Family::Named("Zen Dots"))
            .tracking(1.0)
    }

    pub fn page_title() -> TextStyle {
        with_ui_family(TextStyle::new(sz(17.0), 600.0))
    }

    pub fn section_title() -> TextStyle {
        with_ui_family(TextStyle::new(sz(11.0), 600.0).tracking(0.6))
    }

    pub fn title() -> TextStyle {
        with_ui_family(TextStyle::new(sz(13.5), 600.0))
    }

    pub fn body() -> TextStyle {
        with_ui_family(TextStyle::new(sz(13.0), 400.0))
    }

    pub fn body_medium() -> TextStyle {
        with_ui_family(TextStyle::new(sz(13.0), 500.0))
    }

    pub fn label() -> TextStyle {
        with_ui_family(TextStyle::new(sz(12.0), 500.0))
    }

    pub fn small() -> TextStyle {
        with_ui_family(TextStyle::new(sz(11.0), 400.0))
    }

    pub fn badge() -> TextStyle {
        with_ui_family(TextStyle::new(sz(10.0), 600.0))
    }

    pub fn mono() -> TextStyle {
        TextStyle::new(sz(11.5), 400.0).family(Family::Named("Geist Mono"))
    }
}
