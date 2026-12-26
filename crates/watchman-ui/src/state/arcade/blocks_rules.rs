//! Exact 1:1 pure-Rust port of `D:\Projects\watchman\src\features\terminal\arcade\blocksRules.ts`.

#![forbid(unsafe_code)]

use super::types::rand_usize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PieceKind {
    I,
    O,
    T,
    S,
    Z,
    J,
    L,
}

pub const PIECE_KINDS: [PieceKind; 7] = [
    PieceKind::I,
    PieceKind::O,
    PieceKind::T,
    PieceKind::S,
    PieceKind::Z,
    PieceKind::J,
    PieceKind::L,
];

fn shape_def(kind: PieceKind) -> (i32, [(i32, i32); 4]) {
    match kind {
        PieceKind::I => (4, [(0, 1), (1, 1), (2, 1), (3, 1)]),
        PieceKind::O => (2, [(0, 0), (1, 0), (0, 1), (1, 1)]),
        PieceKind::T => (3, [(1, 0), (0, 1), (1, 1), (2, 1)]),
        PieceKind::S => (3, [(1, 0), (2, 0), (0, 1), (1, 1)]),
        PieceKind::Z => (3, [(0, 0), (1, 0), (1, 1), (2, 1)]),
        PieceKind::J => (3, [(0, 0), (0, 1), (1, 1), (2, 1)]),
        PieceKind::L => (3, [(2, 0), (0, 1), (1, 1), (2, 1)]),
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Piece {
    pub kind: PieceKind,
    pub rotation: i32,
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Debug)]
pub struct Well {
    pub width: usize,
    pub height: usize,
    pub cells: Vec<u8>,
}

#[inline]
pub fn piece_tint(kind: PieceKind) -> u8 {
    match kind {
        PieceKind::I => 1,
        PieceKind::O => 2,
        PieceKind::T => 3,
        PieceKind::S => 4,
        PieceKind::Z => 5,
        PieceKind::J => 6,
        PieceKind::L => 7,
    }
}

pub fn empty_well(width: usize, height: usize) -> Well {
    Well {
        width,
        height,
        cells: vec![0u8; width * height],
    }
}

pub fn piece_cells(piece: Piece) -> [(i32, i32); 4] {
    let (box_sz, cells) = shape_def(piece.kind);
    let turns = piece.rotation.rem_euclid(4);
    let mut out = [(0, 0); 4];
    for (idx, &(cx, cy)) in cells.iter().enumerate() {
        let mut x = cx;
        let mut y = cy;
        for _ in 0..turns {
            let nx = box_sz - 1 - y;
            let ny = x;
            x = nx;
            y = ny;
        }
        out[idx] = (piece.x + x, piece.y + y);
    }
    out
}

pub fn collides(well: &Well, piece: Piece) -> bool {
    for (x, y) in piece_cells(piece) {
        if x < 0 || x >= well.width as i32 || y >= well.height as i32 {
            return true;
        }
        if y >= 0 && well.cells[(y as usize) * well.width + (x as usize)] != 0 {
            return true;
        }
    }
    false
}

pub fn spawn(well: &Well, kind: PieceKind) -> Piece {
    let (box_sz, _) = shape_def(kind);
    Piece {
        kind,
        rotation: 0,
        x: (well.width as i32 - box_sz) / 2,
        y: 0,
    }
}

pub fn rotate(well: &Well, piece: Piece, dir: i32) -> Option<Piece> {
    let turned = Piece {
        rotation: (piece.rotation + dir).rem_euclid(4),
        ..piece
    };
    for kick in [0, -1, 1, -2, 2] {
        let moved = Piece {
            x: turned.x + kick,
            ..turned
        };
        if !collides(well, moved) {
            return Some(moved);
        }
    }
    None
}

pub fn dropped(well: &Well, piece: Piece) -> Piece {
    let mut landed = piece;
    loop {
        let next = Piece {
            y: landed.y + 1,
            ..landed
        };
        if collides(well, next) {
            return landed;
        }
        landed = next;
    }
}

pub fn lock(well: &Well, piece: Piece) -> (Well, Vec<usize>, bool) {
    let mut cells = well.cells.clone();
    let mut topped_out = false;
    let tint = piece_tint(piece.kind);
    for (x, y) in piece_cells(piece) {
        if y < 0 {
            topped_out = true;
        } else if x >= 0 && (x as usize) < well.width && (y as usize) < well.height {
            cells[(y as usize) * well.width + (x as usize)] = tint;
        }
    }
    let mut cleared = Vec::new();
    for y in 0..well.height {
        let row = &cells[y * well.width..(y + 1) * well.width];
        if row.iter().all(|&c| c != 0) {
            cleared.push(y);
        }
    }
    if cleared.is_empty() {
        return (
            Well {
                width: well.width,
                height: well.height,
                cells,
            },
            cleared,
            topped_out,
        );
    }

    let mut next = vec![0u8; cells.len()];
    let mut write = well.height as i32 - 1;
    for y in (0..well.height).rev() {
        if cleared.contains(&y) {
            continue;
        }
        let dst = (write as usize) * well.width;
        let src = y * well.width;
        next[dst..dst + well.width].copy_from_slice(&cells[src..src + well.width]);
        write -= 1;
    }
    (
        Well {
            width: well.width,
            height: well.height,
            cells: next,
        },
        cleared,
        topped_out,
    )
}

pub const LINE_SCORES: [u32; 5] = [0, 100, 300, 500, 800];

pub fn make_bag(rng: &mut u64) -> Vec<PieceKind> {
    let mut bag = PIECE_KINDS.to_vec();
    for i in (1..bag.len()).rev() {
        let j = rand_usize(rng, i + 1);
        bag.swap(i, j);
    }
    bag
}

pub fn measure(well: &Well) -> (i32, i32, i32) {
    let mut heights = Vec::with_capacity(well.width);
    let mut holes = 0i32;
    for x in 0..well.width {
        let mut top = well.height;
        for y in 0..well.height {
            if well.cells[y * well.width + x] != 0 {
                top = y;
                break;
            }
        }
        heights.push((well.height - top) as i32);
        for y in (top + 1)..well.height {
            if well.cells[y * well.width + x] == 0 {
                holes += 1;
            }
        }
    }
    let mut bumpiness = 0i32;
    for x in 1..heights.len() {
        bumpiness += (heights[x] - heights[x - 1]).abs();
    }
    let agg: i32 = heights.iter().sum();
    (agg, holes, bumpiness)
}

pub fn best_placement(well: &Well, kind: PieceKind) -> Option<Piece> {
    let mut best: Option<Piece> = None;
    let mut best_score = f32::NEG_INFINITY;
    let start = spawn(well, kind);
    let rotations = match kind {
        PieceKind::O => 1,
        PieceKind::I | PieceKind::S | PieceKind::Z => 2,
        _ => 4,
    };
    for rotation in 0..rotations {
        for x in -3..(well.width as i32 + 3) {
            let piece = Piece {
                rotation,
                x,
                ..start
            };
            if collides(well, piece) {
                continue;
            }
            let landed = dropped(well, piece);
            let (after, cleared, topped_out) = lock(well, landed);
            if topped_out {
                continue;
            }
            let (agg_h, holes, bumpiness) = measure(&after);
            let score = -0.51 * agg_h as f32 + 0.76 * cleared.len() as f32
                - 0.36 * holes as f32
                - 0.18 * bumpiness as f32;
            if score > best_score {
                best_score = score;
                best = Some(landed);
            }
        }
    }
    best
}
