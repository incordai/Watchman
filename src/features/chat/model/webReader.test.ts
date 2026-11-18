// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { PAGE_CHARS, readTask, relevantPassages, type WebReader } from "./webReader";

const PAGE = [
  "Home", // a menu item: too short to be prose
  "Python ships a venv module that creates lightweight virtual environments for projects.",
  "Our newsletter brings you the latest stories every single week, straight to your inbox.",
  "On Windows, activate the virtual environment with the Scripts\\activate command in a shell.",
  "Footer links and copyright notices for the whole site and all of its many pages here.",
].join("\n");

describe("relevant passages", () => {
  it("keeps the prose that bears on the question, in page order, and drops the rest", () => {
    const kept = relevantPassages(PAGE, "activate python virtual environment windows");
    expect(kept.split("\n")).toEqual([
      "Python ships a venv module that creates lightweight virtual environments for projects.",
      "On Windows, activate the virtual environment with the Scripts\\activate command in a shell.",
    ]);
  });

  it("keeps the command a passage introduces, and drops menus before any prose", () => {
    const page = [
      "Menu",
      "Docs",
      "To create the virtual environment, run this command in your project folder:",
      "python -m venv .venv",
      "Our newsletter brings you the latest stories every single week, straight to your inbox.",
      "Subscribe",
    ].join("\n");
    expect(relevantPassages(page, "create virtual environment").split("\n")).toEqual([
      "To create the virtual environment, run this command in your project folder:",
      "python -m venv .venv",
    ]);
  });

  it("puts a command ahead of wordier prose when space is short, and never keeps a sidebar's links", () => {
    const page = [
      "Using Python's venv module to create a virtual environment is a best practice for Python projects.",
      "Explore",
      "Python Fundamentals",
      "Introduction",
      "1 min read",
      "To create the virtual environment with venv, use the following command:",
      "python -m venv venv",
    ].join("\n");
    const kept = relevantPassages(page, "create python virtual environment venv", 100);
    expect(kept).toBe("To create the virtual environment with venv, use the following command:\npython -m venv venv");
    expect(relevantPassages(page, "create python virtual environment venv")).not.toContain("1 min read");
  });

  it("stays within its budget, best passage first", () => {
    const kept = relevantPassages(PAGE, "activate windows virtual environment", 100);
    expect(kept).toBe(
      "On Windows, activate the virtual environment with the Scripts\\activate command in a shell.",
    );
  });

  it("gives a page's opening prose when nothing on it matches", () => {
    expect(relevantPassages(PAGE, "zzz qqq", 100).split("\n")[0]).toMatch(/^Python ships/);
  });
});

describe("a research task done by the reader", () => {
  const results = [
    { title: "Venv docs", url: "https://a.org/venv", snippet: "venv snippet" },
    { title: "Broken site", url: "https://b.org/", snippet: "b snippet" },
    { title: "Guide", url: "https://c.org/", snippet: "c snippet" },
    { title: "Fourth", url: "https://d.org/", snippet: "d snippet" },
  ];

  it("reads the top pages, skips one that fails, and names each source", async () => {
    const page = vi.fn(async (url: string) => {
      if (url.startsWith("https://b.org")) throw new Error("timed out");
      return PAGE;
    });
    const reader: WebReader = { search: async () => ({ engine: "DuckDuckGo", results }), page };
    const found = await readTask("activate a venv on windows", "How do I set up Python?", reader);
    expect(page.mock.calls.map(([url]) => url)).toEqual(["https://a.org/venv", "https://b.org/", "https://c.org/"]);
    expect(found).toContain("Source: Venv docs (https://a.org/venv)");
    expect(found).toContain("Source: Guide (https://c.org/)");
    expect(found).not.toContain("Source: Broken site");
    expect(found).not.toContain("newsletter");
    expect(found.length).toBeLessThan(2 * (PAGE_CHARS + 100));
  });

  it("says how it searched, and names each page it could not read and why", async () => {
    const page = async (url: string) => {
      if (url.startsWith("https://b.org")) throw new Error("b.org took too long to load");
      return PAGE;
    };
    const reader: WebReader = {
      search: async () => ({ engine: "Bing", note: "DuckDuckGo gave nothing twice (its page held no results)", results }),
      page,
    };
    const found = await readTask("activate a venv on windows", "q", reader);
    expect(found.split("\n")[0]).toBe(
      "Searched with Bing because DuckDuckGo gave nothing twice (its page held no results). " +
        "Could not read: https://b.org/ (b.org took too long to load).",
    );
  });

  it("counts every page's full text and the part of it the model is given", async () => {
    const tally = { pageChars: 0, sentChars: 0 };
    const reader: WebReader = { search: async () => ({ engine: "DuckDuckGo", results }), page: async () => PAGE };
    await readTask("activate python virtual environment windows", "q", reader, tally);
    expect(tally.pageChars).toBe(3 * PAGE.length);
    expect(tally.sentChars).toBeGreaterThan(0);
    expect(tally.sentChars).toBeLessThan(tally.pageChars);
  });

  it("falls back to the search summaries when no page loads", async () => {
    const reader: WebReader = {
      search: async () => ({ engine: "DuckDuckGo", results }),
      page: async () => Promise.reject(new Error("x")),
    };
    const found = await readTask("t", "q", reader);
    expect(found).toContain("Source: Venv docs (https://a.org/venv)\nvenv snippet");
  });

  it("says so when the search finds nothing", async () => {
    const reader: WebReader = { search: async () => ({ engine: "DuckDuckGo", results: [] }), page: async () => "" };
    await expect(readTask("obscure thing", "q", reader)).rejects.toThrow(/Nothing found/);
  });
});
