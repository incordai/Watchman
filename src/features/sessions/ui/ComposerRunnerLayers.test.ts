// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { compile } from "tailwindcss";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { ComposerRunner } from "./ComposerRunner";

/**
 * Where the composer's runner (Kai) paints on a phone, worked out from the
 * shipped styles: the app's stylesheet (`styles/index.css`, through Tailwind)
 * and the phone's (`app/mobile/phone.css`), applied to the app shell's real
 * markup (`App.tsx`, `Sidebar.tsx`, `PhoneFooter.tsx`). The owner saw Kai over
 * the phone's side menu (2026-10-24, and again 2026-10-25 after a z-index fix
 * that never reached the menu's stacking context).
 */

const ROOT = process.cwd();
let css = "";

beforeAll(async () => {
  const compiler = await compile(readFileSync(resolve(ROOT, "src/styles/index.css"), "utf8"), {
    base: resolve(ROOT, "src/styles"),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss" ? resolve(ROOT, "node_modules/tailwindcss/index.css") : resolve(base, id);
      return { path, base: resolve(path, ".."), content: readFileSync(path, "utf8") };
    },
  });
  css =
    unlayer(
      compiler.build(["isolate", "flex", "flex-col", "h-full", "fixed", "inset-0", "z-40", "pointer-events-none", "overflow-visible", "min-h-0", "flex-1"]),
    ) + readFileSync(resolve(ROOT, "src/app/mobile/phone.css"), "utf8");
});

/**
 * `css` with its `@layer` blocks opened up in place. happy-dom skips every rule
 * inside one, and Tailwind puts each utility (`isolate`, `z-40`) in a layer.
 * The rules keep their order, so the utilities still come after the base
 * styles and before the unlayered phone.css, as the cascade layers rank them.
 */
function unlayer(source: string): string {
  let out = "";
  const closers: boolean[] = [];
  for (let i = 0; i < source.length; i++) {
    if (source.startsWith("@layer", i)) {
      const end = source.slice(i).search(/[;{]/) + i;
      if (source[end] === "{") closers.push(true);
      i = end;
      continue;
    }
    const ch = source[i];
    if (ch === "{") closers.push(false);
    if (ch === "}" && closers.pop()) continue;
    out += ch;
  }
  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.className = "";
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

/** Whether `el` starts a stacking context, by the CSS rules the app's layers use. */
function stacks(el: Element): boolean {
  if (el === document.documentElement) return true;
  const style = getComputedStyle(el);
  if (style.position === "fixed" || style.position === "sticky") return true;
  if ((style.position === "absolute" || style.position === "relative") && style.zIndex !== "auto" && style.zIndex !== "") return true;
  if (style.isolation === "isolate") return true;
  if (style.transform && style.transform !== "none") return true;
  if (style.opacity !== "" && Number(style.opacity) < 1) return true;
  return false;
}

/** `el`'s stacking contexts, outermost first, ending with `el` itself. */
function contexts(el: Element): Element[] {
  const out: Element[] = [el];
  for (let at = el.parentElement; at; at = at.parentElement) if (stacks(at)) out.unshift(at);
  return out;
}

const zOf = (el: Element) => {
  const z = getComputedStyle(el).zIndex;
  return z === "auto" || z === "" ? 0 : Number(z);
};

/**
 * Whether `a` paints under `b`: compared where their stacking contexts part,
 * by z-index, and by document order on a tie (the later one paints on top).
 */
function paintsUnder(a: Element, b: Element): boolean {
  const pa = contexts(a);
  const pb = contexts(b);
  let i = 0;
  while (i < pa.length && i < pb.length && pa[i] === pb[i]) i++;
  const sa = pa[i] ?? a;
  const sb = pb[i] ?? b;
  if (zOf(sa) !== zOf(sb)) return zOf(sa) < zOf(sb);
  return Boolean(sa.compareDocumentPosition(sb) & Node.DOCUMENT_POSITION_FOLLOWING);
}

it("paints Kai under the phone's side menu, its dim background, the footer and its menus, and over the transcript", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  document.documentElement.classList.add("is-phone");

  // index.html's #root, and App.tsx's shell inside it.
  const app = document.createElement("div");
  app.id = "root";
  document.body.append(app);
  const shell = document.createElement("div");
  shell.className = "isolate flex h-full flex-col";
  shell.dataset.appShell = "";
  app.append(shell);
  const row = document.createElement("div");
  row.className = "flex min-h-0 flex-1";
  shell.append(row);
  // Sidebar.tsx on a phone: the drawer and the dim background behind it.
  const drawerScrim = document.createElement("button");
  drawerScrim.className = "phone-drawer-scrim";
  const drawer = document.createElement("div");
  drawer.className = "flex h-full phone-drawer";
  row.append(drawerScrim, drawer);
  // The page: the transcript, and the composer's box under it.
  const page = document.createElement("main");
  const transcript = document.createElement("div");
  const box = document.createElement("div");
  box.dataset.composer = "";
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue({ left: 20, right: 380, top: 400, bottom: 480, width: 360, height: 80 } as DOMRect);
  const host = document.createElement("div");
  page.append(transcript, box, host);
  row.append(page);
  // PhoneFooter.tsx: its dim background, a tab's menu, and the footer.
  const footerScrim = document.createElement("button");
  footerScrim.className = "phone-scrim";
  const orbit = document.createElement("div");
  orbit.className = "phone-orbit";
  const footer = document.createElement("nav");
  footer.className = "phone-footer phone-glass";
  shell.append(footerScrim, orbit, footer);

  const root = createRoot(host);
  try {
    act(() => root.render(createElement(ComposerRunner, { boxRef: { current: box }, busy: true, onExited: vi.fn() })));
    const layer = document.querySelector("[data-composer-runner]");
    expect(layer).not.toBeNull();
    // The styles the check reads are the shipped ones.
    expect(getComputedStyle(drawer).zIndex).toBe("50");
    expect(getComputedStyle(shell).isolation).toBe("isolate");

    for (const [name, over] of [
      ["the side menu", drawer],
      ["the side menu's dim background", drawerScrim],
      ["a footer tab's dim background", footerScrim],
      ["a footer tab's menu", orbit],
      ["the footer", footer],
    ] as const) {
      expect(paintsUnder(layer!, over), `Kai under ${name}`).toBe(true);
    }
    expect(paintsUnder(transcript, layer!), "Kai over the transcript").toBe(true);
  } finally {
    act(() => root.unmount());
  }
});
