// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  COMPOSER_MAX_HEIGHT,
  resizeComposer,
  restoreComposerSize,
} from "./composerResize";

function field(scrollHeight: number, height = "") {
  return { style: { height }, scrollHeight };
}

describe("resizeComposer", () => {
  it("grows the field to fit the draft", () => {
    const el = field(88);
    resizeComposer(el);
    expect(el.style.height).toBe("88px");
  });

  it("stops growing at the max height", () => {
    const el = field(400);
    resizeComposer(el);
    expect(el.style.height).toBe(`${COMPOSER_MAX_HEIGHT}px`);
  });

  it("supports a taller field without changing the composer default", () => {
    const el = field(400);
    resizeComposer(el, Number.POSITIVE_INFINITY);
    expect(el.style.height).toBe("400px");
  });

  it("leaves the height alone when the field has no layout box", () => {
    const el = field(0, "88px");
    resizeComposer(el);
    expect(el.style.height).toBe("88px");
  });
});

describe("restoreComposerSize", () => {
  function textarea() {
    const el = document.createElement("textarea");
    document.body.append(el);
    let reads = 0;
    Object.defineProperty(el, "scrollHeight", {
      get: () => {
        reads++;
        return 60;
      },
    });
    return { el, reads: () => reads };
  }

  it("does not measure a warm composer again when its tab is shown", () => {
    const { el, reads } = textarea();
    el.value = "A draft";
    resizeComposer(el);
    const measured = reads();
    restoreComposerSize(el);
    expect(reads()).toBe(measured);
    expect(el.style.height).toBe("60px");
    el.remove();
  });

  it("measures again once the draft changed while hidden", () => {
    const { el, reads } = textarea();
    el.value = "A draft";
    resizeComposer(el);
    const measured = reads();
    el.value = "A longer draft written while the tab was hidden";
    restoreComposerSize(el);
    expect(reads()).toBeGreaterThan(measured);
    el.remove();
  });
});
