// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";

const links = vi.hoisted(() => ({ openLink: vi.fn(async (_url: string) => "watchman-browser" as const) }));
vi.mock("../../browser/model/openLink", () => links);

import {
  isOpenableTerminalLink,
  openTerminalLink,
  terminalLinks,
  type TerminalCell,
} from "./terminalLinks";

/** A row of one-cell characters. */
function row(text: string): TerminalCell[] {
  return [...text].map((chars) => ({ chars, width: 1 }));
}

describe("terminalLinks", () => {
  it("finds http and https addresses with their cell columns", () => {
    expect(terminalLinks(row("open https://example.com/a?b=1 or http://x.dev"))).toEqual([
      { url: "https://example.com/a?b=1", startColumn: 6, endColumn: 30 },
      { url: "http://x.dev", startColumn: 35, endColumn: 46 },
    ]);
  });

  it("leaves sentence punctuation and an unopened bracket off the end", () => {
    expect(terminalLinks(row("see https://x.dev/a.")).map((l) => l.url)).toEqual(["https://x.dev/a"]);
    expect(terminalLinks(row("(see https://x.dev/a)")).map((l) => l.url)).toEqual(["https://x.dev/a"]);
    expect(terminalLinks(row("docs: https://x.dev/a,")).map((l) => l.url)).toEqual(["https://x.dev/a"]);
    // A bracket that belongs to the address stays.
    expect(terminalLinks(row("https://en.wikipedia.org/wiki/Rust_(language)")).map((l) => l.url)).toEqual([
      "https://en.wikipedia.org/wiki/Rust_(language)",
    ]);
  });

  it("counts cells, not characters, after a wide character", () => {
    // 界 takes two cells: the second comes as an empty cell of width 0.
    const cells: TerminalCell[] = [
      { chars: "界", width: 2 },
      { chars: "", width: 0 },
      ...row(" https://x.dev"),
    ];
    expect(terminalLinks(cells)).toEqual([{ url: "https://x.dev", startColumn: 4, endColumn: 16 }]);
  });

  it("finds nothing but http(s)", () => {
    expect(terminalLinks(row("file:///etc/passwd ftp://x.dev javascript:alert(1)"))).toEqual([]);
    expect(terminalLinks(row("https:// nothing"))).toEqual([]);
  });
});

describe("openTerminalLink", () => {
  it("opens http(s) only, through the shared openLink", () => {
    links.openLink.mockClear();
    openTerminalLink("https://example.com");
    openTerminalLink("file:///etc/passwd");
    openTerminalLink("javascript:alert(1)");
    expect(links.openLink.mock.calls).toEqual([["https://example.com"]]);
    expect(isOpenableTerminalLink("HTTP://EXAMPLE.COM")).toBe(true);
    expect(isOpenableTerminalLink("mailto:a@b.c")).toBe(false);
  });
});
