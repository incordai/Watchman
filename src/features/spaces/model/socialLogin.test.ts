// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import {
  LOGIN_BROWSER_STORAGE_KEY,
  listLoginBrowsers,
  openSocialLogin,
  preferredLoginBrowser,
  setPreferredLoginBrowser,
  socialProfileId,
} from "./socialLogin";

describe("socialLogin", () => {
  afterEach(() => {
    invokeMock.mockReset();
    localStorage.clear();
  });

  it("normalizes profile IDs for all social sites including gmail_web, whatsapp, and telegram", () => {
    expect(socialProfileId("conn", "gmail_web", "abc123")).toBe("conn-gmail-web-abc123");
    expect(socialProfileId("conn", "whatsapp", "xyz")).toBe("conn-whatsapp-xyz");
    expect(socialProfileId("conn", "telegram", "99")).toBe("conn-telegram-99");
  });

  it("persists preferred login browser and defaults to auto", () => {
    expect(preferredLoginBrowser()).toBe("auto");
    setPreferredLoginBrowser("chrome");
    expect(localStorage.getItem(LOGIN_BROWSER_STORAGE_KEY)).toBe("chrome");
    expect(preferredLoginBrowser()).toBe("chrome");
    setPreferredLoginBrowser("   ");
    expect(preferredLoginBrowser()).toBe("auto");
  });

  it("returns backend login browsers and falls back to Built-in WebView when unavailable", async () => {
    invokeMock.mockResolvedValueOnce([
      { id: "chrome", label: "Google Chrome", available: true, executable: "/Applications/Google Chrome.app" },
      { id: "builtin", label: "Watchman Built-in WebView", available: true, executable: null },
    ]);
    const list = await listLoginBrowsers();
    expect(list.map((b) => b.id)).toEqual(["chrome", "builtin"]);

    invokeMock.mockRejectedValueOnce(new Error("IPC unavailable"));
    const fallback = await listLoginBrowsers();
    expect(fallback).toEqual([{ id: "builtin", label: "Watchman Built-in WebView", available: true }]);
  });

  it("passes optional browser argument to social_login_open cleanly", async () => {
    invokeMock.mockResolvedValueOnce("chrome");
    await openSocialLogin("whatsapp", "conn-wa-1", "chrome");
    expect(invokeMock).toHaveBeenCalledWith("social_login_open", {
      site: "whatsapp",
      profile: "conn-wa-1",
      browser: "chrome",
    });

    invokeMock.mockResolvedValueOnce("builtin");
    await openSocialLogin("x", "conn-x-1");
    expect(invokeMock).toHaveBeenLastCalledWith("social_login_open", {
      site: "x",
      profile: "conn-x-1",
    });
  });
});
