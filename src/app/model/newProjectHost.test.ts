// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadProjectsPlace } from "../../features/projects/model/newProject";
import { refusedFolder } from "../../features/projects/model/refusedFolder";
import { registerEngineProject } from "../../features/projects/model/engineProjects";
import { newProjectHost, type NewProjectAsk } from "./newProjectHost";

/*
 * The window's side of project.create (the owner, 2026-11-12): the folder is
 * made only through `create_project_folder`, the project is added in the
 * engine and the chat moved only after it, and the place is remembered once
 * the owner agreed to it. A place that is never a project is refused by the
 * engine registration and for a picked folder, also by what the disk says.
 */

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), engineJson: vi.fn(), engineProjectOf: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../features/memory/model/memoryEngine", async (original) => ({
  ...(await original<typeof import("../../features/memory/model/memoryEngine")>()),
  engineJson: mocks.engineJson,
}));
vi.mock("../../features/projects/model/engineProjects", async (original) => ({
  ...(await original<typeof import("../../features/projects/model/engineProjects")>()),
  engineProjectOf: mocks.engineProjectOf,
}));

beforeEach(() => {
  localStorage.clear();
  mocks.invoke.mockReset();
  mocks.engineJson.mockReset();
  mocks.engineProjectOf.mockReset();
  mocks.engineProjectOf.mockResolvedValue(null);
});
afterEach(() => localStorage.clear());

function host() {
  const created: string[] = [];
  let ask: NewProjectAsk | null = null;
  const parts = newProjectHost({
    pending: { current: false },
    setAsk: (next) => {
      ask = typeof next === "function" ? next(ask) : next;
    },
    onProjectCreated: (sessionId, path) => created.push(`${sessionId} ${path}`),
  });
  return { parts, created, ask: () => ask };
}

describe("newProjectHost", () => {
  // Fails if the folder is made some other way than `create_project_folder`, or the place is not kept for next time.
  it("makes the folder through the app's side and remembers the place", async () => {
    mocks.invoke.mockResolvedValue("/home/me/Projects/shop");
    const { parts } = host();
    expect(await parts.createProject("/home/me/Projects", "shop")).toBe("/home/me/Projects/shop");
    expect(mocks.invoke).toHaveBeenCalledWith("create_project_folder", { place: "/home/me/Projects", name: "shop" });
    expect(loadProjectsPlace()).toBe("/home/me/Projects");
  });

  it("keeps no place when the folder could not be made", async () => {
    mocks.invoke.mockRejectedValue("A folder named shop already holds files");
    const { parts } = host();
    await expect(parts.createProject("/home/me/Projects", "shop")).rejects.toMatch(/already holds files/);
    expect(loadProjectsPlace()).toBeNull();
  });

  it("starts at the home folder's Projects until the owner picked a place", async () => {
    mocks.invoke.mockResolvedValue("/home/me/Projects");
    const { parts } = host();
    expect(await parts.projectsPlace()).toBe("/home/me/Projects");
    expect(mocks.invoke).toHaveBeenCalledWith("default_projects_place");
    localStorage.setItem("watchman.projectsPlace", "/data/code");
    expect(await parts.projectsPlace()).toBe("/data/code");
  });

  // Fails if the chat is moved without the project being added, or before.
  it("adds the project in the engine, then moves the chat into it", async () => {
    mocks.invoke.mockResolvedValue(null);
    mocks.engineJson.mockResolvedValue({ outcome: "created", project: { id: "proj-1" } });
    const { parts, created } = host();
    const joined = await parts.joinProject("s1", "/home/me/Projects/shop");
    expect(mocks.engineJson).toHaveBeenCalledTimes(1);
    expect(created).toEqual(["s1 /home/me/Projects/shop"]);
    expect(joined.memory).toMatch(/Added to memory/);
  });

  // The live test, 2026-11-18: the agent's first write had registered the folder, the engine refused it again
  // ("already a root of project"), and the owner was told memory could not add it.
  it("takes a folder the engine already has as that project, without registering it again", async () => {
    mocks.invoke.mockResolvedValue(null);
    mocks.engineProjectOf.mockResolvedValue("table-pool-terfhk");
    const { parts, created } = host();
    const joined = await parts.joinProject("s1", "/home/me/Projects/table-pool");
    expect(mocks.engineJson).not.toHaveBeenCalled();
    expect(created).toEqual(["s1 /home/me/Projects/table-pool"]);
    expect(joined.memory).toBe("Already a project in memory.");
  });

  it("still moves the chat when the engine cannot be reached, and says so", async () => {
    mocks.invoke.mockResolvedValue(null);
    mocks.engineJson.mockRejectedValue(new Error("engine down"));
    const { parts, created } = host();
    const joined = await parts.joinProject("s1", "/home/me/Projects/shop");
    expect(created).toEqual(["s1 /home/me/Projects/shop"]);
    expect(joined.memory).toMatch(/engine down/);
  });

  // Fails if the owner's card can be shown twice, or answers more than once.
  it("shows one card at a time and settles it once", async () => {
    const { parts, ask } = host();
    const controller = new AbortController();
    const request = { sessionId: "s1", sessionTitle: "t", name: "shop", place: "/p" };
    const first = parts.askNewProject(request, controller.signal);
    const card = ask();
    if (card?.kind !== "new") throw new Error("the new project's card is not up");
    expect(card.request.name).toBe("shop");
    await expect(parts.askNewProject(request, new AbortController().signal)).rejects.toThrow(/already being asked/);
    card.answer({ name: "shop2", place: "/q" });
    card.answer(null);
    expect(await first).toEqual({ name: "shop2", place: "/q" });
    expect(ask()).toBeNull();
  });

  // The owner's question for a project that already exists in a subfolder (project.open).
  it("asks about an existing subfolder with its own card, and a second card waits for the first", async () => {
    const { parts, ask } = host();
    const controller = new AbortController();
    const open = parts.askOpenProject({ sessionId: "s1", sessionTitle: "t", folder: "/Users/me/Desktop/shop" }, controller.signal);
    const card = ask();
    if (card?.kind !== "open") throw new Error("the open card is not up");
    expect(card.request.folder).toBe("/Users/me/Desktop/shop");
    await expect(
      parts.askNewProject({ sessionId: "s1", sessionTitle: "t", name: "x", place: "/p" }, new AbortController().signal),
    ).rejects.toThrow(/already being asked/);
    card.answer(true);
    expect(await open).toBe(true);
    const dismissed = parts.askOpenProject({ sessionId: "s1", sessionTitle: "t", folder: "/x/y" }, controller.signal);
    controller.abort();
    expect(await dismissed).toBe(false);
  });

  it("checks a subfolder through the app's side", async () => {
    mocks.invoke.mockResolvedValue("/Users/me/Desktop/shop");
    const { parts } = host();
    expect(await parts.resolveSubfolder("/Users/me/Desktop", "shop")).toBe("/Users/me/Desktop/shop");
    expect(mocks.invoke).toHaveBeenCalledWith("resolve_project_subfolder", {
      start: "/Users/me/Desktop",
      folder: "shop",
    });
  });

  it("answers no when the card is dismissed", async () => {
    const { parts } = host();
    const controller = new AbortController();
    const pending = parts.askNewProject({ sessionId: "s1", sessionTitle: "t", name: "shop", place: "/p" }, controller.signal);
    controller.abort();
    expect(await pending).toBeNull();
  });
});

describe("a place that is never a project", () => {
  // Fails if the engine is asked to register the Desktop, a drive's top or the home folder.
  it("is never registered with the engine", async () => {
    mocks.invoke.mockResolvedValue(null);
    for (const folder of ["/Users/ravikash/Desktop", "C:\\Users\\ravik\\Downloads", "/", "C:\\", "/home/ravi", "~"]) {
      await expect(registerEngineProject(folder), folder).rejects.toThrow(/can't be a project folder/);
    }
    expect(mocks.engineJson).not.toHaveBeenCalled();
  });

  it("still registers a normal project folder", async () => {
    mocks.invoke.mockResolvedValue(null);
    mocks.engineJson.mockResolvedValue({ outcome: "created", project: { id: "proj-2" } });
    expect(await registerEngineProject("/Users/ravikash/Projects/shop")).toEqual({
      kind: "registered",
      project: "proj-2",
      created: true,
    });
  });

  // Fails if a folder the text of its path passes is not asked of the disk side (a link to the Desktop).
  it("asks the disk side about a folder whose path looks fine", async () => {
    mocks.invoke.mockResolvedValue("your Desktop folder");
    expect(await refusedFolder("/Users/ravikash/Projects/shortcut")).toBe("your Desktop folder");
    expect(mocks.invoke).toHaveBeenCalledWith("refused_project_place", { path: "/Users/ravikash/Projects/shortcut" });
    await expect(registerEngineProject("/Users/ravikash/Projects/shortcut")).rejects.toThrow(/your Desktop folder/);
    expect(mocks.engineJson).not.toHaveBeenCalled();
  });

  it("goes by the text of the path where the disk side can't be asked", async () => {
    mocks.invoke.mockRejectedValue(new Error("not in the app"));
    expect(await refusedFolder("/Users/ravikash/Projects/shop")).toBeNull();
    expect(await refusedFolder("/Users/ravikash/Desktop")).toBe("your Desktop folder");
  });
});
