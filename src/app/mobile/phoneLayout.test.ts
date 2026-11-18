// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chosenLayout, PHONE_QUERY, wantsPhoneLayout } from "./phoneLayout";

let matches: Record<string, boolean>;

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  matches = {};
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: matches[query] ?? false,
    addEventListener: () => {},
  }));
});

afterEach(() => {
  history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

function at(search: string) {
  history.replaceState(null, "", `/${search}`);
}

describe("web client layout", () => {
  it("follows the screen when nothing was chosen", () => {
    expect(wantsPhoneLayout()).toBe(false);
    matches[PHONE_QUERY] = true;
    expect(wantsPhoneLayout()).toBe(true);
  });

  it("counts a phone held sideways as a phone", () => {
    expect(PHONE_QUERY).toContain("(pointer: coarse) and (max-height: 500px)");
  });

  it("opens the layout asked for in the address, and remembers it", () => {
    at("?layout=phone");
    expect(wantsPhoneLayout()).toBe(true);
    at("");
    expect(chosenLayout()).toBe("phone");
    expect(wantsPhoneLayout()).toBe(true);

    // A phone-sized screen can still pick the desktop layout.
    matches[PHONE_QUERY] = true;
    at("?layout=desktop");
    expect(wantsPhoneLayout()).toBe(false);
    at("");
    expect(wantsPhoneLayout()).toBe(false);
  });

  it("goes back to the screen size with layout=auto", () => {
    at("?layout=phone");
    expect(wantsPhoneLayout()).toBe(true);
    at("?layout=auto");
    expect(chosenLayout()).toBeNull();
    at("");
    expect(wantsPhoneLayout()).toBe(false);
  });
});
