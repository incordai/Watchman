// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectBackgroundDialog } from "./ProjectBackgroundDialog";
import {
  loadProjectChatBackgroundSettings,
  saveProjectChatBackgroundSettings,
} from "../model/projectChatBackground";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => path,
}));

let root: Root;
let container: HTMLDivElement;

function mockLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockLocalStorage();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("Preview unavailable in test");
    }),
  );
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("project background dialog", () => {
  it("changes the effect only for the selected project", async () => {
    saveProjectChatBackgroundSettings("/work/alpha", {
      path: "/backgrounds/alpha.png",
      emptyOpacity: 0.2,
      sessionOpacity: 0.3,
      scope: "all",
      effect: "none",
    });
    saveProjectChatBackgroundSettings("/work/beta", {
      path: "/backgrounds/beta.png",
      emptyOpacity: 0.2,
      sessionOpacity: 0.3,
      scope: "all",
      effect: "ascii",
    });

    await act(async () =>
      root.render(
        createElement(ProjectBackgroundDialog, {
          project: "/work/alpha",
          name: "Alpha",
          onClose: vi.fn(),
        }),
      ),
    );
    const dialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-modal="true"]',
    )!;
    expect(dialog.className).toContain("max-h-[calc(100dvh-32px)]");
    expect(dialog.parentElement?.className).toContain("top-1/2");
    expect(dialog.parentElement?.className).toContain("-translate-y-1/2");

    const heading = Array.from(dialog.querySelectorAll("span")).find(
      (node) => node.textContent === "Background effect",
    )!;
    expect(heading.nextElementSibling?.textContent).toBe(
      "Shows the original artwork.",
    );
    expect(
      heading.parentElement?.nextElementSibling?.querySelector(
        '[aria-label="Project background effect: None"]',
      ),
    ).not.toBeNull();

    const trigger = document.querySelector<HTMLButtonElement>(
      '[aria-label="Project background effect: None"]',
    )!;
    expect(trigger.className).toContain("bg-transparent");
    expect(trigger.className).not.toContain("bg-background-base");
    await act(async () => trigger.click());
    const dither = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[role="listbox"][aria-label="Project background effect"] [role="option"]',
      ),
    ).find((option) => option.textContent?.includes("Dither"))!;
    await act(async () => dither.click());

    expect(trigger.getAttribute("aria-label")).toBe(
      "Project background effect: Dither",
    );
    expect(loadProjectChatBackgroundSettings("/work/alpha")?.effect).toBe(
      "dither",
    );
    expect(loadProjectChatBackgroundSettings("/work/beta")?.effect).toBe(
      "ascii",
    );
  });

  it("previews a project Haze background with its own image and visibility", async () => {
    saveProjectChatBackgroundSettings("/work/alpha", {
      path: "/backgrounds/alpha.png",
      emptyOpacity: 0.35,
      sessionOpacity: 0.55,
      scope: "empty",
      effect: "gradient-blur",
    });
    await act(async () =>
      root.render(
        createElement(ProjectBackgroundDialog, {
          project: "/work/alpha",
          name: "Alpha",
          onClose: vi.fn(),
        }),
      ),
    );

    const preview = document.querySelector<HTMLElement>(
      ".gradient-blur-background",
    )!;
    expect(preview.style.opacity).toBe("0.35");
    expect(preview.style.getPropertyValue("--chat-background-image")).toContain(
      "alpha.png",
    );
    expect(loadProjectChatBackgroundSettings("/work/alpha")?.effect).toBe(
      "gradient-blur",
    );
    expect(
      document.querySelector('[aria-label="Project background effect: Haze"]'),
    ).not.toBeNull();
  });

  it("fades a plain image preview toward the bottom like the chat pane", async () => {
    saveProjectChatBackgroundSettings("/work/alpha", {
      path: "/backgrounds/alpha.png",
      emptyOpacity: 0.35,
      sessionOpacity: 0.55,
      scope: "empty",
      effect: "none",
    });
    await act(async () =>
      root.render(
        createElement(ProjectBackgroundDialog, {
          project: "/work/alpha",
          name: "Alpha",
          onClose: vi.fn(),
        }),
      ),
    );

    const preview = document.querySelector<HTMLImageElement>(
      '[role="dialog"] img',
    )!;
    expect(preview.getAttribute("src")).toContain("alpha.png");
    // The shipped stylesheet masks the preview with the same fade the empty
    // chat pane uses for a plain image.
    const masks = shippedRules()
      .filter((rule) =>
        rule.selectors.some((selector) => {
          try {
            return preview.matches(selector);
          } catch {
            return false;
          }
        }),
      )
      .flatMap((rule) => [...rule.body.matchAll(/(?:^|[;\s])mask-image:\s*([^;]+)/g)])
      .map((match) => match[1].trim());
    expect(masks).toContain("var(--chat-background-image-fade-mask)");
    const paneMask = shippedRules().find((rule) =>
      rule.selectors.includes(".chat-pane-background::before"),
    );
    expect(paneMask?.body).toMatch(
      /(?:^|[;\s])mask-image:\s*var\(--chat-background-image-fade-mask\)/,
    );
  });
});

/** Rules of the shipped stylesheet, comments stripped, one level deep. */
function shippedRules(): { selectors: string[]; body: string }[] {
  const css = readFileSync(
    resolve(process.cwd(), "src/styles/index.css"),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: match[1].split(",").map((part) => part.trim()),
    body: match[2],
  }));
}
