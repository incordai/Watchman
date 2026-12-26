//! Exact 1:1 pure-Rust port of `D:\Projects\watchman\src\features\terminal\arcade\blocksArcade.ts`.

#![forbid(unsafe_code)]

use super::blocks_rules::{
    LINE_SCORES, Piece, PieceKind, Well, best_placement, collides, dropped, empty_well, lock,
    make_bag, piece_cells, piece_tint, rotate, spawn,
};
use super::types::{ArcadeMode, ArcadeSprite, GridArcade, LogoPickup, SpeechBubble};

const BOOT_FADE_MS: f32 = 420.0;

const PLAY_WIDTH: usize = 10;
const PLAY_HEIGHT: usize = 20;
const HUD_ROWS: usize = 5;
const MAX_BLOCK: i32 = 5;
const BLOCK_ASPECT: i32 = 2;
const PLAY_SPAN: i32 = PLAY_WIDTH as i32 + 6;

const IDLE_BLOCK: i32 = 2;
const IDLE_ROWS_SHARE: f32 = 0.62;
const IDLE_FALL_MS: f32 = 45.0;
const IDLE_REST_MS: f32 = 1_500.0;

const MIN_GRAVITY_MS: f32 = 60.0;
const LINES_PER_LEVEL: u32 = 10;

const FLASH_MS: f32 = 220.0;

const SPEECH_FADE_MS: f32 = 260.0;
const SPEECH_HOLD_MS: f32 = 1_800.0;

const LOCKED: f32 = 0.62;
const ACTIVE: f32 = 1.0;
const GHOST: f32 = 0.22;
const WALL: f32 = 0.3;
const PREVIEW: f32 = 0.5;
const FLASH: f32 = 1.0;

const CLEAR_WORDS: [&str; 5] = ["", "", "DOUBLE", "TRIPLE", "FOUR LINES!"];

#[derive(Clone, Copy, Debug)]
pub struct BlocksLayout {
    pub block_w: i32,
    pub block_h: i32,
    pub width: usize,
    pub height: usize,
    pub left: i32,
    pub top: i32,
}

pub fn blocks_layout(cols: usize, rows: usize, player: bool) -> BlocksLayout {
    if player {
        let avail = (rows as i32 - HUD_ROWS as i32 - 1).max(0);
        let block_h = MAX_BLOCK.min(avail / PLAY_HEIGHT as i32).max(1);
        let block_w = (block_h * BLOCK_ASPECT)
            .min(((cols as i32) - 2) / PLAY_SPAN)
            .max(1);
        return BlocksLayout {
            block_w,
            block_h,
            width: PLAY_WIDTH,
            height: PLAY_HEIGHT,
            left: (((cols as i32) - PLAY_SPAN * block_w) / 2).max(1),
            top: HUD_ROWS as i32 + ((avail - PLAY_HEIGHT as i32 * block_h) / 2).max(0),
        };
    }
    let block_h = IDLE_BLOCK;
    let block_w = IDLE_BLOCK * BLOCK_ASPECT;
    let width = ((cols as i32) / block_w).max(PLAY_WIDTH as i32) as usize;
    let height = (((rows as f32) * IDLE_ROWS_SHARE) / block_h as f32)
        .floor()
        .max(4.0) as usize;
    BlocksLayout {
        block_w,
        block_h,
        width,
        height,
        left: (((cols as i32) - (width as i32) * block_w) / 2).max(0),
        top: 0,
    }
}

#[derive(Clone, Debug)]
struct Flash {
    rows: Vec<usize>,
    cells: Vec<u8>,
    age: f32,
}

#[derive(Clone, Debug)]
struct Speech {
    text: &'static str,
    age: f32,
}

pub struct BlocksArcade {
    cols: usize,
    rows: usize,
    player: bool,
    mode: ArcadeMode,
    well: Well,
    bag: Vec<PieceKind>,
    active: Option<Piece>,
    next: PieceKind,
    fall_timer: f32,
    over: bool,
    over_timer: f32,
    flash: Option<Flash>,
    score: u32,
    lines: u32,
    booted: f32,
    speech: Option<Speech>,
    rng: u64,
}

impl Default for BlocksArcade {
    fn default() -> Self {
        Self {
            cols: 0,
            rows: 0,
            player: false,
            mode: ArcadeMode::Mid,
            well: empty_well(PLAY_WIDTH, PLAY_HEIGHT),
            bag: Vec::new(),
            active: None,
            next: PieceKind::T,
            fall_timer: 0.0,
            over: false,
            over_timer: 0.0,
            flash: None,
            score: 0,
            lines: 0,
            booted: 0.0,
            speech: None,
            rng: 0xfeed_face_babe_4321,
        }
    }
}

impl BlocksArcade {
    fn layout(&self) -> BlocksLayout {
        blocks_layout(self.cols, self.rows, self.player)
    }

    fn draw_kind(&mut self) -> PieceKind {
        if self.bag.is_empty() {
            self.bag = make_bag(&mut self.rng);
        }
        self.bag.remove(0)
    }

    fn say(&mut self, text: &'static str) {
        if !text.is_empty() {
            self.speech = Some(Speech { text, age: 0.0 });
        }
    }

    fn enter(&mut self) {
        let kind = self.next;
        self.next = self.draw_kind();
        if self.player {
            let piece = spawn(&self.well, kind);
            if collides(&self.well, piece) {
                self.active = None;
                self.over = true;
                self.over_timer = 0.0;
                self.say("GAME OVER — ENTER TO PLAY AGAIN");
                return;
            }
            self.active = Some(piece);
            return;
        }
        let Some(tgt) = best_placement(&self.well, kind) else {
            self.active = None;
            self.over = true;
            self.over_timer = 0.0;
            return;
        };
        self.active = Some(Piece {
            y: tgt.y.min(-2),
            ..tgt
        });
    }

    fn reset(&mut self) {
        let lay = self.layout();
        self.well = empty_well(lay.width, lay.height);
        self.bag.clear();
        self.next = self.draw_kind();
        self.active = None;
        self.fall_timer = 0.0;
        self.over = false;
        self.over_timer = 0.0;
        self.flash = None;
        self.score = 0;
        self.lines = 0;
        self.speech = None;
        self.enter();
    }

    fn boot(&mut self) {
        self.booted = 0.0;
        self.reset();
    }

    fn level(&self) -> u32 {
        self.lines / LINES_PER_LEVEL
    }

    fn gravity(&self) -> f32 {
        if !self.player {
            return IDLE_FALL_MS;
        }
        let base = match self.mode {
            ArcadeMode::Low => 700.0,
            ArcadeMode::Mid => 450.0,
            ArcadeMode::Hard => 250.0,
        };
        (base * 0.85f32.powi(self.level() as i32)).max(MIN_GRAVITY_MS)
    }

    fn settle(&mut self, piece: Piece) {
        let mut before = self.well.cells.clone();
        let tint = piece_tint(piece.kind);
        for (x, y) in piece_cells(piece) {
            if y >= 0 && x >= 0 && (x as usize) < self.well.width && (y as usize) < self.well.height
            {
                before[(y as usize) * self.well.width + (x as usize)] = tint;
            }
        }
        let (after, cleared, topped_out) = lock(&self.well, piece);
        self.well = after;
        self.active = None;
        if topped_out {
            self.over = true;
            self.over_timer = 0.0;
            if self.player {
                self.say("GAME OVER — ENTER TO PLAY AGAIN");
            }
            return;
        }
        if !cleared.is_empty() {
            let count = cleared.len();
            self.flash = Some(Flash {
                rows: cleared,
                cells: before,
                age: 0.0,
            });
            if self.player {
                let level_before = self.level();
                self.lines += count as u32;
                self.score += LINE_SCORES[count.min(4)] * (level_before + 1);
                self.say(CLEAR_WORDS[count.min(4)]);
            }
            return;
        }
        self.enter();
    }

    fn fall(&mut self) {
        let Some(active) = self.active else {
            return;
        };
        let lower = Piece {
            y: active.y + 1,
            ..active
        };
        if collides(&self.well, lower) {
            self.settle(active);
        } else {
            self.active = Some(lower);
        }
    }

    fn boot_alpha(&self) -> f32 {
        (self.booted / BOOT_FADE_MS).min(1.0)
    }
}

impl GridArcade for BlocksArcade {
    fn resize(&mut self, next_cols: usize, next_rows: usize) {
        if next_cols == self.cols && next_rows == self.rows {
            return;
        }
        let keep_game = self.player && self.cols > 0;
        self.cols = next_cols;
        self.rows = next_rows;
        if !keep_game {
            self.boot();
        }
    }

    fn take_control(&mut self) {
        if self.player {
            return;
        }
        self.player = true;
        self.boot();
    }

    fn release_control(&mut self) {
        if !self.player {
            return;
        }
        self.player = false;
        self.boot();
    }

    fn steer(&mut self, x: i32, y: i32) {
        if !self.player || self.over || self.flash.is_some() {
            return;
        }
        let Some(active) = self.active else {
            return;
        };
        if x != 0 {
            let moved = Piece {
                x: active.x + x,
                ..active
            };
            if !collides(&self.well, moved) {
                self.active = Some(moved);
            }
        } else if y < 0 {
            if let Some(rotated) = rotate(&self.well, active, 1) {
                self.active = Some(rotated);
            }
        } else if y > 0 {
            let lower = Piece {
                y: active.y + 1,
                ..active
            };
            if !collides(&self.well, lower) {
                self.active = Some(lower);
                self.score += 1;
                self.fall_timer = 0.0;
            }
        }
    }

    fn press(&mut self) {
        if !self.player {
            return;
        }
        if self.over {
            self.reset();
            return;
        }
        if self.flash.is_some() {
            return;
        }
        let Some(active) = self.active else {
            return;
        };
        let landed = dropped(&self.well, active);
        self.score += ((landed.y - active.y).max(0) as u32) * 2;
        self.settle(landed);
    }

    fn set_mode(&mut self, next_mode: ArcadeMode) {
        if self.mode == next_mode {
            return;
        }
        self.mode = next_mode;
        self.fall_timer = 0.0;
    }

    fn mode(&self) -> ArcadeMode {
        self.mode
    }

    fn controlled(&self) -> bool {
        self.player
    }

    fn score(&self) -> u32 {
        self.score
    }

    fn lives(&self) -> u8 {
        0
    }

    fn game_over(&self) -> bool {
        self.player && self.over
    }

    fn step(&mut self, dt_ms: f32) {
        if self.cols == 0 || self.rows == 0 {
            return;
        }
        self.booted += dt_ms;
        if let Some(ref mut s) = self.speech {
            s.age += dt_ms;
            if s.age >= SPEECH_HOLD_MS + SPEECH_FADE_MS {
                self.speech = None;
            }
        }

        if self.over {
            self.over_timer += dt_ms;
            if !self.player && self.over_timer >= IDLE_REST_MS {
                self.reset();
            }
            return;
        }

        if let Some(ref mut fl) = self.flash {
            fl.age += dt_ms;
            if fl.age >= FLASH_MS {
                self.flash = None;
                self.enter();
            }
            return;
        }

        self.fall_timer += dt_ms;
        let tick = self.gravity();
        let mut steps = 0;
        while self.fall_timer >= tick && steps < 4 && self.flash.is_none() && !self.over {
            self.fall_timer -= tick;
            self.fall();
            steps += 1;
        }
        if steps == 4 {
            self.fall_timer = 0.0;
        }
    }

    fn speech_bubble(&self) -> Option<SpeechBubble> {
        let speech = self.speech.as_ref()?;
        let lay = self.layout();
        let fade_in = (speech.age / SPEECH_FADE_MS).min(1.0);
        let fade_out = (1.0 - (speech.age - SPEECH_HOLD_MS) / SPEECH_FADE_MS).max(0.0);
        Some(SpeechBubble {
            text: speech.text.to_string(),
            x: (lay.left + ((lay.width as i32) * lay.block_w) / 2) as f32,
            y: (lay.top + lay.block_h * 4) as f32,
            alpha: fade_in.min(fade_out) * self.boot_alpha(),
        })
    }

    fn logo_pickup(&self) -> Option<LogoPickup> {
        None
    }

    fn sprites(&self) -> Vec<ArcadeSprite> {
        Vec::new()
    }

    fn fade(&self) -> f32 {
        self.boot_alpha()
    }

    fn stamp(&self, out: &mut [f32], stamp_cols: usize, stamp_rows: usize, tints: &mut [u8]) {
        let lay = self.layout();
        let mut light = |x: i32, y: i32, value: f32, tint: u8| {
            if x < 0 || y < 0 || x >= stamp_cols as i32 || y >= stamp_rows as i32 {
                return;
            }
            let idx = (y as usize) * stamp_cols + (x as usize);
            if out[idx] < value {
                out[idx] = value;
                tints[idx] = tint;
            }
        };

        if self.player {
            let right = lay.left + (lay.width as i32) * lay.block_w;
            let floor = lay.top + (lay.height as i32) * lay.block_h;
            for y in lay.top..=floor {
                light(lay.left - 1, y, WALL, 0);
                light(right, y, WALL, 0);
            }
            for x in (lay.left - 1)..=right {
                light(x, floor, WALL, 0);
            }
        }

        let mut fill = |bx: i32, by: i32, value: f32, tint: u8| {
            for dy in 0..lay.block_h {
                for dx in 0..lay.block_w {
                    light(
                        lay.left + bx * lay.block_w + dx,
                        lay.top + by * lay.block_h + dy,
                        value,
                        tint,
                    );
                }
            }
        };

        let cells = self.flash.as_ref().map_or(&self.well.cells, |f| &f.cells);
        let blink_on = self
            .flash
            .as_ref()
            .is_some_and(|f| ((f.age / 55.0).floor() as i32) % 2 == 0);
        for y in 0..self.well.height {
            let flashing = self.flash.as_ref().is_some_and(|f| f.rows.contains(&y));
            for x in 0..self.well.width {
                let settled = cells[y * self.well.width + x];
                if settled == 0 {
                    continue;
                }
                let val = if flashing {
                    if blink_on { FLASH } else { LOCKED * 0.5 }
                } else {
                    LOCKED
                };
                fill(x as i32, y as i32, val, settled);
            }
        }

        if let Some(active) = self.active {
            let tint = piece_tint(active.kind);
            if self.player {
                for (x, y) in piece_cells(dropped(&self.well, active)) {
                    if y >= 0 {
                        fill(x, y, GHOST, tint);
                    }
                }
            }
            for (x, y) in piece_cells(active) {
                if y >= 0 {
                    fill(x, y, ACTIVE, tint);
                }
            }
        }

        if self.player {
            let preview = spawn(&empty_well(4, 4), self.next);
            let px = lay.width as i32 + 2;
            let preview_origin = Piece {
                x: 0,
                y: 0,
                ..preview
            };
            for (x, y) in piece_cells(preview_origin) {
                fill(px + x, 1 + y, PREVIEW, piece_tint(self.next));
            }
        }

        let alpha = self.boot_alpha();
        if alpha < 0.999 {
            for v in out.iter_mut() {
                *v *= alpha;
            }
        }
    }
}
