// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Tests of stage-whiteboard-lib.mjs: the local import map answers every library the board page
// imports, only from the vendor folder, and the facades export what the page takes from each.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  IMPORTS, FACADES, ENTRIES, VENDOR_URL, PACKAGES, CHARACTER_MODULE, CHARACTER_SOURCE, CHARACTER_PACKAGES, importMap, bareImports, manifest,
  MATH_PACKAGES, PYTHON_PACKAGES, PYODIDE_FILES, pythonWheels, wheelUrl, packageOf, sizeTable,
} from "./stage-whiteboard-lib.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(ROOT, "src-tauri", "resources", "whiteboard", "skills", "debug-board-server");
const PAGE = path.join(SERVER, "page");
const APP = fs.readFileSync(path.join(PAGE, "app.js"), "utf8");
const MATH_ENTRIES = path.join(SERVER, "scripts", "lib", "math");
const DEV = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).devDependencies;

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

// The owner, 2026-11-17: the board shows the SAME 3-D voice character as Watchman. Its bundle is Watchman's own avatar
// code with the three.js and three-vrm Watchman uses, at the versions Watchman pins.
test("the voice character's bundle is Watchman's own character code, with Watchman's three.js and three-vrm", () => {
  assert.equal(IMPORTS["watchman-character"], `${VENDOR_URL}character.js`);
  assert.match(ENTRIES.character, new RegExp(`from "${CHARACTER_MODULE}"`));
  assert.ok(fs.existsSync(path.join(ROOT, CHARACTER_SOURCE)), CHARACTER_SOURCE);
  const pinned = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).dependencies;
  for (const name of CHARACTER_PACKAGES) {
    assert.ok(PACKAGES.includes(name), `${name} is in the manifest's versions`);
    assert.match(pinned[name], /^\d+\.\d+\.\d+$/, `${name} is pinned`);
  }
  // Every library the character's code imports is one of them.
  const source = fs.readFileSync(path.join(ROOT, CHARACTER_SOURCE), "utf8");
  for (const name of bareImports(source)) assert.ok(CHARACTER_PACKAGES.includes(packageOf(name)), name);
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

test("each math entry for Node imports only packages pinned in devDependencies and listed in MATH_PACKAGES", () => {
  const entries = fs.readdirSync(MATH_ENTRIES).filter((name) => name.endsWith(".mjs"));
  assert.ok(entries.length >= 6, entries.join(", "));
  for (const entry of entries) {
    for (const name of bareImports(fs.readFileSync(path.join(MATH_ENTRIES, entry), "utf8"))) {
      const pkg = packageOf(name);
      assert.match(DEV[pkg] || "", /^\d+\.\d+\.\d+$/, `${entry}: ${pkg} is not pinned`);
      assert.ok(MATH_PACKAGES.includes(pkg), `${entry}: ${pkg} is not in MATH_PACKAGES`);
    }
  }
  assert.ok(DEV.pyodide && MATH_PACKAGES.includes("pyodide"));
});

test("packageOf names the npm package of an import", () => {
  assert.equal(packageOf("mathjax-full/js/mathjax.js"), "mathjax-full");
  assert.equal(packageOf("@cortex-js/compute-engine"), "@cortex-js/compute-engine");
  assert.equal(packageOf("katex/contrib/mhchem"), "katex");
});

test("Python's wheels are SymPy and what it depends on, with the lock file's sha256, from Pyodide's own release", () => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules", "pyodide", "pyodide-lock.json"), "utf8"));
  const wheels = pythonWheels(lock, PYTHON_PACKAGES);
  assert.deepEqual(wheels.map((w) => w.name), ["mpmath", "sympy"]);
  for (const wheel of wheels) {
    assert.match(wheel.file, /\.whl$/);
    assert.match(wheel.sha256, /^[0-9a-f]{64}$/);
  }
  assert.equal(wheelUrl("314.0.8", "sympy-1.14.0-py3-none-any.whl"), "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/sympy-1.14.0-py3-none-any.whl");
  assert.throws(() => pythonWheels(lock, ["no-such-package"]), /no-such-package/);
  for (const file of PYODIDE_FILES) assert.ok(fs.existsSync(path.join(ROOT, "node_modules", "pyodide", file)), file);
});

test("the size table puts the published size next to the staged size", () => {
  const text = sizeTable([{ name: "katex", version: "0.19.1", license: "MIT", published: 4 * 1048576, staged: 1048576 }]);
  assert.match(text, /katex\s+0\.19\.1\s+MIT\s+4\.0 MB\s+1\.0 MB/);
});

test("the manifest lists the files sorted, with the versions", () => {
  const text = manifest({ versions: { react: "19.2.8" }, files: ["b.js", "a.js"], built: "2026-11-17" });
  assert.deepEqual(JSON.parse(text), { built: "2026-11-17", versions: { react: "19.2.8" }, files: ["a.js", "b.js"] });
});
