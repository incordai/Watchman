// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  bestMove,
  fromFen,
  legalMoves,
  makeMove,
  outcome,
  perft,
  startPosition,
  type Move,
} from "./chessRules";

/*
 * Perft counts are the published reference numbers for these positions
 * (chessprogramming.org "Perft Results"): any missing or extra move — a bad
 * castle, en passant or promotion — changes them.
 */
describe("chess move generation", () => {
  it("matches perft from the starting position", () => {
    const start = startPosition();
    expect(perft(start, 1)).toBe(20);
    expect(perft(start, 2)).toBe(400);
    expect(perft(start, 3)).toBe(8902);
  });

  it("matches perft on Kiwipete (castling, en passant, promotion, pins)", () => {
    const kiwipete = fromFen("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1");
    expect(perft(kiwipete, 1)).toBe(48);
    expect(perft(kiwipete, 2)).toBe(2039);
  });

  it("matches perft on position 3 (en passant discovered checks)", () => {
    const pos = fromFen("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1");
    expect(perft(pos, 1)).toBe(14);
    expect(perft(pos, 2)).toBe(191);
    expect(perft(pos, 3)).toBe(2812);
  });

  it("matches perft on position 4 (promotions and castling under attack)", () => {
    const pos = fromFen("r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1");
    expect(perft(pos, 1)).toBe(6);
    expect(perft(pos, 2)).toBe(264);
  });
});

describe("chess outcomes", () => {
  it("sees fool's mate", () => {
    let pos = startPosition();
    const play = (from: string, to: string) => {
      const sq = (s: string) => (8 - Number(s[1])) * 8 + (s.charCodeAt(0) - 97);
      const move = legalMoves(pos).find((m: Move) => m.from === sq(from) && m.to === sq(to));
      expect(move).toBeDefined();
      pos = makeMove(pos, move!);
    };
    play("f2", "f3");
    play("e7", "e5");
    play("g2", "g4");
    play("d8", "h4");
    expect(outcome(pos)).toEqual({ kind: "checkmate", winner: "b" });
  });

  it("calls stalemate and bare kings", () => {
    expect(outcome(fromFen("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"))).toEqual({ kind: "stalemate" });
    expect(outcome(fromFen("8/8/4k3/8/8/3K4/8/8 w - - 0 1"))).toEqual({ kind: "draw", reason: "material" });
  });
});

describe("chess opponent", () => {
  it("takes a hanging queen", () => {
    const pos = fromFen("4k3/8/8/3q4/8/8/3R4/4K3 w - - 0 1");
    const move = bestMove(pos, 1);
    expect(move).toMatchObject({ from: 51, to: 27, captured: "q" });
  });

  it("finds mate in one", () => {
    const pos = fromFen("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1");
    const move = bestMove(pos, 2)!;
    expect(outcome(makeMove(pos, move))).toEqual({ kind: "checkmate", winner: "w" });
  });
});
