// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ASSISTANT_SETTINGS, type AssistantSettings } from "../model/assistantModes";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => null),
}));

const { AssistantOnboardingCard } = await import("./AssistantOnboardingCard");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let host: HTMLDivElement;
let root: Root;
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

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

describe("AssistantOnboardingCard", () => {
  it("greets the owner, displays connected apps, saves the chosen name, and confirms naturally", async () => {
    let savedBody: AssistantSettings | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://127.0.0.1:9180");
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.pathname === "/v1/personal/oauth/status") {
          return json({ ok: true, providers: { gmail: { connected: true }, calendar: { connected: true } } });
        }
        if (url.pathname === "/v1/personal/whatsapp/status") {
          return json({ ok: true, whatsapp: { connected: true, paired: true } });
        }
        if (url.pathname === "/v1/memory/assistant/settings" && method === "PUT") {
          savedBody = JSON.parse(String(init?.body ?? "{}")) as AssistantSettings;
          return json({ settings: savedBody });
        }
        return json({}, 404);
      }),
    );

    const onSettingsSaved = vi.fn();
    act(() =>
      root.render(
        createElement(AssistantOnboardingCard, {
          ownerName: "Ravikash",
          settings: { ...DEFAULT_ASSISTANT_SETTINGS, onboarding_completed: false },
          onSettingsSaved,
        }),
      ),
    );
    await settle();

    expect(host.textContent).toContain("Hi Ravikash!");
    expect(host.textContent).toContain("Gmail");
    expect(host.textContent).toContain("WhatsApp");
    expect(host.textContent).toContain("Connected");
    expect(host.textContent).toContain("Want to give me a name?");

    expect(host.querySelector("[data-greeting-dot-art]")).not.toBeNull();
    expect(host.querySelector("[data-greeting-spark]")?.textContent?.trim().length).toBeGreaterThan(10);

    const input = host.querySelector<HTMLInputElement>("[data-assistant-name-input]")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "budy");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => host.querySelector<HTMLButtonElement>("[data-assistant-gender-option='male']")!.click());
    act(() => host.querySelector<HTMLButtonElement>("[data-assistant-name-save]")!.click());
    await settle();

    expect(savedBody?.assistant_name).toBe("budy");
    expect(savedBody?.assistant_gender).toBe("male");
    expect(savedBody?.onboarding_completed).toBe(true);
    expect(onSettingsSaved).toHaveBeenCalled();
    expect(host.textContent).toContain("I'll save my name as budy.");
    expect(host.textContent).toContain("It's official: I'm budy.");
    expect(host.textContent).toContain("Anything top of mind?");
  });
});
