// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceChecks } from "../model/services";
import { ServicesPage } from "./ServicesPage";

const checks: ServiceChecks = {
  engine: async () => true,
  webReader: async () => false,
  incode: async () => true,
};

describe("ServicesPage", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("puts Watchman on top, links every service box to it, and moves data only on a connected link", async () => {
    await act(async () => root.render(createElement(ServicesPage, { checks })));
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector("[data-services-hub]")?.textContent).toContain("Watchman");
    const boxes = [...container.querySelectorAll<HTMLElement>("[data-service]")];
    expect(boxes).toHaveLength(8);
    const by = (name: string) => boxes.find((b) => b.dataset.service === name)!;
    // Each box has its own link up to Watchman.
    for (const box of boxes) expect(box.querySelector("[data-service-link]")).not.toBeNull();
    // Connected: says so, and its link carries moving data.
    expect(by("Inmem").dataset.connected).toBe("true");
    expect(by("Inmem").textContent).toContain("Connected");
    expect(by("Inmem").querySelector("[data-service-link][data-flowing]")).not.toBeNull();
    // Not connected: says so, and its link stays still.
    expect(by("Inbrowse").dataset.connected).toBe("false");
    expect(by("Inbrowse").textContent).toContain("Not connected");
    expect(by("Inbrowse").querySelector("[data-flowing]")).toBeNull();
    expect(by("Manthan").querySelector("[data-flowing]")).toBeNull();
  });
});
