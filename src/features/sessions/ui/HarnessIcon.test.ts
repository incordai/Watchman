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

  it("names the local model's tab Local LLM", () => {
    expect(HARNESS_TITLE.local).toBe("Local LLM");
  });
});
