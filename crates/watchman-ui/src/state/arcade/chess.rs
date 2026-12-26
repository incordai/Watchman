//! Exact 1:1 pure-Rust port of `D:\Projects\watchman\src\features\terminal\arcade\chessArcade.ts`.

#![forbid(unsafe_code)]

use std::collections::HashSet;

use super::chess_rules::{
    DrawReason, Move, Outcome, PieceType, Position, Side, best_move, file, in_check, king_square,
    legal_moves, make_move, outcome, piece_value, rank, start_position,
};
use super::types::{ArcadeMode, ArcadeSprite, GridArcade, LogoPickup, SpeechBubble};

const BOOT_FADE_MS: f32 = 420.0;

const IDLE_MOVE_MS: f32 = 900.0;
const IDLE_REST_MS: f32 = 3_200.0;
const IDLE_MAX_PLIES: u32 = 160;
const PAN_MS: f32 = 450.0;
const REPLY_MS: f32 = 420.0;

const HUD_ROWS: usize = 5;
const MIN_SQUARE: i32 = 3;
const MAX_SQUARE: i32 = 11;

const SPEECH_FADE_MS: f32 = 260.0;
const SPEECH_HOLD_MS: f32 = 2_200.0;

const LIGHT_SQUARE: f32 = 0.16;
const DARK_SQUARE: f32 = 0.07;
const LAST_MOVE: f32 = 0.24;
const SELECTED: f32 = 0.34;
const CHECKED_KING: f32 = 0.42;
const TARGET: f32 = 0.62;
const CURSOR: f32 = 0.85;
const WHITE_PIECE: f32 = 1.0;
const BLACK_PIECE: f32 = 0.5;

pub const CHESS_TINT_MARK: u8 = 1;
pub const CHESS_TINT_CHECK: u8 = 2;
pub const CHESS_TINT_WHITE: u8 = 4;
pub const CHESS_TINT_BLACK: u8 = 6;

const HOME_RANK: usize = 7;

fn glyph_5x5(kind: PieceType) -> [&'static str; 5] {
    match kind {
        PieceType::P => [".....", ".....", "..#..", ".###.", ".###."],
        PieceType::N => [".##..", "####.", "..##.", ".###.", "#####"],
        PieceType::B => ["..#..", ".#.#.", ".###.", "..#..", ".###."],
        PieceType::R => ["#.#.#", "#####", ".###.", ".###.", "#####"],
        PieceType::Q => ["#.#.#", ".###.", "..#..", ".###.", "#####"],
        PieceType::K => ["..#..", ".###.", "..#..", ".###.", "#####"],
    }
}

fn glyph_3x3(kind: PieceType) -> [&'static str; 3] {
    match kind {
        PieceType::P => ["...", ".#.", "###"],
        PieceType::N => ["##.", ".##", "###"],
        PieceType::B => [".#.", ".#.", "###"],
        PieceType::R => ["#.#", "###", "###"],
        PieceType::Q => ["#.#", ".#.", "###"],
        PieceType::K => [".#.", "###", "###"],
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ChessLayout {
    pub square: i32,
    pub left: i32,
    pub top: i32,
}

pub fn chess_layout(cols: usize, rows: usize) -> ChessLayout {
    let avail_rows = (rows as i32 - HUD_ROWS as i32 - 1).max(0);
    let square = MAX_SQUARE
        .min(avail_rows / 8)
        .min(((cols as i32) - 2) / 8)
        .max(MIN_SQUARE);
    let span = square * 8;
    ChessLayout {
        square,
        left: (((cols as i32) - span) / 2).max(0),
        top: HUD_ROWS as i32 + ((avail_rows - span) / 2).max(0),
    }
}

pub fn idle_layout(cols: usize, rows: usize) -> (i32, i32, i32) {
    let square = ((cols as i32) / 8)
        .min((rows as i32) - 2)
        .max(MIN_SQUARE);
    let span = square * 8;
    let left = (((cols as i32) - span) / 2).max(0);
    let lowest = ((rows as i32) - span).min(0);
    (square, left, lowest)
}

pub fn idle_view_top(cols: usize, rows: usize, focus_rank: usize) -> f32 {
    let (square, _, lowest) = idle_layout(cols, rows);
    let centred = (rows as f32) * 0.5 - (focus_rank as f32 + 0.5) * square as f32;
    centred.clamp(lowest as f32, 0.0)
}

fn result_text(result: Outcome, player: bool) -> &'static str {
    match result {
        Outcome::Checkmate { winner } => {
            if !player {
                "CHECKMATE"
            } else if winner == Side::W {
                "CHECKMATE — YOU WIN"
            } else {
                "CHECKMATE — YOU LOSE"
            }
        }
        Outcome::Stalemate => "STALEMATE",
        Outcome::Draw { reason } => match reason {
            DrawReason::FiftyMove => "DRAW — FIFTY MOVES",
            DrawReason::Material => "DRAW",
        },
        Outcome::Playing { check } => {
            if check {
                "CHECK!"
            } else {
                ""
            }
        }
    }
}

#[derive(Clone, Debug)]
struct Speech {
    text: &'static str,
    age: f32,
}

pub struct ChessArcade {
    cols: usize,
    rows: usize,
    player: bool,
    mode: ArcadeMode,
    pos: Position,
    moves: Vec<Move>,
    result: Outcome,
    last_move: Option<Move>,
    plies: u32,
    cursor: usize,
    selected: Option<usize>,
    view_top: f32,
    timer: f32,
    booted: f32,
    score: u32,
    speech: Option<Speech>,
    rng: u64,
}

impl Default for ChessArcade {
    fn default() -> Self {
        let pos = start_position();
        let moves = legal_moves(&pos);
        let result = outcome(&pos, &moves);
        Self {
            cols: 0,
            rows: 0,
            player: false,
            mode: ArcadeMode::Mid,
            pos,
            moves,
            result,
            last_move: None,
            plies: 0,
            cursor: 52, // e2
            selected: None,
            view_top: 0.0,
            timer: 0.0,
            booted: 0.0,
            score: 0,
            speech: None,
            rng: 0xc0ff_ee12_3456_789b,
        }
    }
}

impl ChessArcade {
    fn layout(&self) -> ChessLayout {
        if self.player {
            return chess_layout(self.cols, self.rows);
        }
        let (square, left, _) = idle_layout(self.cols, self.rows);
        ChessLayout {
            square,
            left,
            top: self.view_top.round() as i32,
        }
    }

    fn focus_rank(&self) -> usize {
        self.last_move.map_or(HOME_RANK, |m| rank(m.to))
    }

    fn say(&mut self, text: &'static str) {
        if !text.is_empty() {
            self.speech = Some(Speech { text, age: 0.0 });
        }
    }

    fn reset(&mut self) {
        self.pos = start_position();
        self.moves = legal_moves(&self.pos);
        self.result = outcome(&self.pos, &self.moves);
        self.last_move = None;
        self.plies = 0;
        self.selected = None;
        self.cursor = 52;
        self.timer = 0.0;
        self.score = 0;
        self.speech = None;
        self.view_top = idle_view_top(self.cols, self.rows, HOME_RANK);
    }

    fn boot(&mut self) {
        self.booted = 0.0;
        self.reset();
    }

    fn play(&mut self, mv: Move) {
        if self.player
            && self.pos.turn == Side::W
            && let Some(cap) = mv.captured
        {
            self.score += (piece_value(cap) / 100) as u32;
        }
        self.pos = make_move(&self.pos, mv);
        self.moves = legal_moves(&self.pos);
        self.result = outcome(&self.pos, &self.moves);
        self.last_move = Some(mv);
        self.plies += 1;
        self.timer = 0.0;
        let text = result_text(self.result, self.player);
        if !matches!(self.result, Outcome::Playing { .. }) || self.player {
            self.say(text);
        }
    }

    fn think(&mut self, depth: u8, jitter: f32) {
        if let Some(mv) = best_move(&self.pos, depth, jitter, &mut self.rng) {
            self.play(mv);
        }
    }

    fn act(&mut self) {
        if !self.player {
            return;
        }
        if !matches!(self.result, Outcome::Playing { .. }) {
            self.reset();
            return;
        }
        if self.pos.turn != Side::W {
            return;
        }
        let piece = self.pos.board[self.cursor];
        if let Some(sel) = self.selected
            && let Some(&choice) = self.moves.iter().find(|m| {
                m.from == sel
                    && m.to == self.cursor
                    && (m.promotion.is_none() || m.promotion == Some(PieceType::Q))
            })
        {
            self.selected = None;
            self.play(choice);
            return;
        }
        if piece.is_some_and(|p| p.side == Side::W)
            && self.moves.iter().any(|m| m.from == self.cursor)
        {
            self.selected = if self.selected == Some(self.cursor) {
                None
            } else {
                Some(self.cursor)
            };
        } else {
            self.selected = None;
        }
    }

    fn boot_alpha(&self) -> f32 {
        (self.booted / BOOT_FADE_MS).min(1.0)
    }
}

impl GridArcade for ChessArcade {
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
        if !self.player {
            return;
        }
        let f = (file(self.cursor) as i32 + x).clamp(0, 7) as usize;
        let r = (rank(self.cursor) as i32 + y).clamp(0, 7) as usize;
        self.cursor = r * 8 + f;
    }

    fn press(&mut self) {
        self.act();
    }

    fn point_at(&mut self, col: i32, row: i32) {
        if !self.player {
            return;
        }
        let lay = chess_layout(self.cols, self.rows);
        if col < lay.left || row < lay.top {
            return;
        }
        let f = (col - lay.left) / lay.square;
        let r = (row - lay.top) / lay.square;
        if !(0..8).contains(&f) || !(0..8).contains(&r) {
            return;
        }
        self.cursor = (r as usize) * 8 + (f as usize);
        self.act();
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
        0
    }

    fn game_over(&self) -> bool {
        self.player && !matches!(self.result, Outcome::Playing { .. })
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
        self.timer += dt_ms;

        if !self.player {
            let target = idle_view_top(self.cols, self.rows, self.focus_rank());
            self.view_top += (target - self.view_top) * (dt_ms / PAN_MS).min(1.0);
            if !matches!(self.result, Outcome::Playing { .. }) || self.plies >= IDLE_MAX_PLIES {
                if self.timer >= IDLE_REST_MS {
                    self.reset();
                }
                return;
            }
            if self.timer >= IDLE_MOVE_MS {
                self.think(1, 40.0);
            }
            return;
        }

        if matches!(self.result, Outcome::Playing { .. })
            && self.pos.turn == Side::B
            && self.timer >= REPLY_MS
        {
            let (depth, jitter) = match self.mode {
                ArcadeMode::Low => (1, 80.0),
                ArcadeMode::Mid => (2, 20.0),
                ArcadeMode::Hard => (3, 0.0),
            };
            self.think(depth, jitter);
        }
    }

    fn speech_bubble(&self) -> Option<SpeechBubble> {
        let speech = self.speech.as_ref()?;
        let lay = self.layout();
        let fade_in = (speech.age / SPEECH_FADE_MS).min(1.0);
        let fade_out = (1.0 - (speech.age - SPEECH_HOLD_MS) / SPEECH_FADE_MS).max(0.0);
        let y = if self.player {
            lay.top + lay.square * 3
        } else {
            (lay.top + (self.focus_rank() as i32) * lay.square).max(1)
        };
        Some(SpeechBubble {
            text: speech.text.to_string(),
            x: (lay.left + lay.square * 4) as f32,
            y: y as f32,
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
        let checked = if self.result != Outcome::Stalemate && in_check(&self.pos, self.pos.turn) {
            king_square(&self.pos, self.pos.turn)
        } else {
            None
        };
        let targets: HashSet<usize> = if self.player
            && let Some(sel) = self.selected
        {
            self.moves
                .iter()
                .filter(|m| m.from == sel)
                .map(|m| m.to)
                .collect()
        } else {
            HashSet::new()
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

        let sq_sz = lay.square;
        for sq in 0..64 {
            let x0 = lay.left + (file(sq) as i32) * sq_sz;
            let y0 = lay.top + (rank(sq) as i32) * sq_sz;
            if y0 >= stamp_rows as i32 || y0 + sq_sz <= 0 {
                continue;
            }
            let mut base = if (file(sq) + rank(sq)).is_multiple_of(2) {
                LIGHT_SQUARE
            } else {
                DARK_SQUARE
            };
            let mut base_tint = 0u8;
            if let Some(lm) = self.last_move
                && (sq == lm.from || sq == lm.to)
            {
                base = LAST_MOVE;
                base_tint = CHESS_TINT_MARK;
            }
            if self.player && self.selected == Some(sq) {
                base = SELECTED;
                base_tint = CHESS_TINT_MARK;
            }
            if checked == Some(sq) {
                base = CHECKED_KING;
                base_tint = CHESS_TINT_CHECK;
            }
            for dy in 0..sq_sz {
                for dx in 0..sq_sz {
                    light(x0 + dx, y0 + dy, base, base_tint);
                }
            }

            let piece = self.pos.board[sq];
            if let Some(p) = piece {
                let mini = sq_sz < 6;
                let value = if p.side == Side::W {
                    WHITE_PIECE
                } else {
                    BLACK_PIECE
                };
                let piece_tint = if p.side == Side::W {
                    CHESS_TINT_WHITE
                } else {
                    CHESS_TINT_BLACK
                };
                if mini {
                    let glyph = glyph_3x3(p.kind);
                    let offset = (sq_sz - 3) / 2;
                    for (gy, row_str) in glyph.iter().enumerate() {
                        for (gx, ch) in row_str.bytes().enumerate() {
                            if ch == b'#' {
                                light(
                                    x0 + offset + gx as i32,
                                    y0 + offset + gy as i32,
                                    value,
                                    piece_tint,
                                );
                            }
                        }
                    }
                } else {
                    let glyph = glyph_5x5(p.kind);
                    let scale = ((sq_sz - 1) / 5).max(1);
                    let offset = (sq_sz - 5 * scale) / 2;
                    for (gy, row_str) in glyph.iter().enumerate() {
                        for (gx, ch) in row_str.bytes().enumerate() {
                            if ch != b'#' {
                                continue;
                            }
                            for sy in 0..scale {
                                for sx in 0..scale {
                                    light(
                                        x0 + offset + (gx as i32) * scale + sx,
                                        y0 + offset + (gy as i32) * scale + sy,
                                        value,
                                        piece_tint,
                                    );
                                }
                            }
                        }
                    }
                }
            }

            if targets.contains(&sq) {
                if piece.is_some() {
                    for (cx, cy) in [
                        (0, 0),
                        (sq_sz - 1, 0),
                        (0, sq_sz - 1),
                        (sq_sz - 1, sq_sz - 1),
                    ] {
                        light(x0 + cx, y0 + cy, TARGET, CHESS_TINT_MARK);
                    }
                } else {
                    let mid = sq_sz / 2;
                    light(x0 + mid, y0 + mid, TARGET, CHESS_TINT_MARK);
                    if sq_sz >= 8 {
                        light(x0 + mid - 1, y0 + mid, TARGET, CHESS_TINT_MARK);
                        light(x0 + mid, y0 + mid - 1, TARGET, CHESS_TINT_MARK);
                        light(x0 + mid - 1, y0 + mid - 1, TARGET, CHESS_TINT_MARK);
                    }
                }
            }

            if self.player && sq == self.cursor {
                for i in 0..sq_sz {
                    light(x0 + i, y0, CURSOR, CHESS_TINT_MARK);
                    light(x0 + i, y0 + sq_sz - 1, CURSOR, CHESS_TINT_MARK);
                    light(x0, y0 + i, CURSOR, CHESS_TINT_MARK);
                    light(x0 + sq_sz - 1, y0 + i, CURSOR, CHESS_TINT_MARK);
                }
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
