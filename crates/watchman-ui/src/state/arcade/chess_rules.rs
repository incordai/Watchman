//! Exact 1:1 pure-Rust port of `D:\Projects\watchman\src\features\terminal\arcade\chessRules.ts`.

#![forbid(unsafe_code)]

use super::types::next_rand;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    W,
    B,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PieceType {
    P,
    N,
    B,
    R,
    Q,
    K,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Piece {
    pub kind: PieceType,
    pub side: Side,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Castling {
    pub wk: bool,
    pub wq: bool,
    pub bk: bool,
    pub bq: bool,
}

#[derive(Clone, Debug)]
pub struct Position {
    pub board: [Option<Piece>; 64],
    pub turn: Side,
    pub castling: Castling,
    pub ep: i32,
    pub halfmove: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CastleKind {
    King,
    Queen,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Move {
    pub from: usize,
    pub to: usize,
    pub promotion: Option<PieceType>,
    pub captured: Option<PieceType>,
    pub en_passant: bool,
    pub castle: Option<CastleKind>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DrawReason {
    FiftyMove,
    Material,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Playing { check: bool },
    Checkmate { winner: Side },
    Stalemate,
    Draw { reason: DrawReason },
}

#[inline]
pub fn file(sq: usize) -> usize {
    sq & 7
}

#[inline]
pub fn rank(sq: usize) -> usize {
    sq >> 3
}

#[inline]
fn at(f: i32, r: i32) -> usize {
    (r as usize) * 8 + (f as usize)
}

#[inline]
fn on_board(f: i32, r: i32) -> bool {
    (0..8).contains(&f) && (0..8).contains(&r)
}

#[inline]
pub fn other(c: Side) -> Side {
    match c {
        Side::W => Side::B,
        Side::B => Side::W,
    }
}

const KNIGHT: [(i32, i32); 8] = [
    (1, 2),
    (2, 1),
    (2, -1),
    (1, -2),
    (-1, -2),
    (-2, -1),
    (-2, 1),
    (-1, 2),
];
const KING: [(i32, i32); 8] = [
    (1, 0),
    (1, 1),
    (0, 1),
    (-1, 1),
    (-1, 0),
    (-1, -1),
    (0, -1),
    (1, -1),
];
const ROOK_DIRS: [(i32, i32); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];
const BISHOP_DIRS: [(i32, i32); 4] = [(1, 1), (1, -1), (-1, 1), (-1, -1)];
const QUEEN_DIRS: [(i32, i32); 8] = [
    (1, 0),
    (-1, 0),
    (0, 1),
    (0, -1),
    (1, 1),
    (1, -1),
    (-1, 1),
    (-1, -1),
];

const START_FEN: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

pub fn from_fen(fen: &str) -> Position {
    let mut parts = fen.split_whitespace();
    let placement = parts.next().unwrap_or("");
    let turn = parts.next().unwrap_or("w");
    let castle = parts.next().unwrap_or("-");
    let ep_str = parts.next().unwrap_or("-");
    let half = parts.next().unwrap_or("0");

    let mut board = [None; 64];
    let mut sq = 0usize;
    for ch in placement.chars() {
        if ch == '/' {
            continue;
        }
        if let Some(d) = ch.to_digit(10) {
            sq += d as usize;
            continue;
        }
        let lower = ch.to_ascii_lowercase();
        let kind = match lower {
            'p' => PieceType::P,
            'n' => PieceType::N,
            'b' => PieceType::B,
            'r' => PieceType::R,
            'q' => PieceType::Q,
            'k' => PieceType::K,
            _ => continue,
        };
        let side = if ch == lower { Side::B } else { Side::W };
        if sq < 64 {
            board[sq] = Some(Piece { kind, side });
            sq += 1;
        }
    }

    let ep = if ep_str == "-" || ep_str.len() < 2 {
        -1
    } else {
        let bytes = ep_str.as_bytes();
        let f = (bytes[0] as i32) - (b'a' as i32);
        let r = 8 - ((bytes[1] as i32) - (b'0' as i32));
        if on_board(f, r) {
            at(f, r) as i32
        } else {
            -1
        }
    };

    Position {
        board,
        turn: if turn == "b" { Side::B } else { Side::W },
        castling: Castling {
            wk: castle.contains('K'),
            wq: castle.contains('Q'),
            bk: castle.contains('k'),
            bq: castle.contains('q'),
        },
        ep,
        halfmove: half.parse().unwrap_or(0),
    }
}

pub fn start_position() -> Position {
    from_fen(START_FEN)
}

pub fn attacked(pos: &Position, sq: usize, by: Side) -> bool {
    let f = file(sq) as i32;
    let r = rank(sq) as i32;
    let b = &pos.board;
    let is_piece = |ff: i32, rr: i32, k1: PieceType, k2: Option<PieceType>| -> bool {
        if !on_board(ff, rr) {
            return false;
        }
        let Some(p) = b[at(ff, rr)] else {
            return false;
        };
        p.side == by && (p.kind == k1 || k2 == Some(p.kind))
    };

    let pawn_rank = if by == Side::W { r + 1 } else { r - 1 };
    if is_piece(f - 1, pawn_rank, PieceType::P, None)
        || is_piece(f + 1, pawn_rank, PieceType::P, None)
    {
        return true;
    }
    for (df, dr) in KNIGHT {
        if is_piece(f + df, r + dr, PieceType::N, None) {
            return true;
        }
    }
    for (df, dr) in KING {
        if is_piece(f + df, r + dr, PieceType::K, None) {
            return true;
        }
    }
    let slide = |dirs: &[(i32, i32)], k1: PieceType, k2: PieceType| -> bool {
        for &(df, dr) in dirs {
            let mut ff = f + df;
            let mut rr = r + dr;
            while on_board(ff, rr) {
                if let Some(p) = b[at(ff, rr)] {
                    if p.side == by && (p.kind == k1 || p.kind == k2) {
                        return true;
                    }
                    break;
                }
                ff += df;
                rr += dr;
            }
        }
        false
    };
    slide(&ROOK_DIRS, PieceType::R, PieceType::Q)
        || slide(&BISHOP_DIRS, PieceType::B, PieceType::Q)
}

pub fn king_square(pos: &Position, side: Side) -> Option<usize> {
    pos.board
        .iter()
        .position(|p| matches!(p, Some(Piece { kind: PieceType::K, side: s }) if *s == side))
}

pub fn in_check(pos: &Position, side: Side) -> bool {
    king_square(pos, side).is_some_and(|k| attacked(pos, k, other(side)))
}

fn pseudo_moves(pos: &Position) -> Vec<Move> {
    let mut moves = Vec::with_capacity(40);
    let board = &pos.board;
    let turn = pos.turn;
    let enemy = other(turn);

    let add = |moves: &mut Vec<Move>,
               from: usize,
               to: usize,
               promotion: Option<PieceType>,
               en_passant: bool,
               castle: Option<CastleKind>| {
        let captured = if en_passant {
            Some(PieceType::P)
        } else {
            board[to].map(|p| p.kind)
        };
        moves.push(Move {
            from,
            to,
            promotion,
            captured,
            en_passant,
            castle,
        });
    };

    for sq in 0..64 {
        let Some(piece) = board[sq] else {
            continue;
        };
        if piece.side != turn {
            continue;
        }
        let f = file(sq) as i32;
        let r = rank(sq) as i32;

        match piece.kind {
            PieceType::P => {
                let step = if turn == Side::W { -1 } else { 1 };
                let start_rank = if turn == Side::W { 6 } else { 1 };
                let last_rank = if turn == Side::W { 0 } else { 7 };

                let push = |moves: &mut Vec<Move>, to: usize| {
                    if rank(to) == last_rank {
                        for prom in [PieceType::Q, PieceType::R, PieceType::B, PieceType::N] {
                            add(moves, sq, to, Some(prom), false, None);
                        }
                    } else {
                        add(moves, sq, to, None, false, None);
                    }
                };

                if on_board(f, r + step) {
                    let one = at(f, r + step);
                    if board[one].is_none() {
                        push(&mut moves, one);
                        let two_r = r + 2 * step;
                        if r == start_rank && on_board(f, two_r) {
                            let two = at(f, two_r);
                            if board[two].is_none() {
                                add(&mut moves, sq, two, None, false, None);
                            }
                        }
                    }
                }
                for df in [-1, 1] {
                    if !on_board(f + df, r + step) {
                        continue;
                    }
                    let to = at(f + df, r + step);
                    if board[to].is_some_and(|p| p.side == enemy) {
                        push(&mut moves, to);
                    } else if to as i32 == pos.ep {
                        add(&mut moves, sq, to, None, true, None);
                    }
                }
            }
            PieceType::N | PieceType::K => {
                let offsets = if piece.kind == PieceType::N {
                    &KNIGHT
                } else {
                    &KING
                };
                for &(df, dr) in offsets {
                    if !on_board(f + df, r + dr) {
                        continue;
                    }
                    let to = at(f + df, r + dr);
                    if board[to].is_none_or(|p| p.side != turn) {
                        add(&mut moves, sq, to, None, false, None);
                    }
                }
                if piece.kind == PieceType::K {
                    let home = if turn == Side::W { 60 } else { 4 };
                    let (rk, rq) = if turn == Side::W {
                        (pos.castling.wk, pos.castling.wq)
                    } else {
                        (pos.castling.bk, pos.castling.bq)
                    };
                    if sq == home && !attacked(pos, home, enemy) {
                        if rk
                            && board[home + 1].is_none()
                            && board[home + 2].is_none()
                            && board[home + 3].is_some_and(|p| p.kind == PieceType::R)
                            && !attacked(pos, home + 1, enemy)
                            && !attacked(pos, home + 2, enemy)
                        {
                            add(&mut moves, sq, home + 2, None, false, Some(CastleKind::King));
                        }
                        if rq
                            && board[home - 1].is_none()
                            && board[home - 2].is_none()
                            && board[home - 3].is_none()
                            && board[home - 4].is_some_and(|p| p.kind == PieceType::R)
                            && !attacked(pos, home - 1, enemy)
                            && !attacked(pos, home - 2, enemy)
                        {
                            add(
                                &mut moves,
                                sq,
                                home - 2,
                                None,
                                false,
                                Some(CastleKind::Queen),
                            );
                        }
                    }
                }
            }
            PieceType::R | PieceType::B | PieceType::Q => {
                let dirs: &[(i32, i32)] = match piece.kind {
                    PieceType::R => &ROOK_DIRS,
                    PieceType::B => &BISHOP_DIRS,
                    _ => &QUEEN_DIRS,
                };
                for &(df, dr) in dirs {
                    let mut ff = f + df;
                    let mut rr = r + dr;
                    while on_board(ff, rr) {
                        let to = at(ff, rr);
                        let target = board[to];
                        if target.is_some_and(|p| p.side == turn) {
                            break;
                        }
                        add(&mut moves, sq, to, None, false, None);
                        if target.is_some() {
                            break;
                        }
                        ff += df;
                        rr += dr;
                    }
                }
            }
        }
    }
    moves
}

pub fn make_move(pos: &Position, mv: Move) -> Position {
    let mut board = pos.board;
    let Some(piece) = board[mv.from] else {
        return pos.clone();
    };
    let mut castling = pos.castling;

    board[mv.to] = Some(if let Some(prom) = mv.promotion {
        Piece {
            kind: prom,
            side: piece.side,
        }
    } else {
        piece
    });
    board[mv.from] = None;
    if mv.en_passant {
        let cap_sq = if piece.side == Side::W {
            mv.to + 8
        } else {
            mv.to - 8
        };
        board[cap_sq] = None;
    }
    if let Some(c) = mv.castle {
        let (rook_from, rook_to) = match c {
            CastleKind::King => (mv.from + 3, mv.from + 1),
            CastleKind::Queen => (mv.from - 4, mv.from - 1),
        };
        board[rook_to] = board[rook_from];
        board[rook_from] = None;
    }

    let mut touch = |sq: usize| {
        if sq == 60 {
            castling.wk = false;
            castling.wq = false;
        }
        if sq == 4 {
            castling.bk = false;
            castling.bq = false;
        }
        if sq == 63 {
            castling.wk = false;
        }
        if sq == 56 {
            castling.wq = false;
        }
        if sq == 7 {
            castling.bk = false;
        }
        if sq == 0 {
            castling.bq = false;
        }
    };
    touch(mv.from);
    touch(mv.to);

    let double = piece.kind == PieceType::P && mv.to.abs_diff(mv.from) == 16;
    Position {
        board,
        turn: other(pos.turn),
        castling,
        ep: if double {
            ((mv.from + mv.to) / 2) as i32
        } else {
            -1
        },
        halfmove: if piece.kind == PieceType::P || mv.captured.is_some() {
            0
        } else {
            pos.halfmove + 1
        },
    }
}

pub fn legal_moves(pos: &Position) -> Vec<Move> {
    pseudo_moves(pos)
        .into_iter()
        .filter(|&m| !in_check(&make_move(pos, m), pos.turn))
        .collect()
}

fn insufficient_material(pos: &Position) -> bool {
    let mut non_king = 0usize;
    let mut single_minor = false;
    for p in pos.board.iter().flatten() {
        if p.kind == PieceType::K {
            continue;
        }
        non_king += 1;
        single_minor = matches!(p.kind, PieceType::N | PieceType::B);
    }
    non_king == 0 || (non_king == 1 && single_minor)
}

pub fn outcome(pos: &Position, moves: &[Move]) -> Outcome {
    let check = in_check(pos, pos.turn);
    if moves.is_empty() {
        return if check {
            Outcome::Checkmate {
                winner: other(pos.turn),
            }
        } else {
            Outcome::Stalemate
        };
    }
    if pos.halfmove >= 100 {
        return Outcome::Draw {
            reason: DrawReason::FiftyMove,
        };
    }
    if insufficient_material(pos) {
        return Outcome::Draw {
            reason: DrawReason::Material,
        };
    }
    Outcome::Playing { check }
}

// ═══════════════════════ OPPONENT EVALUATION & ALPHA-BETA ═══════════════════════

pub fn piece_value(kind: PieceType) -> i32 {
    match kind {
        PieceType::P => 100,
        PieceType::N => 320,
        PieceType::B => 330,
        PieceType::R => 500,
        PieceType::Q => 900,
        PieceType::K => 0,
    }
}

const PST_P: [i32; 64] = [
    0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5,
    10, 25, 25, 10, 5, 5, 0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20,
    -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0,
];
const PST_N: [i32; 64] = [
    -50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15,
    10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15,
    15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50,
];
const PST_B: [i32; 64] = [
    -20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0,
    -10, -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10,
    10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20,
];
const PST_R: [i32; 64] = [
    0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0,
    0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0,
    0, 0, 5, 5, 0, 0, 0,
];
const PST_Q: [i32; 64] = [
    -20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0,
    0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20,
];
const PST_K: [i32; 64] = [
    -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40,
    -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40,
    -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20,
    30, 10, 0, 0, 10, 30, 20,
];

fn pst(kind: PieceType, index: usize) -> i32 {
    match kind {
        PieceType::P => PST_P[index],
        PieceType::N => PST_N[index],
        PieceType::B => PST_B[index],
        PieceType::R => PST_R[index],
        PieceType::Q => PST_Q[index],
        PieceType::K => PST_K[index],
    }
}

pub fn evaluate(pos: &Position) -> i32 {
    let mut score = 0i32;
    for (sq, cell) in pos.board.iter().enumerate() {
        let Some(p) = *cell else {
            continue;
        };
        let index = if p.side == Side::W {
            sq
        } else {
            (7 - rank(sq)) * 8 + file(sq)
        };
        let val = piece_value(p.kind) + pst(p.kind, index);
        score += if p.side == Side::W { val } else { -val };
    }
    if pos.turn == Side::W { score } else { -score }
}

const MATE: i32 = 1_000_000;

fn ordered(pos: &Position, mut moves: Vec<Move>) -> Vec<Move> {
    moves.sort_by(|a, b| {
        let weight = |m: &Move| {
            let cap = m.captured.map_or(0, |c| {
                piece_value(c) * 10
                    - piece_value(pos.board[m.from].map_or(PieceType::P, |p| p.kind))
            });
            let prom = m.promotion.map_or(0, piece_value);
            cap + prom
        };
        weight(b).cmp(&weight(a))
    });
    moves
}

fn search(pos: &Position, depth: u8, mut alpha: i32, beta: i32, ply: i32) -> i32 {
    if depth == 0 {
        return evaluate(pos);
    }
    let moves = legal_moves(pos);
    if moves.is_empty() {
        return if in_check(pos, pos.turn) {
            -MATE + ply
        } else {
            0
        };
    }
    if pos.halfmove >= 100 {
        return 0;
    }
    for mv in ordered(pos, moves) {
        let score = -search(&make_move(pos, mv), depth - 1, -beta, -alpha, ply + 1);
        if score >= beta {
            return beta;
        }
        if score > alpha {
            alpha = score;
        }
    }
    alpha
}

pub fn best_move(pos: &Position, depth: u8, jitter: f32, rng: &mut u64) -> Option<Move> {
    let moves = legal_moves(pos);
    if moves.is_empty() {
        return None;
    }
    let mut best: Option<Move> = None;
    let mut best_score = f32::NEG_INFINITY;
    for mv in ordered(pos, moves) {
        let base = -search(
            &make_move(pos, mv),
            depth.saturating_sub(1),
            -MATE - 1,
            MATE + 1,
            1,
        ) as f32;
        let score = base + if jitter > 0.0 { next_rand(rng) * jitter } else { 0.0 };
        if score > best_score {
            best_score = score;
            best = Some(mv);
        }
    }
    best
}
