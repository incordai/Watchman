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

/** The last part of a path, whichever way its separators lean. */
function baseName(name: string): string {
  const parts = name.split(/[\\/]/);
  return parts[parts.length - 1] ?? name;
}

/**
 * The package only checks `fileExtension` when that prop is set — it does not
 * peel an extension off `fileName`. Try the project docs, then the full name,
 * then compound suffixes (`d.ts`, then `ts`) so `.rs` / `.toml` / `.json`
 * resolve by compound suffix.
 */
export function resolveFileIcon(icons: IconPack, fileName: string): string {
  const key = baseName(fileName).toLowerCase();
  const projectDoc = PROJECT_DOC_ICONS[key];
  if (projectDoc) return projectDoc;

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
