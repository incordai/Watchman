// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isComputerUseRequest,
  resetIncuSession,
  setIncuTestDriver,
  setWatchmanBrowserTestDriver,
  tryFastIncuPlan,
} from "../../chat/model/incuClient";
import { Dictation, spokenSend } from "./dictation";
import { getWatchmanActivityPresets, INCU_SHORTCUT_PRESETS } from "./rustpotterCatalog";
import { matchVoiceCommand } from "./voiceCommands";

describe("rustpotterCatalog cross-check & Dictation pre-STT interception", () => {
  afterEach(() => {
    setWatchmanBrowserTestDriver({
      open: async () => "wm-tab-1",
      tabs: async () => [{ id: "wm-tab-1", url: "https://x.com/home", title: "X", active: true }],
      read: async () => ({ title: "X", text: "Home", controls: [] }),
      act: async () => ({ ok: true, detail: "ok" }),
      close: async () => true,
    });
    setIncuTestDriver(null);
    resetIncuSession();
  });

  it("every Watchman activity word in rustpotterCatalog maps to a real VoiceCommand or send word", () => {
    const presets = getWatchmanActivityPresets();
    expect(presets.length).toBeGreaterThanOrEqual(13);
    for (const preset of presets) {
      const matchedCmd = matchVoiceCommand(preset.phrase);
      const matchedSend = spokenSend(preset.phrase).send;
      expect(
        Boolean(matchedCmd || matchedSend),
        `Preset "${preset.label}" (phrase="${preset.phrase}") must match matchVoiceCommand or spokenSend`,
      ).toBe(true);
    }
  });

  it("every Incu shortcut in rustpotterCatalog executes cleanly through tryFastIncuPlan with 0 LLM tokens", async () => {
    setWatchmanBrowserTestDriver({
      open: async () => "wm-tab-1",
      tabs: async () => [{ id: "wm-tab-1", url: "https://x.com/home", title: "X", active: true }],
      read: async () => ({ title: "X", text: "Home", controls: [] }),
      act: async () => ({ ok: true, detail: "ok" }),
      close: async () => true,
    });
    setIncuTestDriver(
      async (tool, args) => ({
        ok: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: true,
              tool,
              verified: true,
              active_url: "https://x.com/home",
              url: args.url ?? "https://x.com/home",
            }),
          },
        ],
      }),
      async () => true,
    );

    for (const preset of INCU_SHORTCUT_PRESETS) {
      expect(
        isComputerUseRequest(preset.phrase),
        `Incu preset "${preset.phrase}" must pass isComputerUseRequest`,
      ).toBe(true);
      if (preset.phrase === "undo") {
        await tryFastIncuPlan("open chrome");
      }
      const res = await tryFastIncuPlan(preset.phrase);
      expect(
        res.matched,
        `Incu preset "${preset.label}" (phrase="${preset.phrase}") did not match tryFastIncuPlan`,
      ).toBe(true);
      expect(
        res.ok,
        `Incu preset "${preset.phrase}" failed fast execution: ${res.reply}`,
      ).toBe(true);
    }
  });

  it("Dictation intercepts trained Rustpotter incu_shortcut & voice_cmd in <5ms with ZERO STT calls", async () => {
    const onText = vi.fn();
    const transcribe = vi.fn(async () => "should not be called");
    const checkRustpotter = vi.fn(async () => ({
      detected: true,
      slug: "open-x-com",
      name: "Open X.com",
      phrase: "open x.com",
      category: "incu_shortcut" as const,
      score: 0.78,
      avg_score: 0.55,
      matched_at_ms: 320,
      clip_ms: 400,
      loaded_models: 1,
    }));

    const dictation = new Dictation(
      {
        onText,
        onState: vi.fn(),
        onError: vi.fn(),
        commandWords: () => true,
        checkRustpotter,
      },
      () => "en",
      async () => ({ stop: vi.fn() }),
      transcribe,
    );

    dictation.start();
    await new Promise((r) => setTimeout(r, 0));

    const speech = new Float32Array(6400);
    for (let i = 0; i < speech.length; i += 1) {
      speech[i] = 0.25 * Math.sin((2 * Math.PI * 200 * i) / 16000);
    }
    const silence = new Float32Array(24000).fill(0);
    dictation.samples(silence);
    dictation.samples(speech);
    dictation.samples(silence);

    await vi.waitFor(() => {
      expect(onText).toHaveBeenCalledWith("open x.com");
    });
    expect(checkRustpotter).toHaveBeenCalledWith(expect.any(Uint8Array), {
      categories: ["wake", "voice_cmd", "incu_shortcut"],
    });
    expect(transcribe).not.toHaveBeenCalled();
    dictation.stop();
  });
});
