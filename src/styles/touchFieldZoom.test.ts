// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";

/**
 * Compiles the shipped stylesheet (src/styles/index.css) and checks the touch
 * rule that keeps the phone's browser from zooming the page in when a field is
 * tapped: every field at 16px or more on a touch screen, outside any layer so
 * it beats the utility class that sizes the field (e.g. the composer's 13px).
 */

const ROOT = process.cwd();
const CSS_PATH = resolve(ROOT, "src/styles/index.css");
const TOUCH = "@media (hover: none) and (pointer: coarse)";

async function build(candidates: string[]) {
  const compiler = await compile(readFileSync(CSS_PATH, "utf8"), {
    base: resolve(ROOT, "src/styles"),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss" ? resolve(ROOT, "node_modules/tailwindcss/index.css") : resolve(base, id);
      return { path, base: resolve(path, ".."), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(candidates);
}

/** The `@layer` blocks enclosing `index` in `css`, innermost last. */
function layersAround(css: string, index: number): string[] {
  const open: (string | null)[] = [];
  const at = /@layer\s+([\w-]+)\s*\{|\{|\}/g;
  for (let m = at.exec(css); m && m.index < index; m = at.exec(css)) {
    if (m[0] === "}") open.pop();
    else open.push(m[1] ?? null);
  }
  return open.filter((name): name is string => name !== null);
}

describe("touch field zoom", () => {
  it("sizes every field on a touch screen at 16px or more, outside any layer", async () => {
    const css = await build(["text-[13px]"]);
    const at = css.indexOf(TOUCH);
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at, css.indexOf("}", css.indexOf("{", at)) + 1);
    expect(block).toContain("textarea");
    expect(block).toContain("select");
    expect(block).toMatch(/font-size:\s*max\(16px,\s*1em\)/);
    // Unlayered: it must not sit inside Tailwind's utilities (or any) layer.
    expect(layersAround(css, at)).toEqual([]);
    // The utility it has to beat is layered.
    expect(layersAround(css, css.indexOf(".text-\\[13px\\]"))).toContain("utilities");
  });
});
