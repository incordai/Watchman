// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CODE_PUZZLES,
  PUZZLE_CHEERS,
  PUZZLE_NUDGES,
  PUZZLE_OPENERS,
} from "../arcade/codePuzzles";
import { CodePuzzle } from "./CodePuzzle";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(onExit = () => {}) {
  act(() => root.render(createElement(CodePuzzle, { active: true, onExit })));
}

/** The puzzle on screen, found by its title. */
function shownPuzzle() {
  const titles = new Set(CODE_PUZZLES.map((puzzle) => puzzle.title));
  const title = [...host.querySelectorAll("span")]
    .map((span) => span.textContent ?? "")
    .find((text) => titles.has(text));
  const puzzle = CODE_PUZZLES.find((item) => item.title === title);
  if (!puzzle) throw new Error("no puzzle on screen");
  return puzzle;
}

function pieceButton(text: string) {
  const button = [...host.querySelectorAll("button")].find(
    (item) => item.textContent === text,
  );
  if (!button) throw new Error(`no piece ${text}`);
  return button;
}

it("turns a wrong piece away and keeps the explanation hidden", () => {
  render();
  const puzzle = shownPuzzle();
  const decoy = puzzle.decoys[0]!;
  act(() => pieceButton(decoy).click());
  expect(host.textContent).toContain(`${decoy} doesn't fit here`);
  expect(host.textContent).not.toContain(puzzle.what);
});

it("fills the gap with the right piece and explains it", () => {
  render();
  const puzzle = shownPuzzle();
  act(() => pieceButton(puzzle.answer).click());
  expect(host.querySelector(`[aria-label="Filled with ${puzzle.answer}"]`)).not.toBeNull();
  expect(host.textContent).toContain(puzzle.what);
  expect(host.textContent).toContain(puzzle.when);
  expect(host.textContent).toContain("solved 1");
});

it("moves to another puzzle after next", () => {
  render();
  const first = shownPuzzle();
  act(() => pieceButton(first.answer).click());
  act(() => pieceButton("[ next ]").click());
  expect(shownPuzzle().id).not.toBe(first.id);
  expect(host.textContent).not.toContain(first.what);
});

// The owner, 2026-10-28: each language filter is its icon, not its name.
it("shows each language filter as its icon, named for screen readers", () => {
  render();
  for (const language of ["Python", "TypeScript", "JavaScript", "Rust", "Go", "SQL", "Bash"]) {
    const filter = host.querySelector<HTMLButtonElement>(`button[aria-label="${language}"]`);
    expect(filter, language).not.toBeNull();
    expect(filter!.textContent?.trim(), language).toBe("");
  }
  expect(host.querySelector('button[aria-label="All"]')?.textContent).toBe("all");
});

it("narrows the puzzles to one language", () => {
  render();
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Rust"]')!.click());
  expect(shownPuzzle().language).toBe("Rust");
});

function buddyLine() {
  return host.querySelector("[data-buddy-line]")?.textContent ?? "";
}

it("has the buddy react to each move", () => {
  render();
  expect(PUZZLE_OPENERS as readonly string[]).toContain(buddyLine());
  const puzzle = shownPuzzle();
  act(() => pieceButton(puzzle.decoys[0]!).click());
  expect(PUZZLE_NUDGES as readonly string[]).toContain(buddyLine());
  expect(host.textContent).not.toContain("+1");
  act(() => pieceButton(puzzle.answer).click());
  expect(PUZZLE_CHEERS as readonly string[]).toContain(buddyLine());
  expect(host.textContent).toContain("+1");
});

describe("Kai as the buddy", () => {
  /** Kai beside the buddy's line, by what he is doing. */
  const buddyKai = () =>
    host
      .querySelector("[data-buddy-line]")
      ?.parentElement?.querySelector('[role="img"]')
      ?.getAttribute("aria-label");

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Kai's own frames are not under test here; hold them so none land outside act.
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("is the pet, not a project mascot", () => {
    render();
    expect(buddyKai()).toBe("Ravi, meditating");
    expect(host.querySelector('svg[viewBox="0 0 8 8"]')).toBeNull();
  });

  it("thinks over a wrong piece, waves at the right one, and settles after each line", () => {
    render();
    const puzzle = shownPuzzle();
    act(() => pieceButton(puzzle.decoys[0]!).click());
    expect(buddyKai()).toBe("Ravi, thinking");
    act(() => void vi.advanceTimersByTime(1_300));
    expect(buddyKai()).toBe("Ravi, meditating");
    act(() => pieceButton(puzzle.answer).click());
    expect(PUZZLE_CHEERS as readonly string[]).toContain(buddyLine());
    expect(buddyKai()).toBe("Ravi, waving");
    act(() => void vi.advanceTimersByTime(1_300));
    expect(buddyKai()).toBe("Ravi, meditating");
  });

  it("is the pet in the idle preview too", () => {
    act(() => root.render(createElement(CodePuzzle, { active: false, onExit: () => {} })));
    expect(host.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Ravi, meditating");
    expect(host.querySelector('svg[viewBox="0 0 8 8"]')).toBeNull();
  });
});

// The owner, 2026-10-28: Back is the ← icon the other games' bar uses, and the
// count, the language icons and Back share one line instead of wrapping.
it("goes back to work from its ← icon, on one line with the count and the languages", () => {
  const onExit = vi.fn();
  render(onExit);
  const back = host.querySelector<HTMLButtonElement>('button[aria-label="Back to work"]')!;
  expect(back.textContent?.trim()).toBe("");
  expect(back.querySelector("svg")).not.toBeNull();
  const row = back.parentElement!;
  expect(row.className).not.toContain("flex-wrap");
  expect(row.textContent).toContain("solved 0");
  expect(row.querySelector('button[aria-label="Python"]')).not.toBeNull();
  act(() => back.click());
  expect(onExit).toHaveBeenCalledTimes(1);
});
