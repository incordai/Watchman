//! Complete 1:1 Pure-Rust GPU Arcade & Composer Runner Engine:
//! - Playable Composer Runner Jump Game (`runnerGame.ts` + `composerRunner.ts`)
//! - Empty-Session Arcade Strip (`TerminalGridBackground.tsx` + `terminal/arcade/*`):
//!   1. Pac-Man (`pacmanArcade.ts`)
//!   2. Snake (`snakeArcade.ts`)
//!   3. Chess (`chessArcade.ts` + `chessRules.ts`)
//!   4. Blocks (`blocksArcade.ts` + `blocksRules.ts`)
//!   5. Code Puzzle (`CodePuzzle.tsx`)

#![forbid(unsafe_code)]

pub mod blocks;
pub mod blocks_rules;
pub mod chess;
pub mod chess_rules;
pub mod code_puzzle;
pub mod pacman;
pub mod runner;
pub mod snake;
pub mod types;

pub use blocks::BlocksArcade;
pub use chess::ChessArcade;
pub use code_puzzle::{CODE_LANGUAGES, CODE_PUZZLES, CodePuzzleItem, CodePuzzleState, PuzzleStatus};
pub use pacman::PacmanArcade;
pub use runner::{
    COIN_SIZE, COLLECT_POP_MS, COLLECT_POP_PX, EXIT_MS, PUFF_MS, RUNNER_INSET, RunnerBug,
    RunnerBugKind, RunnerCoin, RunnerGameState, TakeoffPuff, exit_jump_y, game_jump_peak,
    idle_coin_hover, lift_scale, sprite_clip_bottom,
};
pub use snake::SnakeArcade;
pub use types::{
    ARCADE_TINTS, ArcadeColourMode, ArcadeGameId, ArcadeMode, ArcadeSprite, BUBBLE_EASE, CELL,
    GAP, GridArcade, HARNESSES, LogoPickup, MASCOT_GRID, MascotFrame, PITCH, PROJECT_MASCOTS,
    ProjectMascot, Rgb, SLIDE_HOLD_MS, SpeechBubble, SpriteKind, arcade_palette, find_mascot,
    hex_rgb, palette_for, rgb_hex, slot_rgb, step_slider, to_rgb,
};

/// Slide track transition duration (`duration-700 ease-in-out` in `TerminalGridBackground.tsx`).
const SLIDE_TRANSITION_MS: f32 = 700.0;

pub struct ArcadeState {
    pub slide_idx: usize,
    pub slide_dir: i8,
    pub slide_from: f32,
    pub slide_anim_x: f32,
    pub slide_anim_ms: f32,
    pub auto_slide_ms: f32,
    pub hovered: bool,
    pub playing: bool,
    pub detached_window: bool,
    pub game_window: Option<rune::WindowHandle>,
    pub game_window_on_top: bool,
    pub mode: ArcadeMode,
    pub colour_mode: ArcadeColourMode,
    pub picked_hex: String,
    pub picked_hue: f32,
    pub settings_open: bool,
    pub viewport_w: f32,
    pub viewport_h: f32,
    pub strip_w: f32,
    pub strip_h: f32,
    pub grid_cols: usize,
    pub grid_rows: usize,
    pub aim: Option<(f32, f32)>,
    pub aim_smooth: (f32, f32),
    pub pointer_local: (f32, f32),
    pub bubble_at: [Option<(f32, f32)>; 4],
    pub anim_ms: f32,
    pub last_tick_secs: f64,
    pub pacman: PacmanArcade,
    pub snake: SnakeArcade,
    pub chess: ChessArcade,
    pub blocks: BlocksArcade,
    pub code_puzzle: CodePuzzleState,
}

impl Default for ArcadeState {
    fn default() -> Self {
        let (colour_mode, picked_hex) = types::load_colour_prefs();
        let strip_w = 920.0;
        let strip_h = 196.0;
        let cols = (strip_w / PITCH).ceil() as usize;
        let rows = (strip_h / PITCH).ceil() as usize;

        let mut pacman = PacmanArcade::default();
        let mut snake = SnakeArcade::default();
        let mut chess = ChessArcade::default();
        let mut blocks = BlocksArcade::default();
        pacman.resize(cols, rows);
        snake.resize(cols, rows);
        chess.resize(cols, rows);
        blocks.resize(cols, rows);

        Self {
            slide_idx: 0,
            slide_dir: 1,
            slide_from: 0.0,
            slide_anim_x: 0.0,
            slide_anim_ms: SLIDE_TRANSITION_MS,
            auto_slide_ms: 0.0,
            hovered: false,
            playing: false,
            detached_window: false,
            game_window: None,
            game_window_on_top: false,
            mode: ArcadeMode::Mid,
            colour_mode,
            picked_hex,
            picked_hue: 210.0,
            settings_open: false,
            viewport_w: 820.0,
            viewport_h: 480.0,
            strip_w,
            strip_h,
            grid_cols: cols,
            grid_rows: rows,
            aim: None,
            aim_smooth: (strip_w * 0.5, strip_h * 0.5),
            pointer_local: (0.0, 0.0),
            bubble_at: [None; 4],
            anim_ms: 0.0,
            last_tick_secs: 0.0,
            pacman,
            snake,
            chess,
            blocks,
            code_puzzle: CodePuzzleState::default(),
        }
    }
}

impl ArcadeState {
    pub fn current_game(&self) -> ArcadeGameId {
        ArcadeGameId::ALL[self.slide_idx % ArcadeGameId::ALL.len()]
    }

    pub fn board(&self, idx: usize) -> Option<&dyn GridArcade> {
        match idx {
            0 => Some(&self.pacman),
            1 => Some(&self.snake),
            2 => Some(&self.chess),
            3 => Some(&self.blocks),
            _ => None,
        }
    }

    pub fn board_mut(&mut self, idx: usize) -> Option<&mut dyn GridArcade> {
        match idx {
            0 => Some(&mut self.pacman),
            1 => Some(&mut self.snake),
            2 => Some(&mut self.chess),
            3 => Some(&mut self.blocks),
            _ => None,
        }
    }

    pub fn current_score(&self) -> u32 {
        match self.current_game() {
            ArcadeGameId::Pacman => self.pacman.score(),
            ArcadeGameId::Snake => self.snake.score(),
            ArcadeGameId::Chess => self.chess.score(),
            ArcadeGameId::Blocks => self.blocks.score(),
            ArcadeGameId::CodePuzzle => self.code_puzzle.solved_count,
        }
    }

    pub fn current_lives(&self) -> u8 {
        match self.current_game() {
            ArcadeGameId::Pacman => self.pacman.lives(),
            _ => 0,
        }
    }

    /// Resize all 4 grid boards to match the active canvas pixel dimensions (`TerminalGridBackground.tsx::layout`).
    pub fn resize_pixels(&mut self, width: f32, height: f32) {
        if width <= 1.0 || height <= 1.0 {
            return;
        }
        let next_cols = (width / PITCH).ceil() as usize;
        let next_rows = (height / PITCH).ceil() as usize;
        if next_cols == self.grid_cols && next_rows == self.grid_rows {
            return;
        }
        self.grid_cols = next_cols;
        self.grid_rows = next_rows;
        self.pacman.resize(next_cols, next_rows);
        self.snake.resize(next_cols, next_rows);
        self.chess.resize(next_cols, next_rows);
        self.blocks.resize(next_cols, next_rows);
    }

    pub fn set_strip_size(&mut self, w: f32, h: f32) {
        if w > 80.0 && h > 40.0 {
            self.strip_w = w;
            self.strip_h = h;
            if !self.playing && !self.detached_window {
                self.resize_pixels(w, h);
            }
        }
    }

    pub fn set_viewport_size(&mut self, w: f32, h: f32) {
        if w > 80.0 && h > 80.0 {
            self.viewport_w = w;
            self.viewport_h = h;
            if self.playing || self.detached_window {
                self.resize_pixels(w, h);
            }
        }
    }

    pub fn set_mode(&mut self, next: ArcadeMode) {
        self.mode = next;
        if let Some(b) = self.board_mut(self.slide_idx) {
            b.set_mode(next);
        }
    }

    pub fn set_colour_mode(&mut self, next: ArcadeColourMode) {
        self.colour_mode = next;
        types::save_colour_prefs(self.colour_mode, &self.picked_hex);
    }

    pub fn pick_colour_hue(&mut self, hue: f32) {
        self.picked_hue = hue;
        let rgb = to_rgb(hue, 0.78, 0.58);
        self.picked_hex = rgb_hex(rgb);
        self.colour_mode = ArcadeColourMode::Pick;
        types::save_colour_prefs(self.colour_mode, &self.picked_hex);
    }

    pub fn take_control(&mut self) {
        if self.playing {
            return;
        }
        self.playing = true;
        self.settings_open = false;
        self.auto_slide_ms = 0.0;
        self.slide_anim_x = self.slide_idx as f32;
        self.slide_from = self.slide_idx as f32;
        self.slide_anim_ms = SLIDE_TRANSITION_MS;

        let (w, h) = if self.detached_window {
            (640.0, 460.0)
        } else {
            (self.viewport_w, self.viewport_h)
        };
        self.resize_pixels(w, h);
        let mode = self.mode;
        if let Some(b) = self.board_mut(self.slide_idx) {
            b.set_mode(mode);
            b.take_control();
        }
    }

    pub fn release_control(&mut self) {
        if let Some(b) = self.board_mut(self.slide_idx) {
            b.release_control();
        }
        if let Some(win) = self.game_window.take() {
            win.close();
        }
        self.playing = false;
        self.detached_window = false;
        self.game_window_on_top = false;
        self.settings_open = false;
        self.auto_slide_ms = 0.0;
        self.aim = None;
        let (w, h) = (self.strip_w, self.strip_h);
        self.resize_pixels(w, h);
    }

    pub fn restart_current(&mut self) {
        if self.current_game() == ArcadeGameId::CodePuzzle {
            self.code_puzzle.next_puzzle();
            return;
        }
        let mode = self.mode;
        if let Some(b) = self.board_mut(self.slide_idx) {
            b.release_control();
            b.set_mode(mode);
            b.take_control();
        }
    }

    pub fn show_slide(&mut self, idx: usize) {
        let next = idx % ArcadeGameId::ALL.len();
        if next == self.slide_idx {
            return;
        }
        self.slide_dir = if next > self.slide_idx { 1 } else { -1 };
        self.slide_from = self.slide_anim_x;
        self.slide_idx = next;
        self.slide_anim_ms = 0.0;
        self.auto_slide_ms = 0.0;
    }

    pub fn steer(&mut self, dx: i32, dy: i32) {
        if let Some(b) = self.board_mut(self.slide_idx) {
            b.steer(dx, dy);
        }
    }

    pub fn press_action(&mut self) {
        if let Some(b) = self.board_mut(self.slide_idx) {
            b.press();
        }
    }

    pub fn set_pointer_local(&mut self, x: f32, y: f32) {
        self.pointer_local = (x, y);
    }

    pub fn click_at_pointer(&mut self) {
        if !self.playing && !self.detached_window {
            return;
        }
        let col = (self.pointer_local.0 / PITCH).floor() as i32;
        let row = (self.pointer_local.1 / PITCH).floor() as i32;
        if let Some(b) = self.board_mut(self.slide_idx) {
            b.point_at(col, row);
        }
    }

    pub fn set_aim(&mut self, x: f32, y: f32) {
        if self.aim.is_none() {
            self.aim_smooth = (x, y);
        }
        self.aim = Some((x, y));
    }

    pub fn clear_aim(&mut self) {
        self.aim = None;
    }

    fn update_bubble(&mut self, board_idx: usize, width: f32) {
        let bubble = self.board(board_idx).and_then(|b| b.speech_bubble());
        let Some(b) = bubble else {
            self.bubble_at[board_idx] = None;
            return;
        };
        let target = (b.x * PITCH, b.y * PITCH);
        let cur = self.bubble_at[board_idx];
        let wrapped = cur.is_some_and(|(cx, _)| (target.0 - cx).abs() > width / 3.0);
        self.bubble_at[board_idx] = match cur {
            None => Some(target),
            Some(_) if wrapped => Some(target),
            Some((cx, cy)) => Some((
                cx + (target.0 - cx) * BUBBLE_EASE,
                cy + (target.1 - cy) * BUBBLE_EASE,
            )),
        };
    }

    pub fn tick(&mut self, now_secs: f64) -> bool {
        let dt_ms = if self.last_tick_secs > 0.0 {
            ((now_secs - self.last_tick_secs) * 1000.0).clamp(1.0, 64.0) as f32
        } else {
            16.0
        };
        self.last_tick_secs = now_secs;
        self.anim_ms = (self.anim_ms + dt_ms) % 60_000.0;

        let controlled = self.playing || self.detached_window;

        // Smooth horizontal slide track animation (`duration-700 ease-in-out`).
        if controlled {
            self.slide_anim_x = self.slide_idx as f32;
            self.slide_from = self.slide_idx as f32;
            self.slide_anim_ms = SLIDE_TRANSITION_MS;
        } else if self.slide_anim_ms < SLIDE_TRANSITION_MS {
            self.slide_anim_ms = (self.slide_anim_ms + dt_ms).min(SLIDE_TRANSITION_MS);
            let t = self.slide_anim_ms / SLIDE_TRANSITION_MS;
            // CSS ease-in-out cubic approximation.
            let ease = if t < 0.5 {
                4.0 * t * t * t
            } else {
                1.0 - (-2.0 * t + 2.0).powi(3) * 0.5
            };
            self.slide_anim_x = self.slide_from + (self.slide_idx as f32 - self.slide_from) * ease;
        } else {
            self.slide_anim_x = self.slide_idx as f32;
        }

        // Smooth magnet cursor follow for PlayGhost (`duration-100 ease-out`).
        let (tx, ty) = self
            .aim
            .unwrap_or((self.strip_w * 0.5, self.strip_h * 0.5));
        let k = (dt_ms / 70.0).clamp(0.0, 1.0);
        self.aim_smooth.0 += (tx - self.aim_smooth.0) * k;
        self.aim_smooth.1 += (ty - self.aim_smooth.1) * k;

        // Idle slider auto-advance (`SLIDE_HOLD_MS = 16_000`).
        if !controlled && !self.hovered {
            self.auto_slide_ms += dt_ms;
            if self.auto_slide_ms >= SLIDE_HOLD_MS {
                self.auto_slide_ms = 0.0;
                let (next_idx, next_dir) =
                    step_slider(self.slide_idx, self.slide_dir, ArcadeGameId::ALL.len());
                self.slide_from = self.slide_anim_x;
                self.slide_idx = next_idx;
                self.slide_dir = next_dir;
                self.slide_anim_ms = 0.0;
            }
        }

        let active_w = if controlled {
            if self.detached_window {
                640.0
            } else {
                self.viewport_w
            }
        } else {
            self.strip_w
        };

        // Just like `TerminalGridBackground.tsx`:
        // - Live game only ticks the active board.
        // - Idle keeps all 4 canvas boards moving so sliding never reveals a frozen frame.
        if controlled {
            match self.current_game() {
                ArcadeGameId::Pacman => {
                    self.pacman.step(dt_ms);
                    self.update_bubble(0, active_w);
                }
                ArcadeGameId::Snake => {
                    self.snake.step(dt_ms);
                    self.update_bubble(1, active_w);
                }
                ArcadeGameId::Chess => {
                    self.chess.step(dt_ms);
                    self.update_bubble(2, active_w);
                }
                ArcadeGameId::Blocks => {
                    self.blocks.step(dt_ms);
                    self.update_bubble(3, active_w);
                }
                ArcadeGameId::CodePuzzle => self.code_puzzle.tick(dt_ms),
            }
        } else {
            self.pacman.step(dt_ms);
            self.snake.step(dt_ms);
            self.chess.step(dt_ms);
            self.blocks.step(dt_ms);
            self.code_puzzle.tick(dt_ms);
            for i in 0..4 {
                self.update_bubble(i, active_w);
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runner_game_jumps_scores_and_restarts() {
        let mut g = RunnerGameState::default();
        assert!(g.start_or_jump(320.0, 67.0));
        assert!(g.playing);
        assert!(g.vy > 0.0);
        g.tick(1.0, 320.0, 67.0);
        g.tick(1.03, 320.0, 67.0);
        assert!(g.y > 0.0);
        assert!(g.ran > 0.0);
        g.exit();
        assert!(!g.playing);
    }

    #[test]
    fn all_five_arcade_games_tick_and_respond() {
        let mut a = ArcadeState::default();
        for idx in 0..ArcadeGameId::ALL.len() {
            a.show_slide(idx);
            a.take_control();
            a.steer(1, 0);
            a.tick(1.0 + idx as f64 * 0.1);
            a.tick(1.25 + idx as f64 * 0.1);
            a.press_action();
            a.restart_current();
            a.release_control();
        }
        let ans = a.code_puzzle.current().answer;
        a.code_puzzle.pick_piece(ans);
        assert_eq!(a.code_puzzle.status, PuzzleStatus::Solved);
        assert_eq!(a.code_puzzle.solved_count, 1);
    }
}
