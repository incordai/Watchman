// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
} from "../../sessions/model/models";
import {
  setHarnessAvailability,
  type HarnessAvailability,
} from "../../../integrations/harness/core/availabilityState";
import { loadBackgroundModel } from "../model/backgroundModel";
import { BackgroundModelSetting } from "./BackgroundModelSetting";

/*
 * Settings › Providers › Background model, driven as the owner would: pick
 * an agent, then a model, then Automatic again. What is saved is what every
 * background job reads (`textHarness.ts` pickBackgroundText).
 */

const INSTALLED: HarnessAvailability = {
  claude: true,
  codex: true,
  incode: false,
  cursor: false,
  grok: false,
  opencode: false,
  pi: false,
  omp: false,
  fx: false,
  hermes: false,
  antigravity: false,
  local: false,
};

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setHarnessAvailability(INSTALLED);
  setHarnessModels("codex", [
    { id: "codex-gpt-5", harness: "codex", name: "GPT-5", nativeId: "gpt-5" },
    { id: "codex-gpt-5-mini", harness: "codex", name: "GPT-5 mini", nativeId: "gpt-5-mini" },
  ]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(BackgroundModelSetting)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  resetHarnessModelOverlays();
  vi.unstubAllGlobals();
});

const trigger = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button[aria-haspopup=listbox]")].find(
    (button) => button.getAttribute("aria-label")?.startsWith(`${label}:`),
  );

async function choose(label: string, option: string) {
  await act(async () => trigger(label)!.click());
  const item = [...document.querySelectorAll<HTMLButtonElement>("[role=option]")].find(
    (node) => node.textContent?.trim() === option,
  );
  await act(async () => item!.click());
}

// Spec change, owner 2026-11-10: titles only. The local Mini LLM is the default of the
// session TITLE job alone (memory-engine.json `watchman.title_model_default`); the first
// option stays "Automatic" (each other job on its agent's own quick model, as before) and
// the text says what titles run on.
const AUTOMATIC = "Automatic";

it("starts on Automatic with no model to pick, and says what titles run on", () => {
  expect(trigger("Agent for background jobs")!.getAttribute("aria-label")).toBe(
    `Agent for background jobs: ${AUTOMATIC}`,
  );
  expect(trigger("Model for background jobs")).toBeUndefined();
  // SPEC CHANGED 2026-11-12 (the owner's 8 GB Mac, no local model ever): Mini is not available here and the
  // engine has not said what it runs, so the page names no model; it never names Mini on such a machine.
  const text = document.body.textContent ?? "";
  expect(text).toContain("Titles: written on the model the engine picks for this machine");
  expect(text).not.toContain("Incord Mini");
  expect(text).toContain("The other jobs: Automatic, each on its agent's own quick model.");
});

it("says titles fall back to the session's agent only when the model can run now", async () => {
  // `setHarnessAvailability` does not tell a page already drawn, so draw it again.
  setHarnessAvailability({ ...INSTALLED, local: true });
  await act(async () => root.render(createElement("div")));
  await act(async () => root.render(createElement(BackgroundModelSetting)));
  const text = document.body.textContent ?? "";
  expect(text).toContain("Titles: Incord Mini, on this machine, and a title it cannot write is written by the session's agent on its cheapest model");
  expect(text).not.toContain("not ready yet");
  expect(text).toContain("The other jobs: Automatic");
});

it("saves an agent on its quick model, then the model the owner picks, then Automatic", async () => {
  await choose("Agent for background jobs", "Codex");
  expect(loadBackgroundModel()).toEqual({ harness: "codex", model: "codex-gpt-5-mini" });
  expect(trigger("Model for background jobs")!.getAttribute("aria-label")).toBe(
    "Model for background jobs: GPT-5 mini",
  );

  await choose("Model for background jobs", "GPT-5");
  expect(loadBackgroundModel()).toEqual({ harness: "codex", model: "codex-gpt-5" });

  await choose("Agent for background jobs", AUTOMATIC);
  expect(loadBackgroundModel()).toBeNull();
  expect(trigger("Model for background jobs")).toBeUndefined();
});
