// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { parseGuardState, parseRuleTags, ruleBody, ruleHeading, withRuleTags } from "./guardRules";

const tagged =
  "GLOBAL RULE 10 — Git safety: diff before commit\n[always] [on: git_commit, git_push]";

describe("rule delivery tags", () => {
  it("reads [always] and the [on: …] actions", () => {
    expect(parseRuleTags(tagged)).toEqual({
      always: true,
      actions: ["git_commit", "git_push"],
    });
  });

  it("reads an untagged rule as relevance-only", () => {
    expect(parseRuleTags("Be kind.")).toEqual({ always: false, actions: [] });
  });

  it("strips the tags from the body shown in the editor", () => {
    expect(ruleBody(tagged)).toBe("GLOBAL RULE 10 — Git safety: diff before commit");
  });

  it("replaces existing tags rather than stacking a second set", () => {
    const next = withRuleTags(tagged, false, ["deploy"]);
    expect(next).toBe("GLOBAL RULE 10 — Git safety: diff before commit\n[on: deploy]");
    expect(parseRuleTags(next)).toEqual({ always: false, actions: ["deploy"] });
  });

  it("drops the tag line entirely when nothing is pinned", () => {
    expect(withRuleTags(tagged, false, [])).toBe(
      "GLOBAL RULE 10 — Git safety: diff before commit",
    );
  });

  it("round-trips: parse then write gives the same tags back", () => {
    const { always, actions } = parseRuleTags(tagged);
    expect(parseRuleTags(withRuleTags(ruleBody(tagged), always, actions))).toEqual({
      always,
      actions,
    });
  });
});

describe("ruleHeading", () => {
  it("uses the rule number as the badge and the title up to its first stop", () => {
    expect(ruleHeading(tagged)).toEqual({ badge: "10", title: "Git safety" });
  });

  it("marks a master rule with a star", () => {
    expect(ruleHeading("MASTER RULE — Never lie. Ever.")).toEqual({
      badge: "★",
      title: "Never lie",
    });
  });

  it("falls back to the first phrase of a plain rule", () => {
    expect(ruleHeading("style: prefer small commits. Always.")).toEqual({
      badge: "•",
      title: "prefer small commits",
    });
  });
});

describe("parseGuardState", () => {
  it("parses autopilot, owner_approval_off, escalation limits, once_armed, and rules cleanly", () => {
    expect(
      parseGuardState({
        rules: [{ key: "git_push", title: "Git push", desc: "Push to remote", always: true }],
        once_armed: true,
        autopilot: true,
        owner_approval_off: true,
        repeat_block_limit: 4,
        max_revise_rounds: 3,
        dir: "C:/Users/r/.incord",
      }),
    ).toEqual({
      checks: [{ key: "git_push", title: "Git push", desc: "Push to remote", always: true }],
      onceArmed: true,
      autopilot: true,
      ownerApprovalOff: true,
      repeatBlockLimit: 4,
      maxReviseRounds: 3,
      dir: "C:/Users/r/.incord",
    });
  });

  it("defaults ownerApprovalOff to false and escalation limits to 2 on older engines", () => {
    const parsed = parseGuardState({ rules: [], autopilot: false });
    expect(parsed.ownerApprovalOff).toBe(false);
    expect(parsed.repeatBlockLimit).toBe(2);
    expect(parsed.maxReviseRounds).toBe(2);
  });
});
