// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ calls: [] as Array<[string, unknown]>, fail: false }));
vi.mock("../../memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: vi.fn(async (path: string, init?: { json?: unknown }) => {
    engine.calls.push([path, init?.json]);
    if (engine.fail) throw new Error("the memory engine is not answering");
    return { cli: (init?.json as { cli: string }).cli };
  }),
}));
const logged = vi.hoisted(() => [] as Array<[string, string]>);
vi.mock("../../../shared/appLog", () => ({ appLog: (event: string, detail = "") => void logged.push([event, detail]) }));

import { activeCli, activeCliName, setActiveCli, subscribeActiveCli, syncActiveCliToEngine } from "./activeCli";
import { activeCliWords } from "../../settings/ui/ActiveCliNote";

/*
 * THE ACTIVE CLI (the owner, 2026-11-22): the last CLI picked in any session or chat composer is the one every background job
 * follows. Kept on this machine, told to the engine, logged, and what Settings says by name.
 */

describe("the active CLI", () => {
  beforeEach(() => {
    localStorage.clear();
    engine.calls.length = 0;
    engine.fail = false;
    logged.length = 0;
    // A fresh process has told the engine nothing yet: tell it a harness no test uses, then the tests start clean.
    vi.resetModules();
  });

  // Fails if a pick is not remembered, not told to the engine, not logged, or the listeners are not told.
  it("is the last CLI picked: remembered, told to the engine, logged, and listeners are told", async () => {
    const mod = await import("./activeCli");
    const heard = vi.fn();
    const stop = mod.subscribeActiveCli(heard);
    expect(mod.activeCli()).toBeNull();
    mod.setActiveCli("codex");
    expect(mod.activeCli()).toBe("codex");
    expect(mod.activeCliName()).toBe("Codex");
    expect(localStorage.getItem("watchman.activeCli")).toBe("codex");
    expect(heard).toHaveBeenCalledTimes(1);
    expect(engine.calls).toEqual([["/v1/memory/settings/active-cli", { cli: "codex" }]]);
    expect(logged).toContainEqual(["settings.active_cli", "from=none to=codex"]);
    // The next pick replaces it.
    mod.setActiveCli("claude");
    expect(mod.activeCli()).toBe("claude");
    expect(engine.calls.at(-1)).toEqual(["/v1/memory/settings/active-cli", { cli: "claude" }]);
    expect(logged).toContainEqual(["settings.active_cli", "from=codex to=claude"]);
    stop();
    mod.setActiveCli("codex");
    expect(heard, "a listener that left is not told").toHaveBeenCalledTimes(2);
  });

  // Fails if picking the CLI that is already active makes noise or another engine call.
  it("changes nothing when the CLI picked is the one already active", async () => {
    const mod = await import("./activeCli");
    mod.setActiveCli("codex");
    const heard = vi.fn();
    mod.subscribeActiveCli(heard);
    mod.setActiveCli("codex");
    expect(heard).not.toHaveBeenCalled();
    expect(engine.calls).toHaveLength(1);
  });

  // Fails if the model picked is not kept and told to the engine, which every job not pinned follows (the owner,
  // 2026-11-27: a switch to a Z.ai model moves every job to Z.ai), or a second pick of the same CLI on another model is lost.
  it("keeps the model picked with the CLI and tells it to the engine; another model on the same CLI is a new pick", async () => {
    const mod = await import("./activeCli");
    mod.setActiveCli("incode", "zai::glm-5.3");
    expect(mod.activeModel()).toBe("zai::glm-5.3");
    expect(engine.calls.at(-1)).toEqual(["/v1/memory/settings/active-cli", { cli: "incode", model: "zai::glm-5.3" }]);
    mod.setActiveCli("incode", "openrouter::v/big");
    expect(engine.calls.at(-1)).toEqual(["/v1/memory/settings/active-cli", { cli: "incode", model: "openrouter::v/big" }]);
    expect(logged).toContainEqual(["settings.active_cli", "from=incode to=incode model=openrouter::v/big"]);
    const calls = engine.calls.length;
    mod.setActiveCli("incode", "openrouter::v/big");
    expect(engine.calls, "the same pick again: no call").toHaveLength(calls);
    mod.setActiveCli("codex");
    expect(mod.activeModel(), "a pick without a model keeps none").toBeNull();
  });

  // Fails if the engine's own local model, or something that is no CLI, can become the CLI every job follows.
  it("never takes `local`, which is the engine's own model and no CLI", async () => {
    const mod = await import("./activeCli");
    mod.setActiveCli("claude");
    mod.setActiveCli("local");
    mod.setActiveCli("nonsense" as never);
    expect(mod.activeCli()).toBe("claude");
    expect(engine.calls).toHaveLength(1);
  });

  // Fails if a stored value that is not a CLI is believed.
  it("reads nothing but a CLI from what is kept", async () => {
    localStorage.setItem("watchman.activeCli", "local");
    const mod = await import("./activeCli");
    expect(mod.activeCli()).toBeNull();
    localStorage.setItem("watchman.activeCli", "<script>");
    expect(mod.activeCli()).toBeNull();
    expect(mod.activeCliName()).toBeNull();
  });

  // Fails if a pick waits on the engine, or an engine that did not answer is never told again.
  it("keeps the pick when the engine did not answer, says so in the log, and tells it again at the next sync", async () => {
    const mod = await import("./activeCli");
    engine.fail = true;
    mod.setActiveCli("copilot");
    expect(mod.activeCli(), "the pick does not wait on the engine").toBe("copilot");
    await vi.waitFor(() => expect(logged.some(([event, detail]) => event === "settings.active_cli" && detail.startsWith("sync failed cli=copilot"))).toBe(true));
    engine.fail = false;
    mod.syncActiveCliToEngine();
    expect(engine.calls.at(-1)).toEqual(["/v1/memory/settings/active-cli", { cli: "copilot" }]);
    // Told: not told a second time.
    const told = engine.calls.length;
    mod.syncActiveCliToEngine();
    expect(engine.calls).toHaveLength(told);
  });

  it("is said by the CLI's own name on every row that follows it, never as 'Default'", () => {
    expect(activeCliWords("Every background job", "Codex")).toBe(
      "Every background job follows Codex, the last CLI you picked in a session composer, on that CLI's models set here.",
    );
    expect(activeCliWords("The auditor", null)).toContain("follows the agent you work with until you pick a CLI in a session composer");
    for (const text of [activeCliWords("x", "Claude Code"), activeCliWords("x", null)]) expect(text).not.toMatch(/default/i);
  });

  // The static imports above exist so the exports are named in this file; the behaviour is tested through fresh modules.
  it("exports what the app uses", () => {
    expect([activeCli, activeCliName, setActiveCli, subscribeActiveCli, syncActiveCliToEngine].every((fn) => typeof fn === "function")).toBe(true);
  });
});

describe("only a pick in a session composer counts (never Chat or Settings)", () => {
  const source = (path: string) => readFileSync(path, "utf8");

  // Fails if a session composer's picker stops telling the app which CLI the owner chose, or Chat / Settings starts to.
  it("is set by the session composer's picker and the quick composer's, and NEVER by Chat or Settings pickers", () => {
    expect(source("src/features/sessions/ui/ComposerFloatingPanels.tsx")).toMatch(
      /if \(syncActiveCli !== false\) setActiveCli\(pickedHarness, pickedModel\);\s*onModelChange\(pickedHarness, pickedModel\)/,
    );
    expect(source("src/features/quick-composer/ui/QuickModelSelector.tsx")).toMatch(
      /setActiveCli\(item\.harness, item\.id\);\s*onChange\(item\)/,
    );
    for (const chatComposer of [
      "src/features/chat/ui/ChatPage.tsx",
      "src/features/automations/ui/builtin/ConsoleChat.tsx",
      "src/features/chat/ui/TeamChat.tsx",
    ]) {
      expect(source(chatComposer), `${chatComposer} must never overwrite session activeCli`).not.toContain("setActiveCli(");
      expect(source(chatComposer), `${chatComposer} must opt out of Composer activeCli sync`).toContain("syncActiveCli={false}");
    }
    for (const settingsPicker of [
      "src/features/automations/ui/builtin/panelParts.tsx",
      "src/features/automations/ui/builtin/ProxyEditor.tsx",
      "src/features/settings/ui/OrchestratorRolesSettings.tsx",
      "src/features/settings/ui/AgentModelsSettings.tsx",
    ]) {
      expect(source(settingsPicker), `${settingsPicker} chooses a setting, not a CLI to work with`).not.toContain("setActiveCli(");
    }
    // The orchestrator's automatic lead switch (a change Watchman makes) is not a pick.
    expect(source("src/features/sessions/ui/useComposerDraftAndModes.ts")).toMatch(/onModelChange\(harness, leadModel, false\)/);
  });
});
