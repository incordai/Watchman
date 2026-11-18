// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";

/**
 * Compiles the shipped stylesheet (src/styles/index.css) with the project's
 * own utility compiler and checks the selector that `group-focus-within:` emits. The
 * default form hides `.group` inside `:is(:where(.group):focus-within *)`, so
 * the engine cannot key invalidation on it and every focus move rechecks the
 * whole page. Users: Sidebar.tsx, AutomationsView.tsx, ProjectDocs.tsx,
 * ProxyEditor.tsx and GitChangesPanel.tsx.
 */

const ROOT = process.cwd();
const CSS_PATH = resolve(ROOT, "src/styles/index.css");

async function build(candidates: string[]) {
  const compiler = await compile(readFileSync(CSS_PATH, "utf8"), {
    base: resolve(ROOT, "src/styles"),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? resolve(ROOT, "node_modules/tailwindcss/index.css")
          : resolve(base, id);
      return { path, base: resolve(path, ".."), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(candidates);
}

describe("group-focus-within variant", () => {
  it("keeps the whole group inside :where() so focus moves stay keyed on .group", async () => {
    const css = await build(["group-focus-within:opacity-100"]);
    const rule = css.slice(css.indexOf(".group-focus-within\\:opacity-100"));
    const selector = rule.slice(0, rule.indexOf("{")).trim();
    expect(selector).toBe(
      ".group-focus-within\\:opacity-100:where(.group:focus-within *)",
    );
    expect(css).not.toContain(":is(:where(.group):focus-within *)");
  });
});
