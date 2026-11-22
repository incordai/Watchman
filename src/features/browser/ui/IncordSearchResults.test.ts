// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { demoResults } from "../model/searchResults";
import { IncordSearchResults } from "./IncordSearchResults";

/* THE INCORD X RESULTS PAGE (the owner, 2026-11-22). Each test names what fails it. */

describe("IncordSearchResults", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const render = (category: string) =>
    act(async () => root.render(createElement(IncordSearchResults, { answer: demoResults("nvidia", category) })));

  // Fails if the Human tab is not first, or the web results and social sites are not both shown.
  it("shows the web results and the social sites on the Human tab", async () => {
    await render("general");
    expect(host.querySelector('[data-results-tab="human"]')?.getAttribute("aria-selected")).toBe("true");
    expect(host.querySelectorAll("[data-result]")).toHaveLength(20);
    expect([...host.querySelectorAll<HTMLElement>("[data-social]")].map((s) => s.dataset.social)).toEqual(["x", "youtube", "reddit", "linkedin", "facebook"]);
    expect(host.querySelector("[data-market-panel]")).toBeNull();
  });

  // Fails if a result does not open to what the page says, with its comments, conclusion and questions as tabs.
  it("opens a result to its summary, and its comments, conclusion and Q&A as tabs", async () => {
    await render("general");
    const news = host.querySelector<HTMLElement>('[data-result="r3"]')!;
    expect(news.querySelector("[data-result-detail]")).toBeNull();
    await act(async () => news.querySelector<HTMLButtonElement>("[data-result-expand]")!.click());
    const detail = news.querySelector("[data-result-detail]")!;
    expect(detail.textContent).toContain("NEWS SUMMARY");
    expect(news.querySelector('[data-detail-tab="summary"]')?.textContent).toBe("News summary");
    await act(async () => news.querySelector<HTMLButtonElement>('[data-detail-tab="comments"]')!.click());
    expect(detail.textContent).toContain("dev_kai");
    await act(async () => news.querySelector<HTMLButtonElement>('[data-detail-tab="questions"]')!.click());
    expect(detail.textContent).toContain("Why GPUs for AI?");
    // A result with no comments cannot open an empty tab.
    const site = host.querySelector<HTMLElement>('[data-result="r1"]')!;
    await act(async () => site.querySelector<HTMLButtonElement>("[data-result-expand]")!.click());
    expect(site.querySelector<HTMLButtonElement>('[data-detail-tab="comments"]')?.disabled).toBe(true);
  });

  // Fails if a social site does not open its posts and their comments in the slider, or the slider does not close.
  it("opens a social site's posts with their comments in a slider", async () => {
    await render("general");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-social="reddit"] [data-social-open]')!.click());
    const slider = host.querySelector('[data-social-slider="reddit"]')!;
    // Only the top comments, most liked first, and how many more there are (the owner, 2026-11-22).
    const shown = [...slider.querySelectorAll("[data-top-comments] li .isr-author")].map((a) => a.textContent);
    expect(shown).toEqual(["u/coolerguy", "u/quietfan", "u/benchmarker"]);
    expect(slider.textContent).toContain("2 more comments on Reddit");
    expect(slider.textContent).not.toContain("u/lurker");
    await act(async () => slider.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
    expect(host.querySelector("[data-social-slider]")).toBeNull();
  });

  // THE SEARCH BAR ON TOP, like a search engine's results page (the owner, 2026-11-22). Fails if the small mark, the bar holding
  // the query, or the Human / AI switch is missing from the top, or the switch is not the app's glass button.
  it("has the small mark, the search bar with the query, and the Human / AI glass switch on top", async () => {
    await render("general");
    const top = host.querySelector("[data-results-top]")!;
    expect(top.querySelector("[data-search-wordmark]")).not.toBeNull();
    expect(top.querySelector<HTMLInputElement>('form[role="search"] input')!.value).toBe("nvidia");
    expect(top.querySelector(".ixs-bar-compact")).not.toBeNull();
    expect(top.querySelector("[data-search-mic]")).not.toBeNull();
    const buttons = [...top.querySelectorAll<HTMLButtonElement>("[data-results-tab]")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Human", "AI"]);
    // SPEC CHANGED (the owner, 2026-11-22: "make the buttons better"): the chosen one is lit round its edge, not filled, so
    // it is read from aria-selected, and each carries its icon.
    for (const b of buttons) {
      expect(b.className).toContain("btn");
      expect(b.querySelector("svg")).not.toBeNull();
    }
    expect(buttons[0]!.getAttribute("aria-selected")).toBe("true");
    await act(async () => buttons[1]!.click());
    expect(buttons[1]!.getAttribute("aria-selected")).toBe("true");
    expect(buttons[0]!.getAttribute("aria-selected")).toBe("false");
  });

  // Fails if the controls are not the app's glass buttons, or the slider is not its liquid glass.
  it("uses the app's glass buttons for the expand, the posts and Copy JSON, and its liquid glass for the slider", async () => {
    await render("general");
    expect(host.querySelector("[data-result-expand]")!.className).toContain("btn");
    expect(host.querySelector("[data-social-open]")!.className).toContain("btn");
    await act(async () => host.querySelector<HTMLButtonElement>("[data-social-open]")!.click());
    expect(host.querySelector(".isr-slider")!.className).toContain("liquid-glass");
    expect(host.querySelector('.isr-slider button[aria-label="Close"]')!.className).toContain("btn");
    await act(async () => host.querySelector<HTMLButtonElement>('.isr-slider button[aria-label="Close"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[data-results-tab="ai"]')!.click());
    expect(host.querySelector("[data-results-json] button")!.className).toContain("btn");
  });

  // Fails if the search bar's words go nowhere: Enter in the top bar is a new search.
  it("sends the words typed in the top bar as a new search", async () => {
    const searched: string[] = [];
    await act(async () =>
      root.render(createElement(IncordSearchResults, { answer: demoResults("nvidia", "general"), onSearch: (w: string) => searched.push(w) })),
    );
    await act(async () => host.querySelector<HTMLFormElement>('form[role="search"]')!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(searched).toEqual(["nvidia"]);
  });

  // Fails if the page shows more than 20 results at once, or "Show more" does not bring the next 20 and then the rest.
  it("shows 20 results a page and the next 20 with Show more", async () => {
    await render("general");
    const count = () => host.querySelectorAll("[data-result]").length;
    expect(count()).toBe(20);
    await act(async () => host.querySelector<HTMLButtonElement>("[data-results-more]")!.click());
    expect(count()).toBe(40);
    await act(async () => host.querySelector<HTMLButtonElement>("[data-results-more]")!.click());
    expect(count()).toBe(46);
    expect(host.querySelector("[data-results-more]")).toBeNull();
  });

  // Fails if the main categories are missing on top, or picking Finance does not bring the market panel.
  it("has the main categories on top, and Finance brings the market panel", async () => {
    await render("general");
    const cats = [...host.querySelectorAll<HTMLButtonElement>("[data-results-category]")];
    expect(cats.map((c) => c.textContent)).toEqual(["General", "Finance", "Business", "Research", "Commerce"]);
    expect(host.querySelector("[data-market-panel]")).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-results-category="finance"]')!.click());
    expect(host.querySelector('[data-results-category="finance"]')?.getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector("[data-market-panel]")).not.toBeNull();
  });

  // Fails if the AI tab does not show the very answer the Human tab draws, as JSON.
  it("shows the whole answer as JSON on the AI tab", async () => {
    await render("finance");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-results-tab="ai"]')!.click());
    const json = JSON.parse(host.querySelector("[data-results-json] pre")!.textContent!);
    expect(json.query).toBe("nvidia");
    expect(json.demo).toBe(true);
    expect(json.results).toHaveLength(46);
    expect(json.market.symbol).toBe("NVDA");
    expect(json.market.rsi).toHaveLength(120);
    // The social sites are JSON too, in their own column (the owner, 2026-11-22), and the left one leaves them out.
    expect(json.social).toBeUndefined();
    const social = JSON.parse(host.querySelector("[data-results-social-json]")!.textContent!);
    expect(social.map((s: { site: string }) => s.site)).toEqual(["x", "youtube", "reddit", "linkedin", "facebook"]);
    expect(host.querySelector("[data-social]")).toBeNull();
  });

  // Fails if Copy JSON does not copy the web results and the social sites together, as one answer.
  it("copies the web results and the social sites together", async () => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void (copied = t) } });
    await render("general");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-results-tab="ai"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>(".isr-copy")!.click());
    const both = JSON.parse(copied);
    expect(both.results).toHaveLength(46);
    expect(both.social).toHaveLength(5);
  });

  // Fails if a Finance search loses its market panel: price, RSI, MACD and sentiment.
  it("puts the market panel with RSI, MACD and sentiment on top of a Finance search", async () => {
    await render("finance");
    const panel = host.querySelector("[data-market-panel]")!;
    expect(panel.querySelector('svg[aria-label="Price"]')).not.toBeNull();
    expect(panel.querySelector('svg[aria-label="RSI"]')).not.toBeNull();
    expect(panel.querySelector('svg[aria-label="MACD"]')).not.toBeNull();
    expect(panel.querySelector("[data-market-sentiment]")?.textContent).toContain("Bullish");
    expect(panel.textContent).toContain("Demo data");
  });
});
