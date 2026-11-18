// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

import type { Binding } from "../../team/model/teamEngine";
import {
  fetchTeamMessages,
  parseTeamMessages,
  postTeamMessage,
  TEAM_MESSAGE_CHARS,
  teamReach,
  teamTranscript,
} from "./teamChat";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const ME = "a".repeat(64);
const MATE = "b".repeat(64);

beforeEach(() => fetchMock.mockReset());

/** The engine's crew thread, as `GET /v1/owner/team` answers (owner_feed.rs get_owner_team). */
const thread = {
  messages: [
    { id: "m2", at: 200, by: "user-mate", node: MATE, text: "on it" },
    { id: "m1", at: 100, by: "owner", node: ME, text: "can you check the build?" },
    { id: "m3", at: 300, by: "user-mate", node: MATE, text: "   " },
  ],
};

describe("the team chat", () => {
  it("reads the thread in time order, leaving out a message with no words", async () => {
    fetchMock.mockImplementation(async () => json(thread));
    const messages = await fetchTeamMessages();
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/v1\/owner\/team$/);
    expect(messages.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("sends only the words, trimmed and within the engine's limit; the engine signs who sent it", async () => {
    fetchMock.mockImplementation(async () => json({ ok: true }));
    await postTeamMessage(`  ${"x".repeat(TEAM_MESSAGE_CHARS + 50)}  `);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toMatch(/\/v1\/owner\/team$/);
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body)).toEqual(["text"]);
    expect(body.text).toHaveLength(TEAM_MESSAGE_CHARS);
    fetchMock.mockClear();
    await postTeamMessage("   ");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows this machine's messages as mine and a teammate's under their name", () => {
    const messages = parseTeamMessages(thread);
    const blocks = teamTranscript(messages, ME, { "user-mate": "sam_*lee*@example.com" });
    expect(blocks.map((b) => [b.role, b.text])).toEqual([
      ["user", "can you check the build?"],
      // The name is shown as written: Markdown in it is never emphasis.
      ["assistant", "**sam\\_\\*lee\\*@example.com**\n\non it"],
    ]);
    // Without the team's names, a teammate is named by their machine.
    expect(teamTranscript(messages, ME, {})[1].text).toBe(`**Teammate · ${MATE.slice(0, 6)}**\n\non it`);
  });

  it("says when messages reach nobody: no team, removed from it, or chat not carried", () => {
    const binding = (over: Partial<Binding>): Binding => ({
      teamId: "t1",
      folder: "D:/repo",
      project: "",
      boundAt: 1,
      hasKey: true,
      codeMatch: null,
      codeMismatch: false,
      removed: false,
      grants: null,
      ...over,
    });
    expect(teamReach({ bindings: [] })).toBe("none");
    expect(teamReach({ bindings: [binding({ removed: true })] })).toBe("removed");
    expect(teamReach({ bindings: [binding({ grants: { chat: false, memory: true, decisions: true } })] })).toBe("noChat");
    expect(teamReach({ bindings: [binding({})] })).toBe("team");
    expect(
      teamReach({
        bindings: [binding({ removed: true }), binding({ teamId: "t2", grants: { chat: true, memory: false, decisions: false } })],
      }),
    ).toBe("team");
  });
});
