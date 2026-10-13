import { describe, expect, it } from "vitest";
import {
  answerComplete,
  answerNote,
  answersOnOneClick,
  cardKind,
  cardMove,
  expiresIn,
  moveLabel,
  splitCommand,
  togglePick,
} from "./decisionCards";
import type { CardQuestion } from "./ownerConsole";
import { proxyWatches, type ProxyBrief } from "./proxy";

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

  it("is the owner's after the proxy escalates, and on the proxy's own posts", () => {
    expect(cardMove({ source: "forward", proxyReviewed: true, round: 0 }, true)).toBe("owner");
    expect(cardMove({ source: "proxy", proxyReviewed: false, round: 0 }, true)).toBe("owner");
  });

  it("names the proxy and agent exchange with its round", () => {
    expect(moveLabel({ source: "continuation", proxyReviewed: true, round: 2 }, true)).toBe("Proxy ↔ agent · 2/4");
  });
});

describe("whether the proxy watches a card's project", () => {
  const brief = (project: string, paused: boolean | null) => ({ project, paused }) as ProxyBrief;

  it("watches a briefed project by name or folder while it is on", () => {
    const config = { mode: "recommend", briefs: [brief("Chat", false)] };
    expect(proxyWatches(config, "D:/Projects/Chat")).toBe(true);
    expect(proxyWatches(config, "D:\\Projects\\Chat\\")).toBe(true);
  });

  it("does not watch an unbriefed project, a paused one, an empty one, or anything while off", () => {
    expect(proxyWatches({ mode: "decide", briefs: [brief("Chat", false)] }, "D:/Projects/ball-game")).toBe(false);
    expect(proxyWatches({ mode: "decide", briefs: [brief("Chat", true)] }, "D:/Projects/Chat")).toBe(false);
    expect(proxyWatches({ mode: "decide", briefs: [brief("Chat", false)] }, "  ")).toBe(false);
    expect(proxyWatches({ mode: "off", briefs: [brief("Chat", false)] }, "D:/Projects/Chat")).toBe(false);
  });

  it("watches a project on an engine that switches only for every project at once", () => {
    expect(proxyWatches({ mode: "recommend", briefs: [brief("Chat", null)] }, "D:/Projects/Chat")).toBe(true);
  });
});

describe("the card's kind and expiry", () => {
  it("names each source, and a card with options is the agent's question", () => {
    expect(cardKind({ source: "guard", questions: [] })).toBe("Guard blocked");
    expect(cardKind({ source: "standing", questions: [] })).toBe("Allow-always");
    expect(cardKind({ source: "continuation", questions: [question("Pick")] })).toBe("Agent asks");
  });

  it("counts down to the engine's deadline", () => {
    expect(expiresIn({ expiresAt: 0 }, 100)).toBeNull();
    expect(expiresIn({ expiresAt: 100 + 7200 }, 100)).toBe("expires in 2 h");
    expect(expiresIn({ expiresAt: 100 + 600 }, 100)).toBe("expires in 10 min");
    expect(expiresIn({ expiresAt: 50 }, 100)).toBe("expired");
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
