// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { canvasPointerNdc } from "./vrmTouch";

const canvas = (left: number, top: number, width: number, height: number) => ({
  getBoundingClientRect: () => ({ left, top, width, height }) as DOMRect,
});

describe("touching the character", () => {
  it("maps a click on the stage to the -1..1 square, with up positive", () => {
    const stage = canvas(100, 50, 200, 100);
    expect(canvasPointerNdc(stage, 100, 50)).toEqual({ x: -1, y: 1 });
    expect(canvasPointerNdc(stage, 300, 150)).toEqual({ x: 1, y: -1 });
    expect(canvasPointerNdc(stage, 200, 100)).toEqual({ x: 0, y: 0 });
  });

  it("takes no click while the stage has no size (hidden or not laid out)", () => {
    expect(canvasPointerNdc(canvas(0, 0, 0, 100), 10, 10)).toBeNull();
    expect(canvasPointerNdc(canvas(0, 0, 100, 0), 10, 10)).toBeNull();
  });
});
