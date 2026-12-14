// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

import {
  ENGINE_PROJECT_EVENT,
  engineKnowsFolder,
  engineProjectFolders,
  fetchEngineProjectFolders,
  mergeEngineProjects,
  registerEngineProject,
  removeEngineProject,
  subscribeEngineProjectRemoved,
  subscribeEngineProjects,
} from "./engineProjects";

/** A stand-in for the browser's EventSource: the test fires the engine's events by name. */
class FakeStream {
  static last: FakeStream | null = null;
  url: string;
  closed = false;
  listeners = new Map<string, (event: Event) => void>();
  constructor(url: string) {
    this.url = url;
    FakeStream.last = this;
  }
  addEventListener(name: string, listener: (event: Event) => void) {
    this.listeners.set(name, listener);
  }
  removeEventListener(name: string) {
    this.listeners.delete(name);
  }
  close() {
    this.closed = true;
  }
  fire(name: string, data: string) {
    this.listeners.get(name)?.(new MessageEvent(name, { data }));
  }
}

// The live test, 2026-11-18: a project the engine registered while the window was open never showed.
describe("a project the engine registers while Watchman is open", () => {
  it("is reported with its folder at once, and the stream closes on unsubscribe", () => {
    vi.stubGlobal("EventSource", FakeStream);
    const added: string[] = [];
    const stop = subscribeEngineProjects((folder) => added.push(folder));
    const stream = FakeStream.last!;
    expect(stream.url).toContain("/v1/owner/stream");
    stream.fire(ENGINE_PROJECT_EVENT, JSON.stringify({ id: "table-pool-terfhk", folder: "/Users/me/Projects/table-pool" }));
    stream.fire(ENGINE_PROJECT_EVENT, "not json");
    stream.fire(ENGINE_PROJECT_EVENT, JSON.stringify({ id: "x" }));
    expect(added).toEqual(["/Users/me/Projects/table-pool"]);
    stop();
    expect(stream.closed).toBe(true);
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", fetchMock);
  });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("engine projects in the sidebar", () => {
  it("lists each engine project once, by its first folder, merging projects that share a folder", () => {
    expect(
      engineProjectFolders([
        { folders: ["D:\\Projects\\Chat\\incord-memory-service", "D:\\Projects\\Chat"] },
        { folders: ["D:\\Projects\\incord-website"] },
        { folders: ["d:/projects/incord-website"] },
        { folders: [] },
        { folders: ["C:\\"] },
      ]),
    ).toEqual(["D:/Projects/Chat/incord-memory-service", "D:/Projects/incord-website"]);
  });

  it("keeps opened projects first and adds every engine project they don't cover", () => {
    const merged = mergeEngineProjects(
      [{ path: "D:/Projects/watchman", openedAt: 5 }],
      ["D:/Projects/Watchman", "D:/Betting", "D:/incord-pos"],
      [],
    );
    expect(merged).toEqual([
      { path: "D:/Projects/watchman", openedAt: 5 },
      { path: "D:/Betting", openedAt: 0 },
      { path: "D:/incord-pos", openedAt: 0 },
    ]);
  });

  it("leaves out a project the owner archived here", () => {
    expect(mergeEngineProjects([], ["D:/Betting", "D:/incord-pos"], ["d:\\betting"])).toEqual([
      { path: "D:/incord-pos", openedAt: 0 },
    ]);
  });
});

describe("asking the engine about a folder", () => {
  it("takes the engine's own answer on which project a folder is in", async () => {
    fetchMock.mockReset().mockResolvedValueOnce(json({ binding: { project_id: "chat-b5vvwm" } }));
    expect(await engineKnowsFolder("D:/Projects/Chat/incord-memory-service")).toBe(true);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "/v1/memory/registry/resolve?cwd=D%3A%2FProjects%2FChat%2Fincord-memory-service",
    );
    fetchMock.mockResolvedValueOnce(json({ error: "not_in_project: D:/elsewhere — register it" }, 404));
    expect(await engineKnowsFolder("D:/elsewhere")).toBe(false);
    // Anything else is the engine failing, not an answer.
    fetchMock.mockResolvedValueOnce(json({ error: "store locked" }, 500));
    await expect(engineKnowsFolder("D:/repo")).rejects.toThrow("memory engine answered 500");
  });

  it("reads each registration outcome the engine answers", async () => {
    fetchMock
      .mockReset()
      .mockResolvedValueOnce(json({ outcome: "created", project: { id: "proj-1", name: "repo" }, root: "D:/repo" }))
      .mockResolvedValueOnce(json({ outcome: "attached", project_id: "proj-2", root: "D:/repo2", checkout_id: "wt" }))
      .mockResolvedValueOnce(json({ outcome: "same_root_commit", candidates: ["proj-3", 4], root: "D:/repo3" }))
      .mockResolvedValueOnce(json({ outcome: "something new" }));
    expect(await registerEngineProject("D:/repo")).toEqual({ kind: "registered", project: "proj-1", created: true });
    expect(await registerEngineProject("D:/repo2")).toEqual({ kind: "registered", project: "proj-2", created: false });
    expect(await registerEngineProject("D:/repo3")).toEqual({ kind: "choose", candidates: ["proj-3"] });
    await expect(registerEngineProject("D:/repo4")).rejects.toThrow("unknown registration");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toMatch(/\/v1\/memory\/registry\/projects$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ folder: "D:/repo" });
  });

  it("notifies sidebar subscribers immediately when a project is removed and filters concurrent polls", async () => {
    fetchMock
      .mockReset()
      .mockResolvedValueOnce(json({ ok: true, removed: true }))
      .mockResolvedValueOnce(
        json({
          settings: {
            projects: [
              { folders: ["D:/Projects/removed-repo"] },
              { folders: ["D:/Projects/kept-repo"] },
            ],
          },
        }),
      );
    const removed: string[] = [];
    const stop = subscribeEngineProjectRemoved((folder) => removed.push(folder));
    await removeEngineProject("D:\\Projects\\removed-repo");
    stop();
    expect(removed).toEqual(["D:/Projects/removed-repo"]);
    const folders = await fetchEngineProjectFolders();
    expect(folders).toEqual(["D:/Projects/kept-repo"]);
  });
});
