// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptPart, SendTurnInput } from "../../core/types";

/*
 * Antigravity through the `agy` CLI with the process faked: what a chat asks the desktop to log
 * when it starts the process, and who wrote the text it writes to it. The process runs under a
 * generation key (`<session>#agy<n>`), so the log is told the Watchman session. The log itself
 * is written in Rust where the output is read (`src-tauri/src/session_events_agy.rs`).
 */

type Options = { eventLog?: { agent: string; sessionId?: string; providerSessionId?: string } } | undefined;

const child = vi.hoisted(() => ({
  spawns: [] as { id: string; args: string[]; options: unknown }[],
  writes: [] as { id: string; line: string; origin: unknown }[],
  lines: new Map<string, (line: string) => void>(),
}));

vi.mock("../../core/child", () => ({
  resolveAgyCliBinary: async () => ({ path: "C:\\agy\\agy.exe" }),
  spawnChild: async (id: string, _command: string, args: string[], _cwd: string, _account: unknown, _provider: unknown, options?: unknown) => {
    child.spawns.push({ id, args, options });
  },
  writeChild: async (id: string, line: string, origin?: unknown) => {
    child.writes.push({ id, line, origin });
  },
  killChild: async () => undefined,
  watchChild: (id: string, onLine: (line: string) => void) => {
    child.lines.set(id, onLine);
  },
  unwatchChild: (id: string) => {
    child.lines.delete(id);
  },
}));

const { bindAgyCliSession, compactAgyCliContext, forgetAgyCliSession, sendAgyCliTurn } = await import("./antigravityCli");

const CONV = "a75f353c-901a-49bc-86f6-2b6e9f52eeb2";
const RESULT = JSON.stringify({ event: "result", result: { conversation_id: CONV, status: "SUCCESS", response: "pong\n" } });

let counter = 0;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const lastSpawn = () => child.spawns[child.spawns.length - 1];
const options = () => lastSpawn().options as Options;

function input(sessionId: string, over: Partial<SendTurnInput> = {}): SendTurnInput {
  return {
    sessionId,
    cwd: "D:\\proj",
    model: "antigravity:test-model",
    // The quietest mode the CLI backend runs in.
    runtimeMode: "auto-accept-edits",
    text: "ping",
    onEvent: () => undefined,
    ...over,
  };
}

/** Lets the process answer the turn so the send settles. */
const finish = () => child.lines.get(lastSpawn().id)?.(RESULT);

beforeEach(() => {
  child.spawns.length = 0;
  child.writes.length = 0;
  child.lines.clear();
});

describe("a chat's agy process is logged", () => {
  /**
   * The conversation id is learned from the process's first line, so only a resumed
   * conversation is named at the start; the Watchman session is always named.
   * FAILS if the chat's spawn does not ask for the log, names another agent, or claims a
   * conversation it cannot know yet.
   */
  it("asks the desktop to log the stream under the Watchman session", async () => {
    const sessionId = `agy-log-${++counter}`;
    const turn = sendAgyCliTurn(input(sessionId));
    await settle();
    expect(options()?.eventLog).toEqual({ agent: "antigravity", sessionId });
    expect(lastSpawn().id).toMatch(new RegExp(`^${sessionId}#agy\\d+$`));
    finish();
    await turn;
    await forgetAgyCliSession(sessionId);

    const resumedId = `agy-log-${++counter}`;
    bindAgyCliSession(resumedId, CONV);
    const resumed = sendAgyCliTurn(input(resumedId));
    await settle();
    expect(options()?.eventLog).toEqual({ agent: "antigravity", sessionId: resumedId, providerSessionId: CONV });
    finish();
    await resumed;
    await forgetAgyCliSession(resumedId);
  });

  /**
   * The desktop logs the text as the owner's only on the strength of this mark; the /compact
   * Watchman sends itself is its own.
   * FAILS if the parts do not reach the write, an unmarked turn carries any, or the compaction
   * is not marked as Watchman's.
   */
  it("sends who wrote the text with the write", async () => {
    const sessionId = `agy-log-${++counter}`;
    const parts: PromptPart[] = [
      { origin: "automated:memory_packet", text: "<memory>x</memory>\n\n" },
      { origin: "owner", text: "ping" },
    ];
    const marked = sendAgyCliTurn(input(sessionId, { promptParts: parts }));
    await settle();
    expect(child.writes.at(-1)?.origin).toEqual(parts);
    finish();
    await marked;

    const unmarked = sendAgyCliTurn(input(sessionId, { text: "again" }));
    await settle();
    expect(child.writes.at(-1)?.origin).toBeUndefined();
    finish();
    await unmarked;

    const compaction = compactAgyCliContext(input(sessionId));
    await settle();
    expect(JSON.parse(child.writes.at(-1)!.line)).toEqual({ event: "user", message: { content: "/compact" } });
    expect(child.writes.at(-1)?.origin).toEqual([{ origin: "automated:compaction" }]);
    finish();
    await compaction;
    await forgetAgyCliSession(sessionId);
  });
});
