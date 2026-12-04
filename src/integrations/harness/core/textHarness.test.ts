// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
} from "../../../features/sessions/model/models";
import {
  BACKGROUND_MODEL_CHANGE_EVENT,
  loadBackgroundModel,
  saveBackgroundEffortFor,
  saveBackgroundModel,
  saveBackgroundModelFor,
  titleFallbackModel,
  titleModelDefault,
} from "../../../features/settings/model/backgroundModel";
import { setHarnessAvailability, type HarnessAvailability } from "./availabilityState";
import { registerHarness, type HarnessAdapter } from "./registry";
import {
  backgroundTitleTarget,
  generateCommitMessage,
  generatePrContent,
  pickBackgroundText,
  runTitleJob,
  titleFallbackTarget,
  type TitleTarget,
} from "./textHarness";

const mocks = vi.hoisted(() => ({ appLog: vi.fn() }));
vi.mock("../../../shared/appLog", () => ({ appLog: mocks.appLog }));

/*
 * The one model Watchman's background jobs run on (Settings › Providers ›
 * Background model): what `pickBackgroundText` resolves and what the git
 * text jobs hand the agent. Agents are stand-ins that record their calls.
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

const calls: { harness: string; job: string; model?: string }[] = [];

function agent(id: "claude" | "codex"): HarnessAdapter {
  return {
    id,
    live: true,
    async sendTurn() {},
    async steerTurn() {},
    async cancelTurn() {},
    respondApproval() {},
    async stopSession() {},
    async forgetSession() {},
    bindSession() {},
    async generateCommitMessage(_cwd, _signal, model) {
      calls.push({ harness: id, job: "commit", model });
      return "Fix the login redirect";
    },
    async generatePrContent(_cwd, model) {
      calls.push({ harness: id, job: "pr", model });
      return { title: "Fix", body: "", base: "main", head: "mc/fix" };
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  mocks.appLog.mockClear();
  setHarnessAvailability(INSTALLED);
  registerHarness(agent("claude"));
  registerHarness(agent("codex"));
  setHarnessModels("codex", [
    { id: "codex-gpt-5-mini", harness: "codex", name: "GPT-5 mini", nativeId: "gpt-5-mini" },
    { id: "codex-gpt-5", harness: "codex", name: "GPT-5", nativeId: "gpt-5" },
  ]);
});

afterEach(() => {
  resetHarnessModelOverlays();
});

describe("the background model setting", () => {
  it("saves a choice, reads it back, and tells the page", () => {
    const changed = vi.fn();
    window.addEventListener(BACKGROUND_MODEL_CHANGE_EVENT, changed);
    saveBackgroundModel({ harness: "codex", model: "codex-gpt-5-mini" });
    expect(loadBackgroundModel()).toEqual({ harness: "codex", model: "codex-gpt-5-mini" });
    saveBackgroundModel(null);
    expect(loadBackgroundModel()).toBeNull();
    expect(changed).toHaveBeenCalledTimes(2);
    window.removeEventListener(BACKGROUND_MODEL_CHANGE_EVENT, changed);
  });

  it("reads a stored value that is not an agent and a model as automatic", () => {
    for (const raw of ["{", "[]", '{"harness":"nope","model":"x"}', '{"harness":"codex","model":" "}']) {
      localStorage.setItem("watchman.backgroundModel", raw);
      expect(loadBackgroundModel()).toBeNull();
    }
  });
});

/*
 * Spec change, owner 2026-11-10: titles only. The local Mini LLM is the default of
 * the session TITLE job alone; commit messages, pull request text and worktree
 * branch names stay on Automatic (the agent's own quick model), whether or not the
 * Mini LLM is ready. These first held for every background job.
 */

/** The local Mini LLM as a stand-in: it writes a title, and would write a commit message and PR text if it were ever asked. */
function mini(): HarnessAdapter {
  return {
    id: "local",
    live: true,
    async sendTurn() {},
    async steerTurn() {},
    async cancelTurn() {},
    respondApproval() {},
    async stopSession() {},
    async forgetSession() {},
    bindSession() {},
    async generateTitle(input) {
      calls.push({ harness: "local", job: "title", model: input.model });
      return { title: "Mini title", workItem: null };
    },
    async generateCommitMessage(_cwd, _signal, model) {
      calls.push({ harness: "local", job: "commit", model });
      return "Mini must never write this";
    },
    async generatePrContent(_cwd, model) {
      calls.push({ harness: "local", job: "pr", model });
      return { title: "Mini", body: "", base: "main", head: "mc/x" };
    },
  };
}

describe("the title job's default model is the local Mini LLM", () => {
  const own = (harness: "claude" | "codex" = "claude"): TitleTarget => titleFallbackTarget(harness);

  it("is read from the settings file and names the local model", () => {
    expect(titleModelDefault()).toEqual({
      harness: "local",
      model: "local:incord-mini",
      label: "Incord Mini, on this machine",
    });
  });

  it("is what a title is written on when nothing is chosen and the model is ready", async () => {
    setHarnessAvailability({ ...INSTALLED, local: true });
    registerHarness(mini());
    const target = backgroundTitleTarget("claude", "work");
    // SPEC CHANGED (owner 2026-11-20: every model setting has an effort, and a background job defaults to the lowest):
    // the title's Mini runs at low, which is no thinking.
    expect(target).toEqual({ harness: "local", model: "incord-mini", byDefault: true, providerAccountId: undefined, modelSettings: { effort: "low" } });
    const { generateHarnessTitle } = await import("./registry");
    const run = (t: TitleTarget) =>
      generateHarnessTitle(t.harness, { sessionId: "s", cwd: "/repo", message: "hi", model: t.model });
    await expect(runTitleJob(target, own(), run)).resolves.toEqual({ title: "Mini title", workItem: null });
    expect(calls).toEqual([{ harness: "local", job: "title", model: "incord-mini" }]);
    expect(mocks.appLog).not.toHaveBeenCalled();
  });

  // SPEC CHANGED 2026-11-20 by the owner: each CLI keeps its own background model (a tab per CLI in Settings); a
  // session's title runs on its own agent's choice, never moved to another agent's.
  it("is beaten by the session agent's own choice, on its own account", () => {
    setHarnessAvailability({ ...INSTALLED, local: true });
    saveBackgroundModelFor("codex", "codex-gpt-5");
    expect(backgroundTitleTarget("codex", "work")).toEqual({ harness: "codex", model: "gpt-5", providerAccountId: "work" });
    expect(backgroundTitleTarget("claude", "work").harness).not.toBe("codex");
  });

  it("is not used while the model is not downloaded: the session's agent writes the title, and the log says so", async () => {
    // INSTALLED has local: false, the state of an engine that has no local model yet.
    // Not skipped by a remembered failure but by a status read: the engine says it has no model.
    const target = backgroundTitleTarget("claude", "work");
    expect(target).toEqual({ harness: "claude", providerAccountId: "work", model: "haiku" });
    const run = vi.fn(async (t: TitleTarget) => t.harness);
    await expect(runTitleJob(target, target, run)).resolves.toBe("claude");
    expect(run).toHaveBeenCalledTimes(1);
    expect(mocks.appLog).toHaveBeenCalledTimes(1);
    expect(mocks.appLog.mock.calls[0]).toEqual([
      "background.default",
      expect.stringContaining("session title: Incord Mini, on this machine is not ready"),
    ]);
    expect(mocks.appLog.mock.calls[0][1]).toContain("claude on haiku");
  });

  it("says nothing about the default when the owner chose a model", async () => {
    saveBackgroundModelFor("codex", "codex-gpt-5-mini");
    const target = backgroundTitleTarget("codex");
    await runTitleJob(target, own(), async () => "x");
    expect(mocks.appLog).not.toHaveBeenCalled();
  });

  it("writes the title on the session's agent when the model fails, and the title does not fail", async () => {
    setHarnessAvailability({ ...INSTALLED, local: true });
    const target = backgroundTitleTarget("claude", "work");
    const run = vi.fn(async (t: TitleTarget) => {
      if (t.byDefault) throw new Error("Incord Mini is busy with other replies.");
      return `${t.harness}/${t.providerAccountId}/${t.model}`;
    });
    await expect(runTitleJob(target, titleFallbackTarget("claude", "work"), run)).resolves.toBe(
      "claude/work/haiku",
    );
    expect(run).toHaveBeenCalledTimes(2);
    expect(mocks.appLog).toHaveBeenCalledWith(
      "background.fallback",
      expect.stringContaining("Incord Mini is busy with other replies."),
    );
    expect(mocks.appLog.mock.calls[0][1]).toContain("this title uses claude on haiku");
  });

  it("falls back to exactly the cheapest model the settings name for the agent used: the newest of its family", async () => {
    setHarnessAvailability({ ...INSTALLED, local: true });
    // Codex's live list: two Lunas and a Sol; agy's is the seed list (its newest Hydrogen, lowest level).
    const codexList = (...nativeIds: string[]) =>
      setHarnessModels(
        "codex",
        nativeIds.map((nativeId) => ({ id: `codex-${nativeId}`, harness: "codex" as const, name: nativeId, nativeId })),
      );
    codexList("gpt-5.6-luna", "gpt-6-luna", "gpt-6.1-sol");
    const cheapest: [harness: "claude" | "codex" | "antigravity" | "cursor", named: string | undefined, launched: string | undefined][] = [
      // Claude's own alias: its CLI resolves the newest Haiku itself.
      ["claude", "haiku", "haiku"],
      ["codex", "newest:luna", "gpt-6-luna"],
      ["antigravity", "newest:hydrogen", "gemini-4-hydrogen-low"],
      // An agent the settings name none for runs its own quick model.
      ["cursor", undefined, undefined],
    ];
    for (const [harness, named, launched] of cheapest) {
      const ran: (string | undefined)[] = [];
      // SPEC CHANGED (the owner, 2026-11-11): an agent that gives no title now hands it to the
      // next installed agent, so the agent here answers; this test is about which model it runs.
      const run = async (t: TitleTarget) => {
        if (t.byDefault) throw new Error("Incord Mini could not load.");
        ran.push(`${t.harness}:${t.model}`);
        return "a title";
      };
      await runTitleJob(backgroundTitleTarget(harness), titleFallbackTarget(harness), run);
      expect(ran, harness).toEqual([`${harness}:${launched}`]);
      expect(titleFallbackModel(harness), harness).toBe(named);
    }
    // A newer Luna arrives in Codex's list: the very next title falls back to it, with no edit.
    codexList("gpt-5.6-luna", "gpt-6-luna", "gpt-6.1-luna", "gpt-6.1-sol");
    expect(titleFallbackTarget("codex").model).toBe("gpt-6.1-luna");
    // A family the list does not hold runs the agent's own quick model, never an old id.
    codexList("gpt-6.1-sol");
    expect(titleFallbackTarget("codex").model).toBeUndefined();
  });

  it("tries the default first for every title: a failure covers that one title only", async () => {
    setHarnessAvailability({ ...INSTALLED, local: true });
    const answers = ["fail", "ok"];
    registerHarness({
      ...mini(),
      async generateTitle(input) {
        calls.push({ harness: "local", job: "title", model: input.model });
        if (answers.shift() === "fail") throw new Error("Incord Mini is busy with other replies.");
        return { title: "Mini title", workItem: null };
      },
    });
    registerHarness({
      ...agent("claude"),
      async generateTitle(input) {
        calls.push({ harness: "claude", job: "title", model: input.model });
        return { title: "Claude title", workItem: null };
      },
    });
    const { generateHarnessTitle } = await import("./registry");
    const title = (sessionId: string) =>
      runTitleJob(backgroundTitleTarget("claude"), titleFallbackTarget("claude"), (t) =>
        generateHarnessTitle(t.harness, { sessionId, cwd: "/repo", message: "hi", model: t.model }),
      );
    // Job 1: Mini fails, so this one title is the agent's, on its cheapest model.
    await expect(title("one")).resolves.toEqual({ title: "Claude title", workItem: null });
    // Job 2: Mini is tried again, and writes it; nothing remembered the failure.
    await expect(title("two")).resolves.toEqual({ title: "Mini title", workItem: null });
    expect(calls).toEqual([
      { harness: "local", job: "title", model: "incord-mini" },
      { harness: "claude", job: "title", model: "haiku" },
      { harness: "local", job: "title", model: "incord-mini" },
    ]);
    expect(mocks.appLog).toHaveBeenCalledTimes(1);
    expect(mocks.appLog.mock.calls[0][0]).toBe("background.fallback");
  });

  it("writes it on the session's agent too when the model gives no usable title (null)", async () => {
    setHarnessAvailability({ ...INSTALLED, local: true });
    const target = backgroundTitleTarget("claude");
    const run = vi.fn(async (t: TitleTarget) => (t.byDefault ? null : { title: "Agent title" }));
    await expect(runTitleJob(target, own(), run)).resolves.toEqual({ title: "Agent title" });
    expect(mocks.appLog.mock.calls[0][1]).toContain("gave no usable answer");
  });

  it("hands a title the session's agent cannot write to the next installed agent, each on its cheapest model", async () => {
    // The Mac case (under 10 GB): no Mini LLM, so the session's agent goes first; Codex is out of credit.
    const run = vi.fn(async (t: TitleTarget) => {
      if (t.harness === "codex") throw new Error("You have run out of credits.");
      return `${t.harness}/${t.model}`;
    });
    await expect(runTitleJob(backgroundTitleTarget("codex"), titleFallbackTarget("codex"), run)).resolves.toBe(
      "claude/haiku",
    );
    expect(run.mock.calls.map(([t]) => t.harness)).toEqual(["codex", "claude"]);
    expect(mocks.appLog).toHaveBeenLastCalledWith(
      "background.fallback",
      expect.stringContaining("could not write it (You have run out of credits.), so this title uses claude on haiku"),
    );
  });

  it("goes on through the agents after the default fails, and the last one's answer is the title's", async () => {
    setHarnessAvailability({ ...INSTALLED, local: true });
    const run = vi.fn(async (t: TitleTarget) => (t.byDefault || t.harness === "claude" ? null : `${t.harness}`));
    await expect(runTitleJob(backgroundTitleTarget("claude"), own(), run)).resolves.toBe("codex");
    expect(run.mock.calls.map(([t]) => t.harness)).toEqual(["local", "claude", "codex"]);

    const none = vi.fn(async (t: TitleTarget) => {
      throw new Error(`${t.harness} is not signed in`);
    });
    await expect(runTitleJob(backgroundTitleTarget("claude"), own(), none)).rejects.toThrow("codex is not signed in");
    expect(none).toHaveBeenCalledTimes(3);
  });

  it("does not run a title again when the first try was the owner's choice", async () => {
    saveBackgroundModelFor("codex", "codex-gpt-5");
    const run = vi.fn(async () => null);
    await runTitleJob(backgroundTitleTarget("codex"), own(), run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("is not the default of any other job, ready or not", async () => {
    setHarnessAvailability({ ...INSTALLED, local: true });
    registerHarness(mini());
    expect(pickBackgroundText("claude")).toEqual({ harness: "claude" });
    await generateCommitMessage("/repo", "claude");
    await generatePrContent("/repo", "claude");
    expect(calls).toEqual([
      { harness: "claude", job: "commit", model: undefined },
      { harness: "claude", job: "pr", model: undefined },
    ]);
    // And the log says nothing about it: these jobs never had the Mini default.
    expect(mocks.appLog).not.toHaveBeenCalled();
    setHarnessAvailability(INSTALLED);
    await generateCommitMessage("/repo", "claude");
    expect(mocks.appLog).not.toHaveBeenCalled();
  });
});

describe("background jobs", () => {
  it("run on the session's agent and its quick model when none is chosen", async () => {
    expect(pickBackgroundText("claude")).toEqual({ harness: "claude" });
    await generateCommitMessage("/repo", "claude");
    await generatePrContent("/repo", "claude");
    expect(calls).toEqual([
      { harness: "claude", job: "commit", model: undefined },
      { harness: "claude", job: "pr", model: undefined },
    ]);
  });

  // SPEC CHANGED 2026-11-20 by the owner: a job runs on the CLI the user works with, on that CLI's own choice.
  it("run on the session's agent, on that agent's chosen model by its provider's own id", async () => {
    saveBackgroundModelFor("codex", "codex-gpt-5-mini");
    expect(pickBackgroundText("codex")).toEqual({ harness: "codex", model: "gpt-5-mini" });
    expect(pickBackgroundText("claude")).toEqual({ harness: "claude" });
    await generateCommitMessage("/repo", "codex");
    await generatePrContent("/repo", "codex");
    expect(calls).toEqual([
      { harness: "codex", job: "commit", model: "gpt-5-mini" },
      { harness: "codex", job: "pr", model: "gpt-5-mini" },
    ]);
  });

  it("take the single choice kept from before as its own agent's", () => {
    saveBackgroundModel({ harness: "codex", model: "codex-gpt-5-mini" });
    expect(pickBackgroundText("codex")).toEqual({ harness: "codex", model: "gpt-5-mini" });
    expect(pickBackgroundText("claude")).toEqual({ harness: "claude" });
  });

  it("fall back to the automatic pick while the chosen agent is not installed", async () => {
    saveBackgroundModel({ harness: "codex", model: "codex-gpt-5-mini" });
    setHarnessAvailability({ ...INSTALLED, codex: false });
    expect(pickBackgroundText("claude")).toEqual({ harness: "claude" });
    await generateCommitMessage("/repo", "claude");
    expect(calls).toEqual([{ harness: "claude", job: "commit", model: undefined }]);
  });

  it("title a session on the chosen model, keeping its account only on its own agent", () => {
    // Spec change, owner 2026-11-10: with none chosen and the local Mini LLM not ready, the
    // title is the session's agent on its cheapest model (memory-engine.json
    // `title_model_default.fallback`), where it was the agent on its own quick model.
    expect(backgroundTitleTarget("claude", "work")).toEqual({
      harness: "claude",
      providerAccountId: "work",
      model: "haiku",
    });
    // SPEC CHANGED 2026-11-20: Codex's choice is Codex's alone; Claude's session keeps its own.
    saveBackgroundModelFor("codex", "codex-gpt-5");
    expect(backgroundTitleTarget("claude", "work")).toEqual({
      harness: "claude",
      providerAccountId: "work",
      model: "haiku",
    });
    expect(backgroundTitleTarget("codex", "work")).toEqual({
      harness: "codex",
      model: "gpt-5",
      providerAccountId: "work",
    });
  });
});

/*
 * PARITY ROW 5 (2026-11-17): Antigravity writes background text through its `agy` CLI text runner, and the
 * picker never falls back to an agent that is not installed (it used to fall back to Cursor, so on an agy-only
 * machine every title, commit message, PR text and branch name failed).
 */
describe("background text on any installed agent", () => {
  const only = (installed: Partial<HarnessAvailability>): HarnessAvailability => ({
    ...Object.fromEntries(Object.keys(INSTALLED).map((id) => [id, false])),
    ...installed,
  }) as HarnessAvailability;

  // Fails if agy cannot write background text, or the pick lands on an agent that is not installed.
  it("picks Antigravity on a machine where it is the only agent", async () => {
    const { pickTextHarness, TEXT_HARNESSES } = await import("./textHarness");
    expect(TEXT_HARNESSES).toContain("antigravity");
    setHarnessAvailability(only({ antigravity: true }));
    expect(pickTextHarness()).toBe("antigravity");
    expect(pickTextHarness("antigravity")).toBe("antigravity");
    expect(pickTextHarness("claude")).toBe("antigravity");
    expect(pickBackgroundText()).toEqual({ harness: "antigravity", modelSettings: { effort: "low" } });
  });

  // Fails if a missing agent is picked: with none installed there is no pick, never Cursor. Before the
  // first install probe the session's own agent, which is running, still writes.
  it("picks nothing when no agent that writes text is installed", async () => {
    const { pickTextHarness } = await import("./textHarness");
    const { markHarnessAvailabilityProbed } = await import("./availabilityState");
    setHarnessAvailability(only({}));
    expect(pickTextHarness("antigravity")).toBe("antigravity");
    markHarnessAvailabilityProbed();
    expect(pickTextHarness()).toBeNull();
    expect(pickTextHarness("antigravity")).toBeNull();
    expect(pickTextHarness("codex")).toBeNull();
    expect(pickBackgroundText("codex")).toBeNull();
    await expect(generateCommitMessage("/w/repo")).rejects.toThrow(/No agent that can write text is installed/);
  });
});

// A Codex text job is told by Codex to end a commit message with its co-author trailer and PR text with
// a "Generated with" line (2026-11-17); what Watchman shows from it is the owner's (`agentAttribution.ts`).
describe("background text without an agent's credit", () => {
  // Fails if Codex's trailer or credit line reaches the commit box or the PR form.
  it("drops Codex's trailer from a commit message and its credit from PR text", async () => {
    registerHarness({
      ...agent("codex"),
      async generateCommitMessage() {
        return "Fix the login redirect\n\nCo-authored-by: Codex <noreply@openai.com>";
      },
      async generatePrContent() {
        return { title: "Fix", body: "Stops the loop.\n\nGenerated with [Codex](https://openai.com/codex/)", base: "main", head: "mc/fix" };
      },
    });
    expect(await generateCommitMessage("/w/repo", "codex")).toBe("Fix the login redirect");
    expect(await generatePrContent("/w/repo", "codex")).toMatchObject({ body: "Stops the loop." });
  });
});

// SPEC CHANGED (owner 2026-11-20: every model setting has model and effort; a background job runs at the LOWEST effort
// unless one is chosen in Settings › Agents): the effort rides with the agent and model to every background job.
describe("background jobs' effort", () => {
  const efforts = (id: string, values: string[]) => ({
    id,
    label: "Effort",
    kind: "select" as const,
    value: values[values.length - 1]!,
    options: values.map((value) => ({ value, label: value })),
  });
  const seen: { job: string; model?: string; modelSettings?: Record<string, string> }[] = [];

  beforeEach(() => {
    seen.length = 0;
    setHarnessModels("claude", [
      { id: "claude:haiku", nativeId: "haiku", harness: "claude", name: "Haiku", settings: [efforts("effort", ["low", "medium", "high"])] },
    ]);
    setHarnessModels("codex", [
      { id: "codex-luna", nativeId: "gpt-6-luna", harness: "codex", name: "Luna", settings: [efforts("reasoningEffort", ["high", "medium", "low"])] },
    ]);
    for (const id of ["claude", "codex"] as const) {
      registerHarness({
        ...agent(id),
        async generateCommitMessage(_cwd, _signal, model, modelSettings) {
          seen.push({ job: `${id}:commit`, model, modelSettings });
          return "Fix the login redirect";
        },
        async generatePrContent(_cwd, model, modelSettings) {
          seen.push({ job: `${id}:pr`, model, modelSettings });
          return { title: "Fix", body: "", base: "main", head: "mc/fix" };
        },
      });
    }
  });

  it("is LOW for each CLI when none is saved, with its model or its quick model", async () => {
    expect(pickBackgroundText("claude")).toEqual({ harness: "claude", modelSettings: { effort: "low" } });
    saveBackgroundModelFor("codex", "codex-luna");
    expect(pickBackgroundText("codex")).toEqual({ harness: "codex", model: "gpt-6-luna", modelSettings: { reasoningEffort: "low" } });
    await generateCommitMessage("/repo", "claude");
    await generatePrContent("/repo", "codex");
    expect(seen).toEqual([
      { job: "claude:commit", model: undefined, modelSettings: { effort: "low" } },
      { job: "codex:pr", model: "gpt-6-luna", modelSettings: { reasoningEffort: "low" } },
    ]);
  });

  it("is the effort saved for that CLI, and the session title gets it too", async () => {
    saveBackgroundModelFor("codex", "codex-luna");
    saveBackgroundEffortFor("codex", "high");
    saveBackgroundEffortFor("claude", "medium");
    expect(backgroundTitleTarget("codex")).toMatchObject({ harness: "codex", model: "gpt-6-luna", modelSettings: { reasoningEffort: "high" } });
    await generateCommitMessage("/repo", "claude");
    expect(seen[0]).toEqual({ job: "claude:commit", model: undefined, modelSettings: { effort: "medium" } });
  });
});

/*
 * THE ACTIVE CLI WRITES THE BACKGROUND TEXT (the owner, 2026-11-22): the last CLI picked in any composer is the one every
 * background job uses, before the session's own agent (`activeCli.ts`); with none picked it is the session's, as before.
 */
describe("the active CLI and the background text", () => {
  const pick = (cli: string | null) => (cli ? localStorage.setItem("watchman.activeCli", cli) : localStorage.removeItem("watchman.activeCli"));

  // Fails if the session's own agent still writes the text after the owner picked another CLI.
  it("is asked first, before the session's own agent, and writes with that CLI's own model", () => {
    pick("claude");
    expect(pickBackgroundText("codex")).toMatchObject({ harness: "claude" });
    pick("codex");
    expect(pickBackgroundText("claude")).toMatchObject({ harness: "codex" });
    saveBackgroundModelFor("codex", "codex-gpt-5-mini");
    expect(pickBackgroundText("claude")).toMatchObject({ harness: "codex", model: "gpt-5-mini" });
  });

  // Fails if a CLI that is not installed, or that writes no text, or none at all changes who writes.
  it("changes nothing when it is not installed, writes no text, or none was picked", () => {
    pick("copilot");
    expect(pickBackgroundText("codex")).toMatchObject({ harness: "codex" });
    pick("incode");
    expect(pickBackgroundText("codex")).toMatchObject({ harness: "codex" });
    pick(null);
    expect(pickBackgroundText("codex")).toMatchObject({ harness: "codex" });
    expect(pickBackgroundText("claude")).toMatchObject({ harness: "claude" });
  });
});
