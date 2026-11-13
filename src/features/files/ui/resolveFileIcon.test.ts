import * as pack from "react-material-icon-theme";
import { describe, expect, it } from "vitest";
import { PROJECT_DOC_ICONS, resolveFileIcon } from "./resolveFileIcon";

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

  // Fails if the project docs' names swallow ordinary files: they keep their own icons.
  it("leaves an ordinary .md and other toml files as they were", () => {
    expect(resolveFileIcon(pack, "notes.md")).toBe("markdown");
    expect(resolveFileIcon(pack, "docs/design.md")).toBe("markdown");
    expect(resolveFileIcon(pack, "CHANGELOG.md")).toBe("changelog");
    expect(resolveFileIcon(pack, "Cargo.toml")).not.toBe("tree");
    expect(resolveFileIcon(pack, "settings.toml")).toBe("toml");
    expect(resolveFileIcon(pack, "app.ts")).toBe("typescript");
    expect(resolveFileIcon(pack, "unknown.zzz")).toBe("file");
  });
});
