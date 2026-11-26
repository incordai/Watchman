// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const speakMock = vi.fn(async (_text: string, opts?: { onPart?: (part: string, i: number) => void }) => {
  opts?.onPart?.(_text, 0);
  await new Promise<void>(() => undefined);
});
const stopSpeakingMock = vi.fn();

vi.mock("../../voice/model/speech", () => ({
  speak: (...args: Parameters<typeof speakMock>) => speakMock(...args),
  stopSpeaking: () => stopSpeakingMock(),
  speechLevel: () => 0.4,
}));

import { resetVoiceHelpClipIndexCache } from "../model/voiceHelpAudio";
import { VoiceHelpBlob } from "./VoiceHelpBlob";

describe("VoiceHelpBlob", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    resetVoiceHelpClipIndexCache();
    speakMock.mockClear();
    stopSpeakingMock.mockClear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 404 })),
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("renders liquid-glass orb with eyes, pupils, and interactive play/pause mouth", () => {
    act(() => {
      root.render(createElement(VoiceHelpBlob, { pageId: "composer", variant: "composer" }));
    });
    const orb = host.querySelector<HTMLElement>('[data-voice-help-blob="composer"]');
    expect(orb).not.toBeNull();
    expect(orb?.classList.contains("vh-orb-composer")).toBe(true);
    expect(orb?.querySelector(".vh-blob")).not.toBeNull();
    expect(orb?.querySelectorAll(".vh-eye")).toHaveLength(2);
    expect(orb?.querySelectorAll(".vh-pupil")).toHaveLength(2);
    expect(orb?.querySelector(".vh-mouth")).not.toBeNull();
  });

  it("opens help window on top of the blob and plays topics + choices menu", async () => {
    act(() => {
      root.render(createElement(VoiceHelpBlob, { pageId: "composer", variant: "composer" }));
    });

    const orb = host.querySelector<HTMLElement>('[data-voice-help-blob="composer"]')!;
    vi.spyOn(orb, "getBoundingClientRect").mockReturnValue({
      top: 520,
      bottom: 548,
      left: 700,
      right: 728,
      width: 28,
      height: 28,
      x: 700,
      y: 520,
      toJSON: () => ({}),
    });

    const blobBtn = host.querySelector<HTMLButtonElement>(".vh-blob");
    expect(blobBtn).not.toBeNull();
    act(() => {
      blobBtn!.click();
    });

    const win = document.body.querySelector<HTMLElement>("[data-voice-help-window]");
    expect(win).not.toBeNull();
    expect(win?.getAttribute("data-popover-side")).toBe("top");
    expect(win?.textContent).toContain("Explain this page");
    expect(win?.textContent).toContain("Message types and the plus menu");

    const modeBtn = [...win!.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Message types and the plus menu"),
    );
    expect(modeBtn).toBeDefined();
    await act(async () => {
      modeBtn!.click();
      await Promise.resolve();
    });

    expect(speakMock).toHaveBeenCalledTimes(1);
    expect(win?.textContent).toContain("Orchestrator mode and process");
    expect(win?.textContent).toContain("Plan mode");
    expect(win?.textContent).toContain("Operator mode");
  });

  it("matches typed questions offline and navigates to settings when requested", async () => {
    const onNavigateSetting = vi.fn();
    act(() => {
      root.render(
        createElement(VoiceHelpBlob, {
          pageId: "settings/general",
          variant: "floating",
          onNavigateSetting,
        }),
      );
    });

    act(() => {
      host.querySelector<HTMLButtonElement>(".vh-blob")!.click();
    });

    const win = document.body.querySelector<HTMLElement>("[data-voice-help-window]")!;
    const input = win.querySelector<HTMLInputElement>("input")!;
    const form = win.querySelector<HTMLFormElement>("form")!;

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "what is heartbeat in agents settings");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(speakMock).toHaveBeenCalled();
    expect(win.textContent).toContain("Heartbeat");

    const goBtn = [...win.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Go to that setting"),
    );
    expect(goBtn).toBeDefined();
    act(() => {
      goBtn!.click();
    });
    expect(onNavigateSetting).toHaveBeenCalledWith("agents", "agent-heartbeat");
  });

  it("plays page summary when mouth button is clicked and toggles pause/resume", async () => {
    act(() => {
      root.render(createElement(VoiceHelpBlob, { pageId: "settings/voice", variant: "floating" }));
    });
    const mouth = host.querySelector<HTMLButtonElement>(".vh-mouth")!;
    await act(async () => {
      mouth.click();
      await Promise.resolve();
    });
    expect(mouth.getAttribute("aria-pressed")).toBe("true");
    expect(speakMock).toHaveBeenCalledTimes(1);

    act(() => {
      mouth.click();
    });
    expect(mouth.getAttribute("aria-pressed")).toBe("false");
    expect(stopSpeakingMock).toHaveBeenCalled();
  });
});
