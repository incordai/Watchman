// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { MEMORY_LINK_SESSIONS, newSession, type HarnessId, type Session } from "../model/session";
import { parseSavedState, savedStateRequest, sessionSavedState } from "./savedState";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A made-up agent that is not in the full log, so the old saving is what the default chat exercises. */
const UNLISTED = "unlisted-agent" as string as HarnessId;

let counter = 0;
function chat(over: Partial<Session> = {}): Session {
  counter += 1;
  return {
    ...newSession("codex", "/work/app"),
    harness: UNLISTED,
    id: `saved-${counter}`,
    providerSessionId: "agent-9",
    memoryLink: { project: "proj", topics: [], sessions: ["other-chat-1", "agent-9"], at: 1 },
    blocks: [{ id: "u1", role: "user", text: "Fix the login" }],
    ...over,
  };
}

type Asked = { path: string; method?: string; body: Record<string, unknown> };

/** A fake engine: batch saves are accepted; the saved-state route answers `state`. */
function engine(state: (body: Asked["body"]) => Response | Promise<Response>) {
  const asked: Asked[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const body = JSON.parse(String(init?.body ?? "{}")) as Asked["body"];
      asked.push({ path, method: init?.method, body });
      if (path === "/v1/memory/messages/batch") return new Response(JSON.stringify({ ingested: 1 }));
      return state(body);
    }),
  );
  return asked;
}
const saved = (id: string) =>
  new Response(JSON.stringify({ sessions: [{ id, saved: true, reason: "", messages: 24, tool_records: 310, claude_file: "present" }] }));

describe("savedStateRequest", () => {
  it("names every id memory knows the chat's work by, the earlier agent sessions it ran under included, and no user_id", () => {
    const body = savedStateRequest(
      chat({
        id: "w1",
        harness: "claude",
        providerSessionId: "claude-7",
        memoryLink: { project: "proj", topics: [], sessions: ["older-1", "claude-7", "older-2"], at: 1 },
      }),
    );
    expect(body).toEqual({
      sessions: [
        {
          id: "w1",
          engine_ids: ["wsession-w1", "claude-7", "older-1", "older-2"],
          transcript_ids: [],
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain("user_id");
  });

  it("names no transcript file for a chat in the full log: the engine does not read Claude's files for it", () => {
    const body = savedStateRequest(chat({ id: "w4", harness: "claude", providerAccountId: "work", providerSessionId: "claude-9" }));
    expect(body.sessions[0].engine_ids).toContain("claude-9");
    expect(body.sessions[0].transcript_ids).toEqual([]);
  });

  it("names Claude's transcripts for nobody else", () => {
    const body = savedStateRequest(chat({ id: "w3", harness: "codex" }));
    expect(body.sessions[0].engine_ids).toContain("other-chat-1");
    expect(body.sessions[0].transcript_ids).toEqual([]);
  });

  it("has no transcript ids for an agent that is not Claude", () => {
    expect(savedStateRequest(chat({ id: "w2" })).sessions[0].transcript_ids).toEqual([]);
  });
});

describe("parseSavedState", () => {
  it("is saved with what memory holds", () => {
    expect(parseSavedState({ sessions: [{ id: "a", saved: true, messages: 3, tool_records: 4, claude_file: "cleaned" }] }, "a")).toEqual({
      saved: true,
      messages: 3,
      toolRecords: 4,
      claudeFile: "cleaned",
    });
  });
  it("is saved, with the fields left out simply absent, for a logged chat the engine answers without them", () => {
    expect(parseSavedState({ sessions: [{ id: "a", saved: true }] }, "a")).toEqual({ saved: true });
    expect(parseSavedState({ sessions: [{ id: "a", saved: true, messages: 3, claude_file: null }] }, "a")).toEqual({
      saved: true,
      messages: 3,
    });
  });
  it("is not saved with the engine's reason in plain words", () => {
    expect(parseSavedState({ sessions: [{ id: "a", saved: false, reason: "Tool records are still being read." }] }, "a")).toEqual({
      saved: false,
      reason: "Tool records are still being read.",
    });
  });
  it("is not saved when the answer is unclear: another chat, no verdict, numbers of the wrong type, an unknown file state", () => {
    for (const body of [
      {},
      null,
      { sessions: [{ id: "other", saved: true, messages: 1, tool_records: 1, claude_file: "present" }] },
      { sessions: [{ id: "a", saved: "yes" }] },
      { sessions: [{ id: "a", saved: "true", messages: 1, tool_records: 1, claude_file: "present" }] },
      { sessions: [{ id: "a", saved: 1, messages: 1, tool_records: 1, claude_file: "present" }] },
      { sessions: [{ id: "a", saved: true, messages: "1", tool_records: 1, claude_file: "present" }] },
      { sessions: [{ id: "a", saved: true, messages: 1, tool_records: 1, claude_file: "deleted" }] },
    ]) {
      expect(parseSavedState(body, "a").saved).toBe(false);
    }
  });
});

describe("sessionSavedState", () => {
  it("asks the route with a POST that carries no user_id and answers what it holds", async () => {
    const claude = chat({ harness: "claude", providerAccountId: undefined });
    const asked = engine(() => saved(claude.id));
    expect(await sessionSavedState(claude)).toEqual({ saved: true, messages: 24, toolRecords: 310, claudeFile: "present" });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ path: "/v1/memory/session/saved-state", method: "POST" });
    expect(JSON.stringify(asked[0].body)).not.toContain("user_id");
  });

  it("is not saved when memory has not saved an EARLIER agent session of the chat: its older id is asked about, and a no stops the X", async () => {
    const resumed = chat({
      harness: "claude",
      providerAccountId: undefined,
      providerSessionId: "claude-now",
      memoryLink: { project: "proj", topics: [], sessions: ["claude-old", "claude-now"], at: 1 },
    });
    const asked = engine((body) => {
      const ids = (body.sessions as { engine_ids: string[] }[])[0].engine_ids;
      // The engine says saved only if it is asked about the older session too.
      const verified = ids.includes("claude-old");
      return new Response(
        JSON.stringify({
          sessions: [
            verified
              ? { id: resumed.id, saved: false, reason: "The earlier Claude session claude-old is not read yet." }
              : { id: resumed.id, saved: true, reason: "", messages: 1, tool_records: 1, claude_file: "present" },
          ],
        }),
      );
    });
    const answer = await sessionSavedState(resumed);
    expect(answer).toEqual({ saved: false, reason: "The earlier Claude session claude-old is not read yet." });
    expect((asked[0].body.sessions as { engine_ids: string[] }[])[0].engine_ids).toContain("claude-old");
  });

  it("is not saved, with no engine call, for a chat that ran under as many agent sessions as the link keeps: older ones may have been dropped", async () => {
    const ids = Array.from({ length: MEMORY_LINK_SESSIONS }, (_, index) => `agent-${index}`);
    const asked = engine(() => saved("x"));
    const answer = await sessionSavedState(
      chat({ harness: "claude", providerAccountId: undefined, memoryLink: { project: "proj", topics: [], sessions: ids, at: 1 } }),
    );
    expect(answer.saved).toBe(false);
    expect(answer.saved === false && answer.reason).toContain("more agent sessions than Watchman keeps track of");
    expect(asked).toHaveLength(0);
  });

  it("is still checked one agent session below the cap", async () => {
    const ids = Array.from({ length: MEMORY_LINK_SESSIONS - 1 }, (_, index) => `agent-${index}`);
    const below = chat({ harness: "claude", providerAccountId: undefined, memoryLink: { project: "proj", topics: [], sessions: ids, at: 1 } });
    engine(() => saved(below.id));
    expect((await sessionSavedState(below)).saved).toBe(true);
  });

  it("sends a chat memory cannot read from a file first, then asks the route", async () => {
    const unlisted = chat();
    const asked = engine(() => saved(unlisted.id));
    expect((await sessionSavedState(unlisted)).saved).toBe(true);
    expect(asked.map((request) => request.path)).toEqual(["/v1/memory/messages/batch", "/v1/memory/session/saved-state"]);
  });

  it("sends no wsession- messages for a Codex chat any more: it is in the full log, so only the route is asked", async () => {
    const codex = chat({ harness: "codex", providerAccountId: undefined });
    const asked = engine(() => saved(codex.id));
    expect((await sessionSavedState(codex)).saved).toBe(true);
    expect(asked.map((request) => request.path)).toEqual(["/v1/memory/session/saved-state"]);
  });

  it("sends no wsession- messages for a Claude chat on any account: the desktop's log reaches memory, so only the route is asked", async () => {
    for (const providerAccountId of [undefined, "work"]) {
      const claude = chat({ harness: "claude", providerAccountId });
      const asked = engine(() => saved(claude.id));
      await sessionSavedState(claude);
      expect(asked.map((request) => request.path)).toEqual(["/v1/memory/session/saved-state"]);
    }
  });

  it("does not ask the route when the save itself failed", async () => {
    const unlisted = chat();
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        asked.push(new URL(String(url)).pathname);
        return new Response("{}", { status: 500 });
      }),
    );
    expect((await sessionSavedState(unlisted)).saved).toBe(false);
    expect(asked).toEqual(["/v1/memory/messages/batch"]);
  });

  it("is not saved on an error answer, a missing route (404), or an unreachable engine", async () => {
    const claude = () => chat({ harness: "claude", providerAccountId: undefined });
    for (const status of [404, 500]) {
      engine(() => new Response("{}", { status }));
      const answer = await sessionSavedState(claude());
      expect(answer.saved).toBe(false);
      expect(answer.saved === false && answer.reason).toContain(String(status));
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    expect((await sessionSavedState(claude())).saved).toBe(false);
  });

  it("is not saved when the engine stalls past the bound, and never hangs", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          }),
      ),
    );
    const pending = sessionSavedState(chat({ harness: "claude", providerAccountId: undefined }), 2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    const answer = await pending;
    expect(answer.saved).toBe(false);
    expect(answer.saved === false && answer.reason).toContain("didn't answer within 2 s");
  });
});
