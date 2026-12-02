// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { newSession, type Block, type HarnessId, type Session } from "./session";
import { isFiller, isMeta, SAVE_CHUNK, SAVE_CHUNK_CHARS, saveSessionToMemory, unsentBlocks, worthSaving } from "./sessionSaver";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

let counter = 0;
/** A made-up agent that is not in the full log, so Watchman's own saving is what these tests exercise. */
const UNLISTED = "unlisted-agent" as string as HarnessId;

/** A chat of an agent outside the full log with a fresh id, so what was sent never carries between tests. */
function chat(blocks: Block[], over: Partial<Session> = {}): Session {
  counter += 1;
  return { ...newSession("codex", "/work/app"), harness: UNLISTED, id: `chat-${counter}`, blocks, ...over };
}

const user = (id: string, text: string, over: Partial<Block> = {}): Block => ({ id, role: "user", text, ...over });
const assistant = (id: string, text: string, over: Partial<Block> = {}): Block => ({ id, role: "assistant", text, ...over });

type Asked = { url: string; method?: string; body: Record<string, unknown> };

/** An engine taking batches: `answer` is called per request, in order, with its 1-based number. */
function engine(answer: (n: number, body: Asked["body"]) => Response | Promise<Response> = () => ok()) {
  const asked: Asked[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Asked["body"];
      asked.push({ url: String(url), method: init?.method, body });
      return answer(asked.length, body);
    }),
  );
  return asked;
}
const ok = () => new Response(JSON.stringify({ ingested: 1, embedded: true }), { status: 200 });

describe("isMeta and isFiller: the engine's own lists", () => {
  it("meta: command lines, local commands, shell lines and the interrupt marker, after leading space", () => {
    for (const text of [
      "<command-name>/clear</command-name>",
      "  <local-command-stdout>x</local-command-stdout>",
      "<bash-input>ls</bash-input>",
      "[Request interrupted by user]",
      "[Request interrupted by user for tool use]",
      "<task-notification><task-id>1</task-id></task-notification>",
    ]) {
      expect(isMeta(text), text).toBe(true);
    }
    for (const text of ["use the <command-line> flag", "Request interrupted", "[Request interrupted] by me", "hello"]) {
      expect(isMeta(text), text).toBe(false);
    }
  });

  it("filler: the engine's words, trimmed, without trailing . or !, in any ASCII case", () => {
    for (const text of ["ok", "OK.", " Okay!! ", "k", "yes", "y", "yep", "yeah", "no", "n", "continue", "go", "go on", "Do it", "next", "sure", "thanks", "ty", "done.", "same"]) {
      expect(isFiller(text), text).toBe(true);
    }
    for (const text of ["ok now fix the reranker", "okay?", "go on, then", "yes please", "", "continue.x"]) {
      expect(isFiller(text), text).toBe(false);
    }
  });

  it("filler is ASCII-only, as the engine's is: the Kelvin sign is not a k", () => {
    expect(isFiller("K")).toBe(false);
  });
});

describe("worthSaving: what is kept", () => {
  it("keeps the owner's words and the assistant's text, including a message typed while the agent worked", () => {
    expect(worthSaving(user("u1", "Fix the login"))).toBe(true);
    expect(worthSaving(assistant("a1", "Done: fixed it."))).toBe(true);
    expect(worthSaving(user("u2", "also check the tests", { sentAt: 5 }))).toBe(true);
  });

  it("never keeps tool, reasoning, approval, tasks, plan, system or handoff blocks", () => {
    for (const role of ["tool", "reasoning", "approval", "tasks", "plan", "system", "handoff", "image"] as const) {
      expect(worthSaving({ id: "x", role, text: "something" }), role).toBe(false);
    }
  });

  it("never keeps a draft, an empty text, a reply still streaming, or a turn the app wrote itself", () => {
    expect(worthSaving(user("d", "typed", { draft: true }))).toBe(false);
    expect(worthSaving(user("e", "   \n"))).toBe(false);
    expect(worthSaving(assistant("s", "half a sen", { streaming: true }))).toBe(false);
    expect(worthSaving(user("i", "continue the plan please", { internal: true }))).toBe(false);
  });

  it("drops meta and filler from the owner's turns only", () => {
    expect(worthSaving(user("m", "<command-name>/x</command-name>"))).toBe(false);
    expect(worthSaving(user("f", "ok"))).toBe(false);
    expect(worthSaving(user("t", "<task-notification>x"))).toBe(false);
    expect(worthSaving(assistant("a", "Done."))).toBe(true);
  });

  it("unsentBlocks leaves out what was sent, keeping order", () => {
    const session = chat([user("u1", "one"), assistant("a1", "two"), user("u2", "three")]);
    expect(unsentBlocks(session, new Set(["a1"])).map((block) => block.id)).toEqual(["u1", "u2"]);
  });
});

describe("saveSessionToMemory: the request", () => {
  it("is one POST to the batch route, under the chat's own conversation, with stable ids and no user_id", async () => {
    const asked = engine();
    const session = chat([user("u1", "Fix the login"), assistant("a1", "Fixed.")]);
    expect(await saveSessionToMemory(session)).toEqual({ saved: true, sent: 2 });
    expect(asked).toHaveLength(1);
    expect(asked[0].url).toMatch(/\/v1\/memory\/messages\/batch$/);
    expect(asked[0].method).toBe("POST");
    const { body } = asked[0];
    expect(body.conv_id).toBe(`wsession-${session.id}`);
    expect(JSON.stringify(body)).not.toContain("user_id");
    expect(body.messages).toMatchObject([
      { role: "user", content: "Fix the login", client_msg_id: `wsession-${session.id}:u1` },
      { role: "assistant", content: "Fixed.", client_msg_id: `wsession-${session.id}:a1` },
    ]);
  });

  it("places a chat with no memory link by its folder, and a linked one by its project", async () => {
    const asked = engine();
    await saveSessionToMemory(chat([user("u1", "hello there")]));
    await saveSessionToMemory(
      chat([user("u1", "hello again")], { memoryLink: { project: "proj-w", topics: [], sessions: [], at: 1 } }),
    );
    expect(asked[0].body).toMatchObject({ cwd: "/work/app" });
    expect(asked[0].body).not.toHaveProperty("space");
    expect(asked[1].body).toMatchObject({ space: "proj-w" });
    expect(asked[1].body).not.toHaveProperty("cwd");
  });

  it("sends in chunks of 25", async () => {
    const asked = engine();
    const blocks = Array.from({ length: 60 }, (_, i) => user(`u${i}`, `message ${i}`));
    expect(await saveSessionToMemory(chat(blocks))).toEqual({ saved: true, sent: 60 });
    expect(SAVE_CHUNK).toBe(25);
    expect(asked.map((request) => (request.body.messages as unknown[]).length)).toEqual([25, 25, 10]);
  });

  it("sends nothing when there is nothing worth saving, and nothing twice", async () => {
    const asked = engine();
    const session = chat([user("u1", "ok"), { id: "t1", role: "tool", text: "ls" }]);
    expect(await saveSessionToMemory(session)).toEqual({ saved: true, sent: 0 });
    const real = chat([user("u1", "Fix it")]);
    await saveSessionToMemory(real);
    await saveSessionToMemory(real);
    expect(asked).toHaveLength(1);
  });

  it("sends only the new blocks after a later turn", async () => {
    const asked = engine();
    const first = chat([user("u1", "Fix it"), assistant("a1", "Fixed.")]);
    await saveSessionToMemory(first);
    await saveSessionToMemory({ ...first, blocks: [...first.blocks, user("u2", "now the tests")] });
    expect((asked[1].body.messages as { content: string }[]).map((m) => m.content)).toEqual(["now the tests"]);
  });
});

describe("saveSessionToMemory: the gate's answer", () => {
  it("is saved only when every chunk was accepted", async () => {
    engine();
    expect((await saveSessionToMemory(chat([user("u1", "Fix it")]))).saved).toBe(true);
  });

  it("is not saved, and the failed chunk goes again next time, when the engine refuses a chunk", async () => {
    const asked = engine((n) => (n === 2 ? new Response("{}", { status: 500 }) : ok()));
    const blocks = Array.from({ length: 30 }, (_, i) => user(`u${i}`, `message ${i}`));
    const session = chat(blocks);
    const first = await saveSessionToMemory(session);
    expect(first.saved).toBe(false);
    expect(first.saved === false && first.reason).toContain("500");
    // Chunk 1 (25) was accepted and stays sent; only the failed 5 are sent again.
    const retry = await saveSessionToMemory(session);
    expect(retry).toEqual({ saved: true, sent: 5 });
    expect((asked.at(-1)?.body.messages as unknown[]).length).toBe(5);
  });

  it("is not saved when the engine cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const answer = await saveSessionToMemory(chat([user("u1", "Fix it")]));
    expect(answer.saved).toBe(false);
    expect(answer.saved === false && answer.reason).toContain("Failed to fetch");
  });

  it("is not saved when the answer is not the engine's batch answer", async () => {
    engine(() => new Response(JSON.stringify({ hello: "world" }), { status: 200 }));
    expect((await saveSessionToMemory(chat([user("u1", "Fix it")]))).saved).toBe(false);
  });

  it("is not saved when a chunk stalls past the bound, and never hangs", async () => {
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
    const pending = saveSessionToMemory(chat([user("u1", "Fix it")]), 2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    const answer = await pending;
    expect(answer.saved).toBe(false);
    expect(answer.saved === false && answer.reason).toContain("didn't answer within 2 s");
  });

  it("posts no wsession- messages for an agent in the full log, on any account: saved, with no engine call at all", async () => {
    const asked = engine(() => new Response("{}", { status: 500 }));
    for (const providerAccountId of [undefined, "work"]) {
      const answer = await saveSessionToMemory(chat([user("u1", "Fix it")], { harness: "claude", providerAccountId }));
      expect(answer).toEqual({ saved: true, sent: 0 });
    }
    expect(asked).toHaveLength(0);
  });

  it("still posts the chat of an agent that is not in the full log", async () => {
    const asked = engine();
    const answer = await saveSessionToMemory(chat([user("u1", "Fix it")], { harness: UNLISTED }));
    expect(answer).toEqual({ saved: true, sent: 1 });
    expect(asked).toHaveLength(1);
    expect(asked[0].url).toContain("/v1/memory/messages/batch");
    expect(String(asked[0].body.conv_id)).toMatch(/^wsession-/);
  });

  it("posts no wsession- messages for a Codex chat any more: it is in the full log, saved with no engine call", async () => {
    const asked = engine(() => new Response("{}", { status: 500 }));
    for (const providerAccountId of [undefined, "work"]) {
      const answer = await saveSessionToMemory(chat([user("u1", "Fix it")], { harness: "codex", providerAccountId }));
      expect(answer).toEqual({ saved: true, sent: 0 });
    }
    expect(asked).toHaveLength(0);
  });

  it("is not saved when only part of the chat is loaded", async () => {
    const asked = engine();
    const answer = await saveSessionToMemory(chat([user("u1", "Fix it")], { olderBlocks: 40 }));
    expect(answer.saved).toBe(false);
    expect(asked).toHaveLength(0);
  });

  it("saves an orchestration worker's chat to memory so sub-agent work is captured", async () => {
    const asked = engine();
    expect(await saveSessionToMemory(chat([user("u1", "Fix it")], { id: "worker-1", orchestrationLeadId: "lead" }))).toEqual({ saved: true, sent: 1 });
    expect(asked).toHaveLength(1);
  });

  it("keeps every request under the engine's body limit: chunks are cut by size as well as by count", async () => {
    const asked = engine();
    const big = "x".repeat(SAVE_CHUNK_CHARS - 10);
    const blocks = [user("u1", big), assistant("a1", big), user("u2", "short")];
    expect(await saveSessionToMemory(chat(blocks))).toEqual({ saved: true, sent: 3 });
    expect(asked.length).toBeGreaterThan(1);
    for (const request of asked) {
      const chars = (request.body.messages as { content: string }[]).reduce((sum, m) => sum + m.content.length, 0);
      expect(chars).toBeLessThanOrEqual(SAVE_CHUNK_CHARS);
    }
  });

  it("a single block over the limit is sent in pieces with their own ids, so one huge reply never blocks a chat", async () => {
    const asked = engine();
    const huge = "y".repeat(SAVE_CHUNK_CHARS * 2 + 5);
    const session = chat([assistant("a1", huge)]);
    expect(await saveSessionToMemory(session)).toEqual({ saved: true, sent: 1 });
    const messages = asked.flatMap((request) => request.body.messages as { content: string; client_msg_id: string }[]);
    expect(messages.map((m) => m.client_msg_id)).toEqual([
      `wsession-${session.id}:a1~1`,
      `wsession-${session.id}:a1~2`,
      `wsession-${session.id}:a1~3`,
    ]);
    expect(messages.map((m) => m.content).join("")).toBe(huge);
  });

  it("a block cut in pieces is not marked sent until its last piece is accepted, then goes again whole", async () => {
    const asked = engine((n) => (n === 2 ? new Response("{}", { status: 413 }) : ok()));
    const session = chat([assistant("a1", "z".repeat(SAVE_CHUNK_CHARS + 1))]);
    expect((await saveSessionToMemory(session)).saved).toBe(false);
    expect(await saveSessionToMemory(session)).toEqual({ saved: true, sent: 1 });
    expect(asked).toHaveLength(4);
  });

  it("two saves at once send a block once", async () => {
    const asked = engine();
    const session = chat([user("u1", "Fix it")]);
    await Promise.all([saveSessionToMemory(session), saveSessionToMemory(session)]);
    expect(asked).toHaveLength(1);
  });
});
