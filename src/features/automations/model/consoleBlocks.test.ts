// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { auditTranscript, openQuestion, proxyTranscript } from "./consoleBlocks";

const post = (id: string, at: number, by: string, kind: string, replyTo = "") => ({
  id, at, by, kind, project: "app", text: `${kind} ${id}`, replyTo,
});

describe("proxy transcript", () => {
  it("puts the owner, the proxy and its log in time order", () => {
    const blocks = proxyTranscript([
      post("b", 3, "proxy", "status", "a"),
      post("a", 1, "owner", "prd"),
      post("c", 2, "proxy", "proxy"),
    ]);
    expect(blocks.map((b) => b.role)).toEqual(["user", "system", "assistant"]);
    // Decision cards are shown as cards beside the conversation, not as approvals in it.
    expect(blocks.some((b) => b.approval)).toBe(false);
  });

  it("finds the proxy's question still waiting for the owner", () => {
    const answered = [post("q1", 1, "proxy", "question"), post("r", 2, "owner", "prd", "q1")];
    expect(openQuestion(answered)).toBeNull();
    expect(openQuestion([...answered, post("q2", 3, "proxy", "question")])?.id).toBe("q2");
  });
});

describe("audit transcript", () => {
  it("shows the rounds and asks only on open findings", () => {
    const finding = (id: string, status: string) => ({
      id, file: "src/a.rs", symbol: "run", category: "bug", severity: 4, status, updatedAt: 1,
      rounds: [{ author: "auditor", text: "Off by one", at: 1 }, { author: "coder", text: "Agreed", at: 2 }],
    });
    const { blocks, actions } = auditTranscript([finding("f1", "approved"), finding("f2", "resolved")]);
    expect(blocks.filter((b) => b.approval).length).toBe(1);
    expect([...actions.values()]).toEqual(["f1"]);
    // The engine's `coder` checks a finding against the code; it never applies one.
    expect(blocks.some((b) => b.text.startsWith("**Checker:**"))).toBe(true);
    expect(blocks.some((b) => /fixer|apply/i.test(b.text))).toBe(false);
    expect(blocks.find((b) => b.approval)?.text).toBe("Dismiss the finding in src/a.rs · run?");
  });

  it("does not ask again about a finding the owner kept", () => {
    const finding = {
      id: "f1", file: "src/a.rs", symbol: "run", category: "bug", severity: 4, status: "approved", updatedAt: 1,
      rounds: [{ author: "watch", text: "tests pass is failing", at: 1 }],
    };
    const { blocks, actions } = auditTranscript([finding], new Set(["f1"]));
    expect(blocks.some((b) => b.approval)).toBe(false);
    expect(actions.size).toBe(0);
    expect(blocks.some((b) => b.text.startsWith("**Project check:**"))).toBe(true);
  });
});
