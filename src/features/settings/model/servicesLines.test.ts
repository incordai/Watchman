// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { curveLines, type HubBox, type ItemBox } from "./servicesLines";

/*
 * THE OWNER'S SKETCH (2026-11-22): Watchman at the top in the middle; Software on the left, its lines from Watchman's left side;
 * the Incord services in the centre, from its bottom; the AI providers on the right, from its right side. Each line enters its
 * folder's outer side, so it runs down the gutter beside its column and never crosses another folder.
 */

const hub: HubBox = { left: 400, top: 0, width: 180, height: 150 };
const box = (id: string, from: ItemBox["from"], enter: ItemBox["enter"], left: number, top: number): ItemBox => ({ id, from, enter, left, top, width: 104, height: 74 });

describe("curveLines", () => {
  const boxes = [
    box("Git", "left", "left", 60, 220),
    box("Blender", "left", "left", 60, 310),
    box("Inmem", "bottom", "left", 330, 220),
    box("Incode", "bottom", "left", 330, 310),
    box("Insi", "bottom", "right", 460, 220),
    box("Inveda", "bottom", "right", 460, 310),
    box("Claude Code", "right", "right", 820, 220),
  ];
  const lines = curveLines(hub, boxes);
  const by = (id: string) => lines.find((line) => line.id === id)!;

  it("draws one smooth cubic curve for each folder, never a straight line", () => {
    expect(lines.map((line) => line.id)).toEqual(boxes.map((b) => b.id));
    for (const line of lines) expect(line.d).toMatch(/^M[\d.,-]+ C[\d.,-]+ [\d.,-]+ [\d.,-]+$/);
  });

  it("leaves Watchman's side nearest each group: left for software, bottom for services, right for AI providers", () => {
    expect(by("Git").x1).toBe(hub.left);
    expect(by("Blender").x1).toBe(hub.left);
    expect(by("Claude Code").x1).toBe(hub.left + hub.width);
    for (const id of ["Inmem", "Incode", "Insi", "Inveda"]) expect(by(id).y1, id).toBe(hub.top + hub.height);
    // Spread along the middle half of each side, never one point: two lines off the left side, four off the bottom.
    expect(by("Git").y1).not.toBe(by("Blender").y1);
    expect(new Set(["Inmem", "Incode", "Insi", "Inveda"].map((id) => by(id).x1)).size).toBe(4);
    for (const id of ["Inmem", "Incode", "Insi", "Inveda"]) {
      expect(by(id).x1, id).toBeGreaterThanOrEqual(hub.left + hub.width / 4);
      expect(by(id).x1, id).toBeLessThanOrEqual(hub.left + (hub.width * 3) / 4);
    }
  });

  it("enters each folder level at the middle of its outer side", () => {
    expect([by("Git").x2, by("Git").y2]).toEqual([60, 257]);
    expect([by("Inmem").x2, by("Inmem").y2]).toEqual([330, 257]);
    expect([by("Insi").x2, by("Insi").y2]).toEqual([564, 257]);
    expect([by("Claude Code").x2, by("Claude Code").y2]).toEqual([924, 257]);
    // The last control point is level with the end, out in the gutter on the folder's outer side.
    const lastControl = (d: string) => d.split(" ").slice(-2, -1)[0]!.split(",").map(Number);
    expect(lastControl(by("Git").d)).toEqual([20, 257]);
    expect(lastControl(by("Insi").d)).toEqual([604, 257]);
  });

  it("sends a lone line from the middle of its side, and still bends one whose folder is close", () => {
    const [alone] = curveLines(hub, [box("Git", "left", "left", 60, 220)]);
    expect(alone!.y1).toBe(hub.top + hub.height / 2);
    const [near] = curveLines(hub, [box("Near", "left", "left", 380, 40)]);
    const [x1, , c1x] = near!.d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    expect(x1! - c1x!).toBeGreaterThanOrEqual(36);
  });
});
