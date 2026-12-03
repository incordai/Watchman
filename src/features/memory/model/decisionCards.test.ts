// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  answerComplete,
  answerNote,
  answersOnOneClick,
  cardKind,
  cardMove,
  deadline,
  expiresIn,
  isExpired,
  moveLabel,
  pastDeadline,
  splitCommand,
  timeLeftShare,
  togglePick,
  withOwnAnswers,
} from "./decisionCards";
import type { CardQuestion } from "./ownerConsole";
import { proxyWatches, SAFE_DECISION, type ProxyBrief } from "./proxy";

const question = (header: string, multiSelect = false): CardQuestion => ({
  question: `${header}?`,
  header,
  multiSelect,
  options: [
    { label: "A", description: "" },
    { label: "B", description: "" },
  ],
});

describe("the command a card asks about", () => {
  it("reads the one-line form and leaves the rest of the card", () => {
    const { command, rest } = splitCommand("project: D:/app\ncommand: cargo test --all\nApprove = allow it.");
    expect(command).toBe("cargo test --all");
    expect(rest).toBe("project: D:/app\nApprove = allow it.");
  });

  it("reads a fenced multi-line command whole, as the engine writes it", () => {
    const detail = "project: D:/app\ncommand: <<<INCORD-CMD\ngit commit -F- <<'MSG'\nfix: a thing\nMSG\nINCORD-CMD\nApprove = allow it.";
    const { command, rest } = splitCommand(detail);
    expect(command).toBe("git commit -F- <<'MSG'\nfix: a thing\nMSG");
    expect(rest).toBe("project: D:/app\nApprove = allow it.");
  });

  it("finds no command in a fence that is never closed, and none where there is none", () => {
    expect(splitCommand("command: <<<INCORD-CMD\nrm -rf x").command).toBeNull();
    expect(splitCommand("Just a question for you.")).toEqual({ command: null, rest: "Just a question for you." });
  });
});

describe("whose move it is", () => {
  it("is the proxy's on any card it has not reviewed in a project it watches, a guard card too", () => {
    for (const source of ["guard", "forward", "audit"]) {
      const card = { source, proxyReviewed: false, round: 0 };
      expect(cardMove(card, true)).toBe("proxy");
      expect(moveLabel(card, true)).toBe("Proxy is on it");
    }
  });

  it("is the owner's at once where the proxy does not watch, whatever the kind", () => {
    expect(cardMove({ source: "forward", proxyReviewed: false, round: 0 }, false)).toBe("owner");
    expect(moveLabel({ source: "guard", proxyReviewed: false, round: 0 }, false)).toBe("Your call");
  });

  it("is the owner's after the proxy escalates, and on owner-only sources like commit-integration and payments", () => {
    expect(cardMove({ source: "forward", proxyReviewed: true, round: 0 }, true)).toBe("owner");
    expect(cardMove({ source: "proxy", proxyReviewed: false, round: 0 }, true)).toBe("owner");
    for (const source of ["commit-integration", "commit-adopt", "commit-hooks", "privacy_vault", "crypto_payment"]) {
      expect(cardMove({ source, proxyReviewed: false, round: 0 }, true)).toBe("owner");
      expect(moveLabel({ source, proxyReviewed: false, round: 0 }, true)).toBe("Your call");
    }
  });

  it("lets Level 3 Proxy handle commit-integration autonomously until it escalates", () => {
    expect(cardMove({ source: "commit-integration", proxyReviewed: false, round: 0 }, true, 3)).toBe("proxy");
    expect(cardMove({ source: "commit-integration", proxyReviewed: true, round: 0 }, true, 3)).toBe("owner");
    expect(cardMove({ source: "commit-integration", proxyReviewed: false, round: 0 }, true, 2)).toBe("owner");
  });

  it("names the proxy and agent exchange with its round", () => {
    expect(moveLabel({ source: "continuation", proxyReviewed: true, round: 2 }, true)).toBe("Proxy ↔ agent · 2/4");
  });
});

describe("whether the proxy watches a card's project", () => {
  const brief = (project: string, paused: boolean | null, mode: string | null = "recommend") =>
    ({ project, paused, decision: mode === null ? null : { ...SAFE_DECISION, mode } }) as ProxyBrief;

  it("watches a briefed project by name or folder while its own mode is on", () => {
    const config = { briefs: [brief("Chat", false)] };
    expect(proxyWatches(config, "D:/Projects/Chat")).toBe(true);
    expect(proxyWatches(config, "D:\\Projects\\Chat\\")).toBe(true);
  });

  it("does not watch an unbriefed project, a paused one, an empty one, or one whose own mode is off", () => {
    expect(proxyWatches({ briefs: [brief("Chat", false, "decide")] }, "D:/Projects/ball-game")).toBe(false);
    expect(proxyWatches({ briefs: [brief("Chat", true, "decide")] }, "D:/Projects/Chat")).toBe(false);
    expect(proxyWatches({ briefs: [brief("Chat", false, "decide")] }, "  ")).toBe(false);
    expect(proxyWatches({ briefs: [brief("Chat", false, "off")] }, "D:/Projects/Chat")).toBe(false);
  });

  it("does not watch a project whose decision was never set, however another project is set", () => {
    const config = { briefs: [brief("Chat", false, null), brief("ball-game", false, "decide")] };
    expect(proxyWatches(config, "D:/Projects/Chat")).toBe(false);
    expect(proxyWatches(config, "D:/Projects/ball-game")).toBe(true);
  });

  it("watches a project on an engine without the per-project switch", () => {
    expect(proxyWatches({ briefs: [brief("Chat", null)] }, "D:/Projects/Chat")).toBe(true);
  });
});

describe("the card's kind and expiry", () => {
  it("names each source, and a card with options is the agent's question", () => {
    expect(cardKind({ source: "guard", questions: [] })).toBe("Guard blocked");
    expect(cardKind({ source: "standing", questions: [] })).toBe("Allow-always");
    expect(cardKind({ source: "continuation", questions: [question("Pick")] })).toBe("Agent asks");
  });

  // The proxy's own question is never "the agent's question" and the proxy never reviews it first.
  it("names the proxy's question, with or without choices, and leaves it to the owner", () => {
    expect(cardKind({ source: "proxy-ask", questions: [] })).toBe("Proxy asks you");
    expect(cardKind({ source: "proxy-ask", questions: [question("Who?")] })).toBe("Proxy asks you");
    expect(cardMove({ source: "proxy-ask", proxyReviewed: false, round: 0 }, true)).toBe("owner");
  });

  const times = (expiresAt: number, waitUntil: number | null = null, createdAt = 100) => ({
    createdAt,
    expiresAt,
    waitUntil,
  });

  it("counts down the agent's own wait while it waits, to the second", () => {
    expect(deadline(times(100 + 43200, 400))).toEqual({ at: 400, agentWaits: true });
    expect(expiresIn(times(100 + 43200, 100 + 299), 100)).toBe("agent waits 4:59");
    expect(expiresIn(times(100 + 43200, 50), 100)).toBe("agent stopped waiting");
    expect(pastDeadline(times(100 + 43200, 100), 100)).toBe(true);
    expect(pastDeadline(times(100 + 43200, 101), 100)).toBe(false);
  });

  it("runs to the engine's expiry when nobody waits, or the engine does not say", () => {
    expect(deadline(times(500, 0))).toEqual({ at: 500, agentWaits: false });
    expect(deadline(times(500, null))).toEqual({ at: 500, agentWaits: false });
    expect(deadline(times(0, null))).toBeNull();
    expect(expiresIn(times(0), 100)).toBeNull();
    expect(expiresIn(times(100 + 43200), 100)).toBe("12 h 0 min left");
    expect(expiresIn(times(100 + 7199), 100)).toBe("1 h 59 min left");
    expect(expiresIn(times(100 + 65), 100)).toBe("1:05 left");
    expect(expiresIn(times(50), 100)).toBe("expired");
  });

  it("knows when the engine takes no answer at all, and how much of the card's time is left", () => {
    expect(isExpired({ expiresAt: 0 }, 100)).toBe(false);
    expect(isExpired({ expiresAt: 101 }, 100)).toBe(false);
    expect(isExpired({ expiresAt: 100 }, 100)).toBe(true);
    expect(timeLeftShare(times(300), 250)).toBe(0.25);
    expect(timeLeftShare(times(43200, 500), 400)).toBe(0.25);
    expect(timeLeftShare(times(300), 400)).toBe(0);
    expect(timeLeftShare(times(0, null, 0), 100)).toBeNull();
  });
});

describe("answering the agent's options", () => {
  it("sends one question's picks as the labels, and names each question when there are several", () => {
    expect(answerNote([question("Pick", true)], [["A", "B"]])).toBe("A, B");
    expect(answerNote([question("Mode"), question("Scope", true)], [["A"], ["A", "B"]])).toBe("Mode: A; Scope: A, B");
  });

  it("is complete only when every question has a pick", () => {
    expect(answerComplete([question("Mode"), question("Scope")], [["A"], []])).toBe(false);
    expect(answerComplete([question("Mode"), question("Scope")], [["A"], ["B"]])).toBe(true);
  });

  it("holds one pick on a choose-one question, any number on a pick-any one", () => {
    expect(togglePick(["A"], "B", false)).toEqual(["B"]);
    expect(togglePick(["A"], "B", true)).toEqual(["A", "B"]);
    expect(togglePick(["A", "B"], "A", true)).toEqual(["B"]);
  });

  it("answers on one click only for a single choose-one question", () => {
    expect(answersOnOneClick([question("Mode")])).toBe(true);
    expect(answersOnOneClick([question("Mode", true)])).toBe(false);
    expect(answersOnOneClick([question("Mode"), question("Scope")])).toBe(false);
  });
});

// The owner, 2026-10-29: the popup missed the last option the agent's own
// question dialog has, typing your own answer, in pick-several questions too.
describe("a question's own typed answer", () => {
  const questions = [question("Mode"), question("Scope", true)];

  it("replaces a pick-one question's pick and joins a pick-several question's picks", () => {
    const sent = withOwnAnswers(questions, [["A"], ["A", "B"]], ["talk it over first", "  only docs "]);
    expect(sent).toEqual([["talk it over first"], ["A", "B", "only docs"]]);
    expect(answerNote(questions, sent)).toBe("Mode: talk it over first; Scope: A, B, only docs");
  });

  it("answers a question on its own, and blank words change nothing", () => {
    expect(answerComplete(questions, withOwnAnswers(questions, [[], ["B"]], ["just this", undefined]))).toBe(true);
    expect(withOwnAnswers(questions, [["B"], []], ["   ", undefined])).toEqual([["B"], []]);
  });
});
