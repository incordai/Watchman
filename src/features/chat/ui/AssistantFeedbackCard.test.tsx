// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ASSISTANT_SETTINGS, type AssistantSettings } from "../model/assistantModes";
import {
  AssistantFeedbackCard,
  markFeedbackCheckInHandled,
  shouldAutoShowFeedbackCheckIn,
} from "./AssistantFeedbackCard";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let host: HTMLDivElement;
let root: Root;
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("AssistantFeedbackCard", () => {
  it("respects onboarding, message count threshold, and 3-day cooldown for auto check-in", () => {
    const t0 = 1_700_000_000_000;
    expect(shouldAutoShowFeedbackCheckIn(false, true, 10, t0)).toBe(false);
    expect(shouldAutoShowFeedbackCheckIn(true, false, 10, t0)).toBe(false);
    expect(shouldAutoShowFeedbackCheckIn(true, true, 2, t0)).toBe(false);
    expect(shouldAutoShowFeedbackCheckIn(true, true, 4, t0)).toBe(true);

    markFeedbackCheckInHandled(t0);
    expect(shouldAutoShowFeedbackCheckIn(true, true, 6, t0 + 60_000)).toBe(false);
    expect(shouldAutoShowFeedbackCheckIn(true, true, 6, t0 + 3 * 24 * 60 * 60 * 1000)).toBe(true);
  });

  it("saves chosen behavior recommendations and custom note to AssistantSettings and Permanent AI Soul", async () => {
    let savedSettings: AssistantSettings | undefined;
    let soulPayload: Record<string, unknown> | undefined;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://127.0.0.1:9180");
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.pathname === "/v1/memory/assistant/settings" && method === "PUT") {
          savedSettings = JSON.parse(String(init?.body ?? "{}")) as AssistantSettings;
          return json({ settings: savedSettings });
        }
        if (url.pathname === "/v1/memory/dna/ai/soul/reflect" && method === "POST") {
          soulPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return json({
            ok: true,
            soul: { name: "Budy", gender: "male", core_identity: "Budy", core_values: [] },
            emotion: { current_mood: "warm" },
            anchor_block: "Permanent Soul: Warmer, family-curious companion.",
          });
        }
        return json({}, 404);
      }),
    );

    const onSettingsSaved = vi.fn();
    const onSoulUpdated = vi.fn();
    const onClose = vi.fn();

    act(() =>
      root.render(
        createElement(AssistantFeedbackCard, {
          assistantName: "Budy",
          ownerName: "Ravi",
          settings: DEFAULT_ASSISTANT_SETTINGS,
          onSettingsSaved,
          onSoulUpdated,
          onClose,
        }),
      ),
    );
    await settle();

    expect(host.textContent).toContain("Budy · Quick Check-In");
    expect(host.textContent).toContain("Ravi, how am I doing lately?");

    act(() => {
      host.querySelector<HTMLButtonElement>("[data-feedback-choice='more_personal']")!.click();
      host.querySelector<HTMLButtonElement>("[data-feedback-choice='more_family_life']")!.click();
      host.querySelector<HTMLButtonElement>("[data-feedback-choice='more_psychology']")!.click();
    });

    const input = host.querySelector<HTMLInputElement>("[data-feedback-custom-input]")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "Ask about my morning coffee and workout.");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    act(() => {
      host.querySelector<HTMLButtonElement>("[data-feedback-save]")!.click();
    });
    await settle();

    expect(savedSettings?.persona_blend.warmth).toBe(9);
    expect(soulPayload?.topic).toBe("owner_feedback");
    expect(soulPayload?.trigger).toBe("chat_behavior_checkin");
    const notes = (soulPayload?.add_communication_notes as string[]) ?? [];
    expect(notes.some((n) => /warmer, more personal/i.test(n))).toBe(true);
    expect(notes.some((n) => /family, daily routines/i.test(n))).toBe(true);
    expect(notes.some((n) => /Did you know/i.test(n))).toBe(true);
    expect(notes.some((n) => n.includes("Ask about my morning coffee and workout."))).toBe(true);
    expect(onSettingsSaved).toHaveBeenCalledTimes(1);
    expect(onSoulUpdated).toHaveBeenCalledWith("Permanent Soul: Warmer, family-curious companion.");
    expect(host.querySelector("[data-assistant-feedback-saved]")).not.toBeNull();
  });
});
