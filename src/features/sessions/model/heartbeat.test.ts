// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnerCard } from "../../memory/model/ownerConsole";
import type { TurnEndAnswer } from "../../projects/model/roadmapFlow";
import type { BeatAction, BeatFacts } from "./heartbeat";
import { newSession, type Block, type Session } from "./session";

const enqueued = vi.hoisted(() => ({ bodies: [] as unknown[], answer: {} as unknown }));
vi.mock("../../memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: async (_path: string, init?: { json?: unknown }) => {
    enqueued.bodies.push(init?.json);
    return enqueued.answer;
  },
}));

const {
  BACKGROUND_JOBS_HANDED_BACK,
  BACKGROUND_JOBS_NOT_COVERED,
  BACKGROUND_JOBS_SEEN,
  backgroundJobCoverage,
  HEARTBEAT_ORIGIN,
  heartbeatBeat,
  newBeatMemory,
  noteOwnerSpoke,
  noteOwnerStop,
  raiseStallCard,
  stallCard,
} = await import("./heartbeat");

/*
 * The agent heartbeat (the owner, 2026-11-15): every N minutes an idle live session with work left gets ONE
 * automated nudge that says what to continue, and one that has not moved over two beats raises ONE owner
 * card. Each case names what breaks it.
 */

const OPENED = 1_000_000;
const NOW = OPENED + 60 * 60_000;
const REASON = "Roadmap not done: continue with milestone m3 (Pages): write the pages.";

const user = (id = "u1"): Block => ({ id, role: "user", text: "build it", startedAt: OPENED + 1000 });
const said = (id: string, text: string): Block => ({ id, role: "assistant", text });
const job = (id: string, status: string, title = "npm test"): Block => ({
  id,
  role: "tool",
  text: "",
  tool: { callId: `background:${id}`, title, status, background: true },
});

function session(blocks: Block[], extra: Partial<Session> = {}): Session {
  return { ...newSession("claude", "/work/shop"), providerSessionId: "agent-1", title: "Shop", blocks, ...extra };
}

function facts(extra: Partial<BeatFacts> = {}): BeatFacts {
  return {
    now: NOW,
    minutes: 10,
    openedAt: OPENED,
    cards: [],
    continuation: true,
    roadmap: async () => null,
    continuedAt: () => undefined,
    ...extra,
  };
}

const card = (extra: Partial<OwnerCard>): OwnerCard =>
  ({
    token: "tok-1",
    title: "Which database?",
    source: "agent",
    verb: "change:Postgres",
    decidedBy: "owner",
    sessionId: "agent-1",
    decidedAt: Math.floor(NOW / 1000) - 60,
    waitUntil: Math.floor(NOW / 1000) - 600,
    deliveredAt: 0,
    ...extra,
  }) as OwnerCard;

beforeEach(() => {
  enqueued.bodies.length = 0;
  enqueued.answer = {};
});

describe("a background job the agent left", () => {
  // Fails if a finished job the agent has not read is not nudged, or is nudged as the owner's words or twice.
  it("is nudged once when it finished and the agent said nothing since", async () => {
    const memory = newBeatMemory();
    const idle = session([user(), said("a1", "Started the tests."), job("j1", "completed")]);
    const actions = await heartbeatBeat(memory, [idle], facts());
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ kind: "nudge", sessionId: idle.id });
    if (actions[0].kind !== "nudge") return;
    expect(actions[0].prompt).toContain('Your background job "npm test" finished: read its result and continue.');
    expect(actions[0].prompt).toMatch(/^Heartbeat check \(automated, from Watchman, not the owner\):/);
    expect(HEARTBEAT_ORIGIN).toBe("automated:heartbeat");
    expect((await heartbeatBeat(memory, [idle], facts())).filter((action) => action.kind === "nudge")).toEqual([]);
  });

  // Fails if a failed job is reported as a plain finish.
  it("says when the job failed", async () => {
    const [action] = await heartbeatBeat(newBeatMemory(), [session([user(), job("j1", "failed")])], facts());
    expect(action.kind === "nudge" && action.prompt).toContain('"npm test" finished and failed: read its result');
  });

  // Fails if a job the agent already answered, or one from an earlier turn, is nudged.
  it("is left alone once the agent spoke after it, or when it belongs to an earlier turn", async () => {
    const read = session([user(), job("j1", "completed"), said("a2", "The tests pass.")]);
    const earlier = session([user("u0"), job("j0", "in_progress"), said("a0", "ok"), user("u1")]);
    expect(await heartbeatBeat(newBeatMemory(), [read, earlier], facts())).toEqual([]);
  });

  // Fails if a job still running while the agent sits idle is not checked on.
  it("is checked on while it still runs and the agent sits idle", async () => {
    const [action] = await heartbeatBeat(newBeatMemory(), [session([user(), job("j1", "in_progress", "gh run watch")])], facts());
    expect(action.kind === "nudge" && action.prompt).toContain(
      'Your background job "gh run watch" is still running: check its output, and continue once it is done.',
    );
  });
});

describe("an open roadmap", () => {
  // Fails if Claude Code, Codex or Antigravity (continued by the engine's Stop hook) are asked about or sent a roadmap
  // nudge: for Antigravity that would also send on a run that ended in an error, a limit or the owner's cancel.
  it("never nudges an agent the engine's Stop hook continues", async () => {
    const roadmap = vi.fn(async (): Promise<TurnEndAnswer> => ({ action: "continue", reason: REASON, milestone: "m3" }));
    const sessions = [
      session([user(), said("a1", "m2 done.")], { harness: "claude" }),
      session([user(), said("a1", "m2 done.")], { harness: "codex" }),
      session([user(), said("a1", "m2 done.")], { harness: "antigravity" }),
    ];
    expect(await heartbeatBeat(newBeatMemory(), sessions, facts({ roadmap }))).toEqual([]);
    expect(roadmap).not.toHaveBeenCalled();
  });

  // Fails if another agent is not sent the engine's own reason, or "allow"/"ask" sends anything.
  it("sends any other agent the engine's reason, and nothing for allow or ask", async () => {
    const idle = session([user(), said("a1", "m2 done.")], { harness: "cursor" });
    const [action] = await heartbeatBeat(newBeatMemory(), [idle], facts({ roadmap: async () => ({ action: "continue", reason: REASON, milestone: "m3" }) }));
    expect(action.kind === "nudge" && action.prompt).toContain(REASON);
    for (const verdict of ["allow", "ask"] as const) {
      const roadmap = async (): Promise<TurnEndAnswer> => ({ action: verdict, reason: "x", milestone: null });
      expect(await heartbeatBeat(newBeatMemory(), [idle], facts({ roadmap }))).toEqual([]);
    }
  });

  // Fails if a roadmap continue just sent at turn end is followed by a second one, or one is sent with continuation off.
  it("sends nothing right behind a roadmap continue, or with roadmap continuation off", async () => {
    const roadmap = vi.fn(async (): Promise<TurnEndAnswer> => ({ action: "continue", reason: REASON, milestone: "m3" }));
    const idle = session([user(), said("a1", "m2 done.")], { harness: "cursor" });
    expect(await heartbeatBeat(newBeatMemory(), [idle], facts({ roadmap, continuedAt: () => NOW - 60_000 }))).toEqual([]);
    expect(await heartbeatBeat(newBeatMemory(), [idle], facts({ roadmap, continuation: false }))).toEqual([]);
    expect(roadmap).not.toHaveBeenCalled();
    // A continue from a beat ago is no longer "just sent".
    expect(await heartbeatBeat(newBeatMemory(), [idle], facts({ roadmap, continuedAt: () => NOW - 11 * 60_000 }))).toHaveLength(1);
  });
});

describe("an owner card answered", () => {
  // Fails if an answer that came after the agent stopped waiting is not handed on.
  it("is handed on when the answer came after the agent stopped waiting", async () => {
    const idle = session([user(), said("a1", "I asked which database.")]);
    const [action] = await heartbeatBeat(newBeatMemory(), [idle], facts({ cards: [card({})] }));
    expect(action.kind === "nudge" && action.prompt).toContain(
      'The owner answered your card "Which database?" after you stopped waiting: "Postgres". Read the answer and continue.',
    );
  });

  // Fails if a card another path delivers, one the agent was still waiting on, or another agent's, is nudged.
  it("leaves alone what another path delivers or the agent received itself", async () => {
    const idle = session([user(), said("a1", "asked"), { id: "u2", role: "user", text: "x", appRequestId: "reply-ask:tok-sent", startedAt: OPENED + 2000 }, said("a2", "ok")]);
    const cards = [
      card({ token: "tok-guard", source: "guard", verb: "approve" }),
      card({ token: "tok-waited", waitUntil: Math.floor(NOW / 1000) }),
      card({ token: "tok-delivered", deliveredAt: Math.floor(NOW / 1000) - 30 }),
      card({ token: "tok-other", sessionId: "agent-2" }),
      card({ token: "tok-old", decidedAt: Math.floor(NOW / 1000) - 3600 }),
      card({ token: "tok-sent" }),
      card({ token: "tok-dismissed", verb: "dismiss" }),
    ];
    expect(await heartbeatBeat(newBeatMemory(), [idle], facts({ cards }))).toEqual([]);
  });
});

describe("a session that does not move", () => {
  // Fails if a stuck session raises no card, or raises more than one.
  it("raises ONE owner card after two beats without progress, saying what blocks it", async () => {
    const memory = newBeatMemory();
    const stuck = session([user(), job("j1", "completed")]);
    const beats: BeatAction[][] = [];
    for (let beat = 0; beat < 4; beat += 1) beats.push(await heartbeatBeat(memory, [stuck], facts()));
    expect(beats.map((actions) => actions.map((action) => action.kind))).toEqual([["nudge"], [], ["card"], []]);
    const [raised] = beats[2];
    if (raised.kind !== "card") return;
    expect(raised.card.title).toBe('"Shop" made no progress over 2 heartbeats');
    expect(raised.card.detail).toContain('its background job "npm test" finished and it has not picked the result up');
    expect(raised.card).toMatchObject({ source: "heartbeat", session_id: "agent-1", cwd: "/work/shop" });
  });

  // Fails if progress does not start the count again.
  it("starts counting again when the session moves", async () => {
    const memory = newBeatMemory();
    let stuck = session([user(), job("j1", "completed")]);
    await heartbeatBeat(memory, [stuck], facts());
    await heartbeatBeat(memory, [stuck], facts());
    stuck = { ...stuck, blocks: [...stuck.blocks, job("j2", "completed", "cargo test")] };
    expect((await heartbeatBeat(memory, [stuck], facts())).map((action) => action.kind)).toEqual(["nudge"]);
    expect(await heartbeatBeat(memory, [stuck], facts())).toEqual([]);
  });

  // Fails if a turn that shows nothing for two beats is not carded, or one waiting on a command or a job is.
  it("cards a running turn that shows nothing, never one waiting on a command or a background job", async () => {
    const memory = newBeatMemory();
    const silent = session([user(), said("a1", "Thinking")], { busy: true });
    const waitingJob = session([user(), said("a1", "Waiting")], { busy: true, backgroundTasks: ["npm test"] });
    const waitingCommand = session([user(), { id: "t1", role: "tool", text: "", tool: { title: "cargo test", status: "in_progress" } }], { busy: true });
    const kinds: string[][][] = [];
    for (let beat = 0; beat < 3; beat += 1)
      kinds.push((await heartbeatBeat(memory, [silent, waitingJob, waitingCommand], facts())).map((action) => [action.kind, action.sessionId]));
    expect(kinds).toEqual([[], [], [["card", silent.id]]]);
  });
});

describe("who the heartbeat leaves alone", () => {
  // Fails if a chat the owner stopped is nudged before they speak to it again.
  it("leaves a stopped session alone until the owner writes to it", async () => {
    const idle = session([user(), job("j1", "completed")]);
    noteOwnerStop(idle.id);
    expect(await heartbeatBeat(newBeatMemory(), [idle], facts())).toEqual([]);
    noteOwnerSpoke(idle.id);
    expect(await heartbeatBeat(newBeatMemory(), [idle], facts())).toHaveLength(1);
  });

  // Fails if a session only read back from history, a question waiting, a queued message, a worker, one with
  // no agent conversation or one waiting out a usage limit is nudged.
  it("never nudges a session from history, one waiting on the owner, or one that answers to a lead", async () => {
    const blocks = [user(), job("j1", "completed")];
    const sessions = [
      session([{ ...user(), startedAt: OPENED - 1000 }, job("j1", "completed")]),
      session(blocks, { pendingQuestion: { requestId: 1, title: "Which?", questions: [] } as Session["pendingQuestion"] }),
      session(blocks, { queuedMessages: [{ id: "q", text: "next" }] as Session["queuedMessages"] }),
      session(blocks, { orchestrationLeadId: "lead" }),
      session(blocks, { providerSessionId: undefined }),
      // Left to the usage-limit resume: a send would fail again and clear the limit it waits on.
      session(blocks, { usageLimit: { resetsAt: NOW + 3_600_000, resumeAtReset: true } }),
    ];
    expect(await heartbeatBeat(newBeatMemory(), sessions, facts())).toEqual([]);
  });
});

describe("the card", () => {
  // Fails if two beats of the same stuck state could raise two cards, or the engine's answer is misread.
  it("is deduplicated by session and state, and says when the engine declines it", async () => {
    const stuck = session([user()]);
    const body = stallCard(stuck, [], 10, "2:a:5");
    expect(body.dedup_key).toBe(`heartbeat:${stuck.id}:2:a:5`);
    expect(body.detail).toContain("Nothing changed in about 20 minutes. Its turn is still running, but nothing new has arrived.");
    enqueued.answer = { ok: true, token: "tok-9" };
    expect(await raiseStallCard(body)).toEqual({ token: "tok-9" });
    expect(enqueued.bodies).toEqual([body]);
    enqueued.answer = { ok: false, reason: "no console is watching" };
    expect(await raiseStallCard(body)).toEqual({ declined: "no console is watching" });
  });
});

describe("whose background jobs the heartbeat sees", () => {
  // The owner, 2026-11-15: every agent, a gap named. Fails if an agent Watchman runs is in none of the
  // lists (silently left out) or in two, or the words for Settings › Agents leave one out.
  it("names every agent Watchman runs exactly once", async () => {
    const { HARNESSES, HARNESS_TITLE } = await import("./session");
    const named = [...BACKGROUND_JOBS_SEEN, ...BACKGROUND_JOBS_HANDED_BACK, ...BACKGROUND_JOBS_NOT_COVERED];
    expect([...named].sort()).toEqual([...HARNESSES].sort());
    expect(BACKGROUND_JOBS_SEEN).toEqual(["claude", "codex"]);
    const words = backgroundJobCoverage();
    for (const id of HARNESSES) expect(words, id).toContain(HARNESS_TITLE[id]);
  });
});
