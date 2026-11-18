// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A preview image is read through the app and shown from memory (`usePreviewUrl.ts`).
vi.mock("../../../platform/tauri/fs", () => ({
  readBinaryFile: vi.fn(async () => new Uint8Array([137, 80, 78, 71])),
}));
// A palette option's set comes from the memory engine (`designPalette.ts`).
const engine = vi.hoisted(() => ({
  fetch: vi.fn<(seed: string) => Promise<{ swatches: string[]; darkSwatches: string[] } | null>>(async () => null),
}));
vi.mock("../model/designPalette", () => ({ fetchPaletteSwatches: engine.fetch }));
// A gallery's backgrounds come from the memory engine too (`designBackgrounds.ts`); the rest of that model is real.
const backgrounds = vi.hoisted(() => ({
  list: [
    { id: "teal-glow", name: "Teal Glow", mode: "light", style: [["background-image", "radial-gradient(125% 125% at 50% 90%, #ffffff 40%, #14b8a6 100%)"]] },
    { id: "pink-glow", name: "Pink Glow", mode: "light", base: "#ffffff", style: [["background-image", "radial-gradient(125% 125% at 50% 90%, #ffffff 40%, #ec4899 100%)"]] },
    { id: "azure-depths", name: "Azure Depths", mode: "dark", style: [["background", "radial-gradient(125% 125% at 50% 100%, #000000 40%, #010133 100%)"]] },
  ],
}));
vi.mock("../model/designBackgrounds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/designBackgrounds")>()),
  fetchBackgrounds: async () => backgrounds.list,
}));

import { QuestionForm } from "./QuestionForm";
import type {
  UserQuestionPrompt,
  UserQuestionReply,
} from "../model/userQuestion";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function prompt(multiSelect = false): UserQuestionPrompt {
  return {
    requestId: 7,
    questions: [
      {
        id: "colour",
        prompt: "Pick a colour",
        multiSelect,
        allowCustom: false,
        options: [
          { id: "red", label: "Red" },
          { id: "green", label: "Green" },
          { id: "blue", label: "Blue" },
        ],
      },
    ],
  };
}

function renderQuestion(
  onReply: (requestId: number, reply: UserQuestionReply) => void = vi.fn(),
  multiSelect = false,
) {
  act(() =>
    root.render(
      createElement(QuestionForm, {
        prompt: prompt(multiSelect),
        onReply,
      }),
    ),
  );
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
  );
}

function keyDown(target: Element, key: string) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

describe("QuestionForm keyboard navigation", () => {
  it("moves the highlighted option with arrow keys and selects it with Enter", () => {
    const onReply = vi.fn();
    const options = renderQuestion(onReply);

    expect(options[0].tabIndex).toBe(0);
    expect(options[1].tabIndex).toBe(-1);
    act(() => options[0].focus());

    keyDown(options[0], "ArrowDown");
    expect(document.activeElement).toBe(options[1]);
    expect(options[1].dataset.highlighted).toBe("true");
    expect(options[1].tabIndex).toBe(0);

    keyDown(options[1], "Enter");
    expect(options[1].getAttribute("aria-pressed")).toBe("true");

    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[type="submit"]')!
        .click(),
    );
    expect(onReply).toHaveBeenCalledWith(7, {
      kind: "answered",
      answers: { colour: ["green"] },
    });
  });

  it("wraps arrow navigation and supports Home and End", () => {
    const options = renderQuestion();
    act(() => options[0].focus());

    keyDown(options[0], "ArrowUp");
    expect(document.activeElement).toBe(options[2]);

    keyDown(options[2], "Home");
    expect(document.activeElement).toBe(options[0]);

    keyDown(options[0], "End");
    expect(document.activeElement).toBe(options[2]);
  });

  it("uses number keys to focus and select the matching option", () => {
    const options = renderQuestion();
    act(() => options[0].focus());

    keyDown(options[0], "3");

    expect(document.activeElement).toBe(options[2]);
    expect(options[2].getAttribute("aria-pressed")).toBe("true");
    expect(options[2].getAttribute("aria-keyshortcuts")).toBe("3");
  });

  it("toggles highlighted options for multi-select questions", () => {
    const options = renderQuestion(vi.fn(), true);
    act(() => options[0].focus());

    keyDown(options[0], "Enter");
    keyDown(options[0], "ArrowDown");
    keyDown(options[1], " ");

    expect(options[0].getAttribute("aria-pressed")).toBe("true");
    expect(options[1].getAttribute("aria-pressed")).toBe("true");

    keyDown(options[1], " ");
    expect(options[1].getAttribute("aria-pressed")).toBe("false");
  });
});

const ask = (requestId: number, questions: UserQuestionPrompt["questions"]): UserQuestionPrompt => ({ requestId, questions });
const q = (id: string, options: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
  id,
  prompt: `Question ${id}?`,
  multiSelect: false,
  allowCustom: false,
  options: options as UserQuestionPrompt["questions"][number]["options"],
  ...extra,
});
const named = (id: string, label = id) => ({ id, label });

function renderAsk(prompt: UserQuestionPrompt, onReply = vi.fn(), bounded = false) {
  act(() => root.render(createElement(QuestionForm, { prompt, onReply, bounded })));
  return onReply;
}
const press = (label: string) => {
  const target = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label);
  expect(target, label).toBeDefined();
  act(() => target!.click());
};

describe("several questions in one ask", () => {
  const four = ask(3, ["a", "b", "c", "d"].map((id) => q(id, [named(`${id}1`), named(`${id}2`)])));

  it("shows every question at once and sends all the answers with one Send", () => {
    const onReply = renderAsk(four);
    expect(container.querySelectorAll("fieldset")).toHaveLength(4);
    expect(container.textContent).toContain("4 questions");
    expect(container.textContent).toContain("1. Question a?");
    expect(container.textContent).toContain("4. Question d?");
    press("a1");
    press("b2");
    press("c1");
    press("d2");
    expect(container.textContent).toContain("4 of 4 answered");
    press("Send");
    expect(onReply).toHaveBeenCalledOnce();
    expect(onReply).toHaveBeenCalledWith(3, {
      kind: "answered",
      answers: { a: ["a1"], b: ["b2"], c: ["c1"], d: ["d2"] },
    });
  });

  it("sends nothing until a question is answered, and leaves an unanswered one out", () => {
    const onReply = renderAsk(four);
    const send = () => [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Send")!;
    expect(send().disabled).toBe(true);
    press("b1");
    expect(send().disabled).toBe(false);
    expect(container.textContent).toContain("1 of 4 answered");
    press("Send");
    expect(onReply).toHaveBeenCalledWith(3, { kind: "answered", answers: { b: ["b1"] } });
  });

  it("skips them all with Skip", () => {
    const onReply = renderAsk(four);
    press("Skip");
    expect(onReply).toHaveBeenCalledWith(3, { kind: "skipped" });
  });

  it("takes a typed answer to any of them through Other", () => {
    const onReply = renderAsk(ask(4, [q("a", [named("a1")], { allowCustom: true }), q("b", [named("b1")])]));
    press("Other");
    const input = container.querySelector<HTMLInputElement>("input[placeholder='Type your answer']")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "my own");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    press("Send");
    expect(onReply).toHaveBeenCalledWith(4, { kind: "answered", answers: { a: ["__custom__"] }, custom: { a: "my own" } });
  });

  it("keeps the title and Send out of the scrolling part, which has a height of its own", () => {
    renderAsk(four, vi.fn(), true);
    const body = container.querySelector("[data-question-body]")!;
    expect(body.className).toMatch(/overflow-y-auto/);
    expect(body.className).toMatch(/\bflex-1\b/);
    expect(body.contains([...container.querySelectorAll("button")].find((b) => b.textContent === "Send")!)).toBe(false);
    // Unbounded, in the transcript, it scrolls within a share of the window instead.
    renderAsk(four, vi.fn(), false);
    expect(container.querySelector("[data-question-body]")!.className).toContain("max-h-[55vh]");
  });

  it("clamps a long question to three lines and opens it in full when it is clicked", () => {
    renderAsk(ask(5, [q("a", [named("a1")], { prompt: "A very long question. ".repeat(30) })]));
    const prompt = container.querySelector<HTMLElement>("fieldset > p")!;
    expect(prompt.className).toContain("line-clamp-3");
    expect(prompt.title).toContain("A very long question.");
    act(() => prompt.click());
    expect(prompt.className).not.toContain("line-clamp-3");
  });
});

describe("options drawn as cards", () => {
  const palette = (index: number) => ({
    id: `p${index}`,
    label: `Palette ${index}`,
    tag: "Light",
    description: "Calm blues",
    swatches: ["#0b1020", "#1d4ed8", "#93c5fd"],
    darkSwatches: ["#f8fafc", "#93c5fd"],
  });

  it("shows swatch rows light over dark, the name, the tag and a count, and a click selects the card", () => {
    const onReply = renderAsk(ask(6, [q("palette", [palette(1), palette(2), palette(3)])]));
    expect(container.textContent).toContain("3 options");
    const cards = container.querySelectorAll<HTMLButtonElement>("[data-option-card]");
    expect(cards).toHaveLength(3);
    const rows = cards[0]!.querySelectorAll("[data-option-swatches] > span");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.children).toHaveLength(3);
    expect(rows[1]!.children).toHaveLength(2);
    expect(rows[0]!.children[1]!.getAttribute("title")).toBe("#1d4ed8");
    expect(cards[0]!.textContent).toContain("Palette 1");
    expect(cards[0]!.textContent).toContain("Light");
    act(() => cards[1]!.click());
    expect(cards[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(cards[0]!.getAttribute("aria-pressed")).toBe("false");
    press("Send");
    expect(onReply).toHaveBeenCalledWith(6, { kind: "answered", answers: { palette: ["p2"] } });
  });

  // The owner, 2026-11-15: the swatches the owner sees are the colours DESIGN.md will hold. Fails if a
  // palette option does not show the engine's set for its seed.
  it("shows the engine's set for a palette option, light over dark", async () => {
    engine.fetch.mockResolvedValue({ swatches: ["#fafbff", "#2563eb", "#0d9488"], darkSwatches: ["#0a0f1a", "#93c5fd"] });
    renderAsk(ask(9, [q("palette", [{ id: "calm", label: "Calm", palette: "calm" }, palette(2)])]));
    await act(async () => undefined);
    expect(engine.fetch).toHaveBeenCalledWith("calm");
    const rows = container.querySelectorAll<HTMLButtonElement>("[data-option-card]")[0]!.querySelectorAll("[data-option-swatches] > span");
    expect([...rows[0]!.children].map((chip) => chip.getAttribute("title"))).toEqual(["#fafbff", "#2563eb", "#0d9488"]);
    expect([...rows[1]!.children].map((chip) => chip.getAttribute("title"))).toEqual(["#0a0f1a", "#93c5fd"]);
  });

  it("draws a CSS background as the card's picture, and never an unsafe one", () => {
    renderAsk(
      ask(7, [
        q("hero", [
          { id: "a", label: "Glow", css: "radial-gradient(circle at 30% 30%, #fde68a, #f59e0b)" },
          { id: "b", label: "Bad", css: "url(https://evil.example/x.png)" },
        ]),
      ]),
    );
    expect(container.querySelectorAll("[data-option-css]")).toHaveLength(1);
    expect(container.querySelectorAll("[data-option-card]")).toHaveLength(1);
    // The one with an unsafe background has no picture, so it is a plain row.
    expect([...container.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Bad")).toBe(true);
  });

  it("keeps plain options, and Other, as rows under the cards", () => {
    renderAsk(ask(8, [q("l", [palette(1), named("plain", "Something plain")], { allowCustom: true })]));
    expect(container.querySelectorAll("[data-option-card]")).toHaveLength(1);
    const labels = [...container.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(labels).toContain("Something plain");
    expect(labels).toContain("Other");
  });

  it("shows a preview image the agent made, and opens it larger", async () => {
    const made = vi.fn(() => "blob:preview-1");
    const revoked = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: made, revokeObjectURL: revoked }));
    await act(async () =>
      root.render(
        createElement(QuestionForm, {
          prompt: ask(9, [q("header", [{ id: "h1", label: "Centred header", preview: "/work/previews/header-1.png" }])]),
          onReply: vi.fn(),
        }),
      ),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(made).toHaveBeenCalledOnce();
    expect(container.querySelector("img")!.getAttribute("src")).toBe("blob:preview-1");
    const enlarge = container.querySelector<HTMLButtonElement>("button[aria-label^='Enlarge']")!;
    act(() => enlarge.click());
    const zoom = document.querySelector("[data-preview-zoom]")!;
    expect(zoom.querySelector("img")!.getAttribute("src")).toBe("blob:preview-1");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(document.querySelector("[data-preview-zoom]")).toBeNull();
    act(() => root.render(createElement("div")));
    expect(revoked).toHaveBeenCalledWith("blob:preview-1");
  });
});

// The owner, 2026-11-18: every shaded page background in a row per theme that scrolls, one picked of each.
describe("a gallery of page backgrounds", () => {
  const gallery = () =>
    ask(11, [q("look", [{ id: "bg", label: "Pick the backgrounds", description: "The page behind every screen.", gallery: "backgrounds" }])]);

  it("draws every background in its theme's scrolling row, and answers with the two picked", async () => {
    const onReply = vi.fn();
    renderAsk(gallery(), onReply);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const light = container.querySelector("[data-background-row='light']")!;
    const dark = container.querySelector("[data-background-row='dark']")!;
    expect(light.querySelectorAll("button")).toHaveLength(2);
    expect(dark.querySelectorAll("button")).toHaveLength(1);
    expect(light.className).toContain("overflow-x-auto");
    expect((light.querySelector("[data-background-layer]") as HTMLElement).style.backgroundImage).toContain("radial-gradient");
    // One theme alone already answers it (the other keeps DESIGN.md's default); both is the full answer.
    press("Pink Glow");
    expect(container.querySelector<HTMLButtonElement>("button[type='submit']")!.disabled).toBe(false);
    press("Azure Depths");
    expect(container.querySelectorAll("[aria-pressed='true']")).toHaveLength(2);
    act(() => container.querySelector("form")!.requestSubmit());
    const reply = onReply.mock.calls[0]![1] as Extract<UserQuestionReply, { kind: "answered" }>;
    const question = gallery().questions[0]!;
    const { selectedAnswerLabels } = await import("../model/userQuestion");
    expect(selectedAnswerLabels(question, reply)).toEqual([
      "Pick the backgrounds: page-background-light: pink-glow, page-background-dark: azure-depths",
    ]);
  });
});
