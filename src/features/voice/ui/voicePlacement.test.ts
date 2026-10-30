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
      if (size.scale > 1) expect(stage.height).toBeLessThanOrEqual(at.room);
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
      // The figure fits the room above the box (Small never shrinks).
      const space = panel.querySelector<HTMLElement>("[data-voice-stage] > [role='button']")!;
      expect(space.style.height).toBe(`${panelStage(size.scale, at.room).height}px`);
      expect(parseInt(space.style.height)).toBeLessThanOrEqual(Math.max(300, at.room));
    });
  }
});
