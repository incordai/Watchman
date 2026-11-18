// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { siteOf } from "./BrowserTabIcon";

// Only a web page has a site to ask for an icon: a new tab waiting for its address has none, and
// the rest of a path must not reach the question, since it can carry a token.
describe("the site a browser tab asks for its icon", () => {
  it("is the page's origin, with no path or query", () => {
    expect(siteOf("https://github.com/incordai/x?token=abc")).toBe("https://github.com");
    expect(siteOf("http://example.com:8080/a")).toBe("http://example.com:8080");
  });

  it("is nothing for what is not a web page", () => {
    expect(siteOf("")).toBeNull();
    expect(siteOf("about:blank")).toBeNull();
    expect(siteOf("file:///C:/a.html")).toBeNull();
    expect(siteOf("not a url")).toBeNull();
  });
});
