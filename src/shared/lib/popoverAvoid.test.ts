// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { nativeViewBoxes, registerNativeView } from "./nativeOverlay";
import { placeAvoiding, placePopover, positionBox, type AnchorRect } from "./popover";

const viewport = { width: 1200, height: 800 };
const tip = { width: 160, height: 28 };

function anchorAt(left: number, top: number, width = 24, height = 24): AnchorRect {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

/**
 * THE TERMINAL'S TOOLTIPS WENT BEHIND THE BROWSER (the owner, 2026-11-20): a native page sits above every HTML overlay, so
 * a tooltip laid over its box is hidden. It goes to a side that is clear.
 */
describe("a tooltip keeps out of a native page", () => {
  // A terminal on the left, the browser's page on the right of x = 400.
  const page = { left: 400, top: 40, right: 1200, bottom: 800 };

  it("stays where it would be when nothing is in its way", () => {
    const anchor = anchorAt(100, 300);
    expect(placeAvoiding(anchor, tip, viewport, { side: "right", gap: 8 }, [page])).toEqual(
      placePopover(anchor, tip, viewport, { side: "right", gap: 8 }),
    );
    expect(placeAvoiding(anchor, tip, viewport, { side: "right" }, [])).toEqual(placePopover(anchor, tip, viewport, { side: "right" }));
  });

  it("goes to the other side of its control when its own would land on the page", () => {
    // A control at the terminal's right edge, its tooltip meant for the right, over the page.
    const anchor = anchorAt(370, 300);
    const wanted = placePopover(anchor, tip, viewport, { side: "right", gap: 8 });
    expect(positionBox(wanted, tip, viewport).right).toBeGreaterThan(page.left);

    const placed = placeAvoiding(anchor, tip, viewport, { side: "right", gap: 8 }, [page]);
    const box = positionBox(placed, tip, viewport);
    expect(placed.side).not.toBe("right");
    expect(box.right).toBeLessThanOrEqual(page.left);
  });

  it("goes across when the opposite side has no room either", () => {
    // Against the window's left edge the left side has no room; a top tooltip over the page goes below... or beside.
    const anchor = anchorAt(8, 400, 380, 24);
    const placed = placeAvoiding(anchor, { width: 300, height: 28 }, viewport, { side: "right", gap: 8 }, [page]);
    const box = positionBox(placed, { width: 300, height: 28 }, viewport);
    expect(box.right <= page.left || box.left >= page.right || box.bottom <= page.top || box.top >= page.bottom).toBe(true);
  });

  it("keeps its first place when every side lands on the page", () => {
    const everywhere = { left: 0, top: 0, right: 1200, bottom: 800 };
    const anchor = anchorAt(500, 400);
    expect(placeAvoiding(anchor, tip, viewport, { side: "top" }, [everywhere])).toEqual(placePopover(anchor, tip, viewport, { side: "top" }));
  });

  it("measures a top-side tooltip from its bottom edge", () => {
    const placed = placePopover(anchorAt(500, 400), tip, viewport, { side: "top", gap: 6 });
    const box = positionBox(placed, tip, viewport);
    expect(box.bottom).toBe(400 - 6);
    expect(box.top).toBe(400 - 6 - tip.height);
  });
});

describe("the native views shown", () => {
  it("are listed while registered and gone when removed; a view with no box is not listed", () => {
    expect(nativeViewBoxes()).toEqual([]);
    const forget = registerNativeView(() => ({ left: 10, top: 20, right: 110, bottom: 220 }));
    const nowhere = registerNativeView(() => null);
    const empty = registerNativeView(() => ({ left: 5, top: 5, right: 5, bottom: 50 }));
    expect(nativeViewBoxes()).toEqual([{ left: 10, top: 20, right: 110, bottom: 220 }]);
    forget();
    nowhere();
    empty();
    expect(nativeViewBoxes()).toEqual([]);
  });
});
