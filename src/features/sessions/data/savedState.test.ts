import { afterEach, describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "../model/session";
import { parseSavedState, savedStateRequest, sessionSavedState } from "./savedState";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

let counter = 0;
function chat(over: Partial<Session> = {}): Session {
  counter += 1;
  return {
    ...newSession("codex", "/work/app"),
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
  it("names this chat's own ids only, never the ids a memory link lists, and no user_id", () => {
    const body = savedStateRequest(chat({ id: "w1", harness: "claude", providerSessionId: "claude-7" }));
    expect(body).toEqual({ sessions: [{ id: "w1", engine_ids: ["wsession-w1", "claude-7"], transcript_ids: ["claude-7"] }] });
    expect(JSON.stringify(body)).not.toContain("user_id");
    expect(JSON.stringify(body)).not.toContain("other-chat-1");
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
  it("is not saved with the engine's reason in plain words", () => {
    expect(parseSavedState({ sessions: [{ id: "a", saved: false, reason: "Tool records are still being read." }] }, "a")).toEqual({
      saved: false,
      reason: "Tool records are still being read.",
    });
  });
  it("is not saved when the answer is unclear: another chat, no verdict, missing numbers, an unknown file state", () => {
    for (const body of [
      {},
      null,
      { sessions: [{ id: "other", saved: true, messages: 1, tool_records: 1, claude_file: "present" }] },
      { sessions: [{ id: "a", saved: "yes" }] },
      { sessions: [{ id: "a", saved: "true", messages: 1, tool_records: 1, claude_file: "present" }] },
      { sessions: [{ id: "a", saved: 1, messages: 1, tool_records: 1, claude_file: "present" }] },
      { sessions: [{ id: "a", saved: true, messages: 1, claude_file: "present" }] },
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

  it("sends a chat memory cannot read from a file first, then asks the route", async () => {
    const codex = chat();
    const asked = engine(() => saved(codex.id));
    expect((await sessionSavedState(codex)).saved).toBe(true);
    expect(asked.map((request) => request.path)).toEqual(["/v1/memory/messages/batch", "/v1/memory/session/saved-state"]);
  });

  it("sends a Claude chat on a named account itself too", async () => {
    const named = chat({ harness: "claude", providerAccountId: "work" });
    const asked = engine(() => saved(named.id));
    await sessionSavedState(named);
    expect(asked.map((request) => request.path)).toEqual(["/v1/memory/messages/batch", "/v1/memory/session/saved-state"]);
  });

  it("does not ask the route when the save itself failed", async () => {
    const codex = chat();
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        asked.push(new URL(String(url)).pathname);
        return new Response("{}", { status: 500 });
      }),
    );
    expect((await sessionSavedState(codex)).saved).toBe(false);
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
