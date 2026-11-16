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
]);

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

/** The manifest written LAST: the board server serves the local page only once it exists. */
export function manifest({ versions, files, built }) {
  return `${JSON.stringify({ built, versions, files: [...files].sort() }, null, 2)}\n`;
}
