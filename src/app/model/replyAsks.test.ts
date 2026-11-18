// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import type { OwnerCard } from "../../features/memory/model/ownerConsole";
import type { Session } from "../../features/sessions/model/session";
import { createReplyAsks, replyAskAnswer, replyAskCard } from "./replyAsks";

const session = (id: string, text: string, busy = false, lastId = `${id}-r1`) =>
  ({
    id,
    cwd: "D:/Projects/app",
    providerSessionId: `p-${id}`,
    busy,
    blocks: [
      { id: `${id}-u`, role: "user", text: "go" },
      { id: lastId, role: "assistant", text },
    ],
  }) as unknown as Session;

const decided = (token: string, verb: string, decidedBy = "owner") => ({ token, verb, decidedBy }) as unknown as OwnerCard;

describe("a question an agent asks becomes a card the proxy or the owner answers", () => {
  it("the card carries the question, its options and the agent's session", () => {
    const card = replyAskCard(session("s", ""), { question: "Which first?", choices: ["Engine", "Watchman"] }, "s-r1");
    expect(card.source).toBe("continuation");
    expect(card.session_id).toBe("p-s");
    expect(card.questions).toEqual([
      { question: "Which first?", options: [{ label: "Engine", description: "" }, { label: "Watchman", description: "" }] },
    ]);
  });

  it("the answer is handed over in words the agent acts on", () => {
    expect(replyAskAnswer(decided("t", "change:Engine", "proxy"))).toMatch(/^Your proxy answered your question: Engine/);
    expect(replyAskAnswer(decided("t", "change:Yes"))).toMatch(/^The owner answered your question: Yes/);
    expect(replyAskAnswer(decided("t", "dismiss"))).toBeNull();
  });

  it("raises one card per new question, none for those standing when the window opened", async () => {
    let sessions = [session("old", "Shall I go on?")];
    const raise = vi.fn(async () => "tok-1");
    const pass = createReplyAsks({ raise, fetchDecided: async () => [], sessions: () => sessions, submit: vi.fn() });
    await pass();
    expect(raise).not.toHaveBeenCalled();
    sessions = [...sessions, session("new", "Commit it now?")];
    await pass();
    await pass();
    expect(raise).toHaveBeenCalledTimes(1);
  });

  it("delivers the answer once, after the turn is over, and never to a question already moved past", async () => {
    let sessions = [session("a", "Deploy?"), session("b", "Which one?")];
    let cards: OwnerCard[] = [];
    const tokens = ["tok-a", "tok-b"];
    const submit = vi.fn(() => true);
    const pass = createReplyAsks({
      raise: async () => tokens.shift() ?? null,
      fetchDecided: async () => cards,
      sessions: () => sessions,
      submit,
    });
    await pass(); // seeds: the standing questions raise nothing
    sessions = [session("a", "Deploy now?", false, "a-r2"), session("b", "Which one now?", false, "b-r2")];
    await pass(); // both raised
    cards = [decided("tok-a", "change:Yes"), decided("tok-b", "change:Second")];
    sessions = [{ ...sessions[0]!, busy: true }, sessions[1]!];
    await pass();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenLastCalledWith(
      "b",
      expect.stringContaining("Second"),
      "reply-ask:tok-b",
      expect.objectContaining({ origin: expect.any(String) }),
    );
    // a's turn ends, but the owner already wrote in the chat: stale, nothing sent.
    sessions = [session("a", "Something else", false, "a-r3"), sessions[1]!];
    await pass();
    await pass();
    expect(submit).toHaveBeenCalledTimes(1);
  });

  /**
   * The choice is the owner's, or the proxy's when it answered for the owner; the sentence
   * around it is Watchman's, and a card that does not say who decided is Watchman's relay.
   * FAILS if the proxy's answer is marked as the owner's, or an unnamed one is.
   */
  it.each([
    ["owner", "owner"],
    ["proxy", "proxy"],
    ["", "automated:approval"],
  ])("marks an answer decided by %j as %s", async (decidedBy, origin) => {
    let sessions = [session("a", "Deploy?")];
    let cards: OwnerCard[] = [];
    const submit = vi.fn((..._args: unknown[]) => true);
    const pass = createReplyAsks({
      raise: async () => "tok-a",
      fetchDecided: async () => cards,
      sessions: () => sessions,
      submit,
    });
    await pass();
    sessions = [session("a", "Deploy now?", false, "a-r2")];
    await pass();
    cards = [decided("tok-a", "change:Yes", decidedBy)];
    await pass();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]![3]).toEqual({ origin, ownerWords: "Yes" });
  });
});

// The owner, 2026-11-14: every question an agent asks is a card. A reply that asks in prose with a
// trailing note ("If you have no preference, I'll go with …") raised none, as it did not end on "?".
describe("a question asked in prose with a note after it", () => {
  const withNote =
    "**Which database should I use?**\n- SQLite\n- Postgres\n\nIf you don't have a preference, I'll go with SQLite.";

  it("raises a card whose suggested option says it is the agent's default", async () => {
    let sessions = [session("a", "Working on it.")];
    const raise = vi.fn(async (_body: ReturnType<typeof replyAskCard>) => "tok-a");
    const log = vi.fn();
    const pass = createReplyAsks({ raise, fetchDecided: async () => [], sessions: () => sessions, submit: vi.fn(), log });
    await pass();
    sessions = [session("a", withNote, false, "a-r2")];
    await pass();
    const body = raise.mock.calls[0]![0];
    expect(body.title).toBe("Which database should I use?");
    expect(body.questions[0]!.options).toEqual([
      { label: "SQLite", description: "What the agent said it would do with no answer" },
      { label: "Postgres", description: "" },
    ]);
    expect(log).toHaveBeenCalledWith("reply_ask.raised", "session=a choices=2 card=yes");
  });

  it("says in the log when the engine declined the card", async () => {
    let sessions = [session("a", "Working on it.")];
    const log = vi.fn();
    const pass = createReplyAsks({ raise: async () => null, fetchDecided: async () => [], sessions: () => sessions, submit: vi.fn(), log });
    await pass();
    sessions = [session("a", withNote, false, "a-r2")];
    await pass();
    expect(log).toHaveBeenCalledWith("reply_ask.raised", "session=a choices=2 card=declined");
  });

  it("leaves a worker's question to its lead, and one asked with the tool to its own card", async () => {
    const worker = { ...session("w", "Working."), orchestrationLeadId: "lead" } as Session;
    const parked = { ...session("p", "Working."), pendingQuestion: { requestId: 1, questions: [] } } as Session;
    let sessions: Session[] = [worker, parked];
    const raise = vi.fn(async () => "tok");
    const pass = createReplyAsks({ raise, fetchDecided: async () => [], sessions: () => sessions, submit: vi.fn() });
    await pass();
    sessions = [
      { ...worker, blocks: [{ id: "w-r2", role: "assistant", text: withNote }] } as Session,
      { ...parked, blocks: [{ id: "p-r2", role: "assistant", text: withNote }] } as Session,
    ];
    await pass();
    expect(raise).not.toHaveBeenCalled();
  });
});
