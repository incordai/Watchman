// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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
import { engineIdsOf, fetchEngineSessions, parseEngineSessions } from "./engineSessions";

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

  it("reads only each record's id and title, which is all the titles need; a row without an id is skipped", () => {
    expect(parseEngineSessions(listing)).toEqual([
      { id: "claude-term-1", title: "Relay pacer starvation" },
      { id: "wsession-abc", title: "" },
    ]);
  });

  it("knows a Watchman session by its wsession id, its agent's id and its memory link's ids", () => {
    expect(engineIdsOf({ id: "abc" })).toEqual(["wsession-abc"]);
    expect(
      engineIdsOf({ id: "other", providerSessionId: "codex-9", memoryLink: { sessions: ["claude-term-1"] } }),
    ).toEqual(["wsession-other", "codex-9", "claude-term-1"]);
  });

  it("throws when the engine cannot answer, so the read keeps its last records", async () => {
    engine.answer = new Error("memory engine answered 503");
    await expect(fetchEngineSessions("/srv/app")).rejects.toThrow("503");
  });
});
