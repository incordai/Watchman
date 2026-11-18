// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The pure half of stage-whiteboard.mjs: what Watchman Whiteboard's page/vendor folder holds and the
// import map that points the page at it. The page (src-tauri/resources/whiteboard/skills/
// debug-board-server/page/app.js) imports React, ReactDOM, Excalidraw, Excalidraw's Mermaid converter
// and a QR code library by bare name; upstream maps those names to esm.sh, and the board server
// (scripts/lib/board-api.js localPage) swaps in this map once vendor/manifest.json exists.
//
// One bundle, core.js, holds React, ReactDOM and Excalidraw, so the page and Excalidraw share one
// React. Small facade files give each bare name the exports the page imports from it. Mermaid and the
// QR code are their own entries, loaded only when the page asks for them. Tests:
// scripts/stage-whiteboard.test.mjs.

/** The folder the page loads from, as the board server serves it (board-api.js /vendor/ route). */
export const VENDOR_URL = "/vendor/";

/** The npm packages bundled, each pinned in package.json devDependencies. */
export const PACKAGES = Object.freeze([
  "react",
  "react-dom",
  "@excalidraw/excalidraw",
  "@excalidraw/mermaid-to-excalidraw",
  "mermaid",
  "qrcode-generator",
  "plotly.js-dist-min",
  // Watchman Whiteboard: the voice character, the same as voice mode's (CHARACTER_PACKAGES).
  "three",
  "@pixiv/three-vrm",
  "@pixiv/three-vrm-animation",
]);

// ---- The voice character on the board (the owner, 2026-11-17: the SAME 3-D character as Watchman) ----
// Watchman's own code (src/features/whiteboard/board/boardCharacter.ts, which draws with voice mode's
// voice/ui/avatar files) is bundled with the libraries voice mode uses into vendor/character.js; the page imports it
// lazily as "watchman-character" (page/app.js startFigure). stage-whiteboard.mjs points CHARACTER_MODULE at the source.

/** The bare name the character entry imports; esbuild's alias maps it to CHARACTER_SOURCE. */
export const CHARACTER_MODULE = "watchman-board-character";
/** The character's source, from the repository root. */
export const CHARACTER_SOURCE = "src/features/whiteboard/board/boardCharacter.ts";
/** The libraries it is drawn with, pinned in package.json dependencies (voice mode's own). */
export const CHARACTER_PACKAGES = Object.freeze(["three", "@pixiv/three-vrm", "@pixiv/three-vrm-animation"]);

/** esbuild entries, by output name: the generated source of each. */
export const ENTRIES = Object.freeze({
  // Excalidraw finds its fonts under EXCALIDRAW_ASSET_PATH; asset-path.js sets it before Excalidraw
  // loads (imports run in order).
  core: [
    'import "./asset-path.js";',
    'export { default as React } from "react";',
    'export { createRoot, hydrateRoot } from "react-dom/client";',
    'export * from "@excalidraw/excalidraw";',
  ].join("\n"),
  mermaid: 'export * from "@excalidraw/mermaid-to-excalidraw";',
  qrcode: 'import qrcode from "qrcode-generator";\nexport default qrcode;\nexport { qrcode };',
  // Watchman Whiteboard: Plotly, loaded only by a 3D chart (draw_chart3d; page/app.js drawPicture).
  plotly: 'import Plotly from "plotly.js-dist-min";\nexport default Plotly;',
  // Watchman Whiteboard: the voice character, loaded only once Watchman's voice speaks with a character (page/app.js).
  character: 'export { mountBoardCharacter } from "watchman-board-character";',
});

/** The source of asset-path.js, bundled first into core. */
export const ASSET_PATH_SOURCE = `window.EXCALIDRAW_ASSET_PATH = ${JSON.stringify(VENDOR_URL)};\n`;

/** Facade files written beside the bundles: file name -> source. */
export const FACADES = Object.freeze({
  "react.js": 'import { React } from "./core.js";\nexport default React;\n',
  "react-dom-client.js": 'export { createRoot, hydrateRoot } from "./core.js";\n',
  "excalidraw.js": 'export * from "./core.js";\n',
});

/** Bare name -> the vendor file that answers it. */
export const IMPORTS = Object.freeze({
  react: `${VENDOR_URL}react.js`,
  "react-dom/client": `${VENDOR_URL}react-dom-client.js`,
  "@excalidraw/excalidraw": `${VENDOR_URL}excalidraw.js`,
  "@excalidraw/mermaid-to-excalidraw": `${VENDOR_URL}mermaid.js`,
  "qrcode-generator": `${VENDOR_URL}qrcode.js`,
  "plotly.js-dist-min": `${VENDOR_URL}plotly.js`,
  "watchman-character": `${VENDOR_URL}character.js`,
});

/** The import map the board server puts in the page, as one line of JSON. */
export function importMap() {
  return JSON.stringify({ imports: IMPORTS });
}

/**
 * Every bare name a page script imports, statically (`from "x"`) or lazily (`import("x")`).
 * Relative and absolute paths are the page's own and left out.
 */
export function bareImports(source) {
  const names = new Set();
  for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)["']([^"']+)["']/g)) {
    const name = match[1];
    if (!name.startsWith(".") && !name.startsWith("/") && !/^[a-z]+:/i.test(name)) names.add(name);
  }
  return [...names].sort();
}

// ---- The board's math libraries for Node (debug-board-server/math-vendor) ----
// Each file in debug-board-server/scripts/lib/math/*.mjs is bundled on its own into math-vendor/<same name>.mjs, which
// lib/math-libs.js loads before the file itself. Pyodide is copied as it is published (it loads its own WebAssembly)
// with the wheels of PYTHON_PACKAGES, which its npm package does not hold: those come from Pyodide's release files at
// stage time, checked against the sha256 of its lock file, so the board needs no network after the build.

/** The npm packages the math entries may import, each pinned in package.json devDependencies. */
export const MATH_PACKAGES = Object.freeze([
  "katex", "mathjax-full", "mathjs", "@cortex-js/compute-engine", "nerdamer", "algebrite", "openchemlib", "pyodide",
]);

/** The Python packages staged with Pyodide (lib/math-libs.js PYTHON_PACKAGES loads the same). */
export const PYTHON_PACKAGES = Object.freeze(["sympy"]);

/** The files of the pyodide npm package that run Python in Node. */
export const PYODIDE_FILES = Object.freeze(["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]);

/**
 * Bundled CommonJS code that calls require() for a Node module needs a real require in an ES module; esbuild's own
 * stand-in throws. Put first in every math bundle.
 */
export const NODE_BANNER = 'import { createRequire as wbCreateRequire } from "node:module"; const require = wbCreateRequire(import.meta.url);';

/** The npm package of an import name: "@scope/name/sub" -> "@scope/name", "name/sub" -> "name". */
export function packageOf(name) {
  const parts = name.split("/");
  return name.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * The wheels of `names` and of everything they depend on, from Pyodide's lock file, sorted by name:
 * [{ name, file, sha256 }]. Throws for a name the lock file does not have.
 */
export function pythonWheels(lock, names) {
  const found = new Map();
  const add = (name) => {
    if (found.has(name)) return;
    const entry = lock.packages[name];
    if (!entry) throw new Error(`Pyodide has no package ${name}`);
    found.set(name, { name, file: entry.file_name, sha256: entry.sha256 });
    for (const dep of entry.depends || []) add(dep);
  };
  for (const name of names) add(name);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Where Pyodide publishes the release file `file` of `version`. */
export function wheelUrl(version, file) {
  return `https://cdn.jsdelivr.net/pyodide/v${version}/full/${file}`;
}

/** A plain-text table: package, version, licence, published (npm) size, staged size. Sizes in bytes. */
export function sizeTable(rows) {
  const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
  const lines = [["package", "version", "licence", "published", "staged"], ...rows.map((row) => [
    row.name, row.version, row.license, mb(row.published), mb(row.staged),
  ])];
  const widths = lines[0].map((_, column) => Math.max(...lines.map((line) => line[column].length)));
  return lines.map((line) => line.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd()).join("\n");
}

/** The manifest written LAST: the board server serves the local page only once it exists. */
export function manifest({ versions, files, built }) {
  return `${JSON.stringify({ built, versions, files: [...files].sort() }, null, 2)}\n`;
}
