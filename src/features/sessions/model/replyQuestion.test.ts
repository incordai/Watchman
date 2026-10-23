import { describe, expect, it } from "vitest";
import type { Session } from "./session";
import { pendingReplyQuestion, replyQuestion } from "./replyQuestion";

describe("a decision asked in prose becomes buttons", () => {
  it("a closing yes/no question offers Yes and No", () => {
    expect(replyQuestion("The build passed.\n\nShall I commit it now?")).toEqual({
      question: "Shall I commit it now?",
      choices: ["Yes", "No"],
    });
  });

  it("the options listed above the question become its choices", () => {
    const text = "Two ways to fix it:\n\nA) Retry the request\nB) Drop the cache and rebuild\n\nWhich do you want?";
    expect(replyQuestion(text)).toEqual({
      question: "Which do you want?",
      choices: ["Retry the request", "Drop the cache and rebuild"],
    });
  });

  it("options listed after the question, numbered or bulleted, count too", () => {
    expect(replyQuestion("Which build next?\n1. Engine\n2. Watchman")?.choices).toEqual(["Engine", "Watchman"]);
    expect(replyQuestion("Pick one?\n- **Fast** path\n- Safe path")?.choices).toEqual(["Fast path", "Safe path"]);
  });

  it("only the last sentence is the question", () => {
    expect(replyQuestion("Done, tests pass. Should I push?")?.question).toBe("Should I push?");
  });

  it("a reply that does not end by asking offers nothing", () => {
    expect(replyQuestion("Done. Is it fast? Yes, 3 ms.")).toBeNull();
    expect(replyQuestion("All fixed.")).toBeNull();
    expect(replyQuestion("")).toBeNull();
  });

  it("only once the turn is over and the agent's reply is last", () => {
    const reply = (busy: boolean, role = "assistant") =>
      ({ busy, blocks: [{ id: "b", role, text: "Shall I go on?" }] }) as unknown as Session;
    expect(pendingReplyQuestion(reply(false))?.choices).toEqual(["Yes", "No"]);
    expect(pendingReplyQuestion(reply(true))).toBeNull();
    expect(pendingReplyQuestion(reply(false, "user"))).toBeNull();
  });
});
