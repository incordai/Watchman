// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { watchman } from "../../../../src-tauri/memory-engine.json";
import { SEARCH_CATEGORIES, looksLikeAddress, searchAddress, targetFor } from "./searchHome";

/* THE INCORD X SEARCH PAGE (the owner, 2026-11-22): what typed text opens. Each test names what fails it. */

describe("an address or words", () => {
  // Fails if an address the owner types is searched instead of opened.
  it.each(["localhost:5173", "http://localhost:5173/app", "https://incord.ai", "example.com", "docs.rs/serde", "127.0.0.1:8080", "file:///C:/x.html"])(
    "opens %s as it is",
    (text) => {
      expect(looksLikeAddress(text)).toBe(true);
      expect(targetFor(text)).toBe(text);
    },
  );

  // Fails if words, or a bare word, are opened as an address.
  it.each(["how to use rust", "pool cue physics", "weather", "node.js tutorial for beginners"])("searches %s", (text) => {
    expect(looksLikeAddress(text)).toBe(false);
    expect(targetFor(text)).toMatch(/^https:\/\//);
  });

  // Fails if empty text opens anything.
  it("opens nothing for empty text", () => {
    expect(targetFor("   ")).toBeNull();
  });
});

describe("the categories", () => {
  // Fails if the chips under the box are not the owner's five, General first.
  it("are General, Finance, Business, Research and Commerce, in that order", () => {
    expect(SEARCH_CATEGORIES.map((c) => c.label)).toEqual(["General", "Finance", "Business", "Research", "Commerce"]);
  });

  // Fails if the search address or a category's words come from code rather than memory-engine.json.
  it("search at the configured address, each with its own words", () => {
    const at = (query: string) => watchman.browser_search.url.replace("{query}", encodeURIComponent(query));
    expect(searchAddress("rust")).toBe(at("rust"));
    expect(searchAddress("gold", "finance")).toBe(at("gold finance"));
    expect(searchAddress("gpu", "commerce")).toBe(at("gpu buy price"));
    expect(searchAddress("gpu", "no-such-category")).toBe(at("gpu"));
  });
});
