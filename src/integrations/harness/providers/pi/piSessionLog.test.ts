// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent, PromptPart, SendTurnInput } from "../../core/types";

/*
 * Pi and Omp (one protocol, two agent names) through their real provider modules with the child
 * faked: what a chat asks the desktop to log when it starts the agent, and who wrote the prompt
 * and who decided the answers it sends. The log itself is written in Rust where the output is
 * read (`src-tauri/src/session_events_pi.rs`).
 */

const transport = vi.hoisted(() => ({
  watchers: new Map<string, (line: string) => void>(),
  writeChild: vi.fn(),
  spawnChild: vi.fn(),
}));

vi.mock("../../core/child", () => ({
  resolveOmpBinary: async () => ({ path: "/fake/omp" }),
  resolvePiBinary: async () => ({ path: "/fake/pi" }),
  acquireHarnessBridge: async () => () => undefined,
  spawnChild: transport.spawnChild,
  killChild: async () => undefined,
  unwatchChild: (id: string) => transport.watchers.delete(id),
  watchChild: (id: string, onLine: (line: string) => void) => transport.watchers.set(id, onLine),
  writeChild: transport.writeChild,
}));

import { forgetOmpSession, respondOmpApproval, sendOmpTurn } from "../omp/omp";
import { forgetPiSession, respondPiApproval, sendPiTurn } from "./pi";

const flavors = [
  { id: "pi", send: sendPiTurn, respond: respondPiApproval, forget: forgetPiSession },
  { id: "omp", send: sendOmpTurn, respond: respondOmpApproval, forget: forgetOmpSession },
] as const;

const frame = (sessionId: string, value: Record<string, unknown>) =>
  transport.watchers.get(sessionId)?.(JSON.stringify(value));

/** Every write: its command, the origin it carried (if any) and how many arguments it had. */
const written = () =>
  transport.writeChild.mock.calls.map((call) => ({
    command: JSON.parse(call[1] as string) as Record<string, unknown>,
    origin: call[2] as unknown,
    args: call.length,
  }));

beforeEach(() => {
  transport.spawnChild.mockReset();
  transport.spawnChild.mockResolvedValue(undefined);
  transport.writeChild.mockReset();
  // Answers every command at once, as a quick agent does, except the prompt, which stays open.
  transport.writeChild.mockImplementation(async (sessionId: string, line: string) => {
    const command = JSON.parse(line) as Record<string, unknown>;
    if (command.type === "prompt" || command.type === "extension_ui_response") return;
    frame(sessionId, {
      type: "response",
      id: command.id,
      command: command.type,
      success: true,
      data: command.type === "get_state" ? { sessionId: "provider-session" } : {},
    });
  });
});

describe.each(flavors)("$id in a chat", (flavor) => {
  const sessionId = `${flavor.id}-log`;
  let events: HarnessEvent[];

  afterEach(async () => {
    await flavor.forget(sessionId);
  });

  async function startTurn(promptParts?: PromptPart[]) {
    events = [];
    const input: SendTurnInput = {
      sessionId,
      cwd: "/repo",
      model: `${flavor.id}:default`,
      runtimeMode: "supervised",
      text: "fix the build",
      ...(promptParts ? { promptParts } : {}),
      onEvent: (event) => events.push(event),
    };
    const turn = flavor.send(input);
    void turn.catch(() => undefined);
    await vi.waitFor(() => expect(written().some((w) => w.command.type === "prompt")).toBe(true));
    // Wrapped: an async function that returned the turn's own promise would wait for the turn to
    // end, which needs a line the test has not yet sent.
    return { turn };
  }

  /**
   * The chat's agent is logged under its own name, pi or omp, where the desktop reads its
   * output.
   * FAILS if the chat's spawn does not ask for the log, or names the other agent.
   */
  it("asks the desktop to log the stream when the chat starts it", async () => {
    await startTurn();

    expect(transport.spawnChild).toHaveBeenCalledTimes(1);
    const options = transport.spawnChild.mock.calls[0][6] as { eventLog?: unknown };
    expect(options.eventLog).toEqual({ agent: flavor.id });
  });

  /**
   * The desktop logs the prompt as the owner's only on the strength of this mark.
   * FAILS if the parts do not reach the prompt's write, or an unmarked turn carries any.
   */
  it("sends who wrote the prompt with the prompt", async () => {
    const parts: PromptPart[] = [
      { origin: "automated:memory_packet", text: "<memory>x</memory>\n\n" },
      { origin: "owner", text: "fix the build" },
    ];
    await startTurn(parts);
    expect(written().find((w) => w.command.type === "prompt")?.origin).toEqual(parts);

    await flavor.forget(sessionId);
    transport.writeChild.mockClear();
    await startTurn();
    expect(written().find((w) => w.command.type === "prompt")?.args).toBe(2);
  });

  /**
   * The proxy answers as the owner and memory keeps both; the log tells them apart by this mark.
   * FAILS if the answer is written without who gave it, or with the other one.
   */
  it.each([["owner"], ["proxy"], [undefined]] as const)("sends who decided a confirmation with the answer (%s)", async (who) => {
    await startTurn();
    frame(sessionId, { type: "extension_ui_request", id: "ui_1", method: "confirm", title: "Run it?", message: "rm -rf build" });
    await vi.waitFor(() => expect(events.some((event) => event.type === "approval.requested")).toBe(true));
    const asked = events.find((event) => event.type === "approval.requested") as { requestId: number };

    flavor.respond(sessionId, asked.requestId, "allow", who);
    await vi.waitFor(() => expect(written().some((w) => w.command.type === "extension_ui_response")).toBe(true));

    const answer = written().find((w) => w.command.type === "extension_ui_response")!;
    expect(answer.command).toMatchObject({ id: "ui_1", confirmed: true });
    expect(answer.origin).toEqual(who ? [{ origin: who }] : undefined);
  });
});
