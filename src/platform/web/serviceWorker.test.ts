// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markWebClient, resetWebMode } from "./mode";
import { registerServiceWorker } from "./serviceWorker";

const register = vi.fn(async () => ({}));

beforeEach(() => {
  register.mockClear();
  Object.defineProperty(navigator, "serviceWorker", {
    value: { register },
    configurable: true,
  });
});

afterEach(() => {
  resetWebMode();
  vi.unstubAllGlobals();
});

function secure(value: boolean) {
  vi.stubGlobal("isSecureContext", value);
}

describe("the web client's service worker", () => {
  it("is registered for a browser on a secure page", () => {
    markWebClient();
    secure(true);
    registerServiceWorker();
    expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
  });

  it("is never registered by the desktop window", () => {
    secure(true);
    registerServiceWorker();
    expect(register).not.toHaveBeenCalled();
  });

  it("is not tried on a plain http page, where browsers refuse it", () => {
    markWebClient();
    secure(false);
    registerServiceWorker();
    expect(register).not.toHaveBeenCalled();
  });
});
