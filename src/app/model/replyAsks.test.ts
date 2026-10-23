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
    expect(submit).toHaveBeenLastCalledWith("b", expect.stringContaining("Second"), "reply-ask:tok-b");
    // a's turn ends, but the owner already wrote in the chat: stale, nothing sent.
    sessions = [session("a", "Something else", false, "a-r3"), sessions[1]!];
    await pass();
    await pass();
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
