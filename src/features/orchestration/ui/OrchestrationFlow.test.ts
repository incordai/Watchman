// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => []),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onFocusChanged: async () => () => {} }),
}));
vi.mock("../../../integrations/harness/core/availability", () => ({
  getHarnessAvailabilitySnapshot: () => 0,
  hasProbedHarnessAvailability: () => true,
  isHarnessAvailable: () => true,
  harnessUnavailableHint: () => "",
  probeHarnessAvailability: async () => {},
  subscribeHarnessAvailability: () => () => {},
}));
vi.mock("../../../integrations/harness/core/registry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../integrations/harness/core/registry")>()),
  refreshHarnessCatalogs: async () => {},
  isLiveHarness: () => true,
}));
vi.mock("../../sessions/ui/ModelPicker", () => ({ ModelPicker: () => null }));
vi.mock("../../sessions/ui/SessionReview", () => ({
  SessionReview: ({ undoLocked }: { undoLocked: boolean }) =>
    createElement("div", { "data-review-undo-locked": String(undoLocked) }),
}));
vi.mock("../model/orchestrator", () => ({
  orchestrator: {
    subscribe: () => () => {},
    snapshot: () => emptyRuns,
    hydrate: async () => {},
    waitingFor: () => undefined,
    resumeBlocker: vi.fn(() => undefined),
    resumeLeadBusy: vi.fn(() => false),
    start: vi.fn(async () => {}),
    cancelTask: vi.fn(async () => {}),
  },
}));

// Before Go the project is made a repository with a first commit (`projectRepository.ts`): ready by default here.
vi.mock("../../projects/model/projectRepository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../projects/model/projectRepository")>()),
  ensureOnce: vi.fn(async () => ({ state: "ready" })),
}));

import { ensureOnce } from "../../projects/model/projectRepository";
import { Composer } from "../../sessions/ui/Composer";
import { AgentTranscript } from "../../sessions/ui/AgentTranscript";
import { SessionPane } from "../../sessions/ui/SessionPane";
import {
  OrchestrationActions,
  OrchestrationWorkers,
} from "./OrchestrationActions";
import { newSession } from "../../sessions/model/session";
import type { OrchestrationRun, OrchestrationTask } from "../model/orchestration";
import { orchestrator } from "../model/orchestrator";
import type { OrchestrationSummary } from "../model/orchestrationSummary";
import { OrchestrationSidebarAgents } from "./OrchestrationSidebarAgents";
import {
  modelsFor,
  setHarnessModels,
  resetHarnessModelOverlays,
} from "../../sessions/model/models";
import type { OrchestrationProposal } from "../model/orchestrationPlan";
import { invoke } from "@tauri-apps/api/core";

const emptyRuns: OrchestrationRun[] = [];
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.mocked(orchestrator.resumeBlocker).mockReturnValue(undefined);
  vi.mocked(orchestrator.resumeLeadBusy).mockReturnValue(false);
  setHarnessModels("codex", [
    {
      id: "codex:one",
      harness: "codex",
      name: "Worker One",
      settings: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          kind: "select",
          value: "high",
          options: [
            { value: "xhigh", label: "Extra High" },
            { value: "high", label: "High" },
          ],
        },
      ],
    },
    { id: "codex:two", harness: "codex", name: "Worker Two" },
  ]);
  setHarnessModels("claude", [
    {
      id: "claude:two",
      harness: "claude",
      name: "Worker Two",
      settings: [
        {
          id: "effort",
          label: "Effort",
          kind: "select",
          value: "high",
          options: [
            { value: "xhigh", label: "Extra High" },
            { value: "high", label: "High" },
          ],
        },
      ],
    },
  ]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetHarnessModelOverlays();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  emptyRuns.length = 0;
});
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((element) =>
    element.textContent?.includes(text),
  )!;
/** A row of the open + menu (the mode pill below the box also says "Orchestrator", so `button` could find it first). */
const menuRow = (text: string) =>
  [...document.querySelectorAll("[data-composer-plus] button")].find((element) =>
    element.textContent?.includes(text),
  )!;
/** The button whose whole text is `text` (the card's Go would also match inside other words). */
const exactButton = (text: string) =>
  [...document.querySelectorAll("button")].find((element) => element.textContent?.trim() === text);
async function click(element: Element) {
  expect(element).toBeTruthy();
  await act(async () => {
    (element as HTMLElement).click();
  });
}
async function press(element: Element, key: string) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}
async function hover(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
}
async function input(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      value,
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("orchestration composer and card", () => {
  it("toggles a badge through the plus menu and submits without a team setup or execution", async () => {
    const model = modelsFor("codex")[0];
    const submit = vi.fn();
    await act(async () =>
      root.render(
        createElement(Composer, {
          focused: false,
          harness: "codex",
          model: model.id,
          runtimeMode: "supervised",
          cwd: "/repo",
          executionCwd: "/repo",
          sessionId: "lead",
          initialDraft: "Build settings",
          hideProjectPicker: true,
          hideBranchPicker: true,
          onFocus: () => {},
          onCwdChange: () => {},
          onModelChange: () => {},
          onRuntimeModeChange: () => {},
          onSubmit: submit,
        }),
      ),
    );
    await click(
      document.querySelector(
        'button[aria-label="Add files or choose a mode"]',
      )!,
    );
    expect(button("Plan mode")).toBeTruthy();
    // SPEC CHANGED (owner 2026-11-20: Orchestrator is every session's default mode, always shown selected): the pill
    // is on before anything is picked; the Orchestrator row now takes it off, and picking it again puts it back.
    expect(
      document.querySelector('[aria-label="Turn off Orchestrator mode"]'),
    ).not.toBeNull();
    await click(menuRow("Orchestrator"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(
      document.querySelector('[aria-label="Turn off Orchestrator mode"]'),
    ).toBeNull();
    await click(
      document.querySelector(
        'button[aria-label="Add files or choose a mode"]',
      )!,
    );
    await click(menuRow("Orchestrator"));
    expect(
      document.querySelector('[aria-label="Turn off Orchestrator mode"]'),
    ).not.toBeNull();
    await click(
      document.querySelector('[aria-label="Turn off Orchestrator mode"]')!,
    );
    expect(
      document.querySelector('[aria-label="Turn off Orchestrator mode"]'),
    ).toBeNull();
    await click(
      document.querySelector(
        'button[aria-label="Add files or choose a mode"]',
      )!,
    );
    await click(button("Plan mode"));
    expect(
      document.querySelector('[title="Turn off Plan mode"]'),
    ).not.toBeNull();
    await click(
      document.querySelector(
        'button[aria-label="Add files or choose a mode"]',
      )!,
    );
    await click(menuRow("Orchestrator"));
    expect(document.querySelector('[title="Turn off Plan mode"]')).toBeNull();
    const textarea = container.querySelector("textarea")!;
    await act(async () =>
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    // SPEC CHANGED 2026-11-13: the composer marks the owner's own words with
    // origin "owner" (593d8825, session log), so the submit options carry it.
    expect(submit).toHaveBeenCalledWith("Build settings", [], {
      intent: "orchestrate",
      modeDefault: true,
      origin: "owner",
    });
    // Always selected: after the send the Orchestrator is on again.
    expect(
      document.querySelector('[aria-label="Turn off Orchestrator mode"]'),
    ).not.toBeNull();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(([command]) => command === "control_enable"),
    ).toBe(false);
  });
  it("preserves the draft and selected mode when the app rejects submission", async () => {
    const model = modelsFor("codex")[0];
    const submit = vi.fn(() => false);
    await act(async () =>
      root.render(
        createElement(Composer, {
          focused: false,
          harness: "codex",
          model: model.id,
          runtimeMode: "supervised",
          cwd: "/repo",
          executionCwd: "/repo",
          sessionId: "lead",
          initialDraft: "Do not lose this message",
          hideProjectPicker: true,
          hideBranchPicker: true,
          onFocus: () => {},
          onCwdChange: () => {},
          onModelChange: () => {},
          onRuntimeModeChange: () => {},
          onSubmit: submit,
        }),
      ),
    );
    await click(
      document.querySelector(
        'button[aria-label="Add files or choose a mode"]',
      )!,
    );
    // The Orchestrator is the default mode and already selected (SPEC CHANGED, owner 2026-11-20): nothing to pick.
    await click(
      document.querySelector(
        'button[aria-label="Add files or choose a mode"]',
      )!,
    );
    const textarea = container.querySelector("textarea")!;
    await press(textarea, "Enter");

    expect(submit).toHaveBeenCalled();
    expect(textarea.value).toBe("Do not lose this message");
    expect(
      document.querySelector('[aria-label="Turn off Orchestrator mode"]'),
    ).not.toBeNull();
  });
  it("lets the user change an assignment's model and waits for explicit confirmation", async () => {
    const choices = [
      { harness: "codex" as const, model: "codex:one", name: "Worker One" },
      { harness: "claude" as const, model: "claude:two", name: "Worker Two" },
    ];
    const initial: OrchestrationProposal = {
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      request: "Build",
      author: choices[0],
      settings: { choices, maxWorkers: 2 },
      status: "ready",
      title: "Build settings",
      summary: "Split UI and persistence",
      tasks: [
        {
          id: "ui",
          title: "Settings UI",
          prompt: "Build the form",
          harness: "codex",
          model: "codex:one",
          files: ["src/settings"],
          dependsOn: [],
        },
      ],
    };
    const confirm = vi.fn(async (_proposal: OrchestrationProposal) => {});
    function Card() {
      const [proposal, setProposal] = useState(initial);
      return createElement(
        OrchestrationActions.Provider,
        {
          value: {
            update: (_id, _block, edited) => setProposal(edited),
            confirm: async () => confirm(proposal),
            retry: () => {},
            open: () => {},
          },
        },
        createElement(AgentTranscript, {
          blocks: [
            {
              id: "card",
              role: "plan",
              text: "Readable plan",
              orchestration: proposal,
            },
          ],
        }),
      );
    }
    await act(async () => root.render(createElement(Card)));
    expect(container.textContent).toContain("Settings UI");
    expect(
      container.querySelector("[data-orchestration-review]"),
    ).not.toBeNull();
    expect(container.textContent).not.toContain("Readable plan");
    // The lead's summary stays out of the card; the task rows carry the plan.
    expect(container.textContent).not.toContain("Split UI and persistence");
    expect(confirm).not.toHaveBeenCalled();
    await click(
      document.querySelector('[aria-label="Model for Settings UI"]')!,
    );
    expect(document.activeElement).toBe(
      document.querySelector('[aria-label="Search assignment models"]'),
    );
    // Marks the surface as a picker, which is what keeps the composer from
    // pulling focus straight back out of the search field.
    expect(
      document
        .querySelector('[aria-label="Search assignment models"]')
        ?.closest("[data-model-picker]"),
    ).not.toBeNull();
    await input(
      document.querySelector('[aria-label="Search assignment models"]')!,
      "Claude",
    );
    expect(
      document.querySelector("[data-popover-side]")?.textContent,
    ).not.toContain("Worker One");
    // Arrows walk the list, then Enter opens and chooses its effort.
    await input(
      document.querySelector('[aria-label="Search assignment models"]')!,
      "Worker",
    );
    await press(
      document.querySelector('[aria-label="Search assignment models"]')!,
      "ArrowDown",
    );
    await press(
      document.querySelector('[aria-label="Search assignment models"]')!,
      "Enter",
    );
    expect(
      document.querySelector('[role="menu"][aria-label="Worker Two effort"]'),
    ).not.toBeNull();
    await press(
      document.querySelector('[aria-label="Search assignment models"]')!,
      "ArrowUp",
    );
    await press(
      document.querySelector('[aria-label="Search assignment models"]')!,
      "Enter",
    );
    expect(container.textContent).toContain("Worker Two · Extra High");
    // The pointer reaches the same rows.
    await click(
      document.querySelector('[aria-label="Model for Settings UI"]')!,
    );
    const workerTwo = [...document.querySelectorAll('[role="option"]')].find(
      (row) => row.textContent?.includes("Worker Two"),
    )!;
    await hover(workerTwo);
    const effortMenu = document.querySelector(
      '[role="menu"][aria-label="Worker Two effort"]',
    )!;
    expect(effortMenu).toBeTruthy();
    await click(
      [...effortMenu.querySelectorAll('[role="menuitemradio"]')].find(
        (option) => option.textContent === "High",
      )!,
    );
    expect(container.textContent).toContain("Worker Two · High");
    expect(container.querySelector("textarea")).toBeNull();
    await click(
      document.querySelector('[aria-label="Details for Settings UI"]')!,
    );
    await input(
      document.querySelector('[aria-label="Instructions for task 1"]')!,
      "Build the accessible form and check keyboard navigation",
    );
    await click(
      [
        ...document.querySelectorAll('[aria-label="Parallel workers"] button'),
      ].find((option) => option.textContent === "1")!,
    );
    expect(confirm).not.toHaveBeenCalled();
    await click(exactButton("Go"));
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({ maxWorkers: 1 }),
        tasks: [
          expect.objectContaining({
            harness: "claude",
            model: "claude:two",
            modelSettings: { effort: "high" },
            prompt: "Build the accessible form and check keyboard navigation",
          }),
        ],
      }),
    );
  });
  it("never offers confirmation for a proposal that is still being generated", async () => {
    const proposal: OrchestrationProposal = {
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      request: "Build",
      author: { harness: "codex", model: "test", name: "Lead" },
      settings: { choices: [], maxWorkers: 2 },
      status: "planning",
      title: "Planning",
      summary: "",
      tasks: [],
    };
    await act(async () =>
      root.render(
        createElement(AgentTranscript, {
          busy: true,
          blocks: [
            {
              id: "draft",
              role: "plan",
              text: "",
              orchestration: proposal,
            },
          ],
        }),
      ),
    );
    expect(container.querySelector("[data-orchestration-review]")).toBeNull();
    expect(exactButton("Go")).toBeUndefined();
    expect(exactButton("Talk more")).toBeUndefined();
  });

  // After Research more the old card is closed: no Go, no Talk more, no Research more, and it says it
  // was replaced. Fails if a replaced card can still be started.
  it("closes a card that Research more replaced", async () => {
    const proposal: OrchestrationProposal = {
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      request: "Build",
      author: { harness: "codex", model: "codex:one", name: "Lead" },
      settings: { choices: [{ harness: "codex", model: "codex:one", name: "Worker One" }], maxWorkers: 2 },
      status: "replaced",
      title: "Build settings",
      summary: "Split UI and persistence",
      explanation: "The old plan.",
      tasks: [
        { id: "ui", title: "Settings UI", prompt: "Build the form", harness: "codex", model: "codex:one", files: ["src/settings"], dependsOn: [] },
      ],
    };
    const confirm = vi.fn(async () => {});
    await act(async () =>
      root.render(
        createElement(
          OrchestrationActions.Provider,
          { value: { update: () => {}, confirm, retry: () => {}, open: () => {}, talkMore: vi.fn(), researchMore: vi.fn() } },
          createElement(AgentTranscript, { blocks: [{ id: "card", role: "plan", text: "", orchestration: proposal }] }),
        ),
      ),
    );
    const review = container.querySelector("[data-orchestration-review]")!;
    expect(review.textContent).toContain("Replaced by a newer plan");
    for (const label of ["Go", "Talk more", "Research more", "Starting…"]) expect(exactButton(label), label).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  // The owner, 2026-11-17: before the card is confirmed the lead explains the plan in plain words, and
  // the card offers Go, Talk more and Research more; the last two go back to the lead. Fails if the
  // explanation is not on the card, a button is missing, or one of them starts the run.
  it("explains the plan in plain words and offers Go, Talk more and Research more", async () => {
    const proposal: OrchestrationProposal = {
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      request: "Build",
      author: { harness: "codex", model: "codex:one", name: "Lead" },
      settings: { choices: [{ harness: "codex", model: "codex:one", name: "Worker One" }], maxWorkers: 2 },
      status: "ready",
      title: "Build settings",
      summary: "Split UI and persistence",
      explanation: "First one worker builds the form, then another saves it, then the tests run.",
      tasks: [
        { id: "ui", title: "Settings UI", prompt: "Build the form", harness: "codex", model: "codex:one", files: ["src/settings"], dependsOn: [] },
      ],
    };
    const confirm = vi.fn(async () => {});
    const talkMore = vi.fn();
    const researchMore = vi.fn();
    await act(async () =>
      root.render(
        createElement(
          OrchestrationActions.Provider,
          { value: { update: () => {}, confirm, retry: () => {}, open: () => {}, talkMore, researchMore } },
          createElement(AgentTranscript, { blocks: [{ id: "card", role: "plan", text: "", orchestration: proposal }] }),
        ),
      ),
    );
    const review = container.querySelector("[data-orchestration-review]")!;
    expect(review.textContent).toContain("First one worker builds the form, then another saves it, then the tests run.");
    await click(exactButton("Talk more"));
    expect(talkMore).toHaveBeenCalledWith("lead", "card");
    await click(exactButton("Research more"));
    expect(researchMore).toHaveBeenCalledWith("lead", "card");
    expect(confirm).not.toHaveBeenCalled();
    await click(exactButton("Go"));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  // THE OWNER, 2026-11-22: never a worker failing on "no commit yet" after Go. Before Go the project is made a repository with a
  // first commit (`projectRepository.ts`); a secret in the folder or a git failure stops Go, in plain words on the card.
  describe("before Go, the project is made ready", () => {
    const card: OrchestrationProposal = {
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      checkoutCwd: "/repo-checkout",
      request: "Build",
      author: { harness: "codex", model: "codex:one", name: "Lead" },
      settings: { choices: [{ harness: "codex", model: "codex:one", name: "Worker One" }], maxWorkers: 2 },
      status: "ready",
      title: "Build settings",
      summary: "Split UI and persistence",
      tasks: [{ id: "ui", title: "Settings UI", prompt: "Build the form", harness: "codex", model: "codex:one", files: ["src/settings"], dependsOn: [] }],
    };
    const show = async (confirm: () => Promise<void>) =>
      act(async () =>
        root.render(
          createElement(
            OrchestrationActions.Provider,
            { value: { update: () => {}, confirm, retry: () => {}, open: () => {} } },
            createElement(AgentTranscript, { blocks: [{ id: "card", role: "plan", text: "", orchestration: card }] }),
          ),
        ),
      );

    // Fails if Go does not make the project ready first (the checkout the card inspected, as the run's baseline, with a way to
    // say it is waiting on the owner's card), or goes on to start the run without it. SPEC CHANGED (the owner, 2026-11-23:
    // Watchman commits an imported project's uncommitted files itself at Go): Go asks for the baseline commit
    // (`OrchestrationPreview.tsx` passes `baseline = true` with the live deps), not only a first commit.
    it("makes the checkout a repository with a commit, then starts the run", async () => {
      vi.mocked(ensureOnce).mockClear();
      const confirm = vi.fn(async () => {});
      await show(confirm);
      await click(exactButton("Go"));
      expect(ensureOnce).toHaveBeenCalledWith("/repo-checkout", undefined, true, expect.any(Function));
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    // GO SAYS ONLY THAT IT IS WAITING, AND THE CARD ASKS (the owner, 2026-11-24): while Go waits on the owner's card its button
    // reads the wait, then the run starts by itself. Fails if the wait is not shown, or the run does not start after it.
    it("shows that it is waiting on the owner's card, then starts the run by itself", async () => {
      vi.mocked(ensureOnce).mockClear();
      let answer: () => void = () => undefined;
      vi.mocked(ensureOnce).mockImplementationOnce(async (_cwd, _deps, _baseline, onWaiting) => {
        onWaiting?.("Waiting for your answer on the card");
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        return { state: "committed", id: "abc", initialised: false, gitignoreAdded: false, keptOut: [] };
      });
      const confirm = vi.fn(async () => {});
      await show(confirm);
      await click(exactButton("Go"));
      expect(document.body.textContent).toContain("Waiting for your answer on the card");
      expect(confirm).not.toHaveBeenCalled();
      await act(async () => answer());
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    // Fails if a secret stops nothing, or the owner is not told which file in plain words, or the run starts anyway.
    it("does not start the run when a secret stopped the first commit, and says which file", async () => {
      const message = "The first commit of repo was not made: config.env looks like it holds a secret (a key, a password or a token).";
      vi.mocked(ensureOnce).mockResolvedValueOnce({ state: "refused", files: ["config.env"], message });
      const confirm = vi.fn(async () => {});
      await show(confirm);
      await click(exactButton("Go"));
      expect(confirm).not.toHaveBeenCalled();
      expect(container.textContent).toContain("config.env looks like it holds a secret");
    });

    // Fails if a git failure (no identity, no disk) lets the run start and a worker fail with git's words.
    it("does not start the run when the first commit could not be made", async () => {
      vi.mocked(ensureOnce).mockResolvedValueOnce({ state: "failed", message: "Git does not know who you are on this computer yet." });
      const confirm = vi.fn(async () => {});
      await show(confirm);
      await click(exactButton("Go"));
      expect(confirm).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Git does not know who you are");
    });

    // Fails if a project inside another repository (left to it) or one that already has a commit is stopped.
    it("goes on for a project that is another repository's or already has a commit", async () => {
      for (const outcome of [{ state: "ready" as const }, { state: "left-alone" as const, why: "inside-repo" as const }]) {
        vi.mocked(ensureOnce).mockResolvedValueOnce(outcome);
        const confirm = vi.fn(async () => {});
        await show(confirm);
        await click(exactButton("Go"));
        expect(confirm, outcome.state).toHaveBeenCalledTimes(1);
      }
    });
  });
  it("opens worker panes from View agents instead of the sidebar", async () => {
    const open = vi.fn();
    const openAgents = vi.fn();
    const task: OrchestrationTask = {
      id: "engine",
      sessionId: "worker-a",
      title: "Audit engine",
      harness: "codex",
      model: "codex:two",
      prompt: "Review the engine",
      files: [],
      scopes: [],
      dependsOn: [],
      status: "cancelled",
      accepted: false,
      delivered: false,
      result: "",
    };
    emptyRuns.push({
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      status: "stopped",
      allowedHarnesses: ["codex", "cursor"],
      proposalId: "card",
      maxWorkers: 2,
      cli: "watchman",
      tasks: [
        task,
        {
          ...task,
          id: "ui",
          sessionId: "worker-b",
          title: "Audit UI",
          harness: "cursor",
          model: "cursor:composer-2.5",
          status: "completed",
        },
      ],
      continuations: 0,
      requests: {},
    });
    await act(async () =>
      root.render(
        createElement(
          OrchestrationActions.Provider,
          {
            value: {
              update: () => {},
              confirm: async () => {},
              retry: () => {},
              open,
              openAgents,
            },
          },
          createElement(AgentTranscript, {
            blocks: [
              {
                id: "card",
                role: "plan",
                text: "",
                orchestration: {
                  version: 1,
                  leadId: "lead",
                  cwd: "/repo",
                  request: "Review",
                  author: {
                    harness: "codex",
                    model: "codex:one",
                    name: "Lead",
                  },
                  settings: { choices: [], maxWorkers: 2 },
                  status: "approved",
                  title: "Review local-agent orchestration branch",
                  summary: "",
                  tasks: [
                    {
                      id: "engine",
                      title: "Audit engine",
                      prompt: "Review the engine",
                      harness: "codex",
                      model: "codex:two",
                      files: [],
                      dependsOn: [],
                    },
                    {
                      id: "ui",
                      title: "Audit UI",
                      prompt: "Review the UI",
                      harness: "cursor",
                      model: "cursor:composer-2.5",
                      files: [],
                      dependsOn: [],
                    },
                  ],
                },
              },
            ],
          }),
        ),
      ),
    );
    await click(button("View agents"));
    expect(open).not.toHaveBeenCalled();
    expect(openAgents).toHaveBeenCalledWith([
      {
        sessionId: "worker-a",
        leadId: "lead",
        title: "Audit engine",
        harness: "codex",
      },
      {
        sessionId: "worker-b",
        leadId: "lead",
        title: "Audit UI",
        harness: "cursor",
      },
    ]);
  });
  it("gives the lead's transcript and composer the whole pane", async () => {
    const lead = {
      ...newSession("codex", "/repo", "codex:one"),
      id: "lead",
      blocks: [
        { id: "user", role: "user" as const, text: "Build the feature" },
        {
          id: "answer",
          role: "assistant" as const,
          text: "I am coordinating the work.",
        },
      ],
    };
    const task: OrchestrationTask = {
      id: "task",
      sessionId: "worker",
      title: "UI worker",
      harness: "codex",
      model: "codex:two",
      prompt: "Build UI",
      files: ["ui"],
      scopes: ["/repo/ui"],
      dependsOn: [],
      status: "running",
      accepted: false,
      delivered: false,
      result: "",
    };
    emptyRuns.push({
      version: 1,
      leadId: lead.id,
      cwd: lead.cwd,
      status: "active",
      allowedHarnesses: ["codex"],
      maxWorkers: 2,
      cli: "watchman",
      tasks: [
        task,
        {
          ...task,
          id: "second-task",
          sessionId: "second",
          title: "Check worker",
        },
      ],
      continuations: 0,
      requests: {},
    });
    const submit = vi.fn();
    const reply = vi.fn();
    const open = vi.fn();
    const noop = () => {};
    function LeadPane({ id = lead.id, undoLocked = false } = {}) {
      const [selectedId, inspect] = useState<string | null>(null);
      return createElement(
        OrchestrationActions.Provider,
        { value: { update: noop, confirm: async () => {}, retry: noop, open } },
        createElement(
          OrchestrationWorkers.Provider,
          { value: { selectedId, inspect } },
          createElement(SessionPane, {
            session: { ...lead, id },
            reviewUndoLocked: undoLocked,
            visible: true,
            focused: true,
            inSplit: false,
            composerFocused: true,
            recents: [],
            onFocus: noop,
            onClose: noop,
            onCwdChange: noop,
            onBranchChange: noop,
            onModelChange: noop,
            onModelSettingsChange: noop,
            onRuntimeModeChange: noop,
            autoWorktreeFor: () => false,
            onSubmit: submit,
            onStop: noop,
            onCompactContext: () => false,
            onPlaceSessionInFolder: noop,
            onDeleteQueuedMessage: noop,
            onEditQueuedMessage: noop,
            onQueuedMessageEditingChange: noop,
            onSteerQueuedMessage: noop,
            onResumeQueue: noop,
            onQuestionReply: reply,
            onOpenFile: noop,
            onOpenDiff: noop,
            onOpenPlan: noop,
            onBuildPlan: noop,
            onNewTerminal: noop,
          }),
        ),
      );
    }
    await act(async () => root.render(createElement(LeadPane)));
    // SPEC CHANGED 2026-12-03 (the owner: active working sub-agents render inline inside the lead's
    // transcript with no separate box/sidebar rail narrowing the pane; stopped/queued ones stay hidden).
    expect(container.querySelector("[data-orchestration-agents]")).toBeNull();
    expect(container.textContent).toContain("I am coordinating the work.");
    expect(container.textContent).toContain("UI worker");
    expect(open).not.toHaveBeenCalled();
    const composer = container.querySelector("textarea")!;
    await input(composer, "Ask the UI worker to check keyboard navigation.");
    await act(async () => {
      composer.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    // SPEC CHANGED 2026-11-13: the composer marks the owner's own words with
    // origin "owner" (593d8825, session log), so the submit options carry it.
    // SPEC CHANGED (owner 2026-11-20: Orchestrator is every session's default mode): the composer sends the default
    // Orchestrator's message as `orchestrate` + `modeDefault`; the lead's run is why it stays a plain turn, which
    // `useSubmitSession.ts` decides (`submitMode.ts`, reason in-run). It was `intent: "default"`.
    expect(submit).toHaveBeenCalledWith(
      "lead",
      "Ask the UI worker to check keyboard navigation.",
      [],
      { intent: "orchestrate", modeDefault: true, origin: "owner" },
    );
    for (const status of ["active", "paused", "finished", "stopped"] as const) {
      emptyRuns[0] = { ...emptyRuns[0], status };
      for (const id of ["lead", "worker", "unrelated"]) {
        await act(async () => root.render(createElement(LeadPane, { id })));
        expect(
          container
            .querySelector("[data-review-undo-locked]")
            ?.getAttribute("data-review-undo-locked"),
        ).toBe(
          String(
            id !== "unrelated" && (status === "active" || status === "paused"),
          ),
        );
      }
    }
    await act(async () =>
      root.render(createElement(LeadPane, { undoLocked: true })),
    );
    expect(
      container
        .querySelector("[data-review-undo-locked]")
        ?.getAttribute("data-review-undo-locked"),
    ).toBe("true");
  });

  it("shows a blocked agent as the lead's to answer, not the user's", async () => {
    const summary: OrchestrationSummary = {
      status: "active",
      live: true,
      tasks: [
        {
          sessionId: "worker",
          title: "UI worker",
          harness: "codex",
          model: "codex:two",
          status: "running",
          needsInput: true,
        },
        {
          sessionId: "second",
          title: "Check worker",
          harness: "codex",
          model: "codex:two",
          status: "running",
          needsInput: true,
        },
      ],
    };
    function Card() {
      const [selectedId, inspect] = useState<string | null>(null);
      return createElement(
        OrchestrationWorkers.Provider,
        { value: { selectedId, inspect } },
        createElement(OrchestrationSidebarAgents, { leadId: "lead", summary }),
      );
    }
    await act(async () => root.render(createElement(Card)));
    expect(container.textContent).toContain("UI worker");
    // A blocked agent expands itself so its model is visible, but the
    // approval still belongs to the lead, not to this card.
    expect(
      container.querySelector(
        '[data-orchestration-agent="worker"] [aria-expanded="true"]',
      ),
    ).not.toBeNull();
    expect(container.textContent).toContain("Worker Two");
    expect(button("Allow")).toBeUndefined();
    expect(button("Deny")).toBeUndefined();
    expect(container.textContent).not.toContain("Which check should I run?");
  });

  it("inspects an agent without taking the card's click or its tab", async () => {
    const summary: OrchestrationSummary = {
      status: "active",
      live: true,
      tasks: [
        {
          sessionId: "worker",
          title: "UI worker",
          harness: "codex",
          model: "codex:two",
          status: "running",
        },
      ],
    };
    const selectCard = vi.fn();
    const openDetails = vi.fn();
    function Card() {
      const [selectedId, inspect] = useState<string | null>(null);
      return createElement(
        "div",
        { onClick: selectCard },
        createElement(
          OrchestrationWorkers.Provider,
          { value: { selectedId, inspect, openDetails } },
          createElement(OrchestrationSidebarAgents, {
            leadId: "lead",
            summary,
          }),
        ),
      );
    }
    await act(async () => root.render(createElement(Card)));
    await click(
      container.querySelector('[aria-label="Agent details: UI worker"]')!,
    );
    // Expanding a row is not a request to open the lead's tab.
    expect(selectCard).not.toHaveBeenCalled();
    await click(button("See details"));
    expect(openDetails).toHaveBeenCalledWith({
      sessionId: "worker",
      leadId: "lead",
      title: "UI worker",
      harness: "codex",
    });
    expect(selectCard).not.toHaveBeenCalled();
  });

  it("expands any number of agents at once", async () => {
    const summary: OrchestrationSummary = {
      status: "active",
      live: true,
      tasks: ["one", "two", "three"].map((id) => ({
        sessionId: id,
        title: `Agent ${id}`,
        harness: "codex" as const,
        model: "codex:two",
        status: "running" as const,
      })),
    };
    function Card() {
      const [selectedId, inspect] = useState<string | null>(null);
      return createElement(
        OrchestrationWorkers.Provider,
        { value: { selectedId, inspect } },
        createElement(OrchestrationSidebarAgents, { leadId: "lead", summary }),
      );
    }
    await act(async () => root.render(createElement(Card)));
    const row = (id: string) =>
      container.querySelector<HTMLElement>(
        `[data-orchestration-agent="${id}"] button`,
      )!;
    const openIds = () =>
      [...container.querySelectorAll("[data-orchestration-agent]")]
        .filter((entry) => entry.querySelector("[aria-expanded=true]"))
        .map((entry) => entry.getAttribute("data-orchestration-agent"));
    await click(row("one"));
    await click(row("three"));
    expect(openIds()).toEqual(["one", "three"]);
    // Collapsing one leaves the other where it was.
    await click(row("one"));
    expect(openIds()).toEqual(["three"]);
  });

  it("explains paused recovery and opens the conversation blocking Resume", async () => {
    const task: OrchestrationTask = {
      id: "task",
      sessionId: "worker",
      title: "Interrupted worker",
      harness: "codex",
      model: "codex:two",
      prompt: "Implement",
      files: ["src"],
      scopes: ["/repo/src"],
      dependsOn: [],
      status: "cancelled",
      accepted: false,
      delivered: false,
      result: "",
    };
    emptyRuns.push({
      version: 1,
      leadId: "lead",
      cwd: "/repo",
      status: "paused",
      allowedHarnesses: ["codex"],
      maxWorkers: 2,
      cli: "watchman",
      tasks: [task],
      continuations: 0,
      requests: {},
    });
    vi.mocked(orchestrator.resumeBlocker).mockReturnValue({
      ...newSession("codex", "/repo"),
      id: "investigation",
      title: "Investigating the failure",
      busy: true,
    });
    const open = vi.fn();
    const summary: OrchestrationSummary = {
      status: "paused",
      live: true,
      tasks: [
        {
          sessionId: task.sessionId,
          title: task.title,
          harness: task.harness,
          model: task.model,
          status: task.status,
        },
      ],
    };

    await act(async () =>
      root.render(
        createElement(
          OrchestrationActions.Provider,
          {
            value: {
              update: () => {},
              confirm: async () => {},
              retry: () => {},
              open,
            },
          },
          createElement(OrchestrationSidebarAgents, {
            leadId: "lead",
            summary,
          }),
        ),
      ),
    );

    expect(container.textContent).toContain(
      "Resume continues interrupted workers from their retained checkouts",
    );
    expect(container.textContent).toContain(
      "Investigating the failure is still running in this project.",
    );
    expect(button("Resume").hasAttribute("disabled")).toBe(true);
    await click(button("Open blocker"));
    expect(open).toHaveBeenCalledWith("investigation");
  });
});
