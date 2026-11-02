// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
} from "../../../features/sessions/model/models";
import {
  BACKGROUND_MODEL_CHANGE_EVENT,
  loadBackgroundModel,
  saveBackgroundModel,
} from "../../../features/settings/model/backgroundModel";
import { setHarnessAvailability, type HarnessAvailability } from "./availabilityState";
import { registerHarness, type HarnessAdapter } from "./registry";
import {
  backgroundTitleTarget,
  generateCommitMessage,
  generatePrContent,
  pickBackgroundText,
} from "./textHarness";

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

  it("run on the chosen model, by its provider's own id, whatever the session's agent", async () => {
    saveBackgroundModel({ harness: "codex", model: "codex-gpt-5-mini" });
    expect(pickBackgroundText("claude")).toEqual({ harness: "codex", model: "gpt-5-mini" });
    await generateCommitMessage("/repo", "claude");
    await generatePrContent("/repo", "claude");
    expect(calls).toEqual([
      { harness: "codex", job: "commit", model: "gpt-5-mini" },
      { harness: "codex", job: "pr", model: "gpt-5-mini" },
    ]);
  });

  it("fall back to the automatic pick while the chosen agent is not installed", async () => {
    saveBackgroundModel({ harness: "codex", model: "codex-gpt-5-mini" });
    setHarnessAvailability({ ...INSTALLED, codex: false });
    expect(pickBackgroundText("claude")).toEqual({ harness: "claude" });
    await generateCommitMessage("/repo", "claude");
    expect(calls).toEqual([{ harness: "claude", job: "commit", model: undefined }]);
  });

  it("title a session on the chosen model, keeping its account only on its own agent", () => {
    expect(backgroundTitleTarget("claude", "work")).toEqual({
      harness: "claude",
      providerAccountId: "work",
    });
    saveBackgroundModel({ harness: "codex", model: "codex-gpt-5" });
    expect(backgroundTitleTarget("claude", "work")).toEqual({
      harness: "codex",
      model: "gpt-5",
      providerAccountId: undefined,
    });
    expect(backgroundTitleTarget("codex", "work")).toEqual({
      harness: "codex",
      model: "gpt-5",
      providerAccountId: "work",
    });
  });
});
