// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RailBrandMenu } from "./RailPageMenu";

const mocks = vi.hoisted(() => ({ getVersion: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: mocks.getVersion }));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  mocks.getVersion.mockReset();
});

async function render() {
  await act(async () => {
    root.render(createElement(RailBrandMenu, { items: [], folded: false, onFold: () => {} }));
  });
}

// The owner, 2026-10-27: a "Beta" note with the version under the wordmark,
// and it must be the build's real version.
describe("the rail's beta note", () => {
  it("shows Beta and the version the running app reports", async () => {
    mocks.getVersion.mockResolvedValue("1.0.5-localtest61");
    await render();
    expect(host.textContent).toContain("Beta");
    expect(host.textContent).toContain("v1.0.5-localtest61");
  });

  it("shows only Beta when the app's version cannot be read", async () => {
    mocks.getVersion.mockRejectedValue(new Error("not in the desktop app"));
    await render();
    expect(host.textContent).toContain("Beta");
    expect(host.textContent).not.toMatch(/v\d/);
  });
});

// The owner, 2026-11-02: the INCORD wordmark in the theme's text colour (white
// on dark, black on light), "Watchman" under it in the clay accent.
describe("the rail's wordmark colours", () => {
  it("draws the wordmark in the text colour and Watchman in the accent", async () => {
    mocks.getVersion.mockResolvedValue("1.0.0");
    await render();
    const wordmark = host.querySelector('svg[aria-label="Incord"]')!;
    expect(wordmark.getAttribute("class")).toContain("text-content");
    expect(wordmark.getAttribute("class")).not.toContain("text-logo");
    const label = [...host.querySelectorAll("span")].find((s) => s.textContent === "Watchman")!;
    expect(label.className).toContain("text-accent");
  });
});
