// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent, PromptPart, SendTurnInput } from "../core/types";

/*
 * Every agent that speaks ACP (Cursor, Grok, Hermes, Incode, Fx, Antigravity's server) through
 * its real provider module with the child process faked: what each asks the desktop to log when
 * a chat starts it, and who wrote the prompt and who decided the answer that it sends. The log
 * itself is written in Rust where the output is read (`src-tauri/src/session_events_acp.rs`).
 */

type Spawn = {
  id: string;
  options?: { eventLog?: { agent: string; sessionId?: string; providerSessionId?: string } };
};
type Write = { id: string; message: Record<string, unknown>; origin: unknown; args: number };

const kit = vi.hoisted(() => ({
  spawns: [] as unknown[],
  writes: [] as unknown[],
  listeners: new Map<string, (line: string) => void>(),
  /** While set, the answer to session/prompt is held back so the turn stays open. */
  holdPrompt: false,
}));

vi.mock("../core/child", () => {
  const fake = (name: string) => async () => ({ path: `/fake/${name}`, args: [] as string[] });
  return {
    resolveCursorBinary: fake("cursor"),
    resolveGrokBinary: fake("grok"),
    resolveHermesBinary: fake("hermes"),
    resolveIncodeBinary: fake("incode"),
    resolveFxBinary: fake("fx"),
    resolveAntigravityBinary: fake("agy"),
    spawnChild: async (id: string, _path: string, _args: string[], _cwd: string, _account: unknown, _provider: unknown, options?: unknown) => {
      kit.spawns.push({ id, options });
    },
    killChild: async (id: string) => {
      kit.listeners.delete(id);
    },
    unwatchChild: (id: string) => {
      kit.listeners.delete(id);
    },
    watchChild: (id: string, onLine: (line: string) => void) => {
      kit.listeners.set(id, onLine);
    },
    writeChild: async (id: string, line: string, ...rest: unknown[]) => {
      const message = JSON.parse(line) as Record<string, unknown>;
      kit.writes.push({ id, message, origin: rest[0], args: rest.length + 2 });
      if (typeof message.method !== "string" || message.id == null) return;
      if (message.method === "session/prompt" && kit.holdPrompt) return;
      const result =
        message.method === "session/new"
          ? { sessionId: "acp_1", configOptions: [] }
          : message.method === "session/prompt"
            ? { stopReason: "end_turn" }
            : {};
      queueMicrotask(() =>
        kit.listeners.get(id)?.(JSON.stringify({ jsonrpc: "2.0", id: message.id, result })),
      );
    },
  };
});

// Cursor reads its own store to enrich tool calls, which a fake child has none of.
vi.mock("./cursor/cursorStore", () => ({
  readStoredCursorToolCalls: async () => [],
  readStoredCursorSubagentRuns: async () => [],
}));

const cursor = await import("./cursor/cursor");
const grok = await import("./grok/grok");
const hermes = await import("./hermes/hermes");
const incode = await import("./incode/incode");
const fx = await import("./fx/fx");
const antigravity = await import("./antigravity/antigravity");

const spawns = () => kit.spawns as Spawn[];
const writes = () => kit.writes as Write[];

type Provider = {
  id: string;
  send: (input: SendTurnInput) => Promise<void>;
  respond: (sessionId: string, requestId: number, decision: "allow" | "deny", decidedBy?: "owner" | "proxy") => void;
  stop: (sessionId: string) => Promise<void>;
  /** False for an agent that never asks, so there is no answer to mark. */
  asks: boolean;
};

const providers: Provider[] = [
  { id: "cursor", send: cursor.sendCursorTurn, respond: cursor.respondCursorApproval, stop: cursor.stopCursorSession, asks: true },
  { id: "grok", send: grok.sendGrokTurn, respond: grok.respondGrokApproval, stop: grok.stopGrokSession, asks: true },
  { id: "hermes", send: hermes.sendHermesTurn, respond: hermes.respondHermesApproval, stop: hermes.stopHermesSession, asks: true },
  { id: "incode", send: incode.sendIncodeTurn, respond: incode.respondIncodeApproval, stop: incode.stopIncodeSession, asks: true },
  { id: "fx", send: fx.sendFxTurn, respond: fx.respondFxApproval, stop: fx.stopFxSession, asks: false },
  { id: "antigravity", send: antigravity.sendAntigravityTurn, respond: antigravity.respondAntigravityApproval, stop: antigravity.stopAntigravitySession, asks: true },
];

let counter = 0;
function turnInput(provider: Provider, sessionId: string, events: HarnessEvent[], promptParts?: PromptPart[]): SendTurnInput {
  return {
    sessionId,
    cwd: "/repo",
    model: `${provider.id}:test-model`,
    modelSettings: {},
    runtimeMode: "supervised",
    text: "fix the build",
    attachments: [],
    ...(promptParts ? { promptParts } : {}),
    onEvent: (event) => events.push(event),
  };
}

const waitFor = async (predicate: () => boolean, label: string) => {
  for (let i = 0; i < 400; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}; writes=${JSON.stringify(writes().map((w) => w.message.method ?? w.message.id))}`);
};

const promptWrite = () => writes().find((write) => write.message.method === "session/prompt");

beforeEach(() => {
  kit.spawns.length = 0;
  kit.writes.length = 0;
  kit.listeners.clear();
  kit.holdPrompt = false;
});

describe.each(providers)("$id in a chat", (provider) => {
  let sessionId: string;
  beforeEach(() => {
    sessionId = `acp-log-${provider.id}-${++counter}`;
  });
  afterEach(async () => {
    kit.holdPrompt = false;
    await provider.stop(sessionId);
  });

  /**
   * The chat's agent is logged by name where the desktop reads its output; Antigravity's
   * process runs under a generation key, so it also names the Watchman session.
   * FAILS if the chat's spawn does not ask for the log, names another agent, or claims a
   * session id it cannot know yet.
   */
  it("asks the desktop to log the stream when the chat starts it", async () => {
    await provider.send(turnInput(provider, sessionId, []));

    expect(spawns()).toHaveLength(1);
    const eventLog = spawns()[0].options?.eventLog;
    expect(eventLog?.agent).toBe(provider.id);
    expect(eventLog?.providerSessionId).toBeUndefined();
    expect(eventLog?.sessionId).toBe(provider.id === "antigravity" ? sessionId : undefined);
  });

  /**
   * The desktop logs the prompt as the owner's only on the strength of this mark.
   * FAILS if the parts do not reach the write of the prompt, or an unmarked turn carries any.
   */
  it("sends who wrote the prompt with the prompt", async () => {
    const parts: PromptPart[] = [
      { origin: "automated:memory_packet", text: "<memory>x</memory>\n\n" },
      { origin: "owner", text: "fix the build" },
    ];
    await provider.send(turnInput(provider, sessionId, [], parts));
    expect(promptWrite()?.origin).toEqual(parts);

    kit.writes.length = 0;
    await provider.send(turnInput(provider, sessionId, []));
    expect(promptWrite()?.args).toBe(2);
  });

  /**
   * The proxy answers as the owner and memory keeps both; the log tells them apart by this mark.
   * FAILS if the answer is written without who gave it, or with the other one.
   */
  // An agent that never asks (fx runs in a mode that approves for itself) has no answer to mark.
  if (provider.asks) {
    it.each([["owner"], ["proxy"], [undefined]] as const)(
      "sends who decided a permission with the answer (%s)",
      async (who) => {
        kit.holdPrompt = true;
        const events: HarnessEvent[] = [];
        const turn = provider.send(turnInput(provider, sessionId, events));
        await waitFor(() => !!promptWrite(), "the prompt");
        const feed = (message: Record<string, unknown>) => {
          const key = [...kit.listeners.keys()].find((name) => name.startsWith(sessionId))!;
          kit.listeners.get(key)?.(JSON.stringify({ jsonrpc: "2.0", ...message }));
        };

        feed({
          id: 100,
          method: "session/request_permission",
          params: {
            sessionId: "acp_1",
            toolCall: { toolCallId: "tool-1", title: "Run ls", kind: "execute", rawInput: { command: "ls" } },
            options: [
              { optionId: "allow-once", kind: "allow_once", name: "Allow" },
              { optionId: "reject-once", kind: "reject_once", name: "Reject" },
            ],
          },
        });
        await waitFor(() => events.some((event) => event.type === "approval.requested"), "the approval card");

        provider.respond(sessionId, 100, "allow", who);
        const answered = () =>
          writes().find((write) => write.message.id === 100 && "result" in write.message);
        await waitFor(() => answered() !== undefined, "the answer");
        expect(answered()!.origin).toEqual(who ? [{ origin: who }] : undefined);

        kit.holdPrompt = false;
        feed({ id: promptWrite()!.message.id, result: { stopReason: "end_turn" } });
        await turn;
      },
    );
  }
});
