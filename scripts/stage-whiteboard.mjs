// Stages Watchman Whiteboard's page/vendor folder: React, ReactDOM, Excalidraw (with its stylesheet
// and fonts), Excalidraw's Mermaid converter and a QR code library, bundled from node_modules with
// esbuild, so the board page works with no internet. What goes in and the import map are in
// stage-whiteboard-lib.mjs (tested by stage-whiteboard.test.mjs); the board server serves the folder
// (board-api.js /vendor/ route) and swaps in the map once vendor/manifest.json exists, which this
// writes last. Run by `npm run stage:whiteboard`, part of every build:* script in package.json.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { ENTRIES, FACADES, PACKAGES, ASSET_PATH_SOURCE, importMap, manifest } from "./stage-whiteboard-lib.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = path.join(ROOT, "src-tauri", "resources", "whiteboard", "skills", "debug-board-server", "page");
const VENDOR = path.join(PAGE, "vendor");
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
    logLevel: "warning",
    legalComments: "linked",
  });
  fs.rmSync(work, { recursive: true, force: true });
  for (const [file, source] of Object.entries(FACADES)) fs.writeFileSync(path.join(VENDOR, file), source);

  // Excalidraw's stylesheet, and the fonts it loads from EXCALIDRAW_ASSET_PATH + "fonts/".
  const prod = path.join(packageDir("@excalidraw/excalidraw"), "dist", "prod");
  fs.copyFileSync(path.join(prod, "index.css"), path.join(VENDOR, "excalidraw.css"));
  if (fs.existsSync(path.join(prod, "fonts"))) fs.cpSync(path.join(prod, "fonts"), path.join(VENDOR, "fonts"), { recursive: true });

  fs.writeFileSync(path.join(VENDOR, "importmap.json"), `${importMap()}\n`);
  const versions = Object.fromEntries(PACKAGES.map((name) => [name, versionOf(name)]));
  const files = listFiles(VENDOR);
  fs.writeFileSync(path.join(VENDOR, "manifest.json"), manifest({ versions, files, built: new Date().toISOString() }));
  const bytes = files.reduce((sum, f) => sum + fs.statSync(path.join(VENDOR, f)).size, 0);
  console.log(`[whiteboard] staged ${files.length} files, ${(bytes / 1048576).toFixed(1)} MB, in ${((Date.now() - started) / 1000).toFixed(1)} s: ${Object.entries(versions).map(([n, v]) => `${n} ${v}`).join(", ")}`);
}

main().catch((error) => {
  console.error(`[whiteboard] staging failed: ${error && error.stack ? error.stack : error}`);
  process.exit(1);
});
