// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

import { siteIcon } from "./linkPreview";

let n = 0;
/** A site of its own per test: the icons are remembered by site. */
const site = () => `https://icon-${++n}.example`;

beforeEach(() => {
  mocks.invoke.mockReset();
});

describe("siteIcon", () => {
  it("is the page's icon when the site has one", async () => {
    mocks.invoke.mockResolvedValue({ title: null, faviconDataUrl: "data:image/png;base64,AA" });
    await expect(siteIcon(site())).resolves.toBe("data:image/png;base64,AA");
  });

  it("is null for a site with no icon", async () => {
    mocks.invoke.mockResolvedValue({ title: null, faviconDataUrl: null });
    await expect(siteIcon(site())).resolves.toBeNull();
  });

  // The preview command answering nothing (the phone/web bridge, a backend without it) threw
  // "Cannot read properties of null (reading 'faviconDataUrl')" with nothing to catch it.
  it("is null, not a crash, when the preview command answers nothing", async () => {
    mocks.invoke.mockResolvedValue(undefined);
    await expect(siteIcon(site())).resolves.toBeNull();
    mocks.invoke.mockResolvedValue(null);
    await expect(siteIcon(site())).resolves.toBeNull();
  });

  it("asks again next time after a failure, and remembers a site that answered", async () => {
    const failing = site();
    mocks.invoke.mockRejectedValueOnce(new Error("offline"));
    await expect(siteIcon(failing)).resolves.toBeNull();
    mocks.invoke.mockResolvedValue({ title: null, faviconDataUrl: "data:image/png;base64,BB" });
    await expect(siteIcon(failing)).resolves.toBe("data:image/png;base64,BB");
    await siteIcon(failing);
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });
});
