// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import { BAR_DONE_MS, useFinishedAgents, type FinishedAgent } from "./useMinimizeToBar";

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
