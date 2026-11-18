// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  discoverPiSkills: vi.fn(),
  discoverOmpCommands: vi.fn(),
  subscribe: vi.fn(),
  fetchSkillStore: vi.fn(),
  addSkill: vi.fn(),
  readTextFile: vi.fn(),
  createPath: vi.fn(),
  writeTextFile: vi.fn(),
}));

vi.mock("../../../integrations/harness/core/registry", () => ({
  getHarness: (id: string) =>
    id === "pi"
      ? {
          commands: {
            discover: ({ cwd }: { cwd: string }) => mocks.discoverPiSkills(cwd),
          },
        }
      : id === "omp"
        ? {
            commands: {
              discover: mocks.discoverOmpCommands,
              subscribe: mocks.subscribe,
              rawSlashCommands: true,
            },
          }
        : undefined,
}));

vi.mock("../../../platform/tauri/fs", () => ({
  createPath: mocks.createPath,
  readTextFile: mocks.readTextFile,
  writeTextFile: mocks.writeTextFile,
}));

vi.mock("./skillStore", () => ({
  fetchSkillStore: mocks.fetchSkillStore,
  addSkill: mocks.addSkill,
}));

import {
  SKILLS_CHANGE_EVENT,
  applySkillsToTurn,
  createBlankSkill,
  invalidateSkills,
  loadSkills,
  notifySkillsChanged,
  peekSkills,
  skillCatalogKey,
  subscribeSkills,
} from "./skills";
import type { CatalogSkill } from "./skillStore";
import type { PiSkillCommand } from "../../../integrations/harness/providers/pi/piSkills";

function piSkill(name: string): PiSkillCommand {
  return {
    name,
    description: `${name} description`,
    invocation: `skill:${name}`,
    source: "pi",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** The engine's built-in skill, as `GET /v1/memory/skills` lists it. */
const BUILTIN: CatalogSkill = {
  name: "create-skill",
  description: "Create a Watchman skill as a SKILL.md in .agents/skills.",
  path: "builtin:create-skill",
  scope: "builtin",
  source: "incord",
  enabled: true,
  category: "coding",
  categoryFrom: "guess",
  body: "---\nname: create-skill\n---\n\n# Create a Watchman skill\n",
};

const store = (catalog: CatalogSkill[]) => ({ catalog, managed: [] });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-29T12:00:00Z"));
  invalidateSkills();
  mocks.discoverPiSkills.mockReset();
  mocks.discoverOmpCommands.mockReset();
  mocks.discoverOmpCommands.mockResolvedValue([
    {
      name: "workflow",
      invocation: "workflow",
      description: "",
      source: "omp",
    },
  ]);
  mocks.subscribe.mockReset();
  mocks.fetchSkillStore.mockReset();
  mocks.addSkill.mockReset();
  mocks.readTextFile.mockReset();
  mocks.createPath.mockReset();
  mocks.writeTextFile.mockReset();
  mocks.discoverPiSkills.mockResolvedValue([piSkill("architect")]);
  mocks.fetchSkillStore.mockResolvedValue(store([BUILTIN]));
});

describe("provider-aware skill catalog", () => {
  it("uses Pi discovery and never asks the engine", async () => {
    const catalog = await loadSkills({ harness: "pi", cwd: "/repo/" });

    expect(mocks.discoverPiSkills).toHaveBeenCalledWith("/repo");
    expect(catalog).toEqual([
      {
        kind: "native",
        ...piSkill("architect"),
      },
    ]);
    expect(mocks.fetchSkillStore).not.toHaveBeenCalled();
  });

  it("uses OMP native discovery and leaves commands and arguments out of skill injection", async () => {
    const context = {
      harness: "omp" as const,
      cwd: "/repo",
      sessionId: "thread",
    };
    await expect(loadSkills(context)).resolves.toMatchObject([
      { kind: "native", source: "omp", name: "workflow" },
    ]);
    expect(mocks.discoverOmpCommands).toHaveBeenCalledWith(context);
    expect(mocks.fetchSkillStore).not.toHaveBeenCalled();
    await expect(
      applySkillsToTurn("/workflow foo /create-skill", context),
    ).resolves.toBe("/workflow foo /create-skill");
  });

  it("isolates OMP sessions while retaining Pi's shared project cache", () => {
    for (const harness of ["pi", "omp"] as const) {
      const a = skillCatalogKey({ harness, cwd: "/repo", sessionId: "a" });
      const b = skillCatalogKey({ harness, cwd: "/repo", sessionId: "b" });
      expect(a === b).toBe(harness === "pi");
    }
  });

  it("a live command update supersedes an older probe and refreshes subscribers", async () => {
    const context = {
      harness: "omp" as const,
      cwd: "/repo",
      sessionId: "thread",
    };
    const probe = deferred<unknown>();
    mocks.discoverOmpCommands.mockReturnValue(probe.promise);
    const pending = loadSkills(context);
    const onSkills = vi.fn();
    const unsubscribe = vi.fn();
    mocks.subscribe.mockReturnValue(unsubscribe);
    const stop = subscribeSkills(context, onSkills);
    mocks.subscribe.mock.calls[0]![1]([
      {
        name: "new-workflow",
        invocation: "new-workflow",
        source: "omp",
        description: "",
      },
    ]);
    probe.resolve([
      {
        name: "old-workflow",
        invocation: "old-workflow",
        source: "omp",
        description: "",
      },
    ]);
    await expect(pending).resolves.toMatchObject([{ name: "new-workflow" }]);
    expect(onSkills).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ kind: "native", name: "new-workflow" }),
      ]),
    );
    stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("keeps the last OMP inventory on discovery failure without falling back to the engine's skills", async () => {
    const context = { harness: "omp" as const, cwd: "/repo" };
    await loadSkills(context);
    vi.advanceTimersByTime(30_001);
    mocks.discoverOmpCommands.mockRejectedValue(
      new Error("Unsupported command"),
    );
    await expect(loadSkills(context)).resolves.toMatchObject([
      { name: "workflow" },
    ]);
    invalidateSkills();
    await expect(loadSkills(context)).resolves.toEqual([]);
    expect(mocks.fetchSkillStore).not.toHaveBeenCalled();
  });

  it("reads every other provider's skills from the engine, its built-in skill included", async () => {
    const catalog = await loadSkills({ harness: "claude", cwd: "/repo" });

    expect(mocks.fetchSkillStore).toHaveBeenCalledWith("/repo");
    expect(catalog).toContainEqual({
      kind: "builtin",
      name: "create-skill",
      description: BUILTIN.description,
      invocation: "create-skill",
      scope: "builtin",
      source: "watchman",
      body: BUILTIN.body,
    });
    expect(mocks.discoverPiSkills).not.toHaveBeenCalled();
  });

  it("separates providers and coalesces equivalent Pi directories", async () => {
    const pending = deferred<PiSkillCommand[]>();
    mocks.discoverPiSkills.mockReturnValue(pending.promise);

    const first = loadSkills({ harness: "pi", cwd: "/repo/" });
    const second = loadSkills({ harness: "pi", cwd: "/repo" });
    const claude = loadSkills({ harness: "claude", cwd: "/repo" });

    expect(mocks.discoverPiSkills).toHaveBeenCalledTimes(1);
    expect(skillCatalogKey({ harness: "pi", cwd: "/repo/" })).toBe(
      skillCatalogKey({ harness: "pi", cwd: "/repo" }),
    );
    expect(skillCatalogKey({ harness: "pi", cwd: "/repo" })).not.toBe(
      skillCatalogKey({ harness: "claude", cwd: "/repo" }),
    );

    pending.resolve([piSkill("architect")]);
    await expect(first).resolves.toEqual(await second);
    await claude;
  });

  it("refreshes stale Pi data and retains it after a failed refresh", async () => {
    await loadSkills({ harness: "pi", cwd: "/repo" });
    vi.advanceTimersByTime(30_001);
    const refresh = deferred<PiSkillCommand[]>();
    mocks.discoverPiSkills.mockReturnValueOnce(refresh.promise);

    const loading = loadSkills({ harness: "pi", cwd: "/repo" });
    expect(peekSkills({ harness: "pi", cwd: "/repo" })?.[0]?.name).toBe(
      "architect",
    );
    refresh.resolve([piSkill("new-skill")]);
    await expect(loading).resolves.toMatchObject([{ name: "new-skill" }]);

    vi.advanceTimersByTime(30_001);
    mocks.discoverPiSkills.mockRejectedValueOnce(new Error("offline"));
    await expect(
      loadSkills({ harness: "pi", cwd: "/repo" }),
    ).resolves.toMatchObject([{ name: "new-skill" }]);
    await loadSkills({ harness: "pi", cwd: "/repo" });
    expect(mocks.discoverPiSkills).toHaveBeenCalledTimes(3);

    vi.advanceTimersByTime(5_001);
    await loadSkills({ harness: "pi", cwd: "/repo" });
    expect(mocks.discoverPiSkills).toHaveBeenCalledTimes(4);
  });

  it("does not let an invalidated request replace a newer generation", async () => {
    const old = deferred<PiSkillCommand[]>();
    const current = deferred<PiSkillCommand[]>();
    mocks.discoverPiSkills
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise);

    const oldLoad = loadSkills({ harness: "pi", cwd: "/repo" });
    invalidateSkills({ cwd: "/repo" });
    const currentLoad = loadSkills(
      { harness: "pi", cwd: "/repo" },
      { refresh: true },
    );
    current.resolve([piSkill("current")]);
    await currentLoad;
    old.resolve([piSkill("old")]);

    await expect(oldLoad).resolves.toMatchObject([{ name: "current" }]);
    expect(peekSkills({ harness: "pi", cwd: "/repo" })).toMatchObject([
      { name: "current" },
    ]);
  });

  it("rejects completions captured before a global reset", async () => {
    const old = deferred<PiSkillCommand[]>();
    mocks.discoverPiSkills.mockReturnValueOnce(old.promise);
    const oldLoad = loadSkills({ harness: "pi", cwd: "/repo" });

    invalidateSkills();
    mocks.discoverPiSkills.mockResolvedValueOnce([piSkill("current")]);
    await loadSkills({ harness: "pi", cwd: "/repo" });
    old.resolve([piSkill("old")]);

    await expect(oldLoad).resolves.toMatchObject([{ name: "current" }]);
    expect(peekSkills({ harness: "pi", cwd: "/repo" })).toMatchObject([
      { name: "current" },
    ]);
  });
});

describe("the engine's skill catalog in the picker", () => {
  const projectPath = "/repo/.agents/skills/review/SKILL.md";
  const personalPath = "/home/user/.agents/skills/review/SKILL.md";
  const project: CatalogSkill = {
    name: "review",
    description: "Project review",
    path: projectPath,
    scope: "project",
    source: "agents",
    enabled: true,
    category: "coding",
    categoryFrom: "guess",
  };
  const personal: CatalogSkill = { ...project, description: "Personal review", path: personalPath, scope: "user" };
  const context = { harness: "claude", cwd: "/repo" } satisfies Parameters<typeof loadSkills>[0];

  beforeEach((): void => {
    vi.stubGlobal("window", new EventTarget());
    mocks.readTextFile.mockImplementation(async (path: string) =>
      path === projectPath ? "Project review instructions" : path === personalPath ? "Personal review instructions" : "",
    );
  });
  afterEach((): void => {
    vi.unstubAllGlobals();
  });

  it("offers only the skills the engine has not hidden, and injects only theirs", async (): Promise<void> => {
    // The engine settled the name: the project's copy is hidden, so the
    // personal one runs, and the hidden one is listed last, disabled.
    mocks.fetchSkillStore.mockResolvedValue(store([personal, BUILTIN, { ...project, enabled: false }]));
    const skills = await loadSkills(context);
    expect(skills.filter((s) => s.name === "review")).toMatchObject([{ path: personalPath, scope: "user" }]);

    const turn = await applySkillsToTurn("/review inspect this", context);
    expect(turn).toContain("Personal review instructions");
    expect(turn).not.toContain("Project review instructions");
  });

  it("sends the built-in skill's text from the engine, with no file to read", async (): Promise<void> => {
    const turn = await applySkillsToTurn("/create-skill make one", context);
    expect(turn).toContain("# Create a Watchman skill");
    expect(mocks.readTextFile).not.toHaveBeenCalled();
  });

  it("drops a hidden skill once the engine says so", async (): Promise<void> => {
    mocks.fetchSkillStore.mockResolvedValue(store([project, BUILTIN]));
    expect((await loadSkills(context)).some((s) => s.name === "review")).toBe(true);

    mocks.fetchSkillStore.mockResolvedValue(store([BUILTIN, { ...project, enabled: false }]));
    // Cached until something changes…
    expect((await loadSkills(context)).some((s) => s.name === "review")).toBe(true);
    // …and a change asks the engine again.
    notifySkillsChanged();
    expect((await loadSkills(context)).some((s) => s.name === "review")).toBe(false);
    expect(await applySkillsToTurn("/review inspect this", context)).toBe("/review inspect this");
  });

  it("tells open views about a change", (): void => {
    const listener = vi.fn();
    window.addEventListener(SKILLS_CHANGE_EVENT, listener);
    notifySkillsChanged();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("does not restore an old catalog when a read finishes after a change", async (): Promise<void> => {
    const pending = deferred<ReturnType<typeof store>>();
    mocks.fetchSkillStore.mockReturnValueOnce(pending.promise);
    const oldRead = loadSkills(context);

    notifySkillsChanged();
    mocks.fetchSkillStore.mockResolvedValueOnce(store([personal]));
    await loadSkills(context);

    pending.resolve(store([project]));
    await oldRead;
    expect(peekSkills(context)?.find((s) => s.name === "review")).toMatchObject({ path: personalPath });
  });

  it("offers nothing, rather than a stale list, when the engine does not answer after a change", async (): Promise<void> => {
    mocks.fetchSkillStore.mockResolvedValueOnce(store([project]));
    await loadSkills(context);
    notifySkillsChanged();
    mocks.fetchSkillStore.mockRejectedValueOnce(new Error("memory engine answered 503"));
    await expect(loadSkills(context)).resolves.toEqual([]);
  });
});

describe("adding a skill", () => {
  beforeEach((): void => {
    vi.stubGlobal("window", new EventTarget());
  });
  afterEach((): void => {
    vi.unstubAllGlobals();
  });

  it("gives a personal skill to the engine, which writes it to every agent", async (): Promise<void> => {
    mocks.addSkill.mockResolvedValue("ship-it");
    await expect(createBlankSkill({ cwd: "/repo", name: "Ship It", scope: "user" })).resolves.toBeNull();
    expect(mocks.addSkill).toHaveBeenCalledWith({
      name: "ship-it",
      description: "Ship It. Use when the user asks to ship it.",
      body: "# Ship It\n\n## Instructions\n\nDescribe the steps the agent should follow.",
    });
    expect(mocks.writeTextFile).not.toHaveBeenCalled();
  });

  it("writes a project skill into the project's .agents/skills, and opens it", async (): Promise<void> => {
    const path = await createBlankSkill({ cwd: "/repo", name: "lint", scope: "project" });
    expect(path).toBe("/repo/.agents/skills/lint/SKILL.md");
    expect(mocks.createPath).toHaveBeenCalledWith("/repo", ".agents/skills/lint", true);
    expect(mocks.writeTextFile).toHaveBeenCalledWith(path, expect.stringContaining("name: lint"));
    expect(mocks.addSkill).not.toHaveBeenCalled();
  });
});
