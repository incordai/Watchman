// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetOrchestratorClosed } from "../model/orchestratorClosed";

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({
    branches: { current: "main", detached: false, branches: [] },
    settled: true,
  }),
}));

// OMP is the harness that runs raw slash commands; its adapter is not loaded in a unit test.
vi.mock("../../../integrations/harness/core/registry", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../integrations/harness/core/registry")>();
  return {
    ...real,
    getHarness: (id: string) =>
      id === "omp" ? ({ commands: { discover: async () => [], rawSlashCommands: true } } as never) : real.getHarness(id as never),
  };
});

import { Composer } from "./Composer";
import type { Attachment, ComposerTurnOptions } from "../model/session";

/*
 * ORCHESTRATOR IS EVERY SESSION'S DEFAULT MODE (owner, 2026-11-20): the composer of a new session and of an
 * old one opens with its pill selected, a message with no other mode chosen is sent as the orchestrator's
 * (`intent: "orchestrate"`, `modeDefault`), and Plan, Operator and Draft are picked for one message. The owner
 * can take the pill off: it stays off in that open composer, and a composer shown again has it on
 * (`submitMode.ts`). Each case names what breaks it.
 */

let container: HTMLDivElement;
let root: Root;
let sent: { text: string; options?: ComposerTurnOptions }[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetOrchestratorClosed();
  sent = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

type Extra = { sessionId?: string; initialDraft?: string; enabled?: boolean; hideTopBar?: boolean };

const props = (extra: Extra = {}) => ({
  focused: true,
  harness: "claude" as const,
  model: "claude-sonnet",
  runtimeMode: "supervised" as const,
  executionCwd: "/repo",
  hideProjectPicker: true,
  hideBranchPicker: true,
  onFocus: () => {},
  onCwdChange: () => {},
  onModelChange: () => {},
  onRuntimeModeChange: () => {},
  onSubmit: (text: string, _files: Attachment[], options?: ComposerTurnOptions) => {
    sent.push({ text, options });
    return true;
  },
  ...extra,
});

async function show(extra: Extra = {}) {
  await act(async () => root.render(createElement(Composer, props(extra))));
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}

const pill = (name: string) => container.querySelector(`[aria-label="Turn off ${name}"]`);
const orchestratorPill = () => pill("Orchestrator mode");
const textarea = () => container.querySelector("textarea")!;

async function type(text: string) {
  await act(async () => {
    textarea().value = text;
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function send() {
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click());
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}
/** Opens the + menu and presses the row whose text holds `label`. */
async function pickMode(label: string) {
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Add files or choose a mode"]')!.click(),
  );
  const row = [...document.querySelectorAll<HTMLButtonElement>("[data-composer-plus] button")].find((button) =>
    button.textContent?.includes(label),
  );
  expect(row, `the menu row ${label}`).toBeDefined();
  await act(async () => row!.click());
}

describe("the Orchestrator pill", () => {
  // Fails if a composer opens without the Orchestrator selected: a new session, an old one with a half-written
  // draft, or one opened again after the window was closed (nothing is saved, so each is a fresh composer).
  it.each([
    ["a new session", { sessionId: "new-1" }],
    ["an old session", { sessionId: "old-1", initialDraft: "a half-written reply" }],
  ])("is selected in the composer of %s, and again when it is opened again", async (_name, extra) => {
    await show(extra);
    expect(orchestratorPill()).not.toBeNull();
    expect(container.querySelector('[aria-label="Turn off Plan mode"]')).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    await show(extra);
    expect(orchestratorPill()).not.toBeNull();
  });

  // Fails if the model tab keeps the session's own model (Sonnet) while the Orchestrator is selected: the owner, 2026-11-21,
  // saw Sonnet where the lead runs on the planner role's model (Opus). It switches once to the model the pane names, only
  // while the Orchestrator is on, and not at all in a composer without the top bar or with the pill taken off.
  it("switches the model tab to the planner's model while it is selected, once", async () => {
    const changes: [string, string][] = [];
    const render = (extra: Record<string, unknown>) =>
      act(async () =>
        root.render(createElement(Composer, { ...props(), ...extra, onModelChange: (h: string, m: string) => changes.push([h, m]) } as never)),
      );
    await render({ leadModel: "claude-opus" });
    expect(changes).toEqual([["claude", "claude-opus"]]);
    await render({ leadModel: "claude-opus" });
    expect(changes, "not again for the same model").toHaveLength(1);
    // The pane names nothing once the session is on it.
    await render({ leadModel: null });
    expect(changes).toHaveLength(1);

    act(() => root.unmount());
    root = createRoot(container);
    changes.length = 0;
    await render({ leadModel: "claude-opus", hideTopBar: true });
    expect(changes, "no Orchestrator, no switch").toEqual([]);
  });

  // Fails if a composer without the top bar (a chat, a side question, an Inbox ask) offers the Orchestrator.
  it("is not offered where the composer has no top bar", async () => {
    await show({ hideTopBar: true, initialDraft: "hello" });
    expect(orchestratorPill()).toBeNull();
    await send();
    expect(sent[0]!.options).toEqual({ origin: "owner", intent: "default" });
  });

  // Fails if the menu row does not show the default as ticked.
  it("shows as the ticked row of the mode menu", async () => {
    await show({ sessionId: "old-1" });
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Add files or choose a mode"]')!.click(),
    );
    const row = [...document.querySelectorAll<HTMLButtonElement>("[data-composer-plus] button")].find((button) =>
      button.textContent?.includes("Orchestrator"),
    )!;
    expect(row.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("a message with no mode chosen", () => {
  // Fails if a plain message does not go as the orchestrator's, or the pill leaves after the send.
  it("is sent as orchestrate and the pill stays selected", async () => {
    await show({ initialDraft: "add a dark mode" });
    await send();
    expect(sent).toEqual([
      { text: "add a dark mode", options: { origin: "owner", intent: "orchestrate", modeDefault: true } },
    ]);
    expect(orchestratorPill()).not.toBeNull();
    await type("and a light one");
    await send();
    expect(sent[1]!.options).toEqual({ origin: "owner", intent: "orchestrate", modeDefault: true });
  });

  // Fails if a /btw side question reaches the main send, which would start a run.
  it("is not sent for a /btw side question", async () => {
    const onBtwCommand = vi.fn(() => true);
    await act(async () => root.render(createElement(Composer, { ...props({ initialDraft: "/btw why?" }), onBtwCommand })));
    await act(async () =>
      textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
    );
    expect(onBtwCommand).toHaveBeenCalledWith("why?");
    expect(sent).toEqual([]);
  });

  // Fails if a raw CLI command (`/review`) is planned as a request.
  it("is left alone when it is a native command of the agent's CLI", async () => {
    // OMP runs raw slash commands (`rawSlashCommands`); Claude's are Watchman's skills and are planned like text.
    await act(async () =>
      root.render(
        createElement(Composer, { ...props({ initialDraft: "/review the diff" }), harness: "omp" as const, model: "omp:default" }),
      ),
    );
    await send();
    expect(sent[0]!.options?.modeDefault).toBeUndefined();
    expect(sent[0]!.options?.intent).toBe("default");
  });
});

describe("a mode chosen for one message", () => {
  // Fails if Operator does not replace the pill for its message, or the pill does not come back after it. (SPEC
  // CHANGED, the owner, 2026-11-25: with the Orchestrator on, the Plan row is its Planning stage; plain Plan mode, with
  // the Orchestrator closed, is tested in "the Orchestrator's stages in the composer".)
  it.each([["Operator", "Operator", "default"]])("%s: that message goes as chosen, the next as the orchestrator's", async (row, pillName, intent) => {
    await show({ initialDraft: "first message" });
    await pickMode(row);
    expect(pill(pillName)).not.toBeNull();
    expect(orchestratorPill()).toBeNull();
    await send();
    expect(sent[0]!.options).toEqual({ origin: "owner", intent });

    expect(pill(pillName)).toBeNull();
    expect(orchestratorPill()).not.toBeNull();
    await type("second message");
    await send();
    expect(sent[1]!.options).toEqual({ origin: "owner", intent: "orchestrate", modeDefault: true });
  });

  // Fails if picking Orchestrator again after Plan does not put the default back.
  it("Orchestrator picked again after Plan is selected", async () => {
    await show({ initialDraft: "x" });
    await pickMode("Plan mode");
    expect(orchestratorPill()).toBeNull();
    await pickMode("Orchestrator");
    expect(orchestratorPill()).not.toBeNull();
    expect(pill("Plan mode")).toBeNull();
  });
});

describe("taking the Orchestrator off", () => {
  // Fails if a removed pill does not make this composer's messages plain, or comes back after a send.
  it("sends plain messages in this open composer until it is picked again", async () => {
    await show({ initialDraft: "first" });
    await act(async () => (orchestratorPill() as HTMLButtonElement).click());
    expect(orchestratorPill()).toBeNull();
    await send();
    expect(sent[0]!.options).toEqual({ origin: "owner", intent: "default" });
    expect(orchestratorPill()).toBeNull();
    await type("second");
    await send();
    expect(sent[1]!.options).toEqual({ origin: "owner", intent: "default" });

    await pickMode("Orchestrator");
    expect(orchestratorPill()).not.toBeNull();
    await type("third");
    await send();
    expect(sent[2]!.options).toEqual({ origin: "owner", intent: "orchestrate", modeDefault: true });
  });

  // SPEC CHANGED (the owner, 2026-11-25: "on by default, but when the user closes it, why does it keep the mode on"):
  // a close holds for the session. Fails if a switch to another session and back turns it on again.
  it("stays closed when the session is shown again", async () => {
    await show({ sessionId: "s-1", enabled: true });
    await act(async () => (orchestratorPill() as HTMLButtonElement).click());
    expect(orchestratorPill()).toBeNull();
    await show({ sessionId: "s-1", enabled: false });
    await show({ sessionId: "s-1", enabled: true });
    expect(orchestratorPill()).toBeNull();
    await type("a plain message");
    await send();
    expect(sent[0]!.options).toEqual({ origin: "owner", intent: "default" });
  });

  // Fails if a close is lost when the composer is made again (the empty screen's composer giving way to the docked
  // one, a reopened window), or if it reaches another session.
  it("stays closed in a composer made later, for that session only, until it is picked again", async () => {
    await show({ sessionId: "s-1" });
    await act(async () => (orchestratorPill() as HTMLButtonElement).click());
    expect(orchestratorPill()).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    await show({ sessionId: "s-1" });
    expect(orchestratorPill()).toBeNull();
    await show({ sessionId: "s-2" });
    expect(orchestratorPill()).not.toBeNull();
    await show({ sessionId: "s-1" });
    await pickMode("Orchestrator");
    expect(orchestratorPill()).not.toBeNull();
  });
});

/*
 * THE ORCHESTRATOR'S STAGES (the owner, 2026-11-21): inside Orchestrator mode the owner may pick ONE stage (Planning,
 * Research, Drafting) for the next message; no pick is Full. The composer sends the stage with the message, and is Full
 * again after it.
 */
async function pickStage(job: string) {
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Add files or choose a mode"]')!.click(),
  );
  const row = document.querySelector<HTMLButtonElement>(`[data-composer-plus] [data-orchestration-stage="${job}"]`);
  expect(row, `the ${job} stage row`).not.toBeNull();
  await act(async () => row!.click());
}

describe("the Orchestrator's stages in the composer", () => {
  // Fails if the three stages are not offered beside the Orchestrator, or Full is not what a plain message is.
  it("offers Planning, Research and Drafting, and a plain message is still Full", async () => {
    await show({ initialDraft: "x" });
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Add files or choose a mode"]')!.click(),
    );
    const stages = [...document.querySelectorAll("[data-composer-plus] [data-orchestration-stage]")].map((row) =>
      row.getAttribute("data-orchestration-stage"),
    );
    // SPEC CHANGED (the owner, 2026-11-25: one row each): the stages are the menu's own Plan, Draft and Research
    // rows while the Orchestrator is on, in the menu's order; no row of those names appears twice.
    expect(stages).toEqual(["planning", "drafting", "research"]);
    const names = [...document.querySelectorAll("[data-composer-plus] button")].map((b) => b.textContent ?? "");
    for (const name of ["Plan mode", "Draft", "Research"]) {
      expect(names.filter((n) => n.startsWith(name)).length, name).toBe(1);
    }
    await act(async () => document.querySelector<HTMLButtonElement>("[data-composer-plus] [data-orchestration-stage]")!.click());
    // Planning was just picked; the pill's X goes back to Full, so the plain message below is Full.
    await act(async () => (container.querySelector('[aria-label="Back to the full Orchestrator mode"]') as HTMLButtonElement).click());
    await send();
    expect(sent[0]!.options).toEqual({ origin: "owner", intent: "orchestrate", modeDefault: true });
  });

  // Fails if Drafting does not send its stage and the documents-only request, or leaves the stage on after the send.
  it("Drafting is sent with the documents-only request, for one message", async () => {
    await show({ initialDraft: "the PRD and the architecture" });
    await pickStage("drafting");
    expect(container.textContent).toContain("Orchestrator · Drafting");
    await send();
    expect(sent[0]!.options).toMatchObject({ origin: "owner", intent: "orchestrate", orchestrationStage: "drafting" });
    expect(sent[0]!.options?.modeDefault).toBeUndefined();
    expect(sent[0]!.options?.agentPrompt).toContain("DOCUMENTS ONLY: the PRD and the architecture");
    // Full again: the pill says so and the next message is the default Orchestrator's.
    expect(container.textContent).not.toContain("Orchestrator · Drafting");
    expect(orchestratorPill()).not.toBeNull();
    await type("next");
    await send();
    expect(sent[1]!.options).toEqual({ origin: "owner", intent: "orchestrate", modeDefault: true });
  });

  // Fails if Planning or Research carry anything but their stage (the proxy's own words are built where they are sent).
  it.each(["planning", "research"])("%s is sent as the stage alone", async (job) => {
    await show({ initialDraft: "a question" });
    await pickStage(job);
    await send();
    expect(sent[0]!.options).toEqual({ origin: "owner", intent: "orchestrate", orchestrationStage: job });
  });

  // Fails if the pill's X turns the Orchestrator off instead of going back to Full when a stage is picked.
  it("the pill's X goes back to Full; a second X turns the mode off", async () => {
    await show({ initialDraft: "x" });
    await pickStage("research");
    const back = container.querySelector<HTMLButtonElement>('[aria-label="Back to the full Orchestrator mode"]')!;
    await act(async () => back.click());
    expect(orchestratorPill()).not.toBeNull();
    expect(container.textContent).not.toContain("Orchestrator · Research");
    await act(async () => (orchestratorPill() as HTMLButtonElement).click());
    expect(orchestratorPill()).toBeNull();
  });

  // Fails if a stage survives picking another mode: Operator is its own mode, for its own message. (SPEC CHANGED, the
  // owner, 2026-11-25: Plan, with the Orchestrator on, is the Planning stage, so the other mode here is Operator.)
  it("is dropped when another mode is picked for the message", async () => {
    await show({ initialDraft: "x" });
    await pickStage("drafting");
    await pickMode("Operator");
    await send();
    expect(sent[0]!.options).toEqual({ origin: "owner", intent: "default" });
  });

  // With the Orchestrator closed, the same rows are the plain modes again.
  it("with the Orchestrator closed, Plan, Draft and Research are the plain modes", async () => {
    await show({ initialDraft: "x" });
    await act(async () => (orchestratorPill() as HTMLButtonElement).click());
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Add files or choose a mode"]')!.click(),
    );
    expect(document.querySelectorAll("[data-composer-plus] [data-orchestration-stage]").length).toBe(0);
    const plan = [...document.querySelectorAll<HTMLButtonElement>("[data-composer-plus] button")].find((b) =>
      b.textContent?.includes("Plan mode"),
    );
    await act(async () => plan!.click());
    await send();
    expect(sent[0]!.options).toEqual({ origin: "owner", intent: "plan" });
  });

  // Fails if the stage is kept when the session is shown again.
  it("is Full again when the session is shown again", async () => {
    await show({ sessionId: "s-1", enabled: true });
    await pickStage("planning");
    expect(container.textContent).toContain("Orchestrator · Planning");
    await show({ sessionId: "s-1", enabled: false });
    await show({ sessionId: "s-1", enabled: true });
    expect(container.textContent).not.toContain("Orchestrator · Planning");
  });
});
