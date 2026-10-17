// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InteractiveReply } from "./InteractiveReply";
import { INTERACTIVE_FORMAT, ReplyActionsContext } from "./interactiveLibrary";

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

const REPLY = [
  "Here is the plan.",
  "```openui-lang",
  "root = Reply([steps, table, quiz, pick])",
  'steps = Steps(["Install it", "Run it"])',
  'table = Table(["Tool", "Speed"], [["vite", "fast"], ["webpack", "slower"]])',
  'quiz = Quiz("Which is faster?", ["webpack", "vite"], 1, "Vite serves native modules.")',
  'pick = Choices(["Show the config", "What can go wrong?"], "Next:")',
  "```",
  "Anything else?",
].join("\n");

function render(text: string, send = vi.fn(() => true), streaming = false) {
  act(() =>
    root.render(
      createElement(
        ReplyActionsContext.Provider,
        { value: { send, busy: false } },
        createElement(InteractiveReply, { text, streaming }),
      ),
    ),
  );
  return send;
}

const button = (label: string) => {
  const found = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button "${label}"`);
  return found;
};

it("draws the model's program as real pieces between its prose", () => {
  render(REPLY);
  const text = host.textContent ?? "";
  expect(text).toContain("Here is the plan.");
  expect(text).toContain("Anything else?");
  expect([...host.querySelectorAll("ol li")].map((li) => li.textContent)).toEqual(["1Install it", "2Run it"]);
  expect([...host.querySelectorAll("td")].map((td) => td.textContent)).toEqual(["vite", "fast", "webpack", "slower"]);
  // The program itself is never shown as text.
  expect(text).not.toContain("root = Reply");
});

it("sends a tapped choice as the user's next message, once", () => {
  const send = render(REPLY);
  act(() => button("What can go wrong?").click());
  expect(send).toHaveBeenCalledWith("What can go wrong?");
  expect(button("Show the config").disabled).toBe(true);
});

it("shows a choice's slipped-in Markdown marks as plain words, and sends it as written", () => {
  const send = render("```openui-lang\nroot = Reply([pick])\npick = Choices([\"What if `python` isn't found?\"])\n```");
  act(() => button("What if python isn't found?").click());
  expect(send).toHaveBeenCalledWith("What if `python` isn't found?");
});

it("marks a quiz answer and explains it", () => {
  render(REPLY);
  act(() => button("webpack").click());
  expect(host.textContent).toContain("Not quite.");
  expect(host.textContent).toContain("Vite serves native modules.");
});

it("shows a finished program that draws nothing as its code, not as a gap", () => {
  render("Look:\n```openui-lang\nthis is not a program\n```");
  expect(host.textContent).toContain("couldn't be drawn");
  expect(host.textContent).toContain("this is not a program");
});

it("draws a web link in a table cell as a link with its site's icon, never as raw brackets", () => {
  // The reply that showed `[Movie Insider, Oct 16](https://…)` as text (2026-10-16).
  render(
    [
      "```openui-lang",
      "root = Reply([sites, todo, card])",
      'sites = Table(["Site", "Good for"], [["[Movie Insider, Oct 16](https://www.movieinsider.com/movies/october/2026/16)", "Everything releasing today"]])',
      'todo = Checklist(["Open [IMDb](https://www.imdb.com/calendar/) and set the region"])',
      'card = Card("See [TMDB](https://www.themoviedb.org/)", [])',
      "```",
    ].join("\n"),
  );
  const link = host.querySelector<HTMLAnchorElement>('td a[href="https://www.movieinsider.com/movies/october/2026/16"]');
  expect(link?.textContent).toContain("Movie Insider, Oct 16");
  expect(link?.querySelector("[data-site-icon]")?.getAttribute("data-site-icon")).toBe("https://www.movieinsider.com");
  // Where a piece shows plain words, a link shows as its name.
  const text = host.textContent ?? "";
  expect(text).not.toContain("](");
  expect(text).toContain("Open IMDb and set the region");
  expect(text).toContain("See TMDB");
});

it("tells the model the pieces and how to fence them", () => {
  for (const piece of ["Steps(", "Table(", "Quiz(", "Choices(", "Checklist(", "BarChart(", "Tabs("]) {
    expect(INTERACTIVE_FORMAT).toContain(piece);
  }
  expect(INTERACTIVE_FORMAT).toContain("```openui-lang");
});
