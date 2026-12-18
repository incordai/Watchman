// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onShownPage, useOnShownPage } from "./VoiceButton";
import { VoiceMode } from "./VoiceMode";
import { MINIBAR_VOICE_EVENT } from "../../minibar/model/minibar";

// The owner, 2026-10-30: voice mode's figure shows only on the page it was
// started from (its session, or the Chat page); elsewhere it is not drawn,
// while the voice goes on.

const sent = vi.hoisted(() => [] as Array<{ event: string; payload: unknown }>);
vi.mock("@tauri-apps/api/event", () => ({
  emit: (event: string, payload: unknown) => {
    sent.push({ event, payload });
    return Promise.resolve();
  },
  listen: () => Promise.resolve(() => undefined),
}));
vi.mock("../../../platform/web/mode", () => ({ isWebClient: () => false }));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => setTimeout(() => run(0), 16) as unknown as number);
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  sent.length = 0;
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

/** Past the next frame, when the page is looked at again. */
const tick = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 50)));

describe("which page a chat box is on", () => {
  it("is showing unless a page, tab or kept-open chat around it is hidden", () => {
    const page = document.createElement("div");
    page.className = "contents";
    const box = document.createElement("span");
    page.append(box);
    document.body.append(page);
    expect(onShownPage(box)).toBe(true);
    page.className = "hidden";
    expect(onShownPage(box)).toBe(false);
    page.className = "flex";
    page.hidden = true;
    expect(onShownPage(box)).toBe(false);
    expect(onShownPage(document.createElement("span"))).toBe(false);
    expect(onShownPage(null)).toBe(false);
  });

  it("follows the page as it is hidden and shown again", async () => {
    function Box({ watching }: { watching: boolean }) {
      const ref = useRef<HTMLSpanElement | null>(null);
      const shown = useOnShownPage(ref, watching);
      return createElement("span", { ref, "data-shown": String(shown) });
    }
    const page = document.createElement("div");
    page.className = "flex";
    host.append(page);
    const pageRoot = createRoot(page);
    await act(async () => pageRoot.render(createElement(Box, { watching: true })));
    await tick();
    const box = () => page.querySelector("span")!;
    expect(box().dataset.shown).toBe("true");

    page.className = "hidden"; // Settings opened, say, or another tab in front.
    await tick();
    expect(box().dataset.shown).toBe("false");

    page.className = "flex"; // Back.
    await tick();
    expect(box().dataset.shown).toBe("true");
    act(() => pageRoot.unmount());
  });
});

describe("voice mode away from its page", () => {
  const props = {
    dictation: "idle" as const,
    muted: false,
    error: null,
    micLevel: () => 0,
    onToggleMic: () => undefined,
    onEnd: () => undefined,
  };
  const panel = () => document.querySelector('[role="region"][aria-label="Voice mode"]');
  const lastVoice = () =>
    [...sent].reverse().find((s) => s.event === MINIBAR_VOICE_EVENT)?.payload as { state: string } | undefined;

  it("draws its figure on its own page, none elsewhere, and keeps the voice going", async () => {
    await act(async () => root.render(createElement(VoiceMode, { ...props, shown: true, busy: false })));
    expect(panel()).not.toBeNull();
    expect(panel()!.querySelector("[data-voice-stage]")).not.toBeNull();

    // Off to another page while the agent works on what was said.
    await act(async () => root.render(createElement(VoiceMode, { ...props, shown: false, busy: true })));
    expect(panel()).toBeNull();
    expect(document.querySelector("[data-voice-stage]")).toBeNull();
    // Still live: the state still reaches the floating bar, and it is the new one.
    expect(lastVoice()?.state).toBe("thinking");

    // Back on its page: the figure is there again, in the state it is in now.
    await act(async () => root.render(createElement(VoiceMode, { ...props, shown: true, busy: true })));
    expect(panel()).not.toBeNull();
    expect(panel()!.querySelector("[data-voice-blob]")).not.toBeNull();
    expect(lastVoice()?.state).toBe("thinking");
  });
});
