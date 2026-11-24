// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { newSession } from "../../sessions/model/session";
import * as newProjectModule from "../../projects/model/newProject";
import { projectNameProblem } from "../../projects/model/newProject";
import {
  NEW_PROJECT_ASK_MS,
  handleAgentTool,
  watchmanToolsInstructions,
  type AgentToolsHost,
  type NewProjectChoice,
  type NewProjectRequest,
  type OpenProjectRequest,
} from "./agentTools";

/*
 * project.create (the owner, 2026-11-12): a session with no project asks the
 * owner to start one; the folder, `git init`, the project and the move of the
 * chat into it all wait for the owner's yes. Each test names what fails it.
 */

function fixture(
  cwd = "~",
  answer: (request: NewProjectRequest) => NewProjectChoice | null = (r) => r,
  allowOpen = true,
) {
  const source = newSession("codex", cwd, "codex:test");
  source.id = "s1";
  source.title = "A new idea";
  const calls: string[] = [];
  const host = {
    // The project has no secrets here: every answer passes as it is (`agentTools.ts` reply).
    redact: async (_cwd: string, answer: unknown) => answer,
    resolveSubfolder: vi.fn(async (start: string, folder: string) => {
      calls.push("resolve");
      if (folder.includes("..")) throw new Error(`${folder} is not a folder inside ${start}`);
      return `${start}/${folder}`;
    }),
    askOpenProject: vi.fn(async (_request: OpenProjectRequest) => {
      calls.push("ask-open");
      return allowOpen;
    }),
    projectsPlace: vi.fn(async () => "/home/me/Projects"),
    askNewProject: vi.fn(async (request: NewProjectRequest) => {
      calls.push("ask");
      return answer(request);
    }),
    createProject: vi.fn(async (place: string, name: string) => {
      calls.push("create");
      return `${place}/${name}`;
    }),
    joinProject: vi.fn(async () => {
      calls.push("join");
      return { memory: "Added to memory as a new project." };
    }),
    wait: vi.fn(
      (ms: number) => (ms >= NEW_PROJECT_ASK_MS ? new Promise<void>(() => {}) : Promise.resolve()),
    ),
  };
  return { source, host, calls, typed: host as unknown as AgentToolsHost };
}

describe("project.create", () => {
  // Fails if the folder, git or the project are made before the owner answers, or the order changes.
  it("makes the folder, then adds the project, only after the owner said yes", async () => {
    const { source, host, calls, typed } = fixture();
    const result = (await handleAgentTool(source, "project.create", { name: "recipe-box", summary: "Recipes" }, typed)) as {
      created: boolean;
      path: string;
    };
    expect(calls).toEqual(["ask", "create", "join"]);
    expect(host.askNewProject).toHaveBeenCalledWith(
      { sessionId: "s1", sessionTitle: "A new idea", name: "recipe-box", summary: "Recipes", place: "/home/me/Projects" },
      expect.any(AbortSignal),
    );
    expect(host.createProject).toHaveBeenCalledWith("/home/me/Projects", "recipe-box");
    expect(host.joinProject).toHaveBeenCalledWith("s1", "/home/me/Projects/recipe-box");
    expect(result.created).toBe(true);
    expect(result.path).toBe("/home/me/Projects/recipe-box");
  });

  // Fails if a no, a closed dialog, or the owner's silence still makes a folder.
  it("makes nothing when the owner says no", async () => {
    const { source, host, typed } = fixture("~", () => null);
    await expect(handleAgentTool(source, "project.create", { name: "recipe-box" }, typed)).rejects.toThrow(
      /did not agree/,
    );
    expect(host.createProject).not.toHaveBeenCalled();
    expect(host.joinProject).not.toHaveBeenCalled();
  });

  it("makes nothing when the owner does not answer in time", async () => {
    const { source, host, typed } = fixture();
    host.askNewProject.mockImplementation(() => new Promise<NewProjectChoice | null>(() => {}));
    host.wait.mockImplementation(() => Promise.resolve());
    await expect(handleAgentTool(source, "project.create", { name: "recipe-box" }, typed)).rejects.toThrow(
      /did not agree/,
    );
    expect(host.createProject).not.toHaveBeenCalled();
    expect(host.joinProject).not.toHaveBeenCalled();
  });

  // Fails if the name or place the owner changed in the dialog is not what is made.
  it("makes what the owner chose, not what the agent proposed", async () => {
    const { source, host, typed } = fixture("~", () => ({ name: "Recipe Box", place: "/data/code" }));
    const result = (await handleAgentTool(source, "project.create", { name: "recipe-box" }, typed)) as { path: string };
    expect(host.createProject).toHaveBeenCalledWith("/data/code", "Recipe Box");
    expect(host.joinProject).toHaveBeenCalledWith("s1", "/data/code/Recipe Box");
    expect(result.path).toBe("/data/code/Recipe Box");
  });

  // Fails if a name that could leave the projects place reaches the owner or the disk.
  it("refuses a name that is not one plain folder name, before asking", async () => {
    for (const name of ["../x", "a/b", "a\\b", "", "   ", ".git", "con", "x".repeat(61), "a:b"]) {
      const { source, host, typed } = fixture();
      await expect(handleAgentTool(source, "project.create", { name }, typed), name).rejects.toThrow();
      expect(host.askNewProject).not.toHaveBeenCalled();
      expect(host.createProject).not.toHaveBeenCalled();
    }
  });

  it("refuses a changed name that is not a plain folder name", async () => {
    const { source, host, typed } = fixture("~", () => ({ name: "../elsewhere", place: "/home/me/Projects" }));
    await expect(handleAgentTool(source, "project.create", { name: "ok" }, typed)).rejects.toThrow();
    expect(host.createProject).not.toHaveBeenCalled();
  });

  // Fails if a session already in a project can start another by the tool.
  it("starts a project only from a session with none", async () => {
    const { source, host, typed } = fixture("/home/me/Projects/shop");
    await expect(handleAgentTool(source, "project.create", { name: "other" }, typed)).rejects.toThrow(
      /already in a project/,
    );
    expect(host.askNewProject).not.toHaveBeenCalled();
    // The home folder, the Desktop and a drive's top are no project.
    for (const cwd of ["~", "/Users/ravikash", "/Users/ravikash/Desktop", "C:\\Users\\ravik\\Downloads", "/"]) {
      const start = fixture(cwd);
      await handleAgentTool(start.source, "project.create", { name: "game" }, start.typed);
      expect(start.host.createProject, cwd).toHaveBeenCalledTimes(1);
    }
  });

  // Fails if a made folder that cannot be created still moves the chat or adds the project.
  it("adds no project when the folder could not be made", async () => {
    const { source, host, typed } = fixture();
    host.createProject.mockRejectedValue(new Error("A folder named x already holds files"));
    await expect(handleAgentTool(source, "project.create", { name: "x" }, typed)).rejects.toThrow(/already holds files/);
    expect(host.joinProject).not.toHaveBeenCalled();
  });

  it("takes only a name and a summary", async () => {
    const { source, typed } = fixture();
    await expect(handleAgentTool(source, "project.create", { name: "x", place: "/tmp" }, typed)).rejects.toThrow(
      /Unknown project.create fields/,
    );
    await expect(handleAgentTool(source, "project.create", {}, typed)).rejects.toThrow(/name/);
  });
});

describe("project.open", () => {
  // The owner, 2026-11-12: from a start folder (the Desktop...), an agent that finds the
  // project already in a subfolder confirms it, and that subfolder becomes the project.
  // Fails if the folder is added before the owner agrees, or not as the disk resolved it.
  it("adds the existing subfolder as the project, after the folder is checked and the owner agreed", async () => {
    const { source, host, calls, typed } = fixture("/Users/ravikash/Desktop");
    const result = (await handleAgentTool(source, "project.open", { folder: "shop" }, typed)) as {
      opened: boolean;
      path: string;
    };
    expect(calls).toEqual(["resolve", "ask-open", "join"]);
    expect(host.resolveSubfolder).toHaveBeenCalledWith("/Users/ravikash/Desktop", "shop");
    expect(host.askOpenProject).toHaveBeenCalledWith(
      { sessionId: "s1", sessionTitle: "A new idea", folder: "/Users/ravikash/Desktop/shop" },
      expect.any(AbortSignal),
    );
    expect(host.joinProject).toHaveBeenCalledWith("s1", "/Users/ravikash/Desktop/shop");
    expect(result).toMatchObject({ opened: true, path: "/Users/ravikash/Desktop/shop" });
    expect(host.createProject).not.toHaveBeenCalled();
  });

  it("adds nothing when the owner says no", async () => {
    const { source, host, typed } = fixture("~", undefined, false);
    await expect(handleAgentTool(source, "project.open", { folder: "shop" }, typed)).rejects.toThrow(/did not agree/);
    expect(host.joinProject).not.toHaveBeenCalled();
  });

  // Fails if a folder outside the start folder reaches the owner or becomes a project.
  it("asks nothing when the folder is not inside where the session started", async () => {
    const { source, host, typed } = fixture("C:\\");
    await expect(handleAgentTool(source, "project.open", { folder: "../elsewhere" }, typed)).rejects.toThrow(
      /not a folder inside/,
    );
    expect(host.askOpenProject).not.toHaveBeenCalled();
    expect(host.joinProject).not.toHaveBeenCalled();
  });

  it("is for a session with no project, and takes only a folder", async () => {
    const { source, host, typed } = fixture("/home/me/Projects/shop");
    await expect(handleAgentTool(source, "project.open", { folder: "x" }, typed)).rejects.toThrow(/already in a project/);
    expect(host.resolveSubfolder).not.toHaveBeenCalled();
    const start = fixture();
    await expect(handleAgentTool(start.source, "project.open", {}, start.typed)).rejects.toThrow(/folder/);
    await expect(
      handleAgentTool(start.source, "project.open", { folder: "x", name: "y" }, start.typed),
    ).rejects.toThrow(/Unknown project.open fields/);
  });
});

describe("a new project's name", () => {
  it("accepts plain names and refuses the rest, as the disk side does", () => {
    for (const name of ["recipe-box", "My shop 2", "v1.0", "app_2", "Café"]) expect(projectNameProblem(name), name).toBeNull();
    // A space around the name is trimmed, as the disk side does (`valid_project_name`).
    expect(projectNameProblem("  x  ")).toBeNull();
    for (const name of ["", " ", ".x", "-x", "x.", "x .", "a/b", "a\\b", "a:b", "CON", "con.txt", "lpt9", "x".repeat(61)])
      expect(projectNameProblem(name), name).not.toBeNull();
  });

  // Fails if Watchman's tool list stops naming the two project tools (the engine's guard tells the agent when to use them).
  it("lists project.create and project.open in the tool list, in short lines", () => {
    const text = watchmanToolsInstructions("watchman app");
    expect(text).toContain("watchman app project.create");
    expect(text).toContain("watchman app project.open");
  });

  // Fails if Watchman sends the agent its own instructions about a new, old or docs-less project again.
  it("sends nothing about the project: no new-project instruction block is left", () => {
    expect(newProjectModule).not.toHaveProperty("newProjectInstructions");
    expect(watchmanToolsInstructions("watchman app")).not.toContain("<new_project>");
  });
});
