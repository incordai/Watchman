// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import * as pack from "react-material-icon-theme";
import { describe, expect, it } from "vitest";
import { PROJECT_DOC_ICONS, packIcon, resolveFileIcon, resolveFolderIcon } from "./resolveFileIcon";

/*
 * Every project doc a new project writes has its own icon (the owner,
 * 2026-11-13). These run against the real icon pack, so a glyph name the pack
 * does not ship (a typo, a pack update) fails here and not as a blank icon.
 */

const DOCS: readonly (readonly [string, string])[] = [
  // The pack's own rules for three of them.
  ["ARCHITECTURE.md", "architecture"],
  ["ROADMAP.md", "roadmap"],
  ["SECURITY.md", "lock"],
  // Watchman's: what each doc is.
  ["PRD.md", "rocket"],
  ["ASSUMPTIONS.md", "todo"],
  ["PROCESS.md", "pipeline"],
  ["VERIFICATION.md", "verified"],
  ["CONVENTIONS.md", "contributing"],
  ["RUNBOOK.md", "console"],
  ["PROJECT.md", "document"],
  ["layout.toml", "tree"],
  ["watch.toml", "search"],
];

describe("a project doc's icon", () => {
  // Fails if any of the 12 names falls back to the markdown or toml icon, or gets another glyph.
  it.each(DOCS)("%s gets %s", (name, glyph) => {
    expect(resolveFileIcon(pack, name)).toBe(glyph);
    expect(pack.getIconSvg(glyph)).toContain("<svg");
  });

  // Fails if the match depends on case or on the folder the file is in.
  it("matches by name, in any case and any folder", () => {
    for (const [name, glyph] of DOCS) {
      expect(resolveFileIcon(pack, name.toLowerCase())).toBe(glyph);
      expect(resolveFileIcon(pack, `docs/${name}`)).toBe(glyph);
      expect(resolveFileIcon(pack, `.incord\\${name.toUpperCase()}`)).toBe(glyph);
    }
    expect(resolveFileIcon(pack, "Runbook.Md")).toBe("console");
  });

  // Fails if a new doc shares its glyph with another, so two docs look alike in the tree.
  it("gives every project doc a glyph of its own", () => {
    const glyphs = DOCS.map(([, glyph]) => glyph);
    expect(new Set(glyphs).size).toBe(glyphs.length);
    for (const glyph of Object.values(PROJECT_DOC_ICONS)) expect(pack.getIconSvg(glyph)).toContain("<svg");
  });

  // Other files a project carries: each is plain (markdown, toml or blank) in the pack alone, and gets its glyph here.
  const OTHERS: readonly (readonly [string, string])[] = [
    ["AGENTS.md", "robot"],
    ["MEMORY.md", "database"],
    ["PLAN.md", "roadmap"],
    ["DESIGN.md", "palette"],
    ["GLOSSARY.md", "bibliography"],
    ["HANDOFF.md", "email"],
    ["handoff-new-project-ui.md", "email"],
    [".env", "tune"],
    [".dockerignore", "docker"],
    ["rust-toolchain.toml", "rust"],
    ["rustfmt.toml", "rust"],
    [".rustfmt.toml", "rust"],
    ["clippy.toml", "rust"],
    // What the engine generates under .incord/generated, and the worktree include list.
    [".ls-lint.yml", "settings"],
    [".dependency-cruiser.json", "settings"],
    ["eslint.boundaries.mjs", "settings"],
    [".importlinter", "settings"],
    [".worktreeinclude", "git"],
  ];
  // Plain: the pack's language-level icon or none, not a dedicated one for the file.
  const PLAIN = new Set(["markdown", "toml", "yaml", "json", "javascript", "file", ""]);
  // What the pack alone gives a name, by the same rule the app uses (a dotfile's leading dot is not an extension).
  const packAlone = (name: string): string => packIcon(pack, name);

  // Fails if one of them already had an icon of its own in the pack (it must stay), or lost its new glyph.
  it.each(OTHERS)("%s, plain in the pack, gets %s", (name, glyph) => {
    expect(PLAIN.has(packAlone(name)), `${name} is ${packAlone(name)} in the pack`).toBe(true);
    expect(resolveFileIcon(pack, name)).toBe(glyph);
    expect(resolveFileIcon(pack, `docs/${name.toUpperCase()}`)).toBe(glyph);
    expect(pack.getIconSvg(glyph)).toContain("<svg");
  });

  // Fails if a file the pack already gives its own icon is changed, or a lookalike name is caught.
  it("keeps every icon the pack already gives", () => {
    for (const name of [
      "README.md", "TODO.md", "CHANGELOG.md", "CONTRIBUTING.md", "CODE_OF_CONDUCT.md", "LICENSE",
      "Cargo.lock", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "debug.log", ".gitignore",
      ".env.example", ".env.local", "Dockerfile", "Makefile", "tauri.conf.json", "x.sh", "notes.txt",
    ])
      expect(resolveFileIcon(pack, name), name).toBe(packAlone(name));
    // And the dotfiles' own names reach the pack as names, not as extensions.
    expect(packAlone(".env")).toBe("file");
    expect(packAlone(".env.example")).toBe("tune");
    // The files the engine writes that the pack already shows with their own icon.
    expect(resolveFileIcon(pack, ".incord/temp/.gitignore")).toBe("git");
    expect(resolveFileIcon(pack, ".gitkeep")).toBe("git");
    expect(resolveFileIcon(pack, "app.js")).toBe("javascript");
    expect(resolveFileIcon(pack, "package.json")).not.toBe("settings");
    expect(resolveFileIcon(pack, "handoffs.md")).toBe("markdown");
    expect(resolveFileIcon(pack, "agents.txt")).not.toBe("robot");
  });

  // Fails if .incord shows as a plain folder, loses its open state, or the pack's own folder icons change.
  it("gives .incord a folder icon of its own and leaves the rest to the pack", () => {
    expect(pack.getFolderIcon({ folderName: ".incord", isOpen: false, isRoot: false })).toBe("folder");
    expect(resolveFolderIcon(pack, ".incord", false, false)).toBe("folder-config");
    expect(resolveFolderIcon(pack, ".incord", true, false)).toBe("folder-config-open");
    expect(resolveFolderIcon(pack, "/p/shop/.INCORD", false, false)).toBe("folder-config");
    expect(pack.getIconSvg("folder-config")).toContain("<svg");
    expect(pack.getIconSvg("folder-config-open")).toContain("<svg");
    for (const name of ["docs", "generated", "temp", ".git", ".claude", "src", "shop"])
      for (const open of [false, true])
        expect(resolveFolderIcon(pack, name, open, false), `${name} ${open}`).toBe(
          pack.getFolderIcon({ folderName: name, isOpen: open, isRoot: false }),
        );
    expect(resolveFolderIcon(pack, "docs", false, false)).toBe("folder-docs");
    expect(resolveFolderIcon(pack, ".incord", false, true)).toBe(
      pack.getFolderIcon({ folderName: ".incord", isOpen: false, isRoot: true }),
    );
  });

  // Fails if the project docs' names swallow ordinary files: they keep their own icons.
  it("leaves an ordinary .md and other toml files as they were", () => {
    expect(resolveFileIcon(pack, "notes.md")).toBe("markdown");
    expect(resolveFileIcon(pack, "docs/overview.md")).toBe("markdown");
    expect(resolveFileIcon(pack, "CHANGELOG.md")).toBe("changelog");
    expect(resolveFileIcon(pack, "Cargo.toml")).not.toBe("tree");
    expect(resolveFileIcon(pack, "settings.toml")).toBe("toml");
    expect(resolveFileIcon(pack, "app.ts")).toBe("typescript");
    expect(resolveFileIcon(pack, "unknown.zzz")).toBe("file");
  });
});
