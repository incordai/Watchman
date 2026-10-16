// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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

it("narrows the puzzles to one language", () => {
  render();
  act(() => pieceButton("rust").click());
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

it("goes back to work from its own button", () => {
  const onExit = vi.fn();
  render(onExit);
  act(() => pieceButton("[ back to work ]").click());
  expect(onExit).toHaveBeenCalledTimes(1);
});
