// Tests of stage-whiteboard-lib.mjs: the local import map answers every library the board page
// imports, only from the vendor folder, and the facades export what the page takes from each.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { IMPORTS, FACADES, ENTRIES, VENDOR_URL, importMap, bareImports, manifest } from "./stage-whiteboard-lib.mjs";

const PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src-tauri", "resources", "whiteboard", "skills", "debug-board-server", "page");
const APP = fs.readFileSync(path.join(PAGE, "app.js"), "utf8");

test("the import map answers every library the board page imports", () => {
  const wanted = bareImports(APP);
  assert.ok(wanted.length >= 5, `found ${wanted.join(", ")}`);
  for (const name of wanted) assert.ok(IMPORTS[name], `${name} has no local file`);
});

test("every import goes to the vendor folder and to a file the stage writes", () => {
  const written = new Set([...Object.keys(FACADES), ...Object.keys(ENTRIES).map((e) => `${e}.js`)]);
  for (const [name, url] of Object.entries(IMPORTS)) {
    assert.ok(url.startsWith(VENDOR_URL), `${name} -> ${url}`);
    assert.ok(written.has(url.slice(VENDOR_URL.length)), `${name} -> ${url} is not written`);
  }
  assert.doesNotMatch(importMap(), /https?:/);
});

test("the Excalidraw facade gives the page each name it imports", () => {
  const block = /import\s*\{([^}]*)\}\s*from\s*"@excalidraw\/excalidraw"/.exec(APP);
  assert.ok(block, "the page imports from Excalidraw");
  assert.match(FACADES["excalidraw.js"], /export \* from "\.\/core\.js"/);
  assert.match(ENTRIES.core, /export \* from "@excalidraw\/excalidraw"/);
  assert.match(APP, /import React from "react"/);
  assert.match(FACADES["react.js"], /export default React/);
  assert.match(APP, /import \{ createRoot \} from "react-dom\/client"/);
  assert.match(FACADES["react-dom-client.js"], /createRoot/);
});

test("bareImports reads static and lazy imports and leaves the page's own paths out", () => {
  const src = 'import a from "a";\nimport { b } from "@s/b";\nconst c = import("c");\nimport d from "./d.js";\nimport e from "/e.js";\nimport f from "https://x/f.js";';
  assert.deepEqual(bareImports(src), ["@s/b", "a", "c"]);
});

test("the manifest lists the files sorted, with the versions", () => {
  const text = manifest({ versions: { react: "19.2.8" }, files: ["b.js", "a.js"], built: "2026-11-17" });
  assert.deepEqual(JSON.parse(text), { built: "2026-11-17", versions: { react: "19.2.8" }, files: ["a.js", "b.js"] });
});
