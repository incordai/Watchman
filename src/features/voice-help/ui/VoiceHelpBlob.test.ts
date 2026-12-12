// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const speakMock = vi.fn(async () => undefined);
const stopSpeakingMock = vi.fn();

vi.mock("../../voice/model/speech", () => ({
  speak: (...args: unknown[]) => speakMock(...args),
  stopSpeaking: () => stopSpeakingMock(),
  speechLevel: () => 0.4,
}));

import { resetVoiceHelpClipIndexCache } from "../model/voiceHelpAudio";
import { VOICE_HELP_ENTRIES, getVoiceHelpPageEntries } from "../model/voiceHelpCatalog";
import { PageShownContext } from "../../../app/shell/KeptOpen";
import { VoiceHelpBlob } from "./VoiceHelpBlob";

describe("VoiceHelpBlob", () => {
  let host: HTMLDivElement;
  let root: Root;
  let playSpy: ReturnType<typeof vi.spyOn>;
  let pauseSpy: ReturnType<typeof vi.spyOn>;
  let loadSpy: ReturnType<typeof vi.spyOn>;
  let playedSrcs: string[];

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    resetVoiceHelpClipIndexCache();
    speakMock.mockClear();
    stopSpeakingMock.mockClear();
    playedSrcs = [];
    playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      playedSrcs.push(this.getAttribute("src") ?? this.src);
      return Promise.resolve();
    });
    pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (String(input).endsWith("/index.json")) {
          return {
            ok: true,
            json: async () => ({
              voice: "af_heart",
              speed: 0.92,
              shared: {
                offer: { say: "Offer", file: "shared-offer.mp3", seconds: 2.7, hash: "1" },
                hello: { say: "Hello", file: "shared-hello.mp3", seconds: 10.1, hash: "2" },
                noMatch: { say: "No match", file: "shared-noMatch.mp3", seconds: 7.5, hash: "3" },
              },
              pages: [
                { path: "composer", file: "pages/composer.json" },
                { path: "settings/agents", file: "pages/settings-agents.json" },
                { path: "settings/voice", file: "pages/settings-voice.json" },
              ],
              asks: VOICE_HELP_ENTRIES.map((e) => ({
                id: e.id,
                path: e.path,
                title: e.title,
                asks: e.asks,
                kind: e.kind,
              })),
            }),
          };
        }
        return { ok: false, status: 404 };
      }),
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    playSpy.mockRestore();
    pauseSpy.mockRestore();
    loadSpy.mockRestore();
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

  it("shows every topic on the page silently, keeps the list visible while playing MP3, and never runs live TTS", async () => {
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

    // Opening the panel shows all topics without auto-speaking.
    expect(playSpy).not.toHaveBeenCalled();
    expect(speakMock).not.toHaveBeenCalled();

    const win = document.body.querySelector<HTMLElement>("[data-voice-help-window]");
    expect(win).not.toBeNull();
    expect(win?.getAttribute("data-popover-side")).toBe("top");

    const pageTopics = getVoiceHelpPageEntries("composer");
    const pageList = win!.querySelector('[data-voice-help-list="page"]');
    expect(pageList).not.toBeNull();
    for (const topic of pageTopics) {
      expect(pageList?.textContent).toContain(topic.page ? "Explain this page" : topic.title);
    }

    // Clicking a normal topic plays its pre-recorded MP3 and keeps the full page list visible.
    const cacheBtn = [...pageList!.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Prompt cache dot (red / blue)"),
    );
    expect(cacheBtn).toBeDefined();
    await act(async () => {
      cacheBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(speakMock).not.toHaveBeenCalled();
    expect(playedSrcs).toContain("/voice-help/composer-cache-dot.mp3");
    expect(win?.querySelector('[data-voice-help-list="page"]')).not.toBeNull();

    // Clicking a topic with choices opens its sub-list while playing its recorded MP3.
    const modeBtn = [...win!.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Message types and the plus menu"),
    );
    expect(modeBtn).toBeDefined();
    await act(async () => {
      modeBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(speakMock).not.toHaveBeenCalled();
    expect(playedSrcs).toContain("/voice-help/composer-message-types.mp3");
    expect(win?.textContent).toContain("Orchestrator mode and process");
    expect(win?.textContent).toContain("Plan mode");
    expect(win?.textContent).toContain("Operator mode");
  });

  it("can switch to All topics list and navigate to settings from matched answers", async () => {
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
    const tabs = [...win.querySelectorAll('[role="tab"]')];
    const pageTab = tabs.find((b) => b.textContent?.trim() === "This");
    const allTab = tabs.find((b) => b.textContent?.trim() === "All") as
      | HTMLButtonElement
      | undefined;
    expect(pageTab).toBeDefined();
    expect(allTab).toBeDefined();

    // Close button uses an X icon with no "Close" text label.
    const closeBtn = win.querySelector<HTMLButtonElement>('button[aria-label="Close voice help panel"]')!;
    expect(closeBtn).not.toBeNull();
    expect(closeBtn.textContent?.trim()).toBe("");
    expect(closeBtn.querySelector("svg")).not.toBeNull();

    act(() => {
      allTab!.click();
    });

    const allList = win.querySelector('[data-voice-help-list="all"]');
    expect(allList).not.toBeNull();
    expect(allList?.textContent).toContain("Session Input Box");
    expect(allList?.textContent).toContain("Settings: Agents");
    expect(allList?.textContent).toContain("Heartbeat");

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
      await Promise.resolve();
    });

    expect(speakMock).not.toHaveBeenCalled();
    expect(playedSrcs).toContain("/voice-help/setting-agent-heartbeat.mp3");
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

  it("plays pre-recorded page summary when mouth button is clicked and toggles pause/resume", async () => {
    act(() => {
      root.render(createElement(VoiceHelpBlob, { pageId: "settings/voice", variant: "floating" }));
    });
    const mouth = host.querySelector<HTMLButtonElement>(".vh-mouth")!;
    await act(async () => {
      mouth.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mouth.getAttribute("aria-pressed")).toBe("true");
    expect(speakMock).not.toHaveBeenCalled();
    expect(playedSrcs).toContain("/voice-help/settings-voice-summary.mp3");

    act(() => {
      mouth.click();
    });
    expect(mouth.getAttribute("aria-pressed")).toBe("false");
    expect(pauseSpy).toHaveBeenCalled();
  });

  it("auto-closes after 5 seconds when open and idle", () => {
    vi.useFakeTimers();
    try {
      act(() => {
        root.render(createElement(VoiceHelpBlob, { pageId: "composer", variant: "composer" }));
      });
      act(() => {
        host.querySelector<HTMLButtonElement>(".vh-blob")!.click();
      });
      expect(document.body.querySelector("[data-voice-help-window]")).not.toBeNull();

      act(() => {
        vi.advanceTimersByTime(4900);
      });
      expect(document.body.querySelector("[data-voice-help-window]")).not.toBeNull();

      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(document.body.querySelector("[data-voice-help-window]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows floating help blob on other pages when composer orb is hidden via PageShownContext or DOM, and hides it when composer is visibly shown", () => {
    const renderPair = (composerShown: boolean) =>
      createElement(
        "div",
        null,
        createElement(
          PageShownContext.Provider,
          { value: composerShown },
          createElement(VoiceHelpBlob, { pageId: "composer", variant: "composer" }),
        ),
        createElement(VoiceHelpBlob, { pageId: "settings/general", variant: "floating" }),
      );

    // When a composer orb is kept mounted in the background (PageShownContext=false),
    // the floating orb on Settings/Memory/etc. stays visible.
    act(() => {
      root.render(renderPair(false));
    });
    expect(host.querySelector('[data-voice-help-blob="floating"][data-voice-help-page="settings/general"]')).not.toBeNull();

    // When a composer orb is actually shown on screen, the floating orb yields to it.
    act(() => {
      root.render(renderPair(true));
    });
    expect(host.querySelector('[data-voice-help-blob="floating"]')).toBeNull();

    // Returning to Settings/other pages hides the background composer context and restores the floating orb.
    act(() => {
      root.render(renderPair(false));
    });
    expect(host.querySelector('[data-voice-help-blob="floating"][data-voice-help-page="settings/general"]')).not.toBeNull();

    // Even without PageShownContext, a DOM-hidden composer (.hidden / aria-hidden) never hides floating orbs.
    act(() => {
      root.render(
        createElement(
          "div",
          null,
          createElement(
            "div",
            { className: "hidden", "aria-hidden": "true" },
            createElement(VoiceHelpBlob, { pageId: "composer", variant: "composer" }),
          ),
          createElement(VoiceHelpBlob, { pageId: "memory", variant: "floating" }),
        ),
      );
    });
    expect(host.querySelector('[data-voice-help-blob="floating"][data-voice-help-page="memory"]')).not.toBeNull();
  });
});
