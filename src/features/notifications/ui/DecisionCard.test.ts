// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ replies: [] as unknown[], calls: [] as unknown[] }));

vi.mock("../../memory/model/memoryEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../memory/model/memoryEngine")>();
  return {
    ...actual,
    engineJson: vi.fn(async (_path: string, init?: { json?: unknown }) => {
      engine.calls.push(init?.json);
      return engine.replies.shift() ?? { ok: true, result: "acted" };
    }),
  };
});

import { parseCard } from "../../memory/model/ownerConsole";
import { DecisionCard } from "./DecisionCard";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  engine.replies = [];
  engine.calls = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const card = (fields: Record<string, unknown>) =>
  parseCard({
    token: "tok",
    title: "Guard blocked (Rule 1): rewrite",
    detail: "project: D:/app\ncommand: cargo test\nApprove = allow it.",
    severity: 5,
    source: "guard",
    project: "D:/app",
    created_at: Math.floor(Date.now() / 1000) - 120,
    expires_at: Math.floor(Date.now() / 1000) + 7200,
    proxy_reviewed: true,
    proxy_note: "recommends approve — tests only",
    ...fields,
  });

function render(fields: Record<string, unknown>, onDone = vi.fn(), proxyWatching = true, onExpired = vi.fn()) {
  act(() => root.render(createElement(DecisionCard, { card: card(fields), proxyWatching, onDone, onExpired })));
  return onDone;
}

/**
 * EVEN ON BOTH SIDES. The body kept 40px on the right for the minimise button
 * and 14px on the left, so every line had almost three times the space on the
 * right (the owner, 2026-10-22). Only the top row, beside the button, keeps room.
 */
it("pads a minimisable card evenly, leaving room for the button only in its top row", () => {
  act(() =>
    root.render(
      createElement(DecisionCard, { card: card({}), proxyWatching: true, onDone: vi.fn(), onMinimize: vi.fn() }),
    ),
  );
  const title = container.querySelector("h3")!;
  const body = title.parentElement!;
  expect(body.className).toContain("px-3.5");
  expect(body.className).not.toMatch(/\bpr-10\b/);
  const topRow = body.firstElementChild as HTMLElement;
  expect(topRow.className).toContain("pr-7");
});

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.textContent?.startsWith(label));

async function click(label: string) {
  const target = button(label);
  expect(target, `button ${label}`).toBeDefined();
  await act(async () => target!.click());
}

function type(selector: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(selector)!;
  expect(input, selector).not.toBeNull();
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const twoOptions = {
  question: "Which mode?",
  header: "Mode",
  multi_select: false,
  options: [
    { label: "Fast", description: "skip the slow tests" },
    { label: "Full", description: "run everything" },
  ],
};

describe("a decision card", () => {
  it("shows the command, the proxy's recommendation, whose move it is and when it expires", () => {
    render({});
    expect(container.querySelector("pre")?.textContent).toBe("cargo test");
    expect(container.textContent).toContain("Proxy: recommends approve — tests only");
    expect(container.textContent).toContain("Your call");
    expect(container.textContent).toContain("2 h 0 min left");
    expect(container.textContent).toContain("Guard blocked");
  });

  it("answers an agent's single choose-one question on one click, with the option it picked", async () => {
    const done = render({ source: "continuation", questions: [twoOptions] });
    expect(button("Approve")).toBeUndefined();
    await click("Full");
    expect(engine.calls).toEqual([{ token: "tok", verb: "change", note: "Full", pin: "" }]);
    expect(done).toHaveBeenCalledOnce();
  });

  it("sends several questions' picks together, each named", async () => {
    render({
      source: "continuation",
      questions: [twoOptions, { ...twoOptions, question: "Where?", header: "Scope", multi_select: true, options: [{ label: "src" }, { label: "tests" }] }],
    });
    await click("Fast");
    await click("src");
    await click("tests");
    await click("Send answer");
    expect(engine.calls).toEqual([{ token: "tok", verb: "change", note: "Mode: Fast; Scope: src, tests", pin: "" }]);
  });

  it("asks for the PIN when the engine wants one, and answers with it", async () => {
    engine.replies = [{ ok: false, result: "pin_required" }, { ok: true, result: "acted" }];
    const done = render({});
    await click("Approve");
    expect(done).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Enter your PIN");
    expect(button("Approve")?.disabled).toBe(true);
    type('input[aria-label="Your PIN"]', "4321");
    await click("Approve");
    expect(engine.calls).toEqual([
      { token: "tok", verb: "approve", note: "", pin: "" },
      { token: "tok", verb: "approve", note: "", pin: "4321" },
    ]);
    expect(done).toHaveBeenCalledOnce();
  });

  it("asks the proxy what it is and keeps the card open", async () => {
    const done = render({});
    await click("What is it?");
    expect(engine.calls).toEqual([{ token: "tok", verb: "info", note: "", pin: "" }]);
    expect(done).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Asked the proxy to explain it");
  });

  it("sends a revision in the owner's own words", async () => {
    const done = render({});
    await click("Revise…");
    type('input[aria-label="What should change"]', "run only the unit tests");
    await click("Send");
    expect(engine.calls).toEqual([{ token: "tok", verb: "change", note: "run only the unit tests", pin: "" }]);
    expect(done).toHaveBeenCalledOnce();
  });

  it("says the proxy is on a card it has not reviewed yet in a project it watches", () => {
    render({ source: "forward", proxy_reviewed: false, proxy_note: "" });
    expect(container.textContent).toContain("Proxy is on it");
  });

  it("counts down each second and leaves when the engine's deadline passes", () => {
    vi.useFakeTimers();
    try {
      const now = Math.floor(Date.now() / 1000);
      const expired = vi.fn();
      render({ created_at: now - 60, expires_at: now + 3 }, vi.fn(), true, expired);
      expect(container.textContent).toContain("0:03 left");
      expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("5");
      // The timeline runs along the card's bottom edge, below its buttons.
      expect(container.querySelector("article")?.lastElementChild?.getAttribute("role")).toBe("progressbar");
      act(() => vi.advanceTimersByTime(1000));
      expect(container.textContent).toContain("0:02 left");
      expect(expired).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(2000));
      expect(expired).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says it is the owner's call at once where the proxy does not watch", () => {
    render({ source: "forward", proxy_reviewed: false, proxy_note: "" }, vi.fn(), false);
    expect(container.textContent).toContain("Your call");
    expect(container.textContent).not.toContain("Proxy is on it");
  });

  // The owner, 2026-11-14: a question's card says which session and project it is from, and its
  // title opens the chat.
  it("names the session it is from beside its project, and its title opens that chat", () => {
    const onOpen = vi.fn();
    act(() =>
      root.render(
        createElement(DecisionCard, {
          card: card({ title: "Which database should I use?", source: "continuation", project: "D:/Projects/small-poll" }),
          proxyWatching: false,
          onDone: vi.fn(),
          onExpired: vi.fn(),
          origin: { title: "Poll chat", onOpen },
        }),
      ),
    );
    const top = container.querySelector("h3")!.parentElement!.firstElementChild!;
    expect(top.textContent).toContain("Poll chat · small-poll");
    const title = container.querySelector<HTMLButtonElement>("h3 button[data-open-chat]")!;
    expect(title.textContent).toBe("Which database should I use?");
    act(() => title.click());
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("is plain text, with no chat to open, when no Watchman session is behind it", () => {
    render({ title: "Guard blocked (Rule 1): rewrite" });
    expect(container.querySelector("h3 button")).toBeNull();
    expect(container.querySelector("h3")!.textContent).toBe("Guard blocked (Rule 1): rewrite");
  });
});
