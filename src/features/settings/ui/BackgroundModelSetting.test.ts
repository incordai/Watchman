// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
} from "../../sessions/model/models";
import { setHarnessAvailability } from "../../../integrations/harness/core/availabilityState";
import { loadBackgroundModel } from "../model/backgroundModel";
import { BackgroundModelSetting } from "./BackgroundModelSetting";

/*
 * Settings › Providers › Background model, driven as the owner would: pick
 * an agent, then a model, then Automatic again. What is saved is what every
 * background job reads (`textHarness.ts` pickBackgroundText).
 */

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setHarnessAvailability({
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
  });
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

it("starts on Automatic with no model to pick", () => {
  expect(trigger("Agent for background jobs")!.getAttribute("aria-label")).toBe(
    "Agent for background jobs: Automatic",
  );
  expect(trigger("Model for background jobs")).toBeUndefined();
});

it("saves an agent on its quick model, then the model the owner picks, then Automatic", async () => {
  await choose("Agent for background jobs", "Codex");
  expect(loadBackgroundModel()).toEqual({ harness: "codex", model: "codex-gpt-5-mini" });
  expect(trigger("Model for background jobs")!.getAttribute("aria-label")).toBe(
    "Model for background jobs: GPT-5 mini",
  );

  await choose("Model for background jobs", "GPT-5");
  expect(loadBackgroundModel()).toEqual({ harness: "codex", model: "codex-gpt-5" });

  await choose("Agent for background jobs", "Automatic");
  expect(loadBackgroundModel()).toBeNull();
  expect(trigger("Model for background jobs")).toBeUndefined();
});
