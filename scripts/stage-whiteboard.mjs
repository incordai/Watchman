// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Stages Watchman Whiteboard's page/vendor folder: React, ReactDOM, Excalidraw (with its stylesheet
// and fonts), Excalidraw's Mermaid converter, a QR code library, Plotly, and the voice character (three.js
// and three-vrm with Watchman's own avatar code, src/features/whiteboard/board/boardCharacter.ts), bundled from node_modules with
// esbuild, so the board page works with no internet. What goes in and the import map are in
// stage-whiteboard-lib.mjs (tested by stage-whiteboard.test.mjs); the board server serves the folder
// (board-api.js /vendor/ route) and swaps in the map once vendor/manifest.json exists, which this
// writes last. Run by `npm run stage:whiteboard`, part of every build:* script in package.json.
//
// It also stages the board's math libraries for Node in debug-board-server/math-vendor (one bundle per
// scripts/lib/math/*.mjs entry, and Pyodide with the SymPy and mpmath wheels), loads each of them back to
// check it works, and prints a size table: the published npm size next to what is staged.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import {
  ENTRIES, FACADES, PACKAGES, ASSET_PATH_SOURCE, CHARACTER_MODULE, CHARACTER_SOURCE, importMap, manifest,
  MATH_PACKAGES, PYTHON_PACKAGES, PYODIDE_FILES, NODE_BANNER, bareImports, packageOf, pythonWheels, wheelUrl, sizeTable,
} from "./stage-whiteboard-lib.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(ROOT, "src-tauri", "resources", "whiteboard", "skills", "debug-board-server");
const PAGE = path.join(SERVER, "page");
const VENDOR = path.join(PAGE, "vendor");
const MATH_ENTRIES = path.join(SERVER, "scripts", "lib", "math");
const MATH_VENDOR = path.join(SERVER, "math-vendor");
// Downloaded wheels are kept here, so a second build needs no network.
const WHEEL_CACHE = path.join(ROOT, "node_modules", ".cache", "watchman-whiteboard");
const require = createRequire(path.join(ROOT, "package.json"));

// The folder npm installed `name` in, found along Node's own search paths: a package with an
// `exports` map (Excalidraw's) refuses require.resolve("<name>/package.json").
function packageDir(name) {
  for (const base of require.resolve.paths(name) || []) {
    const dir = path.join(base, name);
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
  }
  throw new Error(`${name} is not installed (run npm install)`);
}

function versionOf(name) {
  return JSON.parse(fs.readFileSync(path.join(packageDir(name), "package.json"), "utf8")).version;
}

function listFiles(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full, base) : [path.relative(base, full).split(path.sep).join("/")];
  });
}

// The bytes of every file under `dir`, nested node_modules left out (a package's published size).
function dirBytes(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? sum : sum + dirBytes(full);
    return entry.isFile() ? sum + fs.statSync(full).size : sum;
  }, 0);
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

// The wheel `wheel` of Pyodide `version`: from the cache, else downloaded; refused unless its sha256 is the lock's.
async function fetchWheel(version, wheel) {
  const cached = path.join(WHEEL_CACHE, `pyodide-${version}`, wheel.file);
  if (fs.existsSync(cached) && sha256(fs.readFileSync(cached)) === wheel.sha256) return cached;
  const url = wheelUrl(version, wheel.file);
  const reply = await fetch(url);
  if (!reply.ok) throw new Error(`cannot download ${url}: HTTP ${reply.status}`);
  const bytes = Buffer.from(await reply.arrayBuffer());
  if (sha256(bytes) !== wheel.sha256) throw new Error(`${wheel.file} does not match the sha256 in pyodide-lock.json`);
  fs.mkdirSync(path.dirname(cached), { recursive: true });
  fs.writeFileSync(cached, bytes);
  return cached;
}

// Stages math-vendor (see the top of this file) and returns the rows of the size table.
async function stageMath() {
  fs.rmSync(MATH_VENDOR, { recursive: true, force: true });
  fs.mkdirSync(MATH_VENDOR, { recursive: true });
  const entries = fs.readdirSync(MATH_ENTRIES).filter((name) => name.endsWith(".mjs")).sort();
  await build({
    entryPoints: entries.map((name) => path.join(MATH_ENTRIES, name)),
    outdir: MATH_VENDOR,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    minify: true,
    banner: { js: NODE_BANNER },
    nodePaths: [path.join(ROOT, "node_modules")],
    logLevel: "warning",
    legalComments: "linked",
  });
  const rows = [];
  const row = (name, staged) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(packageDir(name), "package.json"), "utf8"));
    rows.push({ name, version: pkg.version, license: pkg.license, published: dirBytes(packageDir(name)), staged });
  };
  for (const entry of entries) {
    const names = [...new Set(bareImports(fs.readFileSync(path.join(MATH_ENTRIES, entry), "utf8")).map(packageOf))];
    const bytes = fs.readdirSync(MATH_VENDOR).filter((f) => f.startsWith(entry.replace(/\.mjs$/, ".")))
      .reduce((sum, f) => sum + fs.statSync(path.join(MATH_VENDOR, f)).size, 0);
    for (const name of names) {
      if (!MATH_PACKAGES.includes(name)) throw new Error(`${entry} imports ${name}, which is not in MATH_PACKAGES`);
      row(name, bytes);
    }
  }

  // Pyodide as published, then the wheels its lock file names for PYTHON_PACKAGES.
  const pyodideDir = packageDir("pyodide");
  const pythonDir = path.join(MATH_VENDOR, "pyodide");
  fs.mkdirSync(pythonDir);
  for (const file of PYODIDE_FILES) fs.copyFileSync(path.join(pyodideDir, file), path.join(pythonDir, file));
  const version = versionOf("pyodide");
  const lock = JSON.parse(fs.readFileSync(path.join(pyodideDir, "pyodide-lock.json"), "utf8"));
  const pyodideBytes = PYODIDE_FILES.reduce((sum, f) => sum + fs.statSync(path.join(pythonDir, f)).size, 0);
  row("pyodide", pyodideBytes);
  for (const wheel of pythonWheels(lock, PYTHON_PACKAGES)) {
    const target = path.join(pythonDir, wheel.file);
    fs.copyFileSync(await fetchWheel(version, wheel), target);
    const bytes = fs.statSync(target).size;
    rows.push({ name: `${wheel.name} (Python wheel)`, version: lock.packages[wheel.name].version, license: "BSD-3-Clause", published: bytes, staged: bytes });
  }

  // Load back what was staged (lib/math-libs.js prefers the staged files), so a broken bundle fails the build.
  const mathLibs = createRequire(import.meta.url)(path.join(SERVER, "scripts", "lib", "math-libs.js"));
  for (const entry of entries) {
    const file = mathLibs.mathLibFile(entry.replace(/\.mjs$/, ""));
    if (!file.startsWith(MATH_VENDOR)) throw new Error(`${entry} did not load from math-vendor`);
    const lib = await mathLibs.loadMathLib(entry.replace(/\.mjs$/, ""));
    if (Object.keys(lib).length === 0) throw new Error(`${entry} has no exports`);
  }
  const { texToSvg } = await mathLibs.loadMathLib("mathjax");
  if (!/<path /.test(texToSvg("\\ce{H2O}", { display: true }))) throw new Error("the staged MathJax drew no paths");
  const py = await mathLibs.loadPython();
  const factored = py.runPython("import sympy as sp; x = sp.symbols('x'); str(sp.factor(x**2 - 1))");
  if (factored !== "(x - 1)*(x + 1)") throw new Error(`the staged SymPy factored x**2 - 1 as ${factored}`);
  return rows;
}

async function main() {
  const started = Date.now();
  // A fresh folder: a file from an older stage never lingers, and no manifest means "not staged"
  // until this run ends.
  fs.rmSync(VENDOR, { recursive: true, force: true });
  const work = path.join(VENDOR, ".src");
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(work, "asset-path.js"), ASSET_PATH_SOURCE);
  const entryPoints = {};
  for (const [name, source] of Object.entries(ENTRIES)) {
    const file = path.join(work, `${name}.js`);
    fs.writeFileSync(file, `${source}\n`);
    entryPoints[name] = file;
  }
  await build({
    entryPoints,
    outdir: VENDOR,
    bundle: true,
    splitting: true,
    format: "esm",
    minify: true,
    target: "es2022",
    chunkNames: "chunks/[name]-[hash]",
    assetNames: "assets/[name]-[hash]",
    loader: { ".woff2": "file", ".woff": "file", ".ttf": "file", ".png": "file", ".svg": "file" },
    define: { "process.env.NODE_ENV": '"production"' },
    nodePaths: [path.join(ROOT, "node_modules")],
    // The voice character: Watchman's own avatar code (stage-whiteboard-lib.mjs CHARACTER_SOURCE).
    alias: { [CHARACTER_MODULE]: path.join(ROOT, CHARACTER_SOURCE) },
    logLevel: "warning",
    legalComments: "linked",
  });
  fs.rmSync(work, { recursive: true, force: true });
  for (const [file, source] of Object.entries(FACADES)) fs.writeFileSync(path.join(VENDOR, file), source);

  // Excalidraw's stylesheet, and the fonts it loads from EXCALIDRAW_ASSET_PATH + "fonts/".
  const prod = path.join(packageDir("@excalidraw/excalidraw"), "dist", "prod");
  fs.copyFileSync(path.join(prod, "index.css"), path.join(VENDOR, "excalidraw.css"));
  if (fs.existsSync(path.join(prod, "fonts"))) fs.cpSync(path.join(prod, "fonts"), path.join(VENDOR, "fonts"), { recursive: true });

  // KaTeX's stylesheet and woff2 fonts: the page draws a math step from KaTeX's HTML with them when the board server
  // has no MathJax (page/app.js katexPicture).
  const katexDist = path.join(packageDir("katex"), "dist");
  fs.mkdirSync(path.join(VENDOR, "katex", "fonts"), { recursive: true });
  fs.copyFileSync(path.join(katexDist, "katex.min.css"), path.join(VENDOR, "katex", "katex.min.css"));
  for (const font of fs.readdirSync(path.join(katexDist, "fonts")).filter((name) => name.endsWith(".woff2"))) {
    fs.copyFileSync(path.join(katexDist, "fonts", font), path.join(VENDOR, "katex", "fonts", font));
  }

  fs.writeFileSync(path.join(VENDOR, "importmap.json"), `${importMap()}\n`);
  const versions = Object.fromEntries(PACKAGES.map((name) => [name, versionOf(name)]));
  const files = listFiles(VENDOR);
  fs.writeFileSync(path.join(VENDOR, "manifest.json"), manifest({ versions, files, built: new Date().toISOString() }));
  const bytes = files.reduce((sum, f) => sum + fs.statSync(path.join(VENDOR, f)).size, 0);
  console.log(`[whiteboard] staged ${files.length} files, ${(bytes / 1048576).toFixed(1)} MB, in ${((Date.now() - started) / 1000).toFixed(1)} s: ${Object.entries(versions).map(([n, v]) => `${n} ${v}`).join(", ")}`);

  const mathStarted = Date.now();
  const rows = await stageMath();
  // The page's part of the math and science tools, in the same table: Plotly (3D charts) and KaTeX's stylesheet and
  // fonts (the page's fallback for a math step).
  const pageBytes = (names) => files.filter((f) => names.some((n) => f === n || f.startsWith(`${n}/`) || f.startsWith(`${n}.`)))
    .reduce((sum, f) => sum + fs.statSync(path.join(VENDOR, f)).size, 0);
  const pageRow = (name, label, staged) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(packageDir(name), "package.json"), "utf8"));
    rows.push({ name: label, version: pkg.version, license: pkg.license, published: dirBytes(packageDir(name)), staged });
  };
  pageRow("plotly.js-dist-min", "plotly.js-dist-min (page)", pageBytes(["plotly"]));
  pageRow("katex", "katex (page: css, fonts)", pageBytes(["katex"]));
  // The voice character (page/vendor/character.js): three.js and three-vrm with Watchman's own avatar code. The
  // character and clips themselves are not copied: the board serves the files voice mode draws (board-voice.js).
  pageRow("three", "three + @pixiv/three-vrm (page: voice character)", pageBytes(["character"]));
  console.log(`[whiteboard] staged the math libraries for Node in ${((Date.now() - mathStarted) / 1000).toFixed(1)} s:\n${sizeTable(rows)}`);
}

// Exit when done: the Python loaded for the check keeps handles open.
main().then(() => process.exit(0)).catch((error) => {
  console.error(`[whiteboard] staging failed: ${error && error.stack ? error.stack : error}`);
  process.exit(1);
});
