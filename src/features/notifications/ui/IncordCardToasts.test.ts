// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ pending: [] as unknown[], proxy: {} as unknown }));
const announced = vi.hoisted(() => [] as string[]);

vi.mock("../../memory/model/memoryEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../memory/model/memoryEngine")>();
  return {
    ...actual,
    engineJson: vi.fn(async (path: string) => {
      if (path === "/v1/owner/pending") return engine.pending;
      if (path === "/v1/owner/proxy") return engine.proxy;
      throw new Error(`unexpected ${path}`);
    }),
  };
});
vi.mock("../model/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../model/notifications")>();
  return { ...actual, announceIncord: vi.fn(async (id: string) => void announced.push(id)) };
});
vi.mock("../../voice/model/notificationSpeech", () => ({
  readCardAloud: vi.fn(async () => undefined),
  readNotificationAloud: vi.fn(async () => undefined),
  readDecisionAloud: vi.fn(async () => undefined),
  sayProxyHandling: vi.fn(async () => undefined),
  isVoiceModeOpen: () => false,
  voiceModeSessionId: () => null,
}));

import { engineJson } from "../../memory/model/memoryEngine";
import { setDecisionFooterSlot } from "../model/decisionFooterSlot";
import { NoticeStack } from "../../../app/shell/NoticeStack";
import type { Session } from "../../sessions/model/session";
import {
  claimInlineSession,
  claimInlineTokens,
  releaseInlineSession,
  releaseInlineTokens,
  resetInlineClaimsForTests,
} from "../model/inlineCardClaims";
import { setWindowOnBar } from "../model/noticePlace";
import { IncordCardToasts } from "./IncordCardToasts";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // No EventSource: the toasts read once and on the backstop timer.
  vi.stubGlobal("EventSource", undefined);
  // A machine where no Proxy or Auditor was ever created in Watchman.
  localStorage.clear();
  announced.length = 0;
  // The proxy is on in "Chat" by that project's own mode.
  engine.proxy = { briefs: [{ project: "Chat", paused: false, decision: { mode: "recommend" } }] };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  resetInlineClaimsForTests();
  setWindowOnBar(false);
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const card = (token: string, project: string, title: string, expiresIn = 43200) => ({
  token,
  title,
  detail: `project: ${project}\ncommand: git push`,
  severity: 3,
  source: "guard",
  project,
  created_at: Math.floor(Date.now() / 1000),
  expires_at: Math.floor(Date.now() / 1000) + expiresIn,
});

async function mount() {
  // In the app's one notice stack, as `App.tsx` mounts them.
  await act(async () => root.render(createElement(Fragment, null, createElement(NoticeStack), createElement(IncordCardToasts))));
  // Let both reads settle and the announcement effect run.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("what the cards ask the engine for", () => {
  /** The owner stream, as the phone's piped one or the browser's would deliver it. */
  class FakeStream {
    static open: FakeStream[] = [];
    listeners = new Map<string, () => void>();
    constructor(readonly url: string) {
      FakeStream.open.push(this);
    }
    addEventListener(type: string, listener: () => void) {
      this.listeners.set(type, listener);
    }
    close() {}
    emit(type: string) {
      this.listeners.get(type)?.();
    }
  }

  it("reads the cards once for a burst of card events, and leaves the proxy's setup to the backstop", async () => {
    FakeStream.open = [];
    vi.stubGlobal("EventSource", FakeStream);
    engine.pending = [];
    await mount();
    const calls = () => vi.mocked(engineJson).mock.calls.map(([path]) => path);
    const before = calls().length;

    const owner = FakeStream.open.find((s) => s.url.endsWith("/v1/owner/stream"))!;
    await act(async () => {
      for (let i = 0; i < 5; i++) owner.emit(i % 2 ? "decided" : "pending");
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));

    const after = calls().slice(before);
    expect(after).toEqual(["/v1/owner/pending"]);
  });
});

describe("decision cards over the app", () => {
  it("shows a terminal agent's card with no Proxy or Auditor set up here, as the owner's call", async () => {
    engine.pending = [card("t-other", "D:/Projects/ball-game", "Guard blocked: push")];
    await mount();
    expect(document.body.textContent).toContain("Guard blocked: push");
    expect(document.body.textContent).toContain("Your call");
    expect(announced).toEqual(["card:t-other"]);
  });

  it("shows a newer proxy card first and still announces only the owner's call", async () => {
    engine.pending = [
      card("t-other", "D:/Projects/ball-game", "Owner card"),
      { ...card("t-chat", "D:/Projects/Chat", "Watched card"), created_at: Math.floor(Date.now() / 1000) + 1 },
    ];
    await mount();
    expect(document.body.querySelector("article:not([hidden]) h3")?.textContent).toBe("Watched card");
    // The stack's own disclosure, not a card's "Show details".
    const disclosure = document.querySelector<HTMLButtonElement>("[data-notice-stack] > button[aria-controls][aria-expanded]")!;
    expect(disclosure.textContent).toBe("Show 1 older notice");
    act(() => disclosure.click());
    expect([...document.querySelectorAll("article:not([hidden]) h3")].map((h) => h.textContent)).toEqual(["Owner card", "Watched card"]);
    expect(announced).toEqual(["card:t-other"]);
  });

  // The owner's Mac, 2026-11-23: a worker's guard cards were on the owner's screen while the proxy (deciding there) was still
  // reviewing them, the owner answered first, and the proxy's verdict was recorded, not applied. The review of proxy-first,
  // 2026-11-24: guessed from the proxy's settings here, a card the engine had announced at once (above the project's
  // ceiling, so the proxy could never decide it) was hidden too. EXACTLY the engine's held cards are hidden. Fails if a held
  // card reaches the owner before the hand-over, a card the engine did not hold is hidden, or a handed-over one is not
  // shown as theirs.
  it("hides exactly the cards the engine holds for the proxy, until it hands them over", async () => {
    engine.proxy = { briefs: [{ project: "Chat", paused: false, decision: { mode: "decide" } }] };
    engine.pending = [
      { ...card("t-held", "D:/Projects/Chat", "Worker guard: npm install"), held: true },
      { ...card("t-announced", "D:/Projects/Chat", "Worker guard: rm -r build"), severity: 5 },
    ];
    await mount();
    expect(document.body.textContent).not.toContain("Worker guard: npm install");
    expect(document.body.textContent).toContain("Worker guard: rm -r build");
    expect(announced).not.toContain("card:t-held");
    act(() => root.unmount());
    root = createRoot(container);
    announced.length = 0;
    engine.pending = [{ ...card("t-held", "D:/Projects/Chat", "Worker guard: npm install"), held: false, proxy_reviewed: true }];
    await mount();
    expect(document.body.textContent).toContain("Worker guard: npm install");
    expect(document.body.textContent).toContain("Your call");
    expect(announced).toEqual(["card:t-held"]);
  });

  it("says which Watchman session a card is from, and clicking its title opens that chat", async () => {
    engine.pending = [
      {
        ...card("t-q", "D:/Projects/small-poll", "Which database should I use?"),
        source: "continuation",
        session_id: "cli-1",
        questions: [{ question: "Which database should I use?", options: [{ label: "SQLite", description: "" }] }],
      },
    ];
    const onOpenSession = vi.fn();
    const sessions = [
      { id: "s1", providerSessionId: "cli-1", title: "Poll chat", harness: "claude", cwd: "D:/Projects/small-poll", blocks: [] },
    ] as unknown as Session[];
    await act(async () =>
      root.render(createElement(Fragment, null, createElement(NoticeStack), createElement(IncordCardToasts, { sessions, onOpenSession }))),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.body.textContent).toContain("Poll chat · small-poll");
    act(() => document.body.querySelector<HTMLButtonElement>("h3 button")!.click());
    expect(onOpenSession).toHaveBeenCalledWith("s1");
  });

  it("never shows a card past its deadline, and brings the next one forward when the front one runs out", async () => {
    engine.pending = [
      card("t-old", "D:/Projects/ball-game", "Already expired", -5),
      card("t-next", "D:/Projects/ball-game", "Next in line"),
      { ...card("t-soon", "D:/Projects/ball-game", "About to expire", 2), created_at: Math.floor(Date.now() / 1000) + 1 },
    ];
    await mount();
    expect(document.body.textContent).not.toContain("Already expired");
    expect(document.body.querySelector("article:not([hidden]) h3")?.textContent).toBe("About to expire");
    expect(document.body.textContent).toContain("Show 1 older notice");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2600)));
    expect(document.body.querySelector("h3")?.textContent).toBe("Next in line");
    expect(document.body.textContent).not.toContain("older notice");
  });

  it("takes a card down when the agent stops waiting, long before the engine's expiry", async () => {
    engine.pending = [{ ...card("t-wait", "D:/Projects/ball-game", "Agent waiting"), wait_until: Math.floor(Date.now() / 1000) + 2 }];
    await mount();
    expect(document.body.textContent).toContain("agent waits 0:0");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2600)));
    expect(document.body.textContent).not.toContain("Agent waiting");
  });

  it("auto-opens the originating terminal session when a popup card expires", async () => {
    engine.pending = [
      {
        ...card("t-auto-open", "D:/Projects/small-poll", "Approve command", 2),
        session_id: "cli-exp-1",
      },
    ];
    const onOpenSession = vi.fn();
    const sessions = [
      { id: "s-exp", providerSessionId: "cli-exp-1", title: "Poll chat", harness: "claude", cwd: "D:/Projects/small-poll", blocks: [] },
    ] as unknown as Session[];
    await act(async () =>
      root.render(createElement(Fragment, null, createElement(NoticeStack), createElement(IncordCardToasts, { sessions, onOpenSession }))),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(onOpenSession).not.toHaveBeenCalled();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2600)));
    expect(onOpenSession).toHaveBeenCalledWith("s-exp");
  });

  const minimizeFront = async () => {
    const button = document.body.querySelector<HTMLButtonElement>('article:not([hidden]) button[aria-label="Minimize"]');
    expect(button, "the front card's −").not.toBeNull();
    await act(async () => button!.click());
  };

  it("minimizes one card at a time into the footer, each its own chip that brings that card back", async () => {
    const slot = document.createElement("span");
    document.body.append(slot);
    setDecisionFooterSlot(slot);
    try {
      engine.pending = [
        card("t-first", "D:/Projects/ball-game", "First card"),
        { ...card("t-second", "D:/Projects/ball-game", "Second card"), created_at: Math.floor(Date.now() / 1000) + 1 },
      ];
      await mount();
      await minimizeFront();
      // The newest minimized card moves to the footer; the older one takes its place.
      expect(document.body.querySelector("h3")?.textContent).toBe("First card");
      const chips = [...slot.querySelectorAll("button")];
      expect(chips.map((chip) => chip.title)).toEqual(["Second card"]);
      expect(chips[0]!.textContent).toContain("Guard blocked");
      // A minimized card keeps its timeline: the chip drains as its time runs.
      expect(chips[0]!.querySelector('[role="progressbar"]')).not.toBeNull();
      await minimizeFront();
      expect(document.body.querySelector("h3")).toBeNull();
      expect([...slot.querySelectorAll("button")].map((chip) => chip.title)).toEqual(["First card", "Second card"]);
      await act(async () => slot.querySelector<HTMLButtonElement>('button[title="First card"]')!.click());
      expect(document.body.querySelector("h3")?.textContent).toBe("First card");
      expect([...slot.querySelectorAll("button")].map((chip) => chip.title)).toEqual(["Second card"]);
    } finally {
      setDecisionFooterSlot(null);
    }
  });

  it("keeps a minimized card's chip under the pile on a page with no footer", async () => {
    engine.pending = [card("t-other", "D:/Projects/ball-game", "Owner card")];
    await mount();
    await minimizeFront();
    expect(document.body.querySelector("h3")).toBeNull();
    expect(document.body.querySelector<HTMLButtonElement>('button[title="Owner card"]')).not.toBeNull();
  });

  it("suppresses floating desktop popups for cards claimed inline by an open terminal or ProxyChat, and restores them when minimized to the bar", async () => {
    engine.pending = [
      { ...card("t-inline-session", "D:/Projects/small-poll", "Terminal guard card"), session_id: "cli-open-1" },
      card("t-inline-proxy", "D:/Projects/small-poll", "Proxy chat card"),
    ];
    const sessions = [
      { id: "s-open", providerSessionId: "cli-open-1", title: "Open terminal", harness: "claude", cwd: "D:/Projects/small-poll", blocks: [] },
    ] as unknown as Session[];
    claimInlineSession("pane-1", "s-open");
    claimInlineTokens("proxy-chat-1", ["t-inline-proxy"]);
    await act(async () =>
      root.render(createElement(Fragment, null, createElement(NoticeStack), createElement(IncordCardToasts, { sessions }))),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.body.querySelector("article")).toBeNull();

    // When minimized to the bar, floating delivery resumes so the user still gets the notification.
    act(() => setWindowOnBar(true));
    expect(document.body.textContent).toContain("Terminal guard card");

    // Back on desktop: releasing claims restores the floating popups.
    act(() => {
      setWindowOnBar(false);
      releaseInlineSession("pane-1");
      releaseInlineTokens("proxy-chat-1");
    });
    expect(document.body.querySelector("article:not([hidden])")).not.toBeNull();
  });
});
