// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const asked: string[] = [];
const sites = new Map<string, string | null>();
const unreachable = new Set<string>();
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: async (command: string, args: { url: string }) => {
    if (command !== "fetch_link_preview") throw new Error(`unexpected ${command}`);
    asked.push(args.url);
    if (unreachable.has(args.url)) throw new Error("timed out");
    return { title: null, faviconDataUrl: sites.get(args.url) ?? null };
  },
}));

const { AgentMarkdown } = await import("./AgentMarkdown");
const { siteIcon } = await import("../model/linkPreview");

const ICON = "data:image/png;base64,iVBORw0KGgo=";

describe("website links in a reply", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    asked.length = 0;
    sites.clear();
    unreachable.clear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const render = async (text: string) => {
    await act(async () => root.render(createElement(AgentMarkdown, { text, cwd: "/repo", streaming: false })));
    // The icons are read after the first paint.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  };

  it("show their site's icon, read once per site; a project file's link shows none", async () => {
    sites.set("https://www.imdb.com/", ICON);
    await render(
      "See [In theaters](https://www.imdb.com/movies-in-theaters/) and [Coming soon](https://www.imdb.com/calendar/), " +
        "or [Letterboxd](https://letterboxd.com/films/) — notes in [the plan](src/plan.md).",
    );
    const links = [...container.querySelectorAll("a")];
    const icon = (a: Element) => a.querySelector("[data-site-icon]");
    expect(links.map((a) => icon(a)?.getAttribute("data-site-icon") ?? null)).toEqual([
      "https://www.imdb.com",
      "https://www.imdb.com",
      "https://letterboxd.com",
      null,
    ]);
    // Both IMDb links show the icon; one read for the site, not one per link.
    expect(links.slice(0, 2).map((a) => icon(a)?.querySelector("img")?.getAttribute("src"))).toEqual([ICON, ICON]);
    expect(asked.filter((url) => url === "https://www.imdb.com/")).toHaveLength(1);
    // A site without an icon still shows that the link leads to the web.
    expect(icon(links[2]!)?.querySelector("img")).toBeNull();
    expect(icon(links[2]!)?.querySelector("svg")).not.toBeNull();
  });

  it("asks a site that could not be reached again later, but not one that has no icon", async () => {
    unreachable.add("https://slow.example/");
    expect(await siteIcon("https://slow.example")).toBeNull();
    expect(await siteIcon("https://plain.example")).toBeNull();
    unreachable.clear();
    sites.set("https://slow.example/", ICON);
    expect(await siteIcon("https://slow.example")).toBe(ICON);
    await siteIcon("https://plain.example");
    expect(asked).toEqual(["https://slow.example/", "https://plain.example/", "https://slow.example/"]);
  });
});
