//! Exact 1:1 pure-Rust port of `D:\Projects\watchman\src\features\terminal\arcade\snakeArcade.ts`.

#![forbid(unsafe_code)]

use std::collections::HashSet;

use super::types::{
    ARCADE_TINTS, ArcadeMode, ArcadeSprite, GridArcade, HARNESSES, LogoPickup, SpeechBubble,
    next_rand, rand_usize,
};

const BOOT_FADE_MS: f32 = 420.0;

const TICK_MS: f32 = 70.0;
const TICK_FAST_MS: f32 = 52.0;
const FAST_AT_LENGTH: usize = 10;

pub const LOGO_CELLS: usize = 3;

const LOGO_FADE_MS: f32 = 500.0;
const LOGO_LIFE_MS: f32 = 12_000.0;
const LOGO_GAP_MIN_MS: f32 = 4_200.0;
const LOGO_GAP_MAX_MS: f32 = 10_500.0;
const LOGO_GROWTH: usize = 5;

const SPEECH_FADE_MS: f32 = 260.0;
const SPEECH_HOLD_MS: f32 = 2_200.0;

const CHATTER: &[&str] = &[
    "TOKENS ACQUIRED",
    "LONGER CONTEXT",
    "CONTEXT LOADED",
    "SSSSHIPPED",
    "BYTE SIZED",
    "WARM CACHE",
    "ONE MORE AGENT",
    "GREEN BUILD",
    "LGTM",
    "NO HALLUCINATIONS",
    "COFFEE BREAK",
    "SIP SOME WATER",
    "STRETCH TIME",
    "DEEP BREATH",
    "SMALL WINS",
    "REST, THEN SHIP",
];

/// `Math.floor((LOGO_LIFE_MS * 0.7) / TICK_MS)` = 120.
const LOGO_REACH: usize = 120;

const PELLET_VALUE: f32 = 1.0;
const HEAD_VALUE: f32 = 0.9;
const PLAYER_PELLET_AHEAD: i32 = 8;

#[inline]
fn wrap(value: i32, max: usize) -> usize {
    if max == 0 {
        return 0;
    }
    value.rem_euclid(max as i32) as usize
}

#[inline]
#[allow(clippy::too_many_arguments)]
fn light(
    out: &mut [f32],
    tints: &mut [u8],
    cols: usize,
    rows: usize,
    x: usize,
    y: usize,
    value: f32,
    tint: u8,
) {
    if x >= cols || y >= rows {
        return;
    }
    let idx = y * cols + x;
    if out[idx] < value {
        out[idx] = value;
        tints[idx] = tint;
    }
}

/// The head wears the accent; the body runs through the palette two cells to a colour (`snakeArcade.ts`).
#[inline]
pub fn snake_segment_tint(index: usize) -> u8 {
    if index == 0 {
        1
    } else {
        (1 + (index.div_ceil(2) % ARCADE_TINTS)) as u8
    }
}

#[derive(Clone, Copy, Debug)]
struct Logo {
    harness: &'static str,
    x: usize,
    y: usize,
    age: f32,
}

#[derive(Clone, Debug)]
struct Speech {
    text: &'static str,
    age: f32,
}

pub struct SnakeArcade {
    cols: usize,
    rows: usize,
    play_rows: usize,
    body: Vec<(usize, usize)>,
    dir: (i32, i32),
    pending: Option<(i32, i32)>,
    grow: usize,
    pellet: (usize, usize),
    occupied: HashSet<(usize, usize)>,
    logo: Option<Logo>,
    logo_timer: f32,
    speech: Option<Speech>,
    last_chatter: Option<usize>,
    tick_acc: f32,
    booted: f32,
    player: bool,
    score: u32,
    mode: ArcadeMode,
    rng: u64,
}

impl Default for SnakeArcade {
    fn default() -> Self {
        Self {
            cols: 0,
            rows: 0,
            play_rows: 0,
            body: Vec::new(),
            dir: (1, 0),
            pending: None,
            grow: 0,
            pellet: (0, 0),
            occupied: HashSet::new(),
            logo: None,
            logo_timer: 0.0,
            speech: None,
            last_chatter: None,
            tick_acc: 0.0,
            booted: 0.0,
            player: false,
            score: 0,
            mode: ArcadeMode::Mid,
            rng: 0xdead_beef_cafe_1235,
        }
    }
}

impl SnakeArcade {
    fn compute_play_rows(&self) -> usize {
        if self.player {
            self.rows.max(8)
        } else {
            ((self.rows as f32 * 0.62).floor() as usize).max(8)
        }
    }

    fn sync_occupied(&mut self) {
        self.occupied.clear();
        for &cell in &self.body {
            self.occupied.insert(cell);
        }
    }

    fn max_length(&self) -> usize {
        ((self.cols as f32 * 0.4).floor() as usize).clamp(16, 80)
    }

    fn next_logo_delay(&mut self) -> f32 {
        LOGO_GAP_MIN_MS + next_rand(&mut self.rng) * (LOGO_GAP_MAX_MS - LOGO_GAP_MIN_MS)
    }

    fn next_chatter(&mut self) -> &'static str {
        let mut idx = self.last_chatter.unwrap_or(usize::MAX);
        while Some(idx) == self.last_chatter && CHATTER.len() > 1 {
            idx = rand_usize(&mut self.rng, CHATTER.len());
        }
        if idx >= CHATTER.len() {
            idx = rand_usize(&mut self.rng, CHATTER.len());
        }
        self.last_chatter = Some(idx);
        CHATTER[idx]
    }

    fn clear_logo(&mut self) {
        self.logo = None;
        self.logo_timer = self.next_logo_delay();
    }

    fn speech_alpha(state: &Speech) -> f32 {
        let fade_in = (state.age / SPEECH_FADE_MS).min(1.0);
        let fade_out = (1.0 - (state.age - SPEECH_HOLD_MS) / SPEECH_FADE_MS).max(0.0);
        fade_in.min(fade_out)
    }

    fn on_logo(&self, x: usize, y: usize) -> bool {
        if let Some(l) = self.logo {
            x >= l.x && x < l.x + LOGO_CELLS && y >= l.y && y < l.y + LOGO_CELLS
        } else {
            false
        }
    }

    fn place_pellet(&mut self) {
        if self.cols == 0 || self.play_rows == 0 {
            return;
        }
        for _ in 0..60 {
            let x = rand_usize(&mut self.rng, self.cols);
            let y = rand_usize(&mut self.rng, self.play_rows);
            if self.occupied.contains(&(x, y)) || self.on_logo(x, y) {
                continue;
            }
            self.pellet = (x, y);
            return;
        }
    }

    fn spawn_snake(&mut self) {
        if self.cols == 0 || self.play_rows == 0 {
            self.body.clear();
            return;
        }
        let y = (self.play_rows / 2).max(1).min(self.play_rows - 1);
        let x = (self.cols / 4).max(2).min(self.cols - 1);
        self.body = vec![(x, y), (x.saturating_sub(1), y), (x.saturating_sub(2), y)];
        self.dir = (1, 0);
        self.pending = None;
        self.grow = 0;
        self.sync_occupied();
        if self.player {
            let ahead = wrap(x as i32 + PLAYER_PELLET_AHEAD, self.cols);
            if !self.occupied.contains(&(ahead, y)) && !self.on_logo(ahead, y) {
                self.pellet = (ahead, y);
            } else {
                self.place_pellet();
            }
        } else {
            self.place_pellet();
        }
    }

    fn spawn_logo(&mut self) {
        let Some(&head) = self.body.first() else {
            return;
        };
        if self.cols < LOGO_CELLS + 6 || self.play_rows < LOGO_CELLS + 3 {
            return;
        }
        let harness = HARNESSES[rand_usize(&mut self.rng, HARNESSES.len())];
        let min_reach = LOGO_CELLS + 4;
        let max_reach = ((self.cols as f32 * 0.55).floor() as usize)
            .clamp(min_reach + 6, LOGO_REACH.max(min_reach + 6));
        let max_x = self.cols.saturating_sub(LOGO_CELLS + 2).max(1);
        let max_y = self.play_rows.saturating_sub(LOGO_CELLS + 1).max(1);

        for _ in 0..60 {
            let x = 1 + rand_usize(&mut self.rng, max_x);
            let y = 1 + rand_usize(&mut self.rng, max_y);
            let cx = x + LOGO_CELLS / 2;
            let cy = y + LOGO_CELLS / 2;
            let raw_dx = cx.abs_diff(head.0);
            let dx = raw_dx.min(self.cols - raw_dx);
            let reach = dx + cy.abs_diff(head.1);
            if reach < min_reach || reach > max_reach {
                continue;
            }
            self.logo = Some(Logo {
                harness,
                x,
                y,
                age: 0.0,
            });
            if self.on_logo(self.pellet.0, self.pellet.1) {
                self.place_pellet();
            }
            return;
        }
    }

    fn think(&mut self) {
        let Some(&head) = self.body.first() else {
            return;
        };
        let target = if let Some(l) = self.logo {
            (l.x + LOGO_CELLS / 2, l.y + LOGO_CELLS / 2)
        } else {
            self.pellet
        };
        let tail = self.body.last().copied();
        let options = [
            self.dir,
            (-self.dir.1, self.dir.0),
            (self.dir.1, -self.dir.0),
        ];

        let mut best = self.dir;
        let mut best_score = f32::NEG_INFINITY;
        for opt in options {
            if opt.0 == -self.dir.0 && opt.1 == -self.dir.1 {
                continue;
            }
            let nx = wrap(head.0 as i32 + opt.0, self.cols);
            let ny = wrap(head.1 as i32 + opt.1, self.play_rows);
            let chasing_tail = tail == Some((nx, ny));
            if self.occupied.contains(&(nx, ny)) && !chasing_tail {
                continue;
            }
            let raw_dx = target.0.abs_diff(nx);
            let dx = raw_dx.min(self.cols - raw_dx) as f32;
            let raw_dy = target.1.abs_diff(ny);
            let dy = raw_dy.min(self.play_rows - raw_dy) as f32;
            let score = -(dx + dy) + next_rand(&mut self.rng) * 0.15;
            if score > best_score {
                best_score = score;
                best = opt;
            }
        }
        self.dir = best;
    }

    fn advance(&mut self) {
        if self.player {
            if let Some(p) = self.pending
                && !(p.0 == -self.dir.0 && p.1 == -self.dir.1)
            {
                self.dir = p;
            }
            self.pending = None;
        } else {
            self.think();
        }
        let Some(&head) = self.body.first() else {
            return;
        };

        let next = (
            wrap(head.0 as i32 + self.dir.0, self.cols),
            wrap(head.1 as i32 + self.dir.1, self.play_rows),
        );
        let tail = self.body.last().copied();
        let hit = self.occupied.contains(&next) && tail != Some(next);
        if hit || self.body.len() > self.max_length() {
            if self.player {
                self.score = 0;
            }
            self.spawn_snake();
            return;
        }

        self.body.insert(0, next);

        if self.on_logo(next.0, next.1) {
            self.clear_logo();
            let text = self.next_chatter();
            self.speech = Some(Speech { text, age: 0.0 });
            self.grow += LOGO_GROWTH;
            if self.player {
                self.score += LOGO_GROWTH as u32;
            }
        } else if next == self.pellet {
            self.grow += 1;
            if self.player {
                self.score += 1;
            }
            self.place_pellet();
        }

        if self.grow > 0 {
            self.grow -= 1;
        } else {
            self.body.pop();
        }

        self.sync_occupied();
    }

    fn relayout(&mut self) {
        let mut seen = HashSet::new();
        let cols = self.cols;
        let play_rows = self.play_rows;
        self.body = self
            .body
            .iter()
            .map(|&(x, y)| (wrap(x as i32, cols), wrap(y as i32, play_rows)))
            .filter(|&cell| seen.insert(cell))
            .collect();
        if self.body.is_empty() {
            self.spawn_snake();
            return;
        }
        self.pellet = (
            wrap(self.pellet.0 as i32, cols),
            wrap(self.pellet.1 as i32, play_rows),
        );
        if let Some(mut l) = self.logo {
            if cols < LOGO_CELLS || play_rows < LOGO_CELLS {
                self.logo = None;
            } else {
                l.x = l.x.min(cols - LOGO_CELLS);
                l.y = l.y.min(play_rows - LOGO_CELLS);
                self.logo = Some(l);
            }
        }
        self.sync_occupied();
        if self.occupied.contains(&self.pellet) || self.on_logo(self.pellet.0, self.pellet.1) {
            self.place_pellet();
        }
    }

    fn boot(&mut self) {
        self.booted = 0.0;
        self.tick_acc = 0.0;
        self.score = 0;
        self.pending = None;
        self.logo = None;
        self.speech = None;
        self.logo_timer = self.next_logo_delay();
        self.spawn_snake();
    }

    fn player_tick(&self) -> f32 {
        let (base, fast) = match self.mode {
            ArcadeMode::Low => (72.0, 54.0),
            ArcadeMode::Mid => (38.0, 26.0),
            ArcadeMode::Hard => (22.0, 16.0),
        };
        if self.body.len() > FAST_AT_LENGTH {
            fast
        } else {
            base
        }
    }

    fn boot_alpha(&self) -> f32 {
        (self.booted / BOOT_FADE_MS).min(1.0)
    }
}

impl GridArcade for SnakeArcade {
    fn resize(&mut self, next_cols: usize, next_rows: usize) {
        if next_cols == self.cols && next_rows == self.rows {
            return;
        }
        let keep_game = self.player && !self.body.is_empty() && self.cols > 0;
        self.cols = next_cols;
        self.rows = next_rows;
        self.play_rows = self.compute_play_rows();
        if keep_game {
            self.relayout();
        } else {
            self.boot();
        }
    }

    fn take_control(&mut self) {
        if self.player {
            return;
        }
        self.player = true;
        self.play_rows = self.compute_play_rows();
        self.boot();
    }

    fn release_control(&mut self) {
        if !self.player {
            return;
        }
        self.player = false;
        self.play_rows = self.compute_play_rows();
        self.boot();
    }

    fn steer(&mut self, x: i32, y: i32) {
        if !self.player {
            return;
        }
        if x.abs() + y.abs() != 1 {
            return;
        }
        if x == -self.dir.0 && y == -self.dir.1 {
            return;
        }
        self.pending = Some((x, y));
    }

    fn set_mode(&mut self, next: ArcadeMode) {
        if self.mode == next {
            return;
        }
        self.mode = next;
        self.tick_acc = 0.0;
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
        false
    }

    fn step(&mut self, dt_ms: f32) {
        if self.cols == 0 || self.play_rows == 0 {
            return;
        }
        self.booted += dt_ms;

        if let Some(ref mut s) = self.speech {
            s.age += dt_ms;
            if s.age >= SPEECH_HOLD_MS + SPEECH_FADE_MS {
                self.speech = None;
            }
        }

        if let Some(ref mut l) = self.logo {
            l.age += dt_ms;
            if l.age >= LOGO_LIFE_MS {
                self.clear_logo();
            }
        } else {
            self.logo_timer -= dt_ms;
            if self.logo_timer <= 0.0 {
                self.spawn_logo();
                if self.logo.is_none() {
                    self.logo_timer = self.next_logo_delay();
                }
            }
        }

        self.tick_acc += dt_ms;
        let tick = if self.player {
            self.player_tick()
        } else if self.body.len() > FAST_AT_LENGTH {
            TICK_FAST_MS
        } else {
            TICK_MS
        };
        while self.tick_acc >= tick {
            self.tick_acc -= tick;
            self.advance();
        }
    }

    fn speech_bubble(&self) -> Option<SpeechBubble> {
        let speech = self.speech.as_ref()?;
        let head = *self.body.first()?;
        Some(SpeechBubble {
            text: speech.text.to_string(),
            x: head.0 as f32,
            y: head.1 as f32,
            alpha: Self::speech_alpha(speech) * self.boot_alpha(),
        })
    }

    fn logo_pickup(&self) -> Option<LogoPickup> {
        let l = self.logo?;
        let fade_in = (l.age / LOGO_FADE_MS).min(1.0);
        let fade_out = ((LOGO_LIFE_MS - l.age) / LOGO_FADE_MS).min(1.0);
        Some(LogoPickup {
            harness: l.harness,
            x: l.x as f32,
            y: l.y as f32,
            cells: LOGO_CELLS,
            alpha: fade_in.min(fade_out).max(0.0) * self.boot_alpha(),
        })
    }

    fn sprites(&self) -> Vec<ArcadeSprite> {
        Vec::new()
    }

    fn fade(&self) -> f32 {
        self.boot_alpha()
    }

    fn stamp(&self, out: &mut [f32], stamp_cols: usize, stamp_rows: usize, tints: &mut [u8]) {
        for (i, &(x, y)) in self.body.iter().enumerate() {
            let value = if i == 0 {
                HEAD_VALUE
            } else {
                (0.72 - i as f32 * 0.018).max(0.42)
            };
            light(
                out,
                tints,
                stamp_cols,
                stamp_rows,
                x,
                y,
                value,
                snake_segment_tint(i),
            );
        }
        let pellet_tint = (1 + (self.body.len() % ARCADE_TINTS)) as u8;
        light(
            out,
            tints,
            stamp_cols,
            stamp_rows,
            self.pellet.0,
            self.pellet.1,
            PELLET_VALUE,
            pellet_tint,
        );

        let alpha = self.boot_alpha();
        if alpha < 0.999 {
            for v in out.iter_mut() {
                *v *= alpha;
            }
        }
    }
}
