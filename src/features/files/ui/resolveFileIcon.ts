// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

export type IconPack = typeof import("react-material-icon-theme");

/*
 * WHICH ICON A FILE GETS (`FileTypeIcon.tsx` draws it, in the file tree, the
 * tabs and the pickers). The icon pack names its own icons for some files
 * (ARCHITECTURE, ROADMAP and SECURITY among the project docs); every other
 * project doc a new project writes gets a fitting glyph the pack already ships
 * (the owner, 2026-11-13), matched by file name, case-insensitively, in any
 * folder: the nine docs under docs/ and the three files in .incord/.
 *
 *   PRD -> the product        ASSUMPTIONS -> what is to be confirmed
 *   ARCHITECTURE -> structure (the pack's own)
 *   ROADMAP -> the roadmap (the pack's own)
 *   PROCESS -> a workflow     VERIFICATION -> a check
 *   SECURITY -> a lock (the pack's own)
 *   CONVENTIONS -> rules      RUNBOOK -> a terminal
 *   .incord/PROJECT.md -> a document   layout.toml -> the folder tree
 *   watch.toml -> a lookout
 *
 * Called by `FileTypeIcon.tsx` only (the one place a file's glyph is chosen);
 * calls the pack's `getFileIcon`. An ordinary .md keeps the markdown icon.
 */
export const PROJECT_DOC_ICONS: Readonly<Record<string, string>> = {
  "prd.md": "rocket",
  "assumptions.md": "todo",
  "process.md": "pipeline",
  "verification.md": "verified",
  "conventions.md": "contributing",
  "runbook.md": "console",
  "project.md": "document",
  "layout.toml": "tree",
  "watch.toml": "search",
};

/**
 * Other files a Watchman project carries that the pack shows as a plain
 * markdown, toml or blank file (checked against the pack, 2026-11-13). Files
 * the pack already gives an icon (README, TODO, CHANGELOG, CONTRIBUTING, the
 * lock files, logs, .gitignore and the rest) are not listed here and keep it.
 */
export const OTHER_FILE_ICONS: Readonly<Record<string, string>> = {
  // Notes for the agents, the memory file, plans, designs and word lists.
  "agents.md": "robot",
  "memory.md": "database",
  "plan.md": "roadmap",
  "design.md": "palette",
  "glossary.md": "bibliography",
  // The settings files: the same glyph the pack gives .env.example.
  ".env": "tune",
  ".dockerignore": "docker",
  // What the engine writes into a project: the checks' configs it generates from the approved
  // layout (`.incord/generated/`, the engine's `layout_tools.rs`), which the pack shows as plain
  // yaml, json, script or blank files.
  ".ls-lint.yml": "settings",
  ".dependency-cruiser.json": "settings",
  "eslint.boundaries.mjs": "settings",
  ".importlinter": "settings",
  // The list of files a new worktree copies in (`worktree_include.rs`).
  ".worktreeinclude": "git",
  // Rust's own settings files.
  "rust-toolchain.toml": "rust",
  "rustfmt.toml": "rust",
  ".rustfmt.toml": "rust",
  "clippy.toml": "rust",
};

/** The glyph Watchman picks for `key` (a lower-case file name), or null to leave it to the pack. */
function ownIcon(key: string): string | null {
  const named = PROJECT_DOC_ICONS[key] ?? OTHER_FILE_ICONS[key];
  if (named) return named;
  // A handoff note: HANDOFF.md, handoff-<topic>.md.
  if (/^handoff([-_.].*)?\.md$/.test(key)) return "email";
  return null;
}

/**
 * The folders Watchman or the engine make in a project that the pack shows as
 * a plain folder: `.incord`, where the project's layout, watch list and
 * setup live. The pack already has its own for docs, generated, temp, .git and
 * .claude, which are left to it.
 */
export const OTHER_FOLDER_ICONS: Readonly<Record<string, string>> = {
  ".incord": "folder-config",
};

/** The folder icon for `name`: Watchman's for the folders above, else the pack's own. */
export function resolveFolderIcon(
  icons: IconPack,
  name: string,
  isOpen: boolean,
  isRoot: boolean,
): string {
  const own = OTHER_FOLDER_ICONS[baseName(name).toLowerCase()];
  if (own && !isRoot) return isOpen ? `${own}-open` : own;
  return icons.getFolderIcon({ folderName: name, isOpen, isRoot });
}

/** The last part of a path, whichever way its separators lean. */
function baseName(name: string): string {
  const parts = name.split(/[\\/]/);
  return parts[parts.length - 1] ?? name;
}

/**
 * The icon for a file: Watchman's own glyph for the names above, else what the
 * pack gives it (`packIcon`).
 */
export function resolveFileIcon(icons: IconPack, fileName: string): string {
  return ownIcon(baseName(fileName).toLowerCase()) ?? packIcon(icons, fileName);
}

/**
 * What the pack alone gives `fileName`, or "file". The package only checks
 * `fileExtension` when that prop is set — it does not peel an extension off
 * `fileName`. Try the full name, then compound suffixes (`d.ts`, then `ts`) so
 * `.rs` / `.toml` / `.json` resolve by compound suffix; a leading dot is part
 * of a dotfile's name, not an extension (`.env` has none), so the pack's `env`
 * extension rule does not apply to it. Also the test's way to know a name was
 * plain in the pack before Watchman gave it a glyph.
 */
export function packIcon(icons: IconPack, fileName: string): string {
  const key = baseName(fileName).toLowerCase();
  const fromName = icons.getFileIcon({
    fileName: key,
    fallback: "",
    iconPack: "",
  });
  if (fromName) return fromName;

  for (const ext of compoundExtensions(key)) {
    const fromExt = icons.getFileIcon({
      fileExtension: ext,
      fallback: "",
      iconPack: "",
    });
    if (fromExt) return fromExt;
  }

  return "file";
}

function compoundExtensions(fileName: string): string[] {
  const parts = fileName.split(".");
  const start = parts[0] === "" ? 1 : 0;
  const exts: string[] = [];
  for (let i = start + 1; i < parts.length; i++) {
    exts.push(parts.slice(i).join("."));
  }
  return exts;
}
