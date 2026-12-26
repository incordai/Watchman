//! Exact 1:1 pure-Rust port of `D:\Projects\watchman\src\features\terminal\arcade\pacmanArcade.ts`.

#![forbid(unsafe_code)]

use std::f32::consts::PI;

use super::types::{
    ARCADE_TINTS, ArcadeMode, ArcadeSprite, GridArcade, HARNESSES, LogoPickup, MascotFrame,
    PROJECT_MASCOTS, SpeechBubble, SpriteKind, next_rand, rand_usize, shuffled,
};

const BOOT_FADE_MS: f32 = 420.0;

const IDLE_TILE: usize = 3;
const PLAYER_TILE: usize = 4;

const HUD_ROWS: usize = 5;

const MIN_TILE_COLS: usize = 7;
const MIN_TILE_ROWS: usize = 5;

const IDLE_TICK: f32 = 240.0;

const GHOST_SPEED: f32 = 0.92;
const FRIGHT_SPEED: f32 = 0.55;
const EYES_SPEED: f32 = 2.4;

const FRIGHT_MS: f32 = 7_000.0;
const FRIGHT_FLASH_MS: f32 = 2_200.0;
const FLASH_PERIOD_MS: f32 = 260.0;

const SCATTER_MS: f32 = 7_000.0;
const CHASE_MS: f32 = 20_000.0;

const DEATH_MS: f32 = 1_500.0;
const IDLE_DEATH_MS: f32 = 900.0;
const OVER_MS: f32 = 2_600.0;
const CLEAR_MS: f32 = 1_200.0;
const START_LIVES: u8 = 3;

const PELLET_SCORE: u32 = 10;
const ENERGIZER_SCORE: u32 = 50;
const FRUIT_SCORE: u32 = 200;
const GHOST_SCORES: [u32; 4] = [200, 400, 800, 1600];

const LOGO_WEIGHT: f32 = 60.0;
const EDIBLE_WEIGHT: f32 = 40.0;
const ENERGIZER_WEIGHT: f32 = 2.0;

const GHOST_COUNT: usize = 4;
const GHOST_RELEASE_MS: [f32; 4] = [0.0, 1_600.0, 3_600.0, 6_000.0];

const WALL_VALUE: f32 = 0.26;
const PELLET_VALUE: f32 = 0.78;
const ENERGIZER_VALUE: f32 = 1.0;

pub const PAC_TINT_WALL: u8 = 1;
pub const PAC_TINT_PACMAN: u8 = 2;
pub const PAC_TINT_PELLET: u8 = 3;
pub const PAC_TINT_ENERGIZER: u8 = 4;

#[inline]
pub fn ghost_tint(index: usize) -> u8 {
    (5 + (index % (ARCADE_TINTS - 4))) as u8
}

const BLINK_MS: f32 = 900.0;

const LOGO_FADE_MS: f32 = 500.0;
const LOGO_LIFE_MS: f32 = 12_000.0;
const LOGO_GAP_MIN_MS: f32 = 4_200.0;
const LOGO_GAP_MAX_MS: f32 = 10_500.0;

const SPEECH_FADE_MS: f32 = 260.0;
const SPEECH_HOLD_MS: f32 = 2_200.0;

const FRUIT_CHATTER: &[&str] = &[
    "TOKENS ACQUIRED",
    "CONTEXT LOADED",
    "FRESH WEIGHTS",
    "PROMPT RECEIVED",
    "BYTE SIZED",
    "WARM CACHE",
    "ONE MORE AGENT",
    "GREEN BUILD",
    "LGTM",
    "TRUST THE TESTS",
    "NO HALLUCINATIONS",
    "COFFEE BREAK",
    "SIP SOME WATER",
    "STRETCH TIME",
    "DEEP BREATH",
    "SMALL WINS",
    "REST, THEN SHIP",
];

const CHOMP_CHATTER: &[&str] = &[
    "OUT OF CONTEXT",
    "GARBAGE COLLECTED",
    "TIMED OUT",
    "PROCESS ENDED",
    "ROLLED BACK",
    "EXIT CODE 0",
    "CAUGHT YOU",
];

const CAUGHT_CHATTER: &[&str] = &[
    "RATE LIMITED",
    "STACK OVERFLOW",
    "SEGFAULT",
    "RETRYING...",
    "NEEDS A REVIEW",
    "TRY AGAIN",
    "BREAK TIME",
];

const DIRS: [(i32, i32); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];

#[derive(Clone, Debug)]
struct Maze {
    cols: usize,
    rows: usize,
    wall: Vec<u8>,
}

#[derive(Clone, Copy, Debug, Default)]
struct Mover {
    tx: i32,
    ty: i32,
    dx: i32,
    dy: i32,
    progress: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum GhostState {
    Pen,
    Hunt,
    Fright,
    Eyes,
}

#[derive(Clone, Copy, Debug)]
struct Ghost {
    mover: Mover,
    mascot: &'static str,
    kind: usize,
    state: GhostState,
    release_in: f32,
    scatter: (i32, i32),
    steps: u32,
}

#[derive(Clone, Copy, Debug)]
enum Speaker {
    Pac,
    Ghost(usize),
}

#[derive(Clone, Debug)]
struct Speech {
    text: &'static str,
    age: f32,
    from: Speaker,
}

#[derive(Clone, Copy, Debug)]
struct Logo {
    harness: &'static str,
    tx: i32,
    ty: i32,
    age: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum GhostPhase {
    Scatter,
    Chase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PacStatus {
    Run,
    Dying,
    Clear,
    Over,
}

fn build_maze(tile_cols: usize, tile_rows: usize, rng: &mut u64) -> Maze {
    let cols = if tile_cols % 2 == 1 {
        tile_cols
    } else {
        tile_cols - 1
    };
    let rows = if tile_rows % 2 == 1 {
        tile_rows
    } else {
        tile_rows - 1
    };
    let mut wall = vec![1u8; cols * rows];
    let at = |x: i32, y: i32| (y as usize) * cols + (x as usize);

    let mut stack: Vec<(i32, i32)> = vec![(1, 1)];
    wall[at(1, 1)] = 0;

    while let Some(&(cx, cy)) = stack.last() {
        let mut moved = false;
        for (dx, dy) in shuffled(&DIRS, rng) {
            let nx = cx + dx * 2;
            let ny = cy + dy * 2;
            if nx < 1 || ny < 1 || nx > cols as i32 - 2 || ny > rows as i32 - 2 {
                continue;
            }
            if wall[at(nx, ny)] != 1 {
                continue;
            }
            wall[at(cx + dx, cy + dy)] = 0;
            wall[at(nx, ny)] = 0;
            stack.push((nx, ny));
            moved = true;
            break;
        }
        if !moved {
            stack.pop();
        }
    }

    // Braid: every corridor with a single way out gets a second one.
    let mut y = 1i32;
    while y < rows as i32 - 1 {
        let mut x = 1i32;
        while x < cols as i32 - 1 {
            let exits = DIRS
                .iter()
                .filter(|&&(dx, dy)| wall[at(x + dx, y + dy)] == 0)
                .count();
            if exits <= 1 {
                for (dx, dy) in shuffled(&DIRS, rng) {
                    if wall[at(x + dx, y + dy)] == 1
                        && x + dx * 2 >= 1
                        && y + dy * 2 >= 1
                        && x + dx * 2 <= cols as i32 - 2
                        && y + dy * 2 <= rows as i32 - 2
                    {
                        wall[at(x + dx, y + dy)] = 0;
                        break;
                    }
                }
            }
            x += 2;
        }
        y += 2;
    }

    // Extra loops (12%).
    for y in 1..(rows as i32 - 1) {
        for x in 1..(cols as i32 - 1) {
            if wall[at(x, y)] != 1 {
                continue;
            }
            if (x % 2 == 1) == (y % 2 == 1) {
                continue;
            }
            if next_rand(rng) > 0.12 {
                continue;
            }
            wall[at(x, y)] = 0;
        }
    }

    // Open corridor across the middle row stopping at the border wall.
    let mid = (rows / 2) as i32;
    let tunnel = (if mid % 2 == 1 { mid } else { mid + 1 }).clamp(1, rows as i32 - 2);
    for x in 1..(cols as i32 - 1) {
        wall[at(x, tunnel)] = 0;
    }

    Maze { cols, rows, wall }
}

pub struct PacmanArcade {
    cols: usize,
    rows: usize,
    tile: usize,
    origin_x: i32,
    origin_y: i32,
    maze: Option<Maze>,
    pellets: Vec<u8>,
    pellets_left: usize,
    pac: Mover,
    pac_home: (i32, i32),
    pending: Option<(i32, i32)>,
    chew: f32,
    ghosts: Vec<Ghost>,
    pen: (i32, i32),
    ghost_phase: GhostPhase,
    phase_left: f32,
    fright_left: f32,
    eaten_streak: usize,
    status: PacStatus,
    status_left: f32,
    logo: Option<Logo>,
    logo_timer: f32,
    speech: Option<Speech>,
    last_line: &'static str,
    booted: f32,
    blink: f32,
    player: bool,
    score: u32,
    lives: u8,
    mode: ArcadeMode,
    rng: u64,
}

impl Default for PacmanArcade {
    fn default() -> Self {
        Self {
            cols: 0,
            rows: 0,
            tile: IDLE_TILE,
            origin_x: 0,
            origin_y: 0,
            maze: None,
            pellets: Vec::new(),
            pellets_left: 0,
            pac: Mover::default(),
            pac_home: (0, 0),
            pending: None,
            chew: 0.0,
            ghosts: Vec::new(),
            pen: (0, 0),
            ghost_phase: GhostPhase::Scatter,
            phase_left: SCATTER_MS,
            fright_left: 0.0,
            eaten_streak: 0,
            status: PacStatus::Run,
            status_left: 0.0,
            logo: None,
            logo_timer: 0.0,
            speech: None,
            last_line: "",
            booted: 0.0,
            blink: 0.0,
            player: false,
            score: 0,
            lives: START_LIVES,
            mode: ArcadeMode::Mid,
            rng: 0x1234_5678_9abc_def1,
        }
    }
}

impl PacmanArcade {
    #[inline]
    fn wrap_tx(m: &Maze, x: i32) -> i32 {
        x.rem_euclid(m.cols as i32)
    }

    #[inline]
    fn open(m: &Maze, x: i32, y: i32) -> bool {
        if y < 0 || y >= m.rows as i32 {
            return false;
        }
        let wx = Self::wrap_tx(m, x) as usize;
        m.wall[(y as usize) * m.cols + wx] == 0
    }

    #[inline]
    fn span_x(m: &Maze, a: f32, b: f32) -> f32 {
        let direct = b - a;
        let span = m.cols as f32;
        let around = direct - direct.signum() * span;
        if direct.abs() <= around.abs() {
            direct
        } else {
            around
        }
    }

    #[inline]
    fn tile_distance(m: &Maze, ax: i32, ay: i32, bx: i32, by: i32) -> f32 {
        let dx = Self::span_x(m, ax as f32, bx as f32);
        let dy = (by - ay) as f32;
        dx * dx + dy * dy
    }

    fn nearest_open(m: &Maze, x: i32, y: i32) -> (i32, i32) {
        let sx = x.clamp(1, m.cols as i32 - 2);
        let sy = y.clamp(1, m.rows as i32 - 2);
        if Self::open(m, sx, sy) {
            return (sx, sy);
        }
        let max_r = m.cols.max(m.rows) as i32;
        for radius in 1..max_r {
            for dy in -radius..=radius {
                for dx in -radius..=radius {
                    let nx = sx + dx;
                    let ny = sy + dy;
                    if ny < 1 || ny > m.rows as i32 - 2 {
                        continue;
                    }
                    if Self::open(m, nx, ny) {
                        return (Self::wrap_tx(m, nx), ny);
                    }
                }
            }
        }
        (sx, sy)
    }

    #[inline]
    fn cell_x(&self, tx: f32) -> f32 {
        self.origin_x as f32 + tx * self.tile as f32
    }

    #[inline]
    fn cell_y(&self, ty: f32) -> f32 {
        self.origin_y as f32 + ty * self.tile as f32
    }

    #[inline]
    fn at_x(m: &Mover) -> f32 {
        m.tx as f32 + m.dx as f32 * m.progress
    }

    #[inline]
    fn at_y(m: &Mover) -> f32 {
        m.ty as f32 + m.dy as f32 * m.progress
    }

    fn pac_tick(&self) -> f32 {
        let base = if self.player {
            match self.mode {
                ArcadeMode::Low => 250.0,
                ArcadeMode::Mid => 185.0,
                ArcadeMode::Hard => 135.0,
            }
        } else {
            IDLE_TICK
        };
        base * (self.tile as f32 / PLAYER_TILE as f32)
    }

    fn ghost_tick(&self, state: GhostState) -> f32 {
        let speed = match state {
            GhostState::Eyes => EYES_SPEED,
            GhostState::Fright => FRIGHT_SPEED,
            _ => GHOST_SPEED,
        };
        self.pac_tick() / speed
    }

    fn next_logo_delay(&mut self) -> f32 {
        LOGO_GAP_MIN_MS + next_rand(&mut self.rng) * (LOGO_GAP_MAX_MS - LOGO_GAP_MIN_MS)
    }

    fn say(&mut self, lines: &[&'static str], from: Speaker) {
        if lines.is_empty() {
            return;
        }
        let mut text = self.last_line;
        if lines.len() == 1 {
            text = lines[0];
        } else {
            let mut guard = 0;
            while text == self.last_line && guard < 16 {
                text = lines[rand_usize(&mut self.rng, lines.len())];
                guard += 1;
            }
        }
        self.last_line = text;
        self.speech = Some(Speech {
            text,
            age: 0.0,
            from,
        });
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

    fn scatter_corners(m: &Maze) -> [(i32, i32); 4] {
        let c = m.cols as i32;
        let r = m.rows as i32;
        [(c - 2, 1), (1, 1), (c - 2, r - 2), (1, r - 2)]
    }

    fn place_ghosts(&mut self) {
        let Some(ref m) = self.maze else {
            self.ghosts.clear();
            return;
        };
        let corners = Self::scatter_corners(m);
        let mascots = shuffled(PROJECT_MASCOTS, &mut self.rng);
        self.ghosts = mascots
            .into_iter()
            .take(GHOST_COUNT)
            .enumerate()
            .map(|(index, mascot)| Ghost {
                mover: Mover {
                    tx: self.pen.0,
                    ty: self.pen.1,
                    dx: 0,
                    dy: 0,
                    progress: 0.0,
                },
                mascot: mascot.name,
                kind: index,
                state: GhostState::Pen,
                release_in: GHOST_RELEASE_MS[index.min(3)],
                scatter: corners[index % corners.len()],
                steps: 0,
            })
            .collect();
    }

    fn respawn(&mut self) {
        self.pac = Mover {
            tx: self.pac_home.0,
            ty: self.pac_home.1,
            dx: 0,
            dy: 0,
            progress: 0.0,
        };
        self.pending = None;
        self.chew = 0.0;
        self.fright_left = 0.0;
        self.eaten_streak = 0;
        self.ghost_phase = GhostPhase::Scatter;
        self.phase_left = SCATTER_MS;
        self.place_ghosts();
        self.status = PacStatus::Run;
        self.status_left = 0.0;
    }

    fn fill_pellets(&mut self) {
        let Some(ref m) = self.maze else {
            self.pellets.clear();
            self.pellets_left = 0;
            return;
        };
        let mut pellets = vec![0u8; m.cols * m.rows];
        for y in 0..m.rows {
            for x in 0..m.cols {
                let idx = y * m.cols + x;
                if m.wall[idx] == 0 {
                    pellets[idx] = 1;
                }
            }
        }
        for dy in -1..=1 {
            for dx in -1..=1 {
                let x = Self::wrap_tx(m, self.pen.0 + dx) as usize;
                let y = self.pen.1 + dy;
                if y < 0 || y >= m.rows as i32 {
                    continue;
                }
                pellets[(y as usize) * m.cols + x] = 0;
            }
        }
        pellets[(self.pac_home.1 as usize) * m.cols + (self.pac_home.0 as usize)] = 0;

        for (cx, cy) in Self::scatter_corners(m) {
            let (sx, sy) = Self::nearest_open(m, cx, cy);
            pellets[(sy as usize) * m.cols + (sx as usize)] = 2;
        }

        self.pellets_left = pellets.iter().filter(|&&v| v > 0).count();
        self.pellets = pellets;
    }

    fn rebuild(&mut self) {
        self.tile = if self.player { PLAYER_TILE } else { IDLE_TILE };
        let top = if self.player { HUD_ROWS } else { 0 };
        let avail_rows = self.rows.saturating_sub(top + usize::from(self.player));
        let tile_cols = self.cols / self.tile;
        let tile_rows = avail_rows / self.tile;
        if tile_cols < MIN_TILE_COLS || tile_rows < MIN_TILE_ROWS {
            self.maze = None;
            self.ghosts.clear();
            self.pellets.clear();
            self.pellets_left = 0;
            self.logo = None;
            self.speech = None;
            return;
        }

        let m = build_maze(tile_cols, tile_rows, &mut self.rng);
        self.origin_x = ((self.cols as i32) - (m.cols * self.tile) as i32) / 2;
        self.origin_y = top as i32 + ((avail_rows as i32) - (m.rows * self.tile) as i32) / 2;
        self.pen = Self::nearest_open(&m, (m.cols / 2) as i32, (m.rows / 2) as i32);
        self.pac_home = Self::nearest_open(
            &m,
            (m.cols / 2) as i32,
            ((m.rows as f32) * 0.78).floor() as i32,
        );
        self.maze = Some(m);
        self.fill_pellets();
        self.respawn();
        self.logo = None;
        self.logo_timer = self.next_logo_delay();
        self.speech = None;
    }

    fn boot(&mut self) {
        self.booted = 0.0;
        self.score = 0;
        self.lives = START_LIVES;
        self.rebuild();
    }

    fn flood(
        m: &Maze,
        from_x: i32,
        from_y: i32,
        blocked: Option<&[u8]>,
    ) -> (Vec<i32>, Vec<i32>, usize) {
        let size = m.cols * m.rows;
        let mut dist = vec![-1i32; size];
        let mut prev = vec![-1i32; size];
        let mut queue = vec![0usize; size];
        let mut head = 0usize;
        let mut tail = 0usize;

        let start = (from_y as usize) * m.cols + (from_x as usize);
        dist[start] = 0;
        queue[tail] = start;
        tail += 1;

        while head < tail {
            let at = queue[head];
            head += 1;
            let x = (at % m.cols) as i32;
            let y = (at / m.cols) as i32;
            for (dx, dy) in DIRS {
                let nx = Self::wrap_tx(m, x + dx);
                let ny = y + dy;
                if !Self::open(m, nx, ny) {
                    continue;
                }
                let next = (ny as usize) * m.cols + (nx as usize);
                if dist[next] != -1 {
                    continue;
                }
                if let Some(b) = blocked
                    && b[next] != 0
                {
                    continue;
                }
                dist[next] = dist[at] + 1;
                prev[next] = at as i32;
                queue[tail] = next;
                tail += 1;
            }
        }
        (dist, prev, start)
    }

    fn first_step(m: &Maze, prev: &[i32], start: usize, goal: usize) -> Option<(i32, i32)> {
        let mut at = goal;
        while prev[at] != -1 && prev[at] as usize != start {
            at = prev[at] as usize;
        }
        if prev[at] == -1 {
            return None;
        }
        let x = (at % m.cols) as i32;
        let y = (at / m.cols) as i32;
        let sx = (start % m.cols) as i32;
        let sy = (start / m.cols) as i32;
        let sx_diff = Self::span_x(m, sx as f32, x as f32);
        let dx = if sx_diff > 0.0 {
            1
        } else if sx_diff < 0.0 {
            -1
        } else {
            0
        };
        let dy = (y - sy).signum();
        Some((dx, dy))
    }

    fn think_pac(&mut self) {
        let Some(ref m) = self.maze else {
            return;
        };

        let mut danger = vec![0u8; m.cols * m.rows];
        for ghost in &self.ghosts {
            if ghost.state != GhostState::Hunt {
                continue;
            }
            let gx = Self::at_x(&ghost.mover).round() as i32;
            let gy = Self::at_y(&ghost.mover).round() as i32;
            for dy in -2..=2i32 {
                for dx in -2..=2i32 {
                    if dx.abs() + dy.abs() > 2 {
                        continue;
                    }
                    let x = Self::wrap_tx(m, gx + dx) as usize;
                    let y = gy + dy;
                    if y < 0 || y >= m.rows as i32 {
                        continue;
                    }
                    danger[(y as usize) * m.cols + x] = 1;
                }
            }
        }
        danger[(self.pac.ty as usize) * m.cols + (self.pac.tx as usize)] = 0;

        let mut targets: Vec<(usize, f32)> = Vec::new();
        if self.fright_left > 0.0 {
            for ghost in &self.ghosts {
                if ghost.state != GhostState::Fright {
                    continue;
                }
                let x = Self::wrap_tx(m, Self::at_x(&ghost.mover).round() as i32) as usize;
                let y = (Self::at_y(&ghost.mover).round() as i32).clamp(0, m.rows as i32 - 1)
                    as usize;
                targets.push((y * m.cols + x, EDIBLE_WEIGHT));
            }
        }
        if let Some(l) = self.logo {
            targets.push(((l.ty as usize) * m.cols + (l.tx as usize), LOGO_WEIGHT));
        }
        for (i, &val) in self.pellets.iter().enumerate() {
            if val == 0 {
                continue;
            }
            targets.push((i, if val == 2 { ENERGIZER_WEIGHT } else { 1.0 }));
        }
        if targets.is_empty() {
            return;
        }

        let search = |blocked: Option<&[u8]>| -> Option<(i32, i32)> {
            let (dist, prev, start) = Self::flood(m, self.pac.tx, self.pac.ty, blocked);
            let mut best: Option<(usize, f32)> = None;
            for &(at, weight) in &targets {
                let steps = dist[at];
                if steps < 0 {
                    continue;
                }
                let score = weight / (steps as f32 + 1.0);
                if best.is_none_or(|(_, bs)| score > bs) {
                    best = Some((at, score));
                }
            }
            let (goal, _) = best?;
            Self::first_step(m, &prev, start, goal)
        };

        if let Some((hx, hy)) = search(Some(&danger)).or_else(|| search(None))
            && (hx != 0 || hy != 0)
        {
            self.pac.dx = hx;
            self.pac.dy = hy;
        }
    }

    fn reverse(m: &Maze, mv: &mut Mover) {
        if mv.dx == 0 && mv.dy == 0 {
            return;
        }
        if mv.progress > 0.0 {
            mv.tx = Self::wrap_tx(m, mv.tx + mv.dx);
            mv.ty += mv.dy;
            mv.progress = 1.0 - mv.progress;
        }
        mv.dx = -mv.dx;
        mv.dy = -mv.dy;
    }

    fn eat_at(&mut self, tx: i32, ty: i32) {
        let Some(ref m) = self.maze else {
            return;
        };
        let at = (ty as usize) * m.cols + (tx as usize);
        let value = self.pellets[at];
        if value > 0 {
            self.pellets[at] = 0;
            self.pellets_left = self.pellets_left.saturating_sub(1);
            self.score += if value == 2 {
                ENERGIZER_SCORE
            } else {
                PELLET_SCORE
            };
            if value == 2 {
                self.fright_left = FRIGHT_MS;
                self.eaten_streak = 0;
                for ghost in &mut self.ghosts {
                    if ghost.state == GhostState::Hunt {
                        ghost.state = GhostState::Fright;
                        Self::reverse(m, &mut ghost.mover);
                    }
                }
            }
        }

        if let Some(l) = self.logo
            && l.tx == tx
            && l.ty == ty
        {
            self.clear_logo();
            self.score += FRUIT_SCORE;
            self.say(FRUIT_CHATTER, Speaker::Pac);
        }

        if self.pellets_left == 0 {
            self.status = PacStatus::Clear;
            self.status_left = CLEAR_MS;
            self.say(&["LEVEL CLEAR"], Speaker::Pac);
        }
    }

    fn steer_pac(&mut self) {
        let Some(ref m) = self.maze else {
            return;
        };
        if self.player {
            if let Some((px, py)) = self.pending
                && Self::open(m, self.pac.tx + px, self.pac.ty + py)
            {
                self.pac.dx = px;
                self.pac.dy = py;
                self.pending = None;
                return;
            }
            if (self.pac.dx != 0 || self.pac.dy != 0)
                && Self::open(m, self.pac.tx + self.pac.dx, self.pac.ty + self.pac.dy)
            {
                return;
            }
            self.pac.dx = 0;
            self.pac.dy = 0;
            return;
        }
        self.think_pac();
        if let Some(ref m) = self.maze
            && !Self::open(m, self.pac.tx + self.pac.dx, self.pac.ty + self.pac.dy)
        {
            self.pac.dx = 0;
            self.pac.dy = 0;
        }
    }

    fn target_for(
        m: &Maze,
        ghost: &Ghost,
        lead_pos: Option<(i32, i32)>,
        pac: &Mover,
        pen: (i32, i32),
        phase: GhostPhase,
    ) -> (i32, i32) {
        if ghost.state == GhostState::Eyes {
            return pen;
        }
        if phase == GhostPhase::Scatter {
            return ghost.scatter;
        }
        let px = pac.tx;
        let py = pac.ty;
        match ghost.kind {
            0 => (px, py),
            1 => (
                Self::wrap_tx(m, px + pac.dx * 4),
                (py + pac.dy * 4).clamp(0, m.rows as i32 - 1),
            ),
            2 => {
                let ax = Self::wrap_tx(m, px + pac.dx * 2);
                let ay = (py + pac.dy * 2).clamp(0, m.rows as i32 - 1);
                let Some((lx, ly)) = lead_pos else {
                    return (ax, ay);
                };
                let sx = Self::span_x(m, lx as f32, ax as f32).round() as i32;
                (
                    Self::wrap_tx(m, ax + sx),
                    (ay + (ay - ly)).clamp(0, m.rows as i32 - 1),
                )
            }
            _ => {
                if Self::tile_distance(m, ghost.mover.tx, ghost.mover.ty, px, py) > 64.0 {
                    (px, py)
                } else {
                    ghost.scatter
                }
            }
        }
    }

    fn steer_ghost_idx(&mut self, gi: usize) {
        let Some(ref m) = self.maze else {
            return;
        };
        let lead_pos = self.ghosts.first().map(|g| (g.mover.tx, g.mover.ty));
        let ghost = self.ghosts[gi];
        let mut options: Vec<(i32, i32)> = DIRS
            .iter()
            .copied()
            .filter(|&(dx, dy)| {
                Self::open(m, ghost.mover.tx + dx, ghost.mover.ty + dy)
                    && !(dx == -ghost.mover.dx && dy == -ghost.mover.dy)
            })
            .collect();
        if options.is_empty() {
            options = DIRS
                .iter()
                .copied()
                .filter(|&(dx, dy)| Self::open(m, ghost.mover.tx + dx, ghost.mover.ty + dy))
                .collect();
        }
        if options.is_empty() {
            self.ghosts[gi].mover.dx = 0;
            self.ghosts[gi].mover.dy = 0;
            return;
        }
        if ghost.state == GhostState::Fright {
            let pick_idx = rand_usize(&mut self.rng, options.len());
            let choice = options[pick_idx];
            self.ghosts[gi].mover.dx = choice.0;
            self.ghosts[gi].mover.dy = choice.1;
            return;
        }
        let target = Self::target_for(
            m,
            &ghost,
            lead_pos,
            &self.pac,
            self.pen,
            self.ghost_phase,
        );
        let mut best = options[0];
        let mut best_score = f32::INFINITY;
        for (dx, dy) in options {
            let sc = Self::tile_distance(
                m,
                Self::wrap_tx(m, ghost.mover.tx + dx),
                ghost.mover.ty + dy,
                target.0,
                target.1,
            );
            if sc < best_score {
                best_score = sc;
                best = (dx, dy);
            }
        }
        self.ghosts[gi].mover.dx = best.0;
        self.ghosts[gi].mover.dy = best.1;
    }

    fn move_pac(&mut self, dt_ms: f32) {
        if self.pac.dx == 0 && self.pac.dy == 0 {
            self.steer_pac();
        }
        if self.pac.dx == 0 && self.pac.dy == 0 {
            return;
        }
        let tick = self.pac_tick();
        self.pac.progress += dt_ms / tick;
        self.chew += dt_ms / tick;
        while self.pac.progress >= 1.0 {
            self.pac.progress -= 1.0;
            let next_tx = {
                let Some(ref m) = self.maze else { return };
                Self::wrap_tx(m, self.pac.tx + self.pac.dx)
            };
            self.pac.tx = next_tx;
            self.pac.ty += self.pac.dy;
            self.eat_at(self.pac.tx, self.pac.ty);
            if self.status != PacStatus::Run {
                self.pac.progress = 0.0;
                return;
            }
            self.steer_pac();
            if self.pac.dx == 0 && self.pac.dy == 0 {
                self.pac.progress = 0.0;
                break;
            }
        }
    }

    fn move_ghost_idx(&mut self, gi: usize, dt_ms: f32) {
        if self.ghosts[gi].state == GhostState::Pen {
            self.ghosts[gi].release_in -= dt_ms;
            if self.ghosts[gi].release_in > 0.0 {
                return;
            }
            self.ghosts[gi].state = if self.fright_left > 0.0 {
                GhostState::Fright
            } else {
                GhostState::Hunt
            };
            self.steer_ghost_idx(gi);
            if self.ghosts[gi].mover.dx == 0 && self.ghosts[gi].mover.dy == 0 {
                return;
            }
        }
        if self.ghosts[gi].mover.dx == 0 && self.ghosts[gi].mover.dy == 0 {
            self.steer_ghost_idx(gi);
            if self.ghosts[gi].mover.dx == 0 && self.ghosts[gi].mover.dy == 0 {
                return;
            }
        }

        let tick = self.ghost_tick(self.ghosts[gi].state);
        self.ghosts[gi].mover.progress += dt_ms / tick;
        while self.ghosts[gi].mover.progress >= 1.0 {
            self.ghosts[gi].mover.progress -= 1.0;
            let next_tx = {
                let Some(ref m) = self.maze else { return };
                Self::wrap_tx(m, self.ghosts[gi].mover.tx + self.ghosts[gi].mover.dx)
            };
            self.ghosts[gi].mover.tx = next_tx;
            self.ghosts[gi].mover.ty += self.ghosts[gi].mover.dy;
            self.ghosts[gi].steps += 1;
            if self.ghosts[gi].state == GhostState::Eyes
                && self.ghosts[gi].mover.tx == self.pen.0
                && self.ghosts[gi].mover.ty == self.pen.1
            {
                self.ghosts[gi].state = if self.fright_left > 0.0 {
                    GhostState::Fright
                } else {
                    GhostState::Hunt
                };
            }
            self.steer_ghost_idx(gi);
            if self.ghosts[gi].mover.dx == 0 && self.ghosts[gi].mover.dy == 0 {
                self.ghosts[gi].mover.progress = 0.0;
                break;
            }
        }
    }

    fn die(&mut self) {
        self.status = PacStatus::Dying;
        self.status_left = if self.player { DEATH_MS } else { IDLE_DEATH_MS };
        if self.player {
            self.lives = self.lives.saturating_sub(1);
        }
    }

    fn collide(&mut self) {
        let Some(ref m) = self.maze else {
            return;
        };
        let pac_x = Self::at_x(&self.pac);
        let pac_y = Self::at_y(&self.pac);

        let mut caught_by: Option<usize> = None;
        let mut chomped = false;

        for gi in 0..self.ghosts.len() {
            let st = self.ghosts[gi].state;
            if st == GhostState::Eyes || st == GhostState::Pen {
                continue;
            }
            let dx = Self::span_x(m, Self::at_x(&self.ghosts[gi].mover), pac_x).abs();
            let dy = (Self::at_y(&self.ghosts[gi].mover) - pac_y).abs();
            if dx > 0.6 || dy > 0.6 {
                continue;
            }
            if st == GhostState::Fright {
                self.ghosts[gi].state = GhostState::Eyes;
                self.score += GHOST_SCORES[self.eaten_streak.min(GHOST_SCORES.len() - 1)];
                self.eaten_streak += 1;
                chomped = true;
                continue;
            }
            caught_by = Some(gi);
            break;
        }

        if chomped {
            self.say(CHOMP_CHATTER, Speaker::Pac);
        }
        if let Some(gi) = caught_by {
            self.say(CAUGHT_CHATTER, Speaker::Ghost(gi));
            self.die();
        }
    }

    fn spawn_logo(&mut self) {
        let Some(ref m) = self.maze else {
            return;
        };
        if m.cols <= 2 || m.rows <= 2 {
            return;
        }
        let reach = (LOGO_LIFE_MS * 0.3) / self.pac_tick();
        let cells = self.tile.max(3) as f32;
        for _ in 0..60 {
            let x = 1 + rand_usize(&mut self.rng, m.cols - 2) as i32;
            let y = 1 + rand_usize(&mut self.rng, m.rows - 2) as i32;
            if !Self::open(m, x, y) {
                continue;
            }
            let cx = self.cell_x(x as f32);
            let cy = self.cell_y(y as f32);
            if cx < 0.0 || cx + cells > self.cols as f32 {
                continue;
            }
            if cy < 0.0 || cy + cells > self.rows as f32 {
                continue;
            }
            let steps = Self::span_x(m, self.pac.tx as f32, x as f32).abs()
                + (y - self.pac.ty).abs() as f32;
            if steps < 4.0 || steps > reach {
                continue;
            }
            let harness = HARNESSES[rand_usize(&mut self.rng, HARNESSES.len())];
            self.logo = Some(Logo {
                harness,
                tx: x,
                ty: y,
                age: 0.0,
            });
            return;
        }
    }

    fn boot_alpha(&self) -> f32 {
        (self.booted / BOOT_FADE_MS).min(1.0)
    }

    fn speaker_cell(&self, from: Speaker) -> (f32, f32) {
        let mv = match from {
            Speaker::Pac => Some(&self.pac),
            Speaker::Ghost(i) => self.ghosts.get(i).map(|g| &g.mover),
        };
        let Some(mv) = mv else {
            return (0.0, 0.0);
        };
        (
            (self.cell_x(Self::at_x(mv)) + (self.tile as f32 - 1.0) * 0.5).round(),
            (self.cell_y(Self::at_y(mv)) + (self.tile as f32 - 1.0) * 0.5).round(),
        )
    }
}

impl GridArcade for PacmanArcade {
    fn resize(&mut self, next_cols: usize, next_rows: usize) {
        if next_cols == self.cols && next_rows == self.rows {
            return;
        }
        let keep_game = self.player && self.maze.is_some();
        self.cols = next_cols;
        self.rows = next_rows;
        if keep_game {
            self.rebuild();
        } else {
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
        if !self.player || self.maze.is_none() {
            return;
        }
        if x.abs() + y.abs() != 1 {
            return;
        }
        if self.status != PacStatus::Run {
            return;
        }
        if x == -self.pac.dx && y == -self.pac.dy && (self.pac.dx != 0 || self.pac.dy != 0) {
            if let Some(ref m) = self.maze {
                Self::reverse(m, &mut self.pac);
            }
            self.pending = None;
            return;
        }
        self.pending = Some((x, y));
    }

    fn press(&mut self) {
        if self.player && self.status == PacStatus::Over {
            self.boot();
        }
    }

    fn set_mode(&mut self, next: ArcadeMode) {
        self.mode = next;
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
        self.lives
    }

    fn game_over(&self) -> bool {
        self.status == PacStatus::Over
    }

    fn step(&mut self, dt_ms: f32) {
        self.booted += dt_ms;
        self.blink = (self.blink + dt_ms) % BLINK_MS;
        if self.maze.is_none() {
            return;
        }

        if let Some(ref mut s) = self.speech {
            s.age += dt_ms;
            if s.age >= SPEECH_HOLD_MS + SPEECH_FADE_MS {
                self.speech = None;
            }
        }

        if self.status != PacStatus::Run {
            self.status_left -= dt_ms;
            if self.status_left > 0.0 {
                return;
            }
            match self.status {
                PacStatus::Over => self.boot(),
                PacStatus::Clear => {
                    let kept_score = self.score;
                    let kept_lives = self.lives;
                    self.rebuild();
                    self.score = kept_score;
                    self.lives = kept_lives;
                }
                PacStatus::Dying if self.player && self.lives == 0 => {
                    self.status = PacStatus::Over;
                    self.status_left = OVER_MS;
                    self.say(&["GAME OVER"], Speaker::Pac);
                }
                _ => self.respawn(),
            }
            return;
        }

        if self.fright_left > 0.0 {
            self.fright_left -= dt_ms;
            if self.fright_left <= 0.0 {
                self.fright_left = 0.0;
                self.eaten_streak = 0;
                for ghost in &mut self.ghosts {
                    if ghost.state == GhostState::Fright {
                        ghost.state = GhostState::Hunt;
                    }
                }
            }
        } else {
            self.phase_left -= dt_ms;
            if self.phase_left <= 0.0 {
                self.ghost_phase = match self.ghost_phase {
                    GhostPhase::Scatter => GhostPhase::Chase,
                    GhostPhase::Chase => GhostPhase::Scatter,
                };
                self.phase_left = match self.ghost_phase {
                    GhostPhase::Scatter => SCATTER_MS,
                    GhostPhase::Chase => CHASE_MS,
                };
                if let Some(ref m) = self.maze {
                    for ghost in &mut self.ghosts {
                        if ghost.state == GhostState::Hunt {
                            Self::reverse(m, &mut ghost.mover);
                        }
                    }
                }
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

        self.move_pac(dt_ms);
        if self.status != PacStatus::Run {
            return;
        }
        for gi in 0..self.ghosts.len() {
            self.move_ghost_idx(gi, dt_ms);
        }
        self.collide();
    }

    fn speech_bubble(&self) -> Option<SpeechBubble> {
        let speech = self.speech.as_ref()?;
        self.maze.as_ref()?;
        let (x, y) = self.speaker_cell(speech.from);
        Some(SpeechBubble {
            text: speech.text.to_string(),
            x,
            y,
            alpha: Self::speech_alpha(speech) * self.boot_alpha(),
        })
    }

    fn logo_pickup(&self) -> Option<LogoPickup> {
        let l = self.logo?;
        self.maze.as_ref()?;
        let fade_in = (l.age / LOGO_FADE_MS).min(1.0);
        let fade_out = ((LOGO_LIFE_MS - l.age) / LOGO_FADE_MS).min(1.0);
        let cells = self.tile.max(3);
        Some(LogoPickup {
            harness: l.harness,
            x: self.cell_x(l.tx as f32) + (self.tile as f32 - cells as f32) * 0.5,
            y: self.cell_y(l.ty as f32) + (self.tile as f32 - cells as f32) * 0.5,
            cells,
            alpha: fade_in.min(fade_out).max(0.0) * self.boot_alpha(),
        })
    }

    fn sprites(&self) -> Vec<ArcadeSprite> {
        if self.maze.is_none() {
            return Vec::new();
        }
        let alpha = self.boot_alpha();
        let mut out = Vec::with_capacity(1 + self.ghosts.len());

        let dying = self.status == PacStatus::Dying;
        let mouth = if dying {
            let dur = if self.player { DEATH_MS } else { IDLE_DEATH_MS };
            (1.0 - self.status_left / dur).clamp(0.0, 1.0)
        } else if self.status == PacStatus::Over {
            1.0
        } else {
            0.32 * (self.chew * PI).sin().abs()
        };

        let (pdx, pdy) = if self.pac.dx == 0 && self.pac.dy == 0 {
            (1.0, 0.0)
        } else {
            (self.pac.dx as f32, self.pac.dy as f32)
        };

        out.push(ArcadeSprite {
            kind: SpriteKind::Pacman,
            cx: self.cell_x(Self::at_x(&self.pac)) + (self.tile as f32 - 1.0) * 0.5,
            cy: self.cell_y(Self::at_y(&self.pac)) + (self.tile as f32 - 1.0) * 0.5,
            size: self.tile as f32,
            dx: pdx,
            dy: pdy,
            alpha,
            mouth,
            mascot: "",
            frame: MascotFrame::Rest,
            eyes: false,
            tint: PAC_TINT_PACMAN,
        });

        if self.status == PacStatus::Over {
            return out;
        }

        let flashing = self.fright_left > 0.0
            && self.fright_left < FRIGHT_FLASH_MS
            && ((self.fright_left / FLASH_PERIOD_MS).floor() as i32) % 2 == 0;

        for (index, ghost) in self.ghosts.iter().enumerate() {
            if ghost.state == GhostState::Pen && ghost.release_in > 0.0 {
                continue;
            }
            let frightened = ghost.state == GhostState::Fright;
            let eyes = ghost.state == GhostState::Eyes;
            let g_alpha = alpha
                * if frightened && !flashing {
                    0.4
                } else if dying {
                    0.5
                } else {
                    1.0
                };
            out.push(ArcadeSprite {
                kind: SpriteKind::Ghost,
                cx: self.cell_x(Self::at_x(&ghost.mover)) + (self.tile as f32 - 1.0) * 0.5,
                cy: self.cell_y(Self::at_y(&ghost.mover)) + (self.tile as f32 - 1.0) * 0.5,
                size: self.tile as f32,
                dx: ghost.mover.dx as f32,
                dy: ghost.mover.dy as f32,
                alpha: g_alpha,
                mouth: 0.0,
                mascot: ghost.mascot,
                frame: if ghost.steps % 2 == 0 {
                    MascotFrame::Rest
                } else {
                    MascotFrame::Talk
                },
                eyes,
                tint: if eyes {
                    0
                } else if frightened {
                    1
                } else {
                    ghost_tint(index)
                },
            });
        }
        out
    }

    fn fade(&self) -> f32 {
        self.boot_alpha()
    }

    fn stamp(&self, out: &mut [f32], stamp_cols: usize, stamp_rows: usize, tints: &mut [u8]) {
        let Some(ref m) = self.maze else {
            return;
        };
        let alpha = self.boot_alpha();
        let dim = if self.status == PacStatus::Over {
            0.35
        } else {
            1.0
        };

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

        let pellet_offset = ((self.tile - 1) / 2) as i32;
        let pulse = 0.72 + 0.28 * ((self.blink / BLINK_MS) * PI * 2.0).sin();
        let energizer_span = (self.tile - 1).max(2) as i32;

        for ty in 0..m.rows {
            for tx in 0..m.cols {
                let at = ty * m.cols + tx;
                let px = self.origin_x + (tx * self.tile) as i32;
                let py = self.origin_y + (ty * self.tile) as i32;
                if m.wall[at] == 1 {
                    for dy in 0..(self.tile as i32) {
                        for dx in 0..(self.tile as i32) {
                            light(px + dx, py + dy, WALL_VALUE * dim, PAC_TINT_WALL);
                        }
                    }
                    continue;
                }
                let pellet = self.pellets[at];
                if pellet == 0 {
                    continue;
                }
                if pellet == 2 {
                    for dy in 0..energizer_span {
                        for dx in 0..energizer_span {
                            light(
                                px + dx,
                                py + dy,
                                ENERGIZER_VALUE * pulse * dim,
                                PAC_TINT_ENERGIZER,
                            );
                        }
                    }
                } else {
                    light(
                        px + pellet_offset,
                        py + pellet_offset,
                        PELLET_VALUE * dim,
                        PAC_TINT_PELLET,
                    );
                }
            }
        }

        if alpha < 0.999 {
            for v in out.iter_mut() {
                *v *= alpha;
            }
        }
    }
}
