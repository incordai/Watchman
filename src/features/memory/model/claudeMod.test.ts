import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sent: Array<{ path: string; init?: { json?: unknown } }> = [];
let answer: unknown = {};
/** What the engine answers a GET and a POST, when they differ; an Error is thrown. */
let reads: unknown = null;
/** What the engine's agent list answers, when it should differ from `reads`. */
let providers: unknown = null;
vi.mock("./memoryEngine", async (actual) => ({
  ...(await actual<typeof import("./memoryEngine")>()),
  engineJson: vi.fn(async (path: string, init?: { json?: unknown }) => {
    sent.push({ path, init });
    const reply =
      init?.json !== undefined
        ? answer
        : path === "/v1/memory/providers" && providers !== null
          ? providers
          : reads !== null
            ? reads
            : answer;
    if (reply instanceof Error) throw reply;
    return reply;
  }),
}));

import { defaultClaudeToMod, parseClaudeMod, parseInstallSteps, setClaudeDelivery } from "./claudeMod";

let kept: Map<string, string>;
beforeEach(() => {
  sent.length = 0;
  answer = {};
  reads = null;
  providers = null;
  kept = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

const posts = () => sent.filter((s) => s.init?.json !== undefined);

describe("Claude Code on the mod by default, once", () => {
  it("switches a Claude Code on hooks to the mod, and never asks again", async () => {
    reads = { delivery: "hooks" };
    answer = { ok: true, delivery: "mod", steps: [{ id: "a", label: "Hooks removed", status: "ok", detail: "" }] };
    expect((await defaultClaudeToMod()).kind).toBe("switched");
    expect(posts()).toEqual([{ path: "/v1/memory/claude-mod", init: { json: { delivery: "mod" } } }]);
    expect((await defaultClaudeToMod()).kind).toBe("settled");
    expect(posts()).toHaveLength(1);
  });

  it("leaves one already on the mod as it is", async () => {
    reads = { delivery: "mod" };
    expect((await defaultClaudeToMod()).kind).toBe("already");
    expect(posts()).toHaveLength(0);
  });

  it("says a failed step, stays on hooks, and does not try again", async () => {
    reads = { delivery: "hooks" };
    answer = { ok: false, delivery: "hooks", steps: [{ id: "a", label: "Mod install", status: "failed", detail: "profile locked" }] };
    const outcome = await defaultClaudeToMod();
    expect(outcome).toMatchObject({ kind: "failed", reason: "Mod install: profile locked" });
    expect((await defaultClaudeToMod()).kind).toBe("settled");
    expect(posts()).toHaveLength(1);
  });

  it("decides nothing while the engine cannot be reached, and asks on the next launch", async () => {
    reads = new Error("memory engine answered 503");
    await expect(defaultClaudeToMod()).rejects.toThrow("503");
    reads = { delivery: "hooks" };
    answer = { ok: true, delivery: "mod", steps: [] };
    expect((await defaultClaudeToMod()).kind).toBe("switched");
  });

  it("leaves a Claude Code the owner turned off alone, and switches it on a launch after it is on", async () => {
    reads = { delivery: "hooks" };
    providers = { providers: [{ id: "codex", on: true }, { id: "claude", on: false, delivery: "hooks" }] };
    expect((await defaultClaudeToMod()).kind).toBe("off");
    expect(posts()).toHaveLength(0);
    providers = { providers: [{ id: "claude", on: true, delivery: "hooks" }] };
    answer = { ok: true, delivery: "mod", steps: [] };
    expect((await defaultClaudeToMod()).kind).toBe("switched");
  });

  it("still defaults on an engine with no agent list", async () => {
    providers = new Error("memory engine answered 404");
    reads = { delivery: "hooks" };
    answer = { ok: true, delivery: "mod", steps: [] };
    expect((await defaultClaudeToMod()).kind).toBe("switched");
  });

  it("never overrides the owner's own choice", async () => {
    answer = { ok: true, delivery: "hooks", steps: [] };
    await setClaudeDelivery("hooks");
    expect((await defaultClaudeToMod()).kind).toBe("settled");
    expect(posts()).toHaveLength(1);
  });
});

describe("the Claude Code connection", () => {
  it("reads the engine's status as it reports it", () => {
    expect(
      parseClaudeMod({
        delivery: "hooks",
        files: { current: true, dir: "C:/h/.incord/claude-plugin", version: "0.1.0+3fb8" },
        profiles: [{ current: false, dir: "C:/h/.claude", installed: false, profile: ".claude", version: null }],
      }),
    ).toEqual({
      delivery: "hooks",
      files: { dir: "C:/h/.incord/claude-plugin", version: "0.1.0+3fb8", current: true },
      profiles: [{ profile: ".claude", dir: "C:/h/.claude", installed: false, version: null, current: false }],
    });
  });

  it("reads a delivery it does not know as the default settings hooks", () => {
    expect(parseClaudeMod({ delivery: "something-new" }).delivery).toBe("hooks");
    expect(parseClaudeMod(null).files).toEqual({ dir: "", version: null, current: false });
  });

  it("never reads an unknown step status as success", () => {
    const steps = parseInstallSteps({
      steps: [
        { id: "a", label: "Mod files", status: "ok", detail: "written" },
        { id: "b", label: "Settings hooks", status: "skipped", detail: "none there" },
        { id: "c", label: "Profile", status: "weird", detail: "?" },
      ],
    });
    expect(steps.map((s) => s.status)).toEqual(["ok", "skipped", "failed"]);
  });

  it("switches by posting the delivery, and shows the engine's status after it", async () => {
    answer = { ok: true, delivery: "mod", files: {}, profiles: [], steps: [{ id: "x", label: "Hooks removed", status: "ok", detail: "" }] };
    const result = await setClaudeDelivery("mod");
    expect(sent[0]).toEqual({ path: "/v1/memory/claude-mod", init: { json: { delivery: "mod" } } });
    expect(result.status.delivery).toBe("mod");
    expect(result.steps).toEqual([{ id: "x", label: "Hooks removed", status: "ok", detail: "" }]);
  });
});
