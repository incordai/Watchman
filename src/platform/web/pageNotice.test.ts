// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The owner, 2026-10-31: nothing in the phone app may end in a blank screen
// without a message. After a deploy the page asks for parts of the app by
// their old names and the server answers with its page instead; that says
// "A new version is available. Tap to reload", and reloads only when tapped.

let reload: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  reload = vi.fn();
  vi.stubGlobal("location", { reload });
});

afterEach(() => {
  document.querySelector(".page-notices")?.remove();
  vi.unstubAllGlobals();
});

const notice = (kind: string) => document.querySelector<HTMLButtonElement>(`[data-page-notice="${kind}"]`);

function rejected(reason: unknown): Event {
  return Object.assign(new Event("unhandledrejection"), { reason });
}

describe("a part of the app that can no longer be loaded", () => {
  it("shows the update notice when a chunk fails to load, and reloads only when tapped", async () => {
    const { watchUpdates, UPDATE_NOTICE } = await import("./pageNotice");
    watchUpdates();
    // Vite's own report of a failed import() in the built app.
    window.dispatchEvent(new Event("vite:preloadError"));
    expect(notice("update")?.textContent).toBe(UPDATE_NOTICE);
    expect(UPDATE_NOTICE).toBe("A new version of Watchman is available. Tap to reload.");
    expect(reload).not.toHaveBeenCalled();

    notice("update")!.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("shows it for a failed import nobody caught, and not for any other error", async () => {
    const { watchUpdates } = await import("./pageNotice");
    watchUpdates();
    window.dispatchEvent(rejected(new TypeError("Load failed")));
    expect(notice("update")).toBeNull();
    window.dispatchEvent(rejected(new TypeError("Importing a module script failed.")));
    expect(notice("update")).not.toBeNull();
    // Once, however often it happens.
    window.dispatchEvent(new Event("vite:preloadError"));
    expect(document.querySelectorAll("[data-page-notice]")).toHaveLength(1);
  });

  it("knows each browser's words for it", async () => {
    const { isChunkLoadError } = await import("./pageNotice");
    for (const message of [
      "Failed to fetch dynamically imported module: https://pair.example.test/assets/LinkSignIn-old.js",
      "Importing a module script failed.",
      "error loading dynamically imported module: https://pair.example.test/assets/App-old.js",
      "'text/html' is not a valid JavaScript MIME type.",
      'Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".',
      "Unable to preload CSS for /assets/App-old.css",
    ]) {
      expect(isChunkLoadError(new TypeError(message)), message).toBe(true);
    }
    expect(isChunkLoadError(new Error("The relay refused this pairing"))).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });
});

describe("a page that could not start", () => {
  it("is the update notice when a part was gone, and says why otherwise", async () => {
    const { showStartFailure, UPDATE_NOTICE } = await import("./pageNotice");
    showStartFailure(new TypeError("Importing a module script failed."));
    expect(notice("update")?.textContent).toBe(UPDATE_NOTICE);

    showStartFailure(new Error("the bridge closed"));
    expect(notice("boot")?.textContent).toBe("Watchman couldn't start (the bridge closed). Tap to try again.");
    notice("boot")!.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
