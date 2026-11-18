// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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

// The eleven replies of the poll session on the Mac (watchman.db session_events, read-only,
// 2026-11-14) that ended by asking the owner: none ended on a bare "?" line, so none got a card.
const POLL: ReadonlyArray<{ reply: string; question: string; choices: string[]; suggested?: string }> = [
  {
    reply:
      "The project is created at `/Users/ravikash/Desktop/Projects/small-poll`. This chat moves into it on my next turn.\n\nFirst question about the product: **who is the poll for, and how will they vote?** For example:\n- you and a few friends, sharing a link;\n- a public page anyone can vote on;\n- something embedded in another site.\n\nI also need to know whether it's one poll or many, and whether votes must be anonymous or limited to one per person.",
    question: "Who is the poll for, and how will they vote?",
    choices: ["you and a few friends, sharing a link", "a public page anyone can vote on", "something embedded in another site"],
  },
  {
    reply:
      "Got it: a small private poll for a few friends. Next question: **will it be one poll at a time, or should you be able to create many polls (each with its own link)?**",
    question: "Will it be one poll at a time, or should you be able to create many polls (each with its own link)?",
    choices: ["You decide"],
  },
  {
    reply:
      "**What is the poll about, and what do you want friends to be able to do?** For example: a single question with a few options that each friend picks one from, or something like picking a date or place where they can choose several.",
    question: "What is the poll about, and what do you want friends to be able to do?",
    choices: [
      "a single question with a few options that each friend picks one from",
      "something like picking a date or place where they can choose several",
    ],
  },
  {
    reply:
      "Understood: a poll where friends vote on each other's good qualities. **Which format do you mean?**\n\n1. **\"Who is the most…?\"** Each question is a quality, like funniest or most reliable, and everyone picks one friend.\n2. **Rate each friend.** Everyone gives each friend a score on a few qualities.\n3. **Free text.** Everyone writes what's good about each friend.",
    question: "Which format do you mean?",
    choices: ["\"Who is the most…?\"", "Rate each friend", "Free text"],
  },
  {
    reply:
      "**Should votes be anonymous, and can someone vote for themselves?** For example: anonymous votes, no voting for yourself, and each friend votes once per question.",
    question: "Should votes be anonymous, and can someone vote for themselves?",
    choices: ["Yes", "No"],
  },
  {
    reply:
      "**Who sees the results, and when?** For example: everyone sees live totals after they vote, or results stay hidden until you reveal them, or only you see them.",
    question: "Who sees the results, and when?",
    choices: ["everyone sees live totals after they vote", "results stay hidden until you reveal them", "only you see them"],
  },
  {
    reply:
      "**Is it a daily poll, a weekly poll, or something you choose each time?** And when a period ends, should the next round start automatically with the same questions, or do you set up new questions yourself?",
    question:
      "Is it a daily poll, a weekly poll, or something you choose each time? And when a period ends, should the next round start automatically with the same questions, or do you set up new questions yourself?",
    choices: ["You decide"],
  },
  {
    reply:
      "**What are the questions, and who sets them?** For example: you type a fixed list of \"who is the most…?\" questions once, and the same list repeats every day. Or a different question each day that you add yourself.",
    question: "What are the questions, and who sets them?",
    choices: ["you type a fixed list of \"who is the most…?\" questions once", "a different question each day that you add yourself"],
  },
  {
    reply:
      "**How should friends identify themselves, and who counts as a friend?** For example: you list the friends' names once, and each person picks their name and enters a shared passcode. Or anyone with the link types a name and joins.",
    question: "How should friends identify themselves, and who counts as a friend?",
    choices: ["you list the friends' names once", "anyone with the link types a name and joins"],
  },
  {
    reply:
      "Got it: people join by typing a name, and members can add their friends. **Last product question: is there anything it must never do?** For example: never show who voted for whom, never allow voting twice for the same question in a day, never show results before the day ends. Tell me what to add or remove.",
    question: "Is there anything it must never do?",
    choices: ["Yes", "No"],
  },
  {
    reply:
      "- **Frontend:** React with Vite.\n\n**Written**\n- Nine documents in `docs/`: PRD, ROADMAP, ARCHITECTURE and RUNBOOK.\n- Defaults that you didn't specify are listed in `docs/ASSUMPTIONS.md`.\n\n**Layout approval:** `layout ask` printed that the owner approved it. I can't approve it myself, so please tell me if you didn't actually approve it.\n\nNext I'll scaffold the project, build the poll rules and their tests, then the API and the UI, and check the UI in the Watchman browser. Do you want me to go ahead?",
    question: "Do you want me to go ahead?",
    choices: ["Yes", "No"],
  },
];

describe("the poll session's own questions", () => {
  it.each(POLL.map((row, i) => [i + 1, row] as const))("question %i is caught with its options", (_n, row) => {
    const { reply, ...expected } = row;
    expect(replyQuestion(reply)).toEqual(expected);
  });
});

describe("a trailing note after the question", () => {
  it("makes what the agent says it will do the suggested choice, among the listed ones", () => {
    const text =
      "Which database should I use?\n- SQLite\n- Postgres\n\nIf you don't have a preference, I'll go with SQLite.";
    expect(replyQuestion(text)).toEqual({ question: "Which database should I use?", choices: ["SQLite", "Postgres"], suggested: "SQLite" });
  });

  it("adds it as a choice when the reply did not list it", () => {
    const text = "Should the day end at midnight or at the first vote? If you have no preference, I'll go with midnight in Asia/Kolkata.";
    expect(replyQuestion(text)).toEqual({
      question: "Should the day end at midnight or at the first vote?",
      choices: ["midnight in Asia/Kolkata"],
      suggested: "midnight in Asia/Kolkata",
    });
  });

  it("an open question with a default offers the default, and with none says the agent decides", () => {
    expect(replyQuestion("What should the app be called? Otherwise I'll use Poll Pal.")?.suggested).toBe("Poll Pal");
    expect(replyQuestion("What should the app be called?")?.choices).toEqual(["You decide"]);
  });
});

describe("what is not a decision", () => {
  it("a rhetorical question and its answer, or a courtesy, raises nothing", () => {
    expect(replyQuestion("Why does this happen? Because the cache is stale.")).toBeNull();
    expect(replyQuestion("All done. Does that make sense?")).toBeNull();
    expect(replyQuestion("That is the fix. Anything else?")).toBeNull();
    expect(replyQuestion("Fixed it.\n\nLet me know if you have any questions.")).toBeNull();
    expect(replyQuestion("It works. Let me know if you want it changed.")).toBeNull();
  });

  it("a question in the middle of a reply that goes on to other things raises nothing", () => {
    expect(replyQuestion("Should I push? I will not, the build is red.\n\nThe failing test is in db.ts.")).toBeNull();
  });

  it("a list above a yes-or-no question is the change it asks about, not its choices", () => {
    expect(replyQuestion("Changes made:\n- fixed the parser\n- added a test\n\nShall I commit it now?")?.choices).toEqual(["Yes", "No"]);
  });
});
