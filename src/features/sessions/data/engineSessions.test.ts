import { afterEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ paths: [] as string[], answer: undefined as unknown }));
vi.mock("../../memory/model/memoryEngine", async (actual) => ({
  ...(await actual<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: vi.fn(async (path: string) => {
    engine.paths.push(path);
    if (engine.answer instanceof Error) throw engine.answer;
    return engine.answer;
  }),
}));

import { ENGINE_API } from "../../../config/engineApi";
import { engineOnlySessions, fetchEngineSessions, parseEngineSessions, watchmanSessionFor } from "./engineSessions";

afterEach(() => {
  engine.paths = [];
  engine.answer = undefined;
});

/** The shape `GET /v1/memory/sessions` answers (engine `api/session_api.rs` list_sessions, `SessionRecord`). */
const listing = {
  project: "watchman-4chw2e",
  sessions: [
    {
      agent_session: "claude-term-1",
      workspace: "D:\\Projects\\watchman",
      project: "watchman",
      title: "Relay pacer starvation",
      touched: 1_800_000_000,
      children: [],
      entries: [
        { id: 1, category: "Done", line: "added the pacer test" },
        { id: 2, category: "Pending", line: "wire the  retry" },
      ],
    },
    { agent_session: "wsession-abc", workspace: "", project: "watchman", title: "", touched: 5, children: [], entries: [] },
    { agent_session: "", title: "no id" },
  ],
};

describe("the project's sessions as memory keeps them (the owner, 2026-10-24: ONE system)", () => {
  it("asks the engine's own route, by folder, with a limit", async () => {
    engine.answer = listing;
    await fetchEngineSessions("D:\\Projects\\watchman", 20);
    expect(engine.paths).toEqual(["/v1/memory/sessions?cwd=D%3A%5CProjects%5Cwatchman&limit=20"]);
    expect(ENGINE_API.memory.sessions({ project: "watchman-4chw2e" }, 5)).toBe(
      "/v1/memory/sessions?project=watchman-4chw2e&limit=5",
    );
  });

  it("reads each record's id, title, time and open lines first; a row without an id is skipped", () => {
    const records = parseEngineSessions(listing);
    expect(records.map((entry) => entry.id)).toEqual(["claude-term-1", "wsession-abc"]);
    expect(records[0]).toMatchObject({
      title: "Relay pacer starvation",
      touchedAt: 1_800_000_000_000,
      lines: [
        { category: "Pending", line: "wire the retry" },
        { category: "Done", line: "added the pacer test" },
      ],
    });
  });

  it("lists a session in both once, as Watchman's: by its agent id, its memory link or its own wsession id", () => {
    const records = parseEngineSessions(listing);
    const watchman = [{ id: "abc" }, { id: "other", providerSessionId: "codex-9", memoryLink: { sessions: ["claude-term-1"] } }];
    expect(engineOnlySessions(records, watchman)).toEqual([]);
    expect(watchmanSessionFor("claude-term-1", watchman)?.id).toBe("other");
    // A session Watchman did not open stays, read-only.
    expect(engineOnlySessions(records, [{ id: "abc" }]).map((entry) => entry.id)).toEqual(["claude-term-1"]);
  });

  it("throws when the engine cannot answer, for the sidebar to say so", async () => {
    engine.answer = new Error("memory engine answered 503");
    await expect(fetchEngineSessions("/srv/app")).rejects.toThrow("503");
  });
});
