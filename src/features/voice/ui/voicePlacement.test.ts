// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AVATAR_SIZES, saveAvatarSize } from "../model/avatar";
import { anchorAbove, panelStage, VoiceMode } from "./VoiceMode";

// The owner, 2026-10-30 (his screenshot: the bar over the chat box): the
// figure stands on its chat box's top edge, at the right, its bar above the
// box and never over it, clear of the transcript's scrollbar, at every size.

vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));
vi.mock("../../../platform/web/mode", () => ({ isWebClient: () => false }));

const WINDOW = { width: 1200, height: 800 };
const BOX = { top: 640, right: 1100, left: 300, bottom: 760 };

describe("where the figure stands", () => {
  it("its bar sits above the chat box, never over it, right of centre and clear of the scrollbar", () => {
    const at = anchorAbove(BOX, WINDOW);
    const barBottom = WINDOW.height - at.bottom;
    expect(barBottom).toBeLessThan(BOX.top);
    expect(BOX.top - barBottom).toBeLessThanOrEqual(10);
    const figureRight = WINDOW.width - at.right;
    expect(figureRight).toBeLessThan(BOX.right - 20);
  });

  it("is no taller than the room above the box, at every size", () => {
    const at = anchorAbove(BOX, WINDOW);
    for (const size of AVATAR_SIZES) {
      const stage = panelStage(size.scale, at.room);
      expect(stage.height).toBeLessThanOrEqual(at.room);
      expect(stage.height).toBeGreaterThanOrEqual(300);
    }
  });
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.stubGlobal("innerWidth", WINDOW.width);
  vi.stubGlobal("innerHeight", WINDOW.height);
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("voice mode on its chat box", () => {
  for (const size of AVATAR_SIZES) {
    it(`${size.label}: stands on the box's top edge at the right, its bar above the box`, async () => {
      saveAvatarSize(size.id);
      const box = document.createElement("div");
      box.setAttribute("data-composer-box", "");
      box.getBoundingClientRect = () => ({ ...BOX, x: BOX.left, y: BOX.top, width: 800, height: 120, toJSON: () => ({}) });
      const button = document.createElement("span");
      box.append(button);
      document.body.append(box);
      await act(async () =>
        root.render(
          createElement(VoiceMode, {
            anchor: { current: button },
            dictation: "idle",
            muted: false,
            busy: false,
            error: null,
            micLevel: () => 0,
            onToggleMic: () => undefined,
            onEnd: () => undefined,
          }),
        ),
      );
      const panel = document.querySelector<HTMLElement>('[role="region"][aria-label="Voice mode"]')!;
      const at = anchorAbove(BOX, WINDOW);
      expect(panel.hasAttribute("data-stands-on-box")).toBe(true);
      expect(panel.style.bottom).toBe(`${at.bottom}px`);
      expect(panel.style.right).toBe(`${at.right}px`);
      // The figure fits the room above the box.
      const space = panel.querySelector<HTMLElement>("[data-voice-stage] > [role='button']")!;
      expect(space.style.height).toBe(`${panelStage(size.scale, at.room).height}px`);
      expect(parseInt(space.style.height)).toBeLessThanOrEqual(at.room);
    });
  }

  // The review, 2026-10-31: with little room above the box (a short window, a
  // long draft growing the box) the head went off the top, into the title bar.
  async function standOn(top: number) {
    const box = document.createElement("div");
    box.setAttribute("data-composer-box", "");
    box.getBoundingClientRect = () => ({ ...BOX, top, y: top, x: BOX.left, width: 800, height: 120, toJSON: () => ({}) });
    const button = document.createElement("span");
    box.append(button);
    document.body.append(box);
    await act(async () =>
      root.render(
        createElement(VoiceMode, {
          anchor: { current: button },
          dictation: "idle",
          muted: false,
          busy: false,
          error: null,
          micLevel: () => 0,
          onToggleMic: () => undefined,
          onEnd: () => undefined,
        }),
      ),
    );
    return document.querySelector<HTMLElement>('[role="region"][aria-label="Voice mode"]')!;
  }

  it("shrinks below Small to fit a short room above the box, at every size, the head never above it", async () => {
    for (const size of AVATAR_SIZES) {
      saveAvatarSize(size.id);
      const panel = await standOn(330);
      const room = anchorAbove({ ...BOX, top: 330 }, WINDOW).room;
      const space = panel.querySelector<HTMLElement>("[data-voice-stage] > [role='button']")!;
      expect(parseInt(space.style.height), size.label).toBe(room);
      expect(room).toBeLessThan(300);
    }
  });

  it("with too little room for even a half-size figure, shows the bar alone on the box", async () => {
    const panel = await standOn(230);
    expect(anchorAbove({ ...BOX, top: 230 }, WINDOW).room).toBeLessThan(150);
    expect(panel.querySelector("[data-voice-stage] > [role='button']")).toBeNull();
    expect(panel.querySelector("[data-voice-bar]")).not.toBeNull();
  });

  it("docks voice controls inline into [data-composer-voice-controls] and sits the figure flush on the input box", async () => {
    const box = document.createElement("div");
    box.setAttribute("data-composer-box", "");
    box.getBoundingClientRect = () => ({ ...BOX, x: BOX.left, y: BOX.top, width: 800, height: 120, toJSON: () => ({}) });
    const slot = document.createElement("div");
    slot.setAttribute("data-composer-voice-controls", "");
    const button = document.createElement("span");
    box.append(slot, button);
    document.body.append(box);
    await act(async () =>
      root.render(
        createElement(VoiceMode, {
          anchor: { current: button },
          dictation: "idle",
          muted: false,
          busy: false,
          error: null,
          micLevel: () => 0,
          onToggleMic: () => undefined,
          onEnd: () => undefined,
        }),
      ),
    );
    const panel = document.querySelector<HTMLElement>('[role="region"][aria-label="Voice mode"]')!;
    // Controls docked inline inside the composer top bar slot (not floating above the box!)
    expect(slot.querySelector("[data-voice-bar][data-voice-bar-docked]")).not.toBeNull();
    expect(panel.querySelector("[data-voice-bar]")).toBeNull();
    // Half-man / 3D blob sits flush right on the composer box's top edge (zero gap!)
    expect(panel.style.bottom).toBe(`${WINDOW.height - BOX.top}px`);
  });
});
