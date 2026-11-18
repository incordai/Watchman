// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import { useChatReplies, useReplyOnBar, type ChatReply } from "./useChatReplies";
import { BAR_DONE_MS, minibarStatus, useFinishedAgents, type FinishedAgent } from "./useMinimizeToBar";

let host: HTMLDivElement;
let root: Root;
let seen: FinishedAgent[] = [];

function Probe({ sessions }: { sessions: Session[] }) {
  seen = useFinishedAgents(sessions);
  return null;
}

const session = (patch: Partial<Session>): Session => ({ ...newSession("claude", "/work/a"), ...patch });
const show = (sessions: Session[]) => act(() => root.render(createElement(Probe, { sessions })));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The owner, 2026-10-29: a pet on the bar says "task done" for the worker that finished.
describe("the agents that just finished", () => {
  it("keeps a session whose turn ended for a few seconds, then lets it go", () => {
    show([session({ id: "a", title: "Fix login", busy: true })]);
    expect(seen).toEqual([]);
    show([session({ id: "a", title: "Fix login", busy: false })]);
    expect(seen.map((f) => [f.id, f.title])).toEqual([["a", "Fix login"]]);
    act(() => vi.advanceTimersByTime(BAR_DONE_MS + 1));
    expect(seen).toEqual([]);
  });

  it("drops one that is busy again, and never lists one that was never busy", () => {
    show([session({ id: "a", busy: true }), session({ id: "b" })]);
    show([session({ id: "a" }), session({ id: "b" })]);
    expect(seen.map((f) => f.id)).toEqual(["a"]);
    show([session({ id: "a", busy: true }), session({ id: "b" })]);
    expect(seen).toEqual([]);
  });
});

// The owner, 2026-10-29: "even I send chat hi, same, no other action". A Chat
// reply was not a session, so the bar's label and pet never saw it.
describe("a Chat reply on the bar", () => {
  let replies: readonly ChatReply[] = [];
  function Page({ busy, text }: { busy: boolean; text: string }) {
    useReplyOnBar("c1", "Say hi", busy, Boolean(text));
    return null;
  }
  function Bar() {
    replies = useChatReplies();
    return null;
  }
  const page = (busy: boolean, text = "") =>
    act(() => root.render(createElement("div", null, createElement(Page, { busy, text }), createElement(Bar))));

  it("is thinking until its first words, typing while they stream, and gone when it ends", () => {
    page(true);
    expect(replies).toEqual([{ id: "chat:c1", title: "Say hi", doing: "Thinking" }]);
    page(true, "Hi");
    expect(replies).toEqual([{ id: "chat:c1", title: "Say hi", doing: "Typing" }]);
    page(false, "Hi there");
    expect(replies).toEqual([]);
  });

  it("leaves the bar when its page closes mid-reply", () => {
    page(true);
    act(() => root.render(createElement(Bar)));
    expect(replies).toEqual([]);
  });

  it("is counted, named and given a pet like a session at work", () => {
    const chat = { id: "chat:c1", title: "Say hi", doing: "Typing" };
    const status = minibarStatus([], [], [chat]);
    expect(status.working).toBe(1);
    expect(status.doing).toBe("Typing");
    expect(status.agents).toEqual([{ ...chat, done: false }]);
    const both = minibarStatus([session({ id: "a", busy: true })], [], [chat]);
    expect(both.working).toBe(2);
    expect(both.doing).toBe("");
    expect(both.agents.map((a) => a.id)).toEqual(["a", "chat:c1"]);
  });
});
