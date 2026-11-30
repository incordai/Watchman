// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent, SendTurnInput } from "../../core/types";

const child = vi.hoisted(() => ({
  spawns: [] as {
    id: string;
    command: string;
    args: string[];
    cwd: string;
    account?: unknown;
    provider?: string;
    options?: { sandboxed?: boolean };
  }[],
  writes: [] as { id: string; line: string }[],
  kills: [] as string[],
  lines: new Map<string, (line: string) => void>(),
  exits: new Map<string, (code: number | null) => void>(),
  errs: new Map<string, (line: string) => void>(),
}));

vi.mock("../../core/child", () => ({
  resolveAgyCliBinary: async () => ({ path: "C:\\agy\\agy.exe" }),
  spawnChild: async (
    id: string,
    command: string,
    args: string[],
    cwd: string,
    account: unknown,
    provider?: string,
    options?: { sandboxed?: boolean },
  ) => {
    child.spawns.push({ id, command, args, cwd, account, provider, options });
  },
  writeChild: async (id: string, line: string) => {
    child.writes.push({ id, line });
  },
  killChild: async (id: string) => {
    child.kills.push(id);
  },
  watchChild: (
    id: string,
    onLine: (line: string) => void,
    onExit: (code: number | null) => void,
    onErr?: (line: string) => void,
  ) => {
    child.lines.set(id, onLine);
    child.exits.set(id, onExit);
    if (onErr) child.errs.set(id, onErr);
  },
  unwatchChild: (id: string) => {
    child.lines.delete(id);
    child.exits.delete(id);
    child.errs.delete(id);
  },
}));
vi.mock("../../../../shared/appLog", () => ({ appLog: vi.fn() }));
const pool = vi.hoisted(() => ({ available: false }));
vi.mock("../../core/sandboxPool", () => ({ sandboxPoolAvailable: async () => pool.available }));

const { bindAgyCliSession, cancelAgyCliTurn, compactAgyCliContext, forgetAgyCliSession, sendAgyCliTurn } =
  await import("./antigravityCli");
const { AGY_SLASH_REFUSAL } = await import("./antigravityCliProtocol");

const CONV = "a75f353c-901a-49bc-86f6-2b6e9f52eeb0";
const INIT = (id = CONV) =>
  JSON.stringify({ event: "init", conversation_id: id, init: { cwd: "D:\\proj", permission_mode: "request-review" } });
const DELTA = (text: string, id = CONV) =>
  JSON.stringify({ event: "step_update", step_update: { conversation_id: id, step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: text } });
const RESULT = (id = CONV) =>
  JSON.stringify({ event: "result", result: { conversation_id: id, status: "SUCCESS", response: "pong\n" } });

let seq = 0;
function session() {
  const events: HarnessEvent[] = [];
  const sessionId = `thread-${++seq}`;
  const input = (over: Partial<SendTurnInput> = {}): SendTurnInput => ({
    sessionId,
    cwd: "D:\\proj",
    model: "antigravity:gemini-3.8-flash-high",
    // The quietest mode the CLI backend runs in (see agyCliRefusal).
    runtimeMode: "auto-accept-edits",
    text: "ping",
    onEvent: (event) => events.push(event),
    ...over,
  });
  return { sessionId, events, input };
}

const lastSpawn = () => child.spawns[child.spawns.length - 1];
const feed = (...lines: string[]) => {
  const onLine = child.lines.get(lastSpawn().id);
  if (!onLine) throw new Error("no watched child");
  lines.forEach(onLine);
};
/** Lets the send reach its stdin write. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  child.spawns.length = 0;
  child.writes.length = 0;
  child.kills.length = 0;
  pool.available = false;
});

// The owner, 2026-11-25: agy workers edit inside our sandbox. A worker's working turn in Supervised or Auto, which agy
// cannot ask about, runs in the run pool (accept-edits, the spawn marked sandboxed so harness.rs wraps it in insbx);
// without the pool, or for the owner's own session, it stays refused.
describe("an orchestration worker's agy in the sandbox", () => {
  it("runs a worker's supervised or auto turn sandboxed, in accept-edits, when the pool is here", async () => {
    pool.available = true;
    for (const runtimeMode of ["supervised", "auto"] as const) {
      const { input } = session();
      const turn = sendAgyCliTurn(input({ runtimeMode, orchestrationWorker: true }));
      await settle();
      expect(lastSpawn().options?.sandboxed).toBe(true);
      expect(lastSpawn().command).toBe("C:\\agy\\agy.exe");
      expect(lastSpawn().args).toEqual(expect.arrayContaining(["--mode", "accept-edits"]));
      expect(lastSpawn().args).not.toContain("--dangerously-skip-permissions");
      feed(INIT(), RESULT());
      await turn;
    }
  });

  // SPEC CHANGED 2026-11-27 (the owner: "supervised is for the agents, not for me"): a worker without the pool is still
  // refused; the owner's own session never is (`never supervises the owner's own session` below).
  it("still refuses a worker without the pool", async () => {
    const { input } = session();
    await expect(sendAgyCliTurn(input({ runtimeMode: "supervised", orchestrationWorker: true }))).rejects.toThrow(
      "cannot ask before it edits",
    );
    expect(child.spawns).toHaveLength(0);
  });

  it("does not sandbox a worker whose mode needs no asking, or its plan turn", async () => {
    pool.available = true;
    const { input } = session();
    const turn = sendAgyCliTurn(input({ runtimeMode: "auto-accept-edits", orchestrationWorker: true }));
    await settle();
    expect(lastSpawn().options?.sandboxed).toBeFalsy();
    feed(INIT(), RESULT());
    await turn;
    const plan = session();
    const planned = sendAgyCliTurn(plan.input({ runtimeMode: "supervised", intent: "plan", orchestrationWorker: true }));
    await settle();
    expect(lastSpawn().options?.sandboxed).toBeFalsy();
    expect(lastSpawn().args).toEqual(expect.arrayContaining(["--mode", "plan", "--sandbox"]));
    feed(INIT(), RESULT());
    await planned;
  });

  it("compacts a sandboxed worker on its own sandboxed process, never respawning it outside", async () => {
    pool.available = true;
    const { input } = session();
    const turn = sendAgyCliTurn(input({ runtimeMode: "supervised", orchestrationWorker: true }));
    await settle();
    feed(INIT(), RESULT());
    await turn;
    const compaction = compactAgyCliContext(input({ runtimeMode: "supervised" }));
    await settle();
    feed(RESULT());
    await compaction;
    expect(child.spawns).toHaveLength(1);
    expect(child.kills).toHaveLength(0);
  });
});

describe("compacting Antigravity through the agy CLI", () => {
  // Measured on agy 1.5.4 (2026-11-10, .claude/temp/agy-compact-probe.mjs): `/compact` on the
  // stream-json session returns a result with an empty reply and the next turn carries on in the
  // same conversation. It is the one slash command Watchman sends; a typed one is still refused.
  it("sends /compact on the session's process and marks the context reading stale", async () => {
    const { events, input } = session();
    const compaction = compactAgyCliContext(input());
    await settle();
    expect(child.writes.map((write) => JSON.parse(write.line))).toEqual([
      { event: "user", message: { content: "/compact" } },
    ]);
    feed(INIT(), RESULT());
    await compaction;
    expect(events.at(-1)).toEqual({ type: "context", compacted: true });
    await expect(sendAgyCliTurn({ ...input(), text: "/compact" })).rejects.toThrow(AGY_SLASH_REFUSAL);
  });
});

describe("Antigravity through the agy CLI", () => {
  it("runs a turn on one long-lived agy process and binds its conversation", async () => {
    const { events, input } = session();
    const turn = sendAgyCliTurn(input());
    await settle();

    expect(lastSpawn()).toMatchObject({
      command: "C:\\agy\\agy.exe",
      cwd: "D:\\proj",
      provider: "agy",
      args: [
        "--input-format=stream-json",
        "--output-format=stream-json",
        "--add-dir",
        "D:\\proj",
        "--model",
        "gemini-3.8-flash-high",
        "--mode",
        "accept-edits",
      ],
    });
    expect(child.writes.map((write) => JSON.parse(write.line))).toEqual([
      { event: "user", message: { content: "ping" } },
    ]);
    feed(INIT(), DELTA("pong"), DELTA("\n"), RESULT());
    await turn;

    expect(events).toEqual([
      { type: "session.started" },
      { type: "session.providerBound", providerSessionId: CONV },
      { type: "message.delta", text: "pong" },
      { type: "message.delta", text: "\n" },
      { type: "message.completed" },
      { type: "reasoning.completed" },
    ]);

    // The same config keeps the same process.
    const second = sendAgyCliTurn(input({ text: "again" }));
    await settle();
    feed(RESULT());
    await second;
    expect(child.spawns).toHaveLength(1);
    expect(child.writes).toHaveLength(2);
  });

  it("respawns on a config change and continues the conversation", async () => {
    const { input } = session();
    const first = sendAgyCliTurn(input());
    await settle();
    feed(INIT(), RESULT());
    await first;
    const firstChild = lastSpawn().id;

    const second = sendAgyCliTurn(input({ model: "antigravity:gemini-3.8-flash-low", runtimeMode: "full-access" }));
    await settle();
    expect(child.kills).toContain(firstChild);
    expect(child.spawns).toHaveLength(2);
    expect(lastSpawn().args).toEqual([
      "--input-format=stream-json",
      "--output-format=stream-json",
      "--add-dir",
      "D:\\proj",
      "--model",
      "gemini-3.8-flash-low",
      "--dangerously-skip-permissions",
      "--conversation",
      CONV,
    ]);
    feed(INIT(), RESULT());
    await second;
  });

  it("passes providerAccountId to spawnChild and respawns fresh without old conversation on account switch", async () => {
    const { input } = session();
    const first = sendAgyCliTurn(input({ providerAccountId: "default" }));
    await settle();
    expect(lastSpawn().account).toEqual({ provider: "antigravity", id: "default" });
    feed(INIT(), RESULT());
    await first;
    const firstChild = lastSpawn().id;

    const second = sendAgyCliTurn(input({ providerAccountId: "account-work" }));
    await settle();
    expect(child.kills).toContain(firstChild);
    expect(lastSpawn().account).toEqual({ provider: "antigravity", id: "account-work" });
    expect(lastSpawn().args).not.toContain("--conversation");
    feed(INIT("cca10479-df7e-4834-a4f0-53c7eaaf6ffb"), RESULT("cca10479-df7e-4834-a4f0-53c7eaaf6ffb"));
    await second;
  });

  // SPEC CHANGED 2026-11-27 (the owner: "hi" was refused on a chat and the whiteboard; "supervised is for the agents,
  // not for me: it should always listen to me; with the orchestrator off it works the same as the CLI, I tell it what to
  // do and it does it"). The owner's own session (a plain session, the orchestrator's lead) is never refused in any mode:
  // agy runs as told, its edits accepted, outside the sandbox.
  it("never supervises the owner's own session: it runs in every mode, its edits accepted", async () => {
    pool.available = true;
    for (const runtimeMode of ["supervised", "auto"] as const) {
      const { input } = session();
      const turn = sendAgyCliTurn(input({ runtimeMode, text: "hi" }));
      await settle();
      expect(lastSpawn().args).toEqual(expect.arrayContaining(["--mode", "accept-edits"]));
      expect(lastSpawn().options?.sandboxed).toBeFalsy();
      feed(INIT(), RESULT());
      await turn;
    }
  });

  // The owner's Mac, 2026-11-25: the orchestrator's lead in a Supervised session (sent as a plan by useSubmitSession)
  // was still refused. A plan turn starts in every mode, in plan mode inside agy's sandbox, never with edit rights.
  it("starts the orchestrator's plan turn in a supervised or auto session, in plan mode in the sandbox", async () => {
    const { input } = session();
    for (const runtimeMode of ["supervised", "auto"] as const) {
      const turn = sendAgyCliTurn(input({ runtimeMode, intent: "plan" }));
      await settle();
      const args = lastSpawn().args;
      expect(args).toEqual(expect.arrayContaining(["--mode", "plan", "--sandbox"]));
      expect(args).not.toContain("--dangerously-skip-permissions");
      expect(args).not.toContain("accept-edits");
      feed(INIT(), RESULT());
      await turn;
    }
  });

  it("resumes a restored session from its bound conversation id", async () => {
    const { sessionId, events, input } = session();
    bindAgyCliSession(sessionId, CONV);
    const turn = sendAgyCliTurn(input());
    await settle();
    expect(lastSpawn().args.slice(-2)).toEqual(["--conversation", CONV]);
    feed(INIT(), RESULT());
    await turn;
    expect(events.filter((event) => event.type === "status")).toEqual([]);
  });

  it("says so when agy starts a new conversation instead of the bound one", async () => {
    const { sessionId, events, input } = session();
    bindAgyCliSession(sessionId, "00000000-0000-0000-0000-000000000000");
    const turn = sendAgyCliTurn(input());
    await settle();
    feed(INIT("cca10479-df7e-4834-a4f0-53c7eaaf6ffb"), RESULT("cca10479-df7e-4834-a4f0-53c7eaaf6ffb"));
    await turn;
    expect(events).toContainEqual({
      type: "session.providerBound",
      providerSessionId: "cca10479-df7e-4834-a4f0-53c7eaaf6ffb",
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "status" }));
  });

  it("ignores a flag-shaped bound id", async () => {
    const { sessionId, input } = session();
    bindAgyCliSession(sessionId, "--dangerously-skip-permissions");
    const turn = sendAgyCliTurn(input());
    await settle();
    expect(lastSpawn().args).not.toContain("--conversation");
    expect(lastSpawn().args).not.toContain("--dangerously-skip-permissions");
    feed(RESULT());
    await turn;
  });

  it("cancels by killing the process; the next turn resumes on a new one", async () => {
    const { sessionId, events, input } = session();
    const first = sendAgyCliTurn(input());
    await settle();
    feed(INIT(), DELTA("par"));
    const killed = lastSpawn().id;
    await cancelAgyCliTurn(sessionId);
    await first;
    expect(child.kills).toContain(killed);
    expect(events.some((event) => event.type === "session.ended" || event.type === "session.error")).toBe(false);

    const next = sendAgyCliTurn(input({ text: "go on" }));
    await settle();
    expect(lastSpawn().id).not.toBe(killed);
    expect(lastSpawn().args.slice(-2)).toEqual(["--conversation", CONV]);
    feed(RESULT());
    await next;
  });

  it("settles a turn whose process exits, with agy's last words", async () => {
    const { events, input } = session();
    const turn = sendAgyCliTurn(input());
    await settle();
    child.exits.get(lastSpawn().id)?.(1);
    await turn;
    expect(events.slice(-2)).toEqual([
      { type: "session.error", message: "Antigravity exited (1) before finishing the turn." },
      { type: "session.ended", code: 1 },
    ]);
  });

  it("reports agy's own turn error without hanging", async () => {
    const { events, input } = session();
    const turn = sendAgyCliTurn(input());
    await settle();
    feed(JSON.stringify({ event: "result", result: { conversation_id: "", status: "ERROR", error: "model x is not recognized\nAvailable models:" } }));
    await turn;
    expect(events).toContainEqual({ type: "session.error", message: "Antigravity: model x is not recognized" });
  });

  it("refuses a slash command before starting anything", async () => {
    const { input } = session();
    await expect(sendAgyCliTurn(input({ text: "/model" }))).rejects.toThrow(/slash commands/);
    expect(child.spawns).toHaveLength(0);
  });

  it("forgets the conversation with the session", async () => {
    const { sessionId, input } = session();
    bindAgyCliSession(sessionId, CONV);
    await forgetAgyCliSession(sessionId);
    const turn = sendAgyCliTurn(input());
    await settle();
    expect(lastSpawn().args).not.toContain("--conversation");
    feed(RESULT());
    await turn;
  });

  it("never kills a turn after 30 minutes while agy is still working", async () => {
    vi.useFakeTimers();
    try {
      const { events, input } = session();
      const turn = sendAgyCliTurn(input());
      await vi.advanceTimersByTimeAsync(0);
      feed(INIT(), DELTA("working..."));
      await vi.advanceTimersByTimeAsync(45 * 60_000);
      expect(child.kills).toHaveLength(0);
      expect(events.some((event) => event.type === "session.error")).toBe(false);
      feed(RESULT());
      await turn;
      expect(events.at(-2)).toEqual({ type: "message.completed" });
    } finally {
      vi.useRealTimers();
    }
  });
});

/*
 * PARITY ROW 3 (2026-11-17): a spent quota ends an agy turn as a usage limit, so Watchman shows its banner
 * and resumes at the reset (`useUsageLimitResume.ts`). agy says it on stderr (`AGY_ERROR: {...}`, which can
 * come after the turn's result) and in the result's error text; either raises it, once a turn.
 */
describe("a spent Antigravity quota through the agy CLI", () => {
  const FAILED = (error: string) =>
    JSON.stringify({ event: "result", result: { conversation_id: CONV, status: "ERROR", error } });
  const AGY_ERROR = (status: string, code: number) =>
    `AGY_ERROR: ${JSON.stringify({ short_error: `${status} (code ${code}): x`, status, error_code: code, code_kind: "http", retryable: false, error_id: "e" })}`;
  const errLine = (line: string) => child.errs.get(lastSpawn().id)!(line);
  const limited = (events: HarnessEvent[]) => events.filter((event) => event.type === "usage.limited");

  // Fails if a spent quota is only an error, or is raised twice for one turn.
  it("is a usage limit, raised once, from the result and the stderr line alike", async () => {
    const { events, input } = session();
    const turn = sendAgyCliTurn(input());
    await settle();
    feed(INIT(), FAILED("RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota)."));
    await turn;
    errLine(AGY_ERROR("RESOURCE_EXHAUSTED", 429));
    expect(limited(events)).toEqual([{ type: "usage.limited" }]);
    expect(events.some((event) => event.type === "session.error")).toBe(true);

    // The next turn's stderr line alone raises it again.
    const next = sendAgyCliTurn(input());
    await settle();
    errLine(AGY_ERROR("RESOURCE_EXHAUSTED", 429));
    feed(FAILED("agy could not answer"));
    await next;
    expect(limited(events)).toHaveLength(2);
  });

  // Fails if another failure (here the real 403 of a disabled account) reads as a usage limit.
  it("is not raised for any other failure", async () => {
    const { events, input } = session();
    const turn = sendAgyCliTurn(input());
    await settle();
    errLine(AGY_ERROR("PERMISSION_DENIED", 403));
    feed(INIT(), FAILED("This service has been disabled in this account for violation of Terms of Service."));
    await turn;
    expect(limited(events)).toEqual([]);
  });
});
