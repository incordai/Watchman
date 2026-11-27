// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HARNESS_TITLE } from "../model/session";
import { HarnessIcon } from "./HarnessIcon";

const iconSrc = (harness: "local" | "incode") =>
  /src="([^"]+)"/.exec(renderToStaticMarkup(createElement(HarnessIcon, { harness })))?.[1] ?? "";

describe("the local model and Incode look like separate providers", () => {
  it("shows Watchman's mark for the local model, never Incode's", () => {
    expect(iconSrc("local")).toMatch(/watchman\.png$/);
    expect(iconSrc("local")).not.toBe(iconSrc("incode"));
  });

  it("keeps Incode's own mark for Incode", () => {
    expect(iconSrc("incode")).toMatch(/incode/);
  });

  it("names the local model's tab Local", () => {
    expect(HARNESS_TITLE.local).toBe("Local");
  });
});

describe("each API service wears its own mark, seen in light and dark", () => {
  const markup = (model?: string) => renderToStaticMarkup(createElement(HarnessIcon, { harness: "api", model }));
  // The owner, 2026-11-27: "when it uses Claude show the Claude icon; Z.ai and OpenRouter their own"; and the API mark
  // was drawn in one colour that did not show in dark. Fails if a service shares another's mark, or a one-colour mark is
  // an image of its own colour instead of following the text colour.
  it("shows Claude's mark for the Anthropic API, Z.ai's and OpenRouter's their own, the API mark otherwise", () => {
    expect(markup("api:anthropic::claude-big")).toContain('data-harness-icon="claude"');
    // Each mark is its own file (a small one is built into the page as data, so they are told apart by what they hold).
    const zai = markup("api:zai::glm-5.3");
    const openrouter = markup("api:openrouter::v/big");
    const generic = markup();
    expect(new Set([zai, openrouter, generic]).size, "three different marks").toBe(3);
    expect(markup("api:incord::smart"), "a service with no mark of its own wears the API mark").toBe(generic);
    expect(markup("api:zai-api::glm-5.3"), "every route of a service wears its mark").toBe(zai);
  });

  it("draws the one-colour marks through a mask in the text colour", () => {
    for (const model of ["api:zai::glm-5.3", "api:openrouter::v/big", "api:incord::smart"]) {
      const html = markup(model);
      expect(html, model).toContain("bg-current");
      expect(html, model).toContain("mask-image");
      expect(html, model).not.toContain("<img");
    }
  });
});
