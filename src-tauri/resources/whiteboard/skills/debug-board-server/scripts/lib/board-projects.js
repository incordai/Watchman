"use strict";

// BoardProjects (Entity), Watchman Whiteboard. Named multi-board persistence under <dataDir>/boards/
// so users can keep separate boards per project or topic and switch live without losing ink.

const fs = require("fs");
const path = require("path");
const { AppError } = require("./app-error");
const { writeFileAtomic, readJsonOrNull } = require("./data-files");

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

// @purity pure
function slugifyBoardName(name) {
  const cleaned = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (!cleaned || !SLUG_RE.test(cleaned)) {
    throw new AppError("InvalidBoardName", 400, "board name must contain letters or digits");
  }
  return cleaned;
}

// @purity non-pure
function createBoardProjects(dataDir) {
  const boardsDir = path.join(dataDir, "boards");
  const indexPath = path.join(boardsDir, "index.json");

  function loadIndex() {
    const saved = readJsonOrNull(indexPath);
    const boards = Array.isArray(saved && saved.boards)
      ? saved.boards.filter((b) => b && typeof b.id === "string" && SLUG_RE.test(b.id))
      : [];
    if (!boards.some((b) => b.id === "main")) {
      boards.unshift({ id: "main", name: "Main Board", updatedAt: Date.now() });
    }
    const active = typeof (saved && saved.active) === "string" && boards.some((b) => b.id === saved.active)
      ? saved.active
      : "main";
    return { active, boards };
  }

  function saveIndex(state) {
    fs.mkdirSync(boardsDir, { recursive: true });
    writeFileAtomic(indexPath, JSON.stringify({ v: 1, ...state }, null, 2));
  }

  function boardFile(id) {
    if (!SLUG_RE.test(id)) throw new AppError("InvalidBoardName", 400, "invalid board id");
    return path.join(boardsDir, `${id}.json`);
  }

  function saveBoardElements(id, elementsList) {
    fs.mkdirSync(boardsDir, { recursive: true });
    writeFileAtomic(boardFile(id), JSON.stringify({ v: 1, elements: elementsList }));
  }

  function loadBoardElements(id) {
    const saved = readJsonOrNull(boardFile(id));
    return Array.isArray(saved && saved.elements) ? saved.elements : [];
  }

  function list() {
    return loadIndex();
  }

  function create(name, currentElements) {
    const state = loadIndex();
    const id = slugifyBoardName(name);
    if (state.boards.some((b) => b.id === id)) {
      throw new AppError("BoardExists", 409, `board '${id}' already exists`);
    }
    // Persist the previously active board before switching to the new empty one.
    saveBoardElements(state.active, currentElements);
    const entry = { id, name: String(name).trim().slice(0, 60) || id, updatedAt: Date.now() };
    state.boards.push(entry);
    state.active = id;
    saveBoardElements(id, []);
    saveIndex(state);
    return { ...state, elements: [] };
  }

  function switchTo(targetId, currentElements) {
    const state = loadIndex();
    if (!state.boards.some((b) => b.id === targetId)) {
      throw new AppError("NotFound", 404, `board '${targetId}' not found`);
    }
    if (state.active === targetId) {
      return { ...state, elements: currentElements };
    }
    saveBoardElements(state.active, currentElements);
    const prev = state.boards.find((b) => b.id === state.active);
    if (prev) prev.updatedAt = Date.now();
    state.active = targetId;
    saveIndex(state);
    return { ...state, elements: loadBoardElements(targetId) };
  }

  function remove(targetId, currentElements) {
    if (targetId === "main") {
      throw new AppError("InvalidBoardName", 400, "cannot delete the main board");
    }
    const state = loadIndex();
    const idx = state.boards.findIndex((b) => b.id === targetId);
    if (idx < 0) throw new AppError("NotFound", 404, `board '${targetId}' not found`);
    state.boards.splice(idx, 1);
    try {
      fs.unlinkSync(boardFile(targetId));
    } catch {
      // already gone
    }
    let nextElements = currentElements;
    if (state.active === targetId) {
      state.active = "main";
      nextElements = loadBoardElements("main");
    }
    saveIndex(state);
    return { ...state, elements: nextElements };
  }

  return Object.freeze({ list, create, switchTo, remove, saveBoardElements, loadBoardElements });
}

module.exports = { createBoardProjects, slugifyBoardName };
