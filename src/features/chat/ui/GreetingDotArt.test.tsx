// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentGreetingSlot, type GreetingSlot } from "../model/assistantModes";
import { GreetingDotArt, parseBriefingSlot, pickGreetingSpark } from "./GreetingDotArt";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("GreetingDotArt & 4 fixed greeting slots", () => {
  it("maps hours into the 4 fixed slots: morning, afternoon, evening, night", () => {
    expect(currentGreetingSlot(new Date(2026, 11, 4, 8, 0))).toBe("morning");
    expect(currentGreetingSlot(new Date(2026, 11, 4, 14, 30))).toBe("afternoon");
    expect(currentGreetingSlot(new Date(2026, 11, 4, 18, 45))).toBe("evening");
    expect(currentGreetingSlot(new Date(2026, 11, 4, 22, 15))).toBe("night");
    expect(currentGreetingSlot(new Date(2026, 11, 4, 2, 0))).toBe("night");
  });

  it("parses briefing:<slot> connectors and renders dotted art + rotating quote/joke", () => {
    const slots: GreetingSlot[] = ["morning", "afternoon", "evening", "night"];
    for (const slot of slots) {
      expect(parseBriefingSlot(`briefing:${slot}`)).toBe(slot);
      const spark = pickGreetingSpark(slot, "2026-12-04");
      expect(spark.text.length).toBeGreaterThan(10);

      act(() =>
        root.render(
          createElement(GreetingDotArt, {
            slot,
            dateKey: "2026-12-04",
            assistantName: "budy",
            ownerName: "Ravi",
          }),
        ),
      );
      expect(host.querySelector(`[data-greeting-dot-art='${slot}']`)).not.toBeNull();
      expect(host.textContent).toContain("budy");
      expect(host.textContent).toContain("Ravi");
      const firstSpark = host.querySelector("[data-greeting-spark]")?.textContent ?? "";
      expect(firstSpark.length).toBeGreaterThan(10);

      act(() => host.querySelector<HTMLButtonElement>("[data-greeting-next-spark]")!.click());
      const nextSpark = host.querySelector("[data-greeting-spark]")?.textContent ?? "";
      expect(nextSpark).not.toBe(firstSpark);
    }
  });
});
