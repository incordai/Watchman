"use strict";

// MathLibs (Adapter), Watchman Whiteboard. Loads the board's math libraries in Node, each once and only when first
// asked for, with no network. A library is one ES module: lib/math/<name>.mjs, which imports its npm package by name
// (a development checkout, where node_modules has it), or the bundle scripts/stage-whiteboard.mjs made of that same
// file in ../../math-vendor/<name>.mjs (a built Watchman, which has no node_modules). The staged bundle comes first.
// Python (Pyodide with SymPy and mpmath) is staged in ../../math-vendor/pyodide, wheels included, and loads only from
// there. Used by lib/board-math.js (the board server) and by talk-on-board's mcp.js (check_math, draw_plot, ...).

const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { AppError } = require("./app-error");

const ENTRY_DIR = path.join(__dirname, "math");
const STAGED_DIR = path.join(__dirname, "..", "..", "math-vendor");
const PYTHON_DIR = path.join(STAGED_DIR, "pyodide");
const NAME_PATTERN = /^[a-z][a-z0-9-]{0,40}$/;
// The packages Python loads; each wheel is in PYTHON_DIR (scripts/stage-whiteboard.mjs PYTHON_PACKAGES).
const PYTHON_PACKAGES = Object.freeze(["sympy"]);

const loaded = new Map();
let python = null;

// The file of library `name`: the staged bundle when there is one, else the entry file. Throws MathUnavailable.
// @purity semi-pure-b
function mathLibFile(name, dirs = { staged: STAGED_DIR, entry: ENTRY_DIR }) {
  if (typeof name === "string" && NAME_PATTERN.test(name)) {
    for (const dir of [dirs.staged, dirs.entry]) {
      const file = path.join(dir, `${name}.mjs`);
      if (fs.existsSync(file)) return file;
    }
  }
  throw new AppError("MathUnavailable", 503, `no math library ${JSON.stringify(String(name)).slice(0, 60)}`);
}

// The module of library `name` (a promise, shared by every caller). A failed load is not kept, so a later call tries
// again. Rejects with MathUnavailable.
// @purity non-pure
function loadMathLib(name) {
  if (!loaded.has(name)) {
    const file = mathLibFile(name);
    const done = import(pathToFileURL(file).href).catch((error) => {
      loaded.delete(name);
      throw new AppError("MathUnavailable", 503, `the math library ${name} did not load: ${error && error.message}`);
    });
    loaded.set(name, done);
  }
  return loaded.get(name);
}

// Whether the build staged Python with its packages.
// @purity semi-pure-b
function pythonStaged(dir = PYTHON_DIR) {
  try {
    if (!fs.existsSync(path.join(dir, "pyodide.mjs"))) return false;
    const lock = JSON.parse(fs.readFileSync(path.join(dir, "pyodide-lock.json"), "utf8"));
    const wanted = new Set();
    const add = (name) => {
      if (wanted.has(name) || !lock.packages[name]) return;
      wanted.add(name);
      for (const dep of lock.packages[name].depends || []) add(dep);
    };
    for (const name of PYTHON_PACKAGES) add(name);
    return wanted.size > 0 && [...wanted].every((name) => fs.existsSync(path.join(dir, lock.packages[name].file_name)));
  } catch (error) {
    return false;
  }
}

// Pyodide with SymPy loaded, from PYTHON_DIR only (a promise, shared). Its output never reaches standard output,
// which is the MCP server's JSON-RPC channel. Rejects with MathUnavailable.
// @purity non-pure
function loadPython() {
  if (python === null) {
    python = (async () => {
      if (!pythonStaged()) throw new AppError("MathUnavailable", 503, "Python (SymPy) is not staged with this board");
      const quiet = () => {};
      const { loadPyodide } = await import(pathToFileURL(path.join(PYTHON_DIR, "pyodide.mjs")).href);
      const py = await loadPyodide({ indexURL: `${PYTHON_DIR}${path.sep}`, packageCacheDir: `${PYTHON_DIR}${path.sep}`, stdout: quiet, stderr: quiet });
      await py.loadPackage([...PYTHON_PACKAGES], { messageCallback: quiet, errorCallback: quiet, checkIntegrity: true });
      return py;
    })().catch((error) => {
      python = null;
      throw error instanceof AppError ? error : new AppError("MathUnavailable", 503, `Python did not load: ${error && error.message}`);
    });
  }
  return python;
}

module.exports = { loadMathLib, loadPython, pythonStaged, mathLibFile, ENTRY_DIR, STAGED_DIR, PYTHON_DIR, PYTHON_PACKAGES };
