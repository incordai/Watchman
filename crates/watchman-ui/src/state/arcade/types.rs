//! Shared types, colour wheel palette, mascot grids, and utilities for the empty-session arcade
//! (`gridArcade.ts`, `gridGames.ts`, `arcadePalette.ts`, `arcadeColourMode.ts`, `projectMascots.ts`).

#![forbid(unsafe_code)]

use std::path::PathBuf;

/// Grid cell geometry (`TerminalGridBackground.tsx`).
pub const CELL: f32 = 6.0;
pub const GAP: f32 = 1.0;
pub const PITCH: f32 = CELL + GAP;

/// How many colours a game may paint with besides the text colour (`gridArcade.ts`).
pub const ARCADE_TINTS: usize = 7;

/// How long an idle board stays up before the slider moves on (`gridGames.ts`).
pub const SLIDE_HOLD_MS: f32 = 16_000.0;

/// How hard the speech bubble chases its speaker (`TerminalGridBackground.tsx`).
pub const BUBBLE_EASE: f32 = 0.2;

/// Session harnesses used for provider logo pickups (`session.ts`).
pub const HARNESSES: &[&str] = &[
    "claude",
    "codex",
    "copilot",
    "incode",
    "cursor",
    "grok",
    "opencode",
    "pi",
    "omp",
    "fx",
    "hermes",
    "antigravity",
];

// ═══════════════════════ PRNG & PERSISTENCE ═══════════════════════

pub fn next_rand(seed: &mut u64) -> f32 {
    let mut x = *seed;
    if x == 0 {
        x = 0x9e37_79b9_7f4a_7c15;
    }
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *seed = x;
    ((x >> 40) as f32) / ((1u64 << 24) as f32)
}

pub fn rand_usize(seed: &mut u64, bound: usize) -> usize {
    if bound <= 1 {
        return 0;
    }
    ((next_rand(seed) * bound as f32) as usize) % bound
}

pub fn shuffled<T: Clone>(items: &[T], seed: &mut u64) -> Vec<T> {
    let mut out = items.to_vec();
    for i in (1..out.len()).rev() {
        let j = rand_usize(seed, i + 1);
        out.swap(i, j);
    }
    out
}

pub fn arcade_data_file(name: &str) -> Option<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("XDG_CONFIG_HOME"))
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)?;
    Some(base.join("Watchman").join("arcade").join(name))
}

pub fn load_u32_file(name: &str) -> u32 {
    arcade_data_file(name)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(0)
}

pub fn save_u32_file(name: &str, val: u32) {
    if let Some(p) = arcade_data_file(name) {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(p, val.to_string());
    }
}

pub fn load_string_file(name: &str) -> Option<String> {
    arcade_data_file(name).and_then(|p| std::fs::read_to_string(p).ok())
}

pub fn save_string_file(name: &str, content: &str) {
    if let Some(p) = arcade_data_file(name) {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(p, content);
    }
}

// ═══════════════════════ GAME MODES & SLIDES ═══════════════════════

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArcadeGameId {
    Pacman,
    Snake,
    Chess,
    Blocks,
    CodePuzzle,
}

impl ArcadeGameId {
    pub const ALL: [Self; 5] = [
        Self::Pacman,
        Self::Snake,
        Self::Chess,
        Self::Blocks,
        Self::CodePuzzle,
    ];

    pub fn index(self) -> usize {
        match self {
            Self::Pacman => 0,
            Self::Snake => 1,
            Self::Chess => 2,
            Self::Blocks => 3,
            Self::CodePuzzle => 4,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Pacman => "pac-man",
            Self::Snake => "snake",
            Self::Chess => "chess",
            Self::Blocks => "blocks",
            Self::CodePuzzle => "code",
        }
    }

    pub fn has_lives(self) -> bool {
        matches!(self, Self::Pacman)
    }

    /// Idle-band brightness vs a full game (`gridGames.ts`).
    pub fn idle_dim(self) -> f32 {
        match self {
            Self::Pacman => 0.20,
            Self::Snake => 0.65,
            Self::Chess => 0.55,
            Self::Blocks => 0.50,
            Self::CodePuzzle => 1.0,
        }
    }

    pub fn controls_hint(self) -> &'static str {
        match self {
            Self::Pacman => "Pac-man. Arrow keys or WASD to move. Escape to go back to work.",
            Self::Snake => "Snake. Arrow keys or WASD to move. Escape to go back to work.",
            Self::Chess => "Chess, as White. Arrow keys move the cursor, Enter or Space picks up and drops a piece, or click a square. Escape to go back to work.",
            Self::Blocks => "Falling blocks. Left and right move, Up turns, Down drops a row, Enter or Space drops the piece. Escape to go back to work.",
            Self::CodePuzzle => "Code puzzle. Drag or click the piece that completes the code. Escape to go back to work.",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArcadeMode {
    Low,
    Mid,
    Hard,
}

impl ArcadeMode {
    pub const ALL: [Self; 3] = [Self::Low, Self::Mid, Self::Hard];

    pub fn label(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Mid => "mid",
            Self::Hard => "hard",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArcadeColourMode {
    Colour,
    Mono,
    Pick,
}

impl ArcadeColourMode {
    pub const ALL: [Self; 3] = [Self::Colour, Self::Mono, Self::Pick];

    pub fn label(self) -> &'static str {
        match self {
            Self::Colour => "colour",
            Self::Mono => "b&w",
            Self::Pick => "pick",
        }
    }
}

/// Next stop on the idle slider (`gridGames.ts::stepSlider`).
pub fn step_slider(index: usize, dir: i8, count: usize) -> (usize, i8) {
    if count <= 1 {
        return (0, 1);
    }
    let next = index as isize + dir as isize;
    if next >= count as isize {
        (count - 2, -1)
    } else if next < 0 {
        (1, 1)
    } else {
        (next as usize, dir)
    }
}

// ═══════════════════════ UNIFIED GRID ARCADE TYPES ═══════════════════════

#[derive(Clone, Debug)]
pub struct SpeechBubble {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub alpha: f32,
}

#[derive(Clone, Copy, Debug)]
pub struct LogoPickup {
    pub harness: &'static str,
    pub x: f32,
    pub y: f32,
    pub cells: usize,
    pub alpha: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpriteKind {
    Pacman,
    Ghost,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MascotFrame {
    Rest,
    Talk,
}

#[derive(Clone, Copy, Debug)]
pub struct ArcadeSprite {
    pub kind: SpriteKind,
    pub cx: f32,
    pub cy: f32,
    pub size: f32,
    pub dx: f32,
    pub dy: f32,
    pub alpha: f32,
    pub mouth: f32,
    pub mascot: &'static str,
    pub frame: MascotFrame,
    pub eyes: bool,
    pub tint: u8,
}

/// Unified interface implemented by Pac-Man, Snake, Chess, and Blocks (`gridArcade.ts`).
pub trait GridArcade {
    fn resize(&mut self, next_cols: usize, next_rows: usize);
    fn take_control(&mut self);
    fn release_control(&mut self);
    fn steer(&mut self, x: i32, y: i32);
    fn press(&mut self) {}
    fn point_at(&mut self, _col: i32, _row: i32) {}
    fn set_mode(&mut self, next: ArcadeMode);
    fn mode(&self) -> ArcadeMode;
    fn controlled(&self) -> bool;
    fn score(&self) -> u32;
    fn lives(&self) -> u8;
    fn game_over(&self) -> bool;
    fn step(&mut self, dt_ms: f32);
    fn speech_bubble(&self) -> Option<SpeechBubble>;
    fn logo_pickup(&self) -> Option<LogoPickup>;
    fn sprites(&self) -> Vec<ArcadeSprite>;
    fn fade(&self) -> f32;
    fn stamp(&self, out: &mut [f32], stamp_cols: usize, stamp_rows: usize, tints: &mut [u8]);
    fn restart(&mut self) {
        let was = self.controlled();
        let m = self.mode();
        if was {
            self.release_control();
            self.set_mode(m);
            self.take_control();
        }
    }
}

// ═══════════════════════ ARCADE PALETTE (`arcadePalette.ts` + `arcadeColourMode.ts`) ═══════════════════════

pub type Rgb = [u8; 3];

const MIN_HUE_SATURATION: f32 = 0.18;
const SATURATION_FLOOR: f32 = 0.55;
const LIGHTNESS_MIN: f32 = 0.5;
const LIGHTNESS_MAX: f32 = 0.7;

pub fn to_hsl([r, g, b]: Rgb) -> (f32, f32, f32) {
    let rn = r as f32 / 255.0;
    let gn = g as f32 / 255.0;
    let bn = b as f32 / 255.0;
    let max = rn.max(gn).max(bn);
    let min = rn.min(gn).min(bn);
    let l = (max + min) * 0.5;
    if (max - min).abs() < 1e-6 {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let h = if (max - rn).abs() < 1e-6 {
        ((gn - bn) / d + if gn < bn { 6.0 } else { 0.0 }) / 6.0
    } else if (max - gn).abs() < 1e-6 {
        ((bn - rn) / d + 2.0) / 6.0
    } else {
        ((rn - gn) / d + 4.0) / 6.0
    };
    (h * 360.0, s, l)
}

pub fn to_rgb(h: f32, s: f32, l: f32) -> Rgb {
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let hp = (((h % 360.0) + 360.0) % 360.0) / 60.0;
    let x = c * (1.0 - ((hp % 2.0) - 1.0).abs());
    let (r1, g1, b1) = if hp < 1.0 {
        (c, x, 0.0)
    } else if hp < 2.0 {
        (x, c, 0.0)
    } else if hp < 3.0 {
        (0.0, c, x)
    } else if hp < 4.0 {
        (0.0, x, c)
    } else if hp < 5.0 {
        (x, 0.0, c)
    } else {
        (c, 0.0, x)
    };
    let m = l - c * 0.5;
    [
        ((r1 + m).clamp(0.0, 1.0) * 255.0).round() as u8,
        ((g1 + m).clamp(0.0, 1.0) * 255.0).round() as u8,
        ((b1 + m).clamp(0.0, 1.0) * 255.0).round() as u8,
    ]
}

/// Exact 1:1 port of `arcadePalette.ts::arcadePalette`.
pub fn arcade_palette(accent: Option<Rgb>, theme_accent: Option<Rgb>) -> Vec<Rgb> {
    let usable = [accent, theme_accent]
        .into_iter()
        .flatten()
        .find(|&c| to_hsl(c).1 >= MIN_HUE_SATURATION);
    let Some(usable) = usable else {
        return Vec::new();
    };
    let (h, s, l) = to_hsl(usable);
    let sat = s.max(SATURATION_FLOOR);
    let light = l.clamp(LIGHTNESS_MIN, LIGHTNESS_MAX);
    (0..ARCADE_TINTS)
        .map(|k| {
            if k == 0 && accent == Some(usable) {
                usable
            } else {
                to_rgb(h + (k as f32 * 360.0) / ARCADE_TINTS as f32, sat, light)
            }
        })
        .collect()
}

/// Exact 1:1 port of `arcadePalette.ts::slotRgb`.
pub fn slot_rgb(slot: u8, palette: &[Rgb], text: Rgb) -> Rgb {
    if slot > 0
        && let Some(&rgb) = palette.get(slot as usize - 1)
    {
        return rgb;
    }
    text
}

pub fn hex_rgb(hex: &str) -> Option<Rgb> {
    let s = hex.trim().strip_prefix('#')?;
    if s.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&s[0..2], 16).ok()?;
    let g = u8::from_str_radix(&s[2..4], 16).ok()?;
    let b = u8::from_str_radix(&s[4..6], 16).ok()?;
    Some([r, g, b])
}

pub fn rgb_hex([r, g, b]: Rgb) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}

/// Exact 1:1 port of `arcadeColourMode.ts::paletteFor`.
pub fn palette_for(
    mode: ArcadeColourMode,
    picked_hex: &str,
    accent: Option<Rgb>,
    theme_accent: Option<Rgb>,
) -> Vec<Rgb> {
    match mode {
        ArcadeColourMode::Mono => Vec::new(),
        ArcadeColourMode::Pick => {
            if let Some(picked) = hex_rgb(picked_hex) {
                return arcade_palette(Some(picked), None);
            }
            arcade_palette(accent, theme_accent)
        }
        ArcadeColourMode::Colour => arcade_palette(accent, theme_accent),
    }
}

pub fn load_colour_prefs() -> (ArcadeColourMode, String) {
    let Some(raw) = load_string_file("colours.txt") else {
        return (ArcadeColourMode::Colour, String::new());
    };
    let mut lines = raw.lines();
    let mode = match lines.next().unwrap_or("").trim() {
        "mono" => ArcadeColourMode::Mono,
        "pick" => ArcadeColourMode::Pick,
        _ => ArcadeColourMode::Colour,
    };
    let picked = lines
        .next()
        .map(str::trim)
        .filter(|h| hex_rgb(h).is_some())
        .unwrap_or("")
        .to_string();
    (mode, picked)
}

pub fn save_colour_prefs(mode: ArcadeColourMode, picked_hex: &str) {
    let m = match mode {
        ArcadeColourMode::Colour => "colour",
        ArcadeColourMode::Mono => "mono",
        ArcadeColourMode::Pick => "pick",
    };
    save_string_file("colours.txt", &format!("{m}\n{picked_hex}\n"));
}

// ═══════════════════════ PROJECT MASCOTS (`projectMascots.ts`) ═══════════════════════

pub const MASCOT_GRID: usize = 8;

#[derive(Clone, Copy, Debug)]
pub struct ProjectMascot {
    pub name: &'static str,
    pub rest: [&'static str; 8],
    pub talk: [&'static str; 8],
}

pub const PROJECT_MASCOTS: &[ProjectMascot] = &[
    ProjectMascot {
        name: "invader",
        rest: [
            "..#..#..",
            ".######.",
            "##.##.##",
            "########",
            ".######.",
            ".#.##.#.",
            "#.#..#.#",
            "........",
        ],
        talk: [
            "..#..#..",
            ".######.",
            "##.##.##",
            "########",
            ".######.",
            "#.####.#",
            ".#....#.",
            "#......#",
        ],
    },
    ProjectMascot {
        name: "ghost",
        rest: [
            "..####..",
            ".######.",
            "##.##.##",
            "########",
            "########",
            "########",
            "########",
            "#.##.##.",
        ],
        talk: [
            "..####..",
            ".######.",
            "#.##.###",
            "########",
            "########",
            "########",
            "########",
            ".##.##.#",
        ],
    },
    ProjectMascot {
        name: "robot",
        rest: [
            "...#....",
            ".######.",
            ".#.##.#.",
            ".######.",
            ".#....#.",
            ".######.",
            "..#..#..",
            "........",
        ],
        talk: [
            "....#...",
            ".######.",
            ".#.##.#.",
            ".######.",
            ".##..##.",
            ".######.",
            ".#....#.",
            "........",
        ],
    },
    ProjectMascot {
        name: "cat",
        rest: [
            ".#....#.",
            ".##..##.",
            "########",
            "#.####.#",
            "########",
            "###..###",
            ".######.",
            "..#..#..",
        ],
        talk: [
            ".#....#.",
            ".##..##.",
            "########",
            "#.####.#",
            "########",
            "########",
            ".######.",
            ".#....#.",
        ],
    },
    ProjectMascot {
        name: "skull",
        rest: [
            ".######.",
            "########",
            "##.##.##",
            "########",
            ".##..##.",
            ".######.",
            ".#.##.#.",
            "........",
        ],
        talk: [
            ".######.",
            "########",
            "##.##.##",
            "########",
            ".##..##.",
            ".######.",
            ".#....#.",
            "..####..",
        ],
    },
    ProjectMascot {
        name: "crab",
        rest: [
            "#......#",
            ".#....#.",
            ".######.",
            "##.##.##",
            "########",
            "#.####.#",
            "#......#",
            "........",
        ],
        talk: [
            "#......#",
            "##....##",
            ".######.",
            "##.##.##",
            "########",
            ".######.",
            "#.#..#.#",
            "........",
        ],
    },
    ProjectMascot {
        name: "mushroom",
        rest: [
            "..####..",
            ".######.",
            "########",
            "##.##.##",
            "########",
            "...##...",
            "...##...",
            "..####..",
        ],
        talk: [
            "........",
            "..####..",
            ".######.",
            "########",
            "##.##.##",
            "...##...",
            "...##...",
            "..####..",
        ],
    },
    ProjectMascot {
        name: "rocket",
        rest: [
            "...##...",
            "..####..",
            "..#..#..",
            "..####..",
            ".######.",
            ".######.",
            "##....##",
            "..####..",
        ],
        talk: [
            "...##...",
            "..####..",
            "..#..#..",
            "..####..",
            ".######.",
            ".######.",
            "##....##",
            "...##...",
        ],
    },
    ProjectMascot {
        name: "dino",
        rest: [
            "...#####",
            "...##.##",
            "...#####",
            ".#######",
            "########",
            "#####...",
            ".##.##..",
            "..#..#..",
        ],
        talk: [
            "...#####",
            "...##.##",
            "...#####",
            ".#######",
            "########",
            "#####...",
            "..##.##.",
            "..#...#.",
        ],
    },
    ProjectMascot {
        name: "frog",
        rest: [
            "........",
            "##....##",
            "#.####.#",
            "########",
            "########",
            ".######.",
            "##....##",
            "........",
        ],
        talk: [
            "##....##",
            "#.####.#",
            "########",
            "########",
            ".######.",
            "##....##",
            "#......#",
            "........",
        ],
    },
];

pub fn find_mascot(name: &str) -> Option<&'static ProjectMascot> {
    PROJECT_MASCOTS.iter().find(|m| m.name == name)
}
