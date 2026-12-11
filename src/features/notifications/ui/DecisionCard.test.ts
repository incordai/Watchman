// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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

// A palette option's set comes from the memory engine (`designPalette.ts`); a preview is read through the app.
const palettes = vi.hoisted(() => ({
  fetch: vi.fn<(seed: string) => Promise<{ swatches: string[]; darkSwatches: string[] } | null>>(async () => null),
}));
vi.mock("../../sessions/model/designPalette", () => ({ fetchPaletteSwatches: palettes.fetch }));
vi.mock("../../../platform/tauri/fs", () => ({
  readBinaryFile: vi.fn(async () => new Uint8Array([137, 80, 78, 71])),
}));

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
  it("hides command, guard details, and proxy recommendation inside slide-open details and keeps icon buttons on one line", () => {
    render({});
    // Guard/proxy extra info (command, files/rest, proxy note) stays hidden inside slide-open details until opened.
    expect(container.textContent).not.toContain("cargo test");
    expect(container.textContent).not.toContain("Proxy: recommends approve — tests only");
    expect(container.querySelector("[data-notice-details-text]")).toBeNull();
    act(() => container.querySelector<HTMLButtonElement>("[data-notice-details] button")!.click());
    const detailsText = container.querySelector("[data-notice-details-text]")?.textContent ?? "";
    expect(detailsText).toContain("cargo test");
    expect(detailsText).toContain("Proxy: recommends approve — tests only");
    expect(container.textContent).toContain("Your call");
    expect(container.textContent).toContain("2 h 0 min left");
    expect(container.textContent).toContain("Guard blocked");
    // Footer action buttons keep icons and stay on one non-wrapping row.
    const approveBtn = button("Approve")!;
    const dismissBtn = button("Dismiss")!;
    expect(approveBtn.querySelector("svg")).not.toBeNull();
    expect(dismissBtn.querySelector("svg")).not.toBeNull();
    expect(approveBtn.parentElement?.className).toContain("flex-nowrap");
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

/*
 * LOOK CHOICES ARE SHOWN, NEVER WORDS (the owner, 2026-11-17). The engine routes agy's ask_question
 * and every other engine question here with label + description per option; the picture rides as
 * lines at the end of the description (`questionVisuals.ts`), drawn by the same tile as the
 * session's own question form (`sessions/ui/OptionTile.tsx`).
 */
describe("a decision card's look choices", () => {
  const looks = {
    question: "Which look?",
    header: "Look",
    multi_select: false,
    options: [
      { label: "Ocean", description: "Calm blues.\nswatches: #0b1020 #1d4ed8\ndark: #f8fafc\ntag: Cool" },
      { label: "Sunset", description: "css: linear-gradient(135deg, #ff7e5f, #feb47b)" },
      { label: "Calm", description: "From the engine.\npalette: calm" },
      { label: "Navy", description: "" },
      { label: "Plain", description: "Just words." },
    ],
  };

  // Fails if a drawn option is shown as text, or its raw lines leak into the card.
  it("draws tiles from the lines, and never shows the lines as text", async () => {
    palettes.fetch.mockResolvedValueOnce({ swatches: ["#fafbff", "#2563eb"], darkSwatches: ["#0a0f1a"] });
    render({ source: "continuation", questions: [looks] });
    await act(async () => undefined);
    const tiles = [...container.querySelectorAll<HTMLButtonElement>("[data-option-card]")];
    expect(tiles).toHaveLength(4);
    expect(tiles.map((tile) => tile.textContent)).toEqual([
      expect.stringContaining("Ocean"),
      expect.stringContaining("Sunset"),
      expect.stringContaining("Calm"),
      expect.stringContaining("Navy"),
    ]);
    expect(tiles[0]!.textContent).toContain("Calm blues.");
    expect(tiles[0]!.textContent).toContain("Cool");
    expect(tiles[0]!.querySelectorAll("[data-option-swatches] > span")).toHaveLength(2);
    expect(tiles[1]!.querySelector("[data-option-css]")).not.toBeNull();
    expect(palettes.fetch).toHaveBeenCalledWith("calm");
    const calmChips = tiles[2]!.querySelectorAll("[data-option-swatches] > span")[0]!.children;
    expect([...calmChips].map((chip) => chip.getAttribute("title"))).toEqual(["#fafbff", "#2563eb"]);
    // A colour's name alone is a swatch of it.
    expect(
      [...tiles[3]!.querySelectorAll("[data-option-swatches] span[title]")].map((chip) => chip.getAttribute("title")),
    ).toContain("#000080");
    for (const raw of ["swatches:", "css:", "palette:", "dark:", "tag:", "linear-gradient"])
      expect(container.textContent, raw).not.toContain(raw);
    // A text-only option is a row as before.
    expect(button("Plain")?.textContent).toBe("Plain — Just words.");
  });

  // Fails if a tile loses the card's pick (one click answers a single choose-one question).
  it("answers with the tile the owner picked", async () => {
    const done = render({ source: "continuation", questions: [looks] });
    const ocean = [...container.querySelectorAll<HTMLButtonElement>("[data-option-card]")][0]!;
    await act(async () => ocean.click());
    expect(engine.calls).toEqual([{ token: "tok", verb: "change", note: "Ocean", pin: "" }]);
    expect(done).toHaveBeenCalledOnce();
  });

  // Fails if picking tiles in a several-question card, the own answer or the PIN stop working.
  it("keeps picks across questions, the own answer and the PIN", async () => {
    render({
      source: "continuation",
      pin_required: true,
      questions: [looks, { ...looks, question: "Accent?", header: "Accent", options: [{ label: "Coral", description: "" }] }],
    });
    type('input[type="password"]', "1234");
    const tiles = [...container.querySelectorAll<HTMLButtonElement>("[data-option-card]")];
    await act(async () => tiles[1]!.click());
    expect(tiles[1]!.getAttribute("aria-pressed")).toBe("true");
    const own = [...container.querySelectorAll<HTMLButtonElement>("[data-own-answer]")][1]!;
    await act(async () => own.click());
    type('input[aria-label="Your own answer to: Accent?"]', "Teal-ish");
    await click("Send answer");
    expect(engine.calls.at(-1)).toEqual({ token: "tok", verb: "change", note: "Look: Sunset; Accent: Teal-ish", pin: "1234" });
  });
});

/**
 * THE PROXY'S QUESTION IS A POPUP CARD (the owner, 2026-11-20): its choices are the options, picking one answers the
 * proxy (the engine posts it back into the proxy chat), and a question with no choices takes the answer in words.
 * Fails if the card shows the proxy's question as an approval, loses its choices, or cannot be answered in words.
 */
describe("the proxy's question card", () => {
  const ask = { source: "proxy-ask", proxy_reviewed: false, proxy_note: "", severity: 3, title: "Who is it for first?", detail: "Who is it for first?" };

  it("offers the proxy's choices and answers the proxy with the one picked", async () => {
    const done = render({
      ...ask,
      questions: [
        { question: "Who is it for first?", header: "Proxy", multi_select: false, options: [{ label: "Solo developers", description: "" }, { label: "Small teams", description: "" }] },
      ],
    });
    expect(container.textContent).toContain("Proxy asks you");
    expect(container.textContent).toContain("Your call");
    expect(container.textContent).not.toContain("Proxy is on it");
    expect(button("Approve")).toBeUndefined();
    expect(button("Answer in the chat")).toBeDefined();
    await click("Small teams");
    expect(engine.calls).toEqual([{ token: "tok", verb: "change", note: "Small teams", pin: "" }]);
    expect(done).toHaveBeenCalledOnce();
  });

  it("takes the owner's own words when the question has no choices", async () => {
    const done = render({ ...ask, questions: [] });
    expect(button("Approve")).toBeUndefined();
    expect(button("Revise…")).toBeUndefined();
    expect(button("Send answer")?.hasAttribute("disabled")).toBe(true);
    type('input[aria-label="Your answer to the proxy"]', "  Solo devs, in Europe ");
    await click("Send answer");
    expect(engine.calls).toEqual([{ token: "tok", verb: "change", note: "Solo devs, in Europe", pin: "" }]);
    expect(done).toHaveBeenCalledOnce();
  });

  it("leaves the question in the proxy chat when the card is closed without an answer", async () => {
    const done = render({ ...ask, questions: [] });
    await click("Answer in the chat");
    expect(engine.calls).toEqual([{ token: "tok", verb: "dismiss", note: "", pin: "" }]);
    expect(done).toHaveBeenCalledOnce();
  });
});
