// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { Block, Session } from "./session";
import { awaitsOwnerAnswer, btwLogLine, resolveSubmitMode, submitLogLine } from "./submitMode";

/*
 * Orchestrator is every session's default mode (owner, 2026-11-20). `resolveSubmitMode` decides what a
 * message the composer sent with no mode chosen becomes; each case names what breaks it.
 */

type Input = Parameters<typeof resolveSubmitMode>[0];

const block = (partial: Partial<Block> & Pick<Block, "role">): Block => ({ id: crypto.randomUUID(), text: "", ...partial }) as Block;
const idle = (blocks: Block[] = []): Input["session"] => ({ busy: false, blocks });
const base = (over: Partial<Input> = {}): Input => ({
  requested: "orchestrate",
  modeDefault: true,
  fromOwner: true,
  session: idle(),
  inRun: false,
  replyAsked: false,
  ...over,
});

describe("resolveSubmitMode: the default", () => {
  // Fails if a message with no mode chosen is not planned by the orchestrator, in a new session or an old one.
  it("sends a new session's plain message as orchestrate", () => {
    expect(resolveSubmitMode(base())).toEqual({ intent: "orchestrate", reason: "default" });
  });

  it("sends an old session's plain message as orchestrate: its history changes nothing", () => {
    const old = idle([
      block({ role: "user", text: "fix the build" }),
      block({ role: "assistant", text: "Done. The build passes." }),
    ]);
    expect(resolveSubmitMode(base({ session: old }))).toEqual({ intent: "orchestrate", reason: "default" });
  });

  // Fails if the owner's choice (a plain agent, plan, typed /orchestrator) is overridden or logged as the default.
  it.each(["default", "plan", "orchestrate"] as const)("leaves a chosen %s as it is", (requested) => {
    expect(resolveSubmitMode(base({ requested, modeDefault: false }))).toEqual({ intent: requested, reason: "chosen" });
  });

  // Fails if Watchman's own turns (a continue, a queued turn) are logged as the owner's choice.
  it("tells a turn Watchman sent from one the owner chose", () => {
    expect(resolveSubmitMode(base({ requested: "default", modeDefault: false, fromOwner: false }))).toEqual({
      intent: "default",
      reason: "auto",
    });
  });
});

describe("resolveSubmitMode: where the default steps aside", () => {
  // Fails if a lead already in a run starts a second proposal per message.
  it("keeps a lead in an active or paused run a plain turn", () => {
    expect(resolveSubmitMode(base({ inRun: true }))).toEqual({ intent: "default", reason: "in-run" });
  });

  // Fails if a worker session (its lead's, shown in its panel) starts its own orchestration.
  it("keeps a worker a plain turn", () => {
    expect(resolveSubmitMode(base({ session: { ...idle(), orchestrationLeadId: "lead-1" } }))).toEqual({
      intent: "default",
      reason: "in-run",
    });
  });

  // Fails if an Inbox discussion is planned as a project run.
  it("keeps an Inbox ask a plain turn", () => {
    const inboxAsk = { kind: "card" } as unknown as Session["inboxAsk"];
    expect(resolveSubmitMode(base({ session: { ...idle(), inboxAsk } }))).toEqual({ intent: "default", reason: "answer" });
  });

  // Fails if "yes, do it" to an agent's question starts a new orchestration.
  it("treats a message after a question card as its answer", () => {
    const pendingQuestion = { requestId: 1, questions: [] } as unknown as Session["pendingQuestion"];
    expect(resolveSubmitMode(base({ session: { ...idle(), pendingQuestion } }))).toEqual({
      intent: "default",
      reason: "answer",
    });
  });

  it("treats a message after a reply that ends by asking as its answer", () => {
    expect(resolveSubmitMode(base({ replyAsked: true }))).toEqual({ intent: "default", reason: "answer" });
  });

  // Fails if a short reply to a proposal still on the owner's table plans another one.
  it.each(["planning", "ready", "starting"] as const)("treats a message while a proposal is %s as its answer", (status) => {
    const proposal = block({ role: "assistant", orchestration: { status } as never });
    expect(resolveSubmitMode(base({ session: idle([block({ role: "user" }), proposal]) }))).toEqual({
      intent: "default",
      reason: "answer",
    });
  });

  it("treats a message while a plan awaits Build as its answer", () => {
    const plan = block({ role: "plan", plan: { status: "ready" } as never });
    expect(resolveSubmitMode(base({ session: idle([block({ role: "user" }), plan]) }))).toEqual({
      intent: "default",
      reason: "answer",
    });
  });

  // Fails if a proposal the owner already approved, replaced or wrote past keeps every later message "an answer".
  it.each(["approved", "replaced", "invalid"] as const)("is not held by a proposal that is %s", (status) => {
    const proposal = block({ role: "assistant", orchestration: { status } as never });
    expect(resolveSubmitMode(base({ session: idle([block({ role: "user" }), proposal]) })).reason).toBe("default");
  });

  it("is not held by a proposal the owner has written past", () => {
    const proposal = block({ role: "assistant", orchestration: { status: "ready" } as never });
    const later = block({ role: "user", text: "make it smaller" });
    expect(awaitsOwnerAnswer(idle([proposal, later]), false)).toBe(false);
  });
});

describe("the session.submit log line", () => {
  // Fails if the line drops the session, the mode or the reason: the owner reads why a message did or did not
  // use the orchestrator from the Mac's log.
  it("names the session, the mode and the reason", () => {
    expect(submitLogLine("s-1", { intent: "orchestrate", reason: "default" })).toEqual({
      event: "session.submit",
      detail: "session=s-1 mode=orchestrate reason=default",
    });
    expect(submitLogLine("s-2", { intent: "default", reason: "in-run" }).detail).toBe(
      "session=s-2 mode=default reason=in-run",
    );
    expect(submitLogLine("s-3", { intent: "plan", reason: "chosen" }).detail).toBe("session=s-3 mode=plan reason=chosen");
  });

  // Fails if a /btw side question writes no line, or one that reads as a turn.
  it("names a /btw side question", () => {
    expect(btwLogLine("s-4")).toEqual({ event: "session.submit", detail: "session=s-4 mode=btw reason=btw" });
  });

  // Fails if a message sent while the agent works is planned instead of steering or queueing.
  it("keeps a message to a working agent a plain turn", () => {
    expect(resolveSubmitMode(base({ session: { ...idle(), busy: true } }))).toEqual({ intent: "default", reason: "busy" });
  });

  // Talk, questions, research, and feasibility discussions belong directly to the Lead — never subagents.
  it.each([
    "let's talk more about zero-embedding feasibility",
    "research if we can remove embeddings and tell me pros and cons",
    "why did the lead stop? check the logs",
    "can we discuss the architecture first, don't build yet",
    "hi",
  ])("keeps discussion/research '%s' on the Lead instead of spawning subagents", (text) => {
    expect(resolveSubmitMode(base({ text }))).toEqual({ intent: "default", reason: "talk" });
  });

  it.each([
    "implement the zero-embedding retrieval engine across src/",
    "fix the login bug and add unit tests",
    "build the new settings panel",
  ])("routes concrete build request '%s' to orchestrate", (text) => {
    expect(resolveSubmitMode(base({ text }))).toEqual({ intent: "orchestrate", reason: "default" });
  });
});
