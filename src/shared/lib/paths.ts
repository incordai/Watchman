// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { IS_WIN } from "../../platform/tauri/platform";

function windowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\") || path.startsWith("//");
}

export function slash(path: string): string {
  return windowsPath(path) || (IS_WIN && !path.startsWith("/"))
    ? path.replace(/\\/g, "/") : path;
}

function trimSlash(path: string): string {
  return slash(path).replace(/\/+$/, "") || "/";
}

/** Stable comparison key for Windows paths without changing their display case. */
export function pathKey(path: string): string {
  const normalized = trimSlash(path);
  return /^[A-Za-z]:(?:\/|$)/.test(normalized) || normalized.startsWith("//")
    ? normalized.toLowerCase()
    : normalized;
}

export function prettyCwd(cwd: string): string {
  const trimmed = trimSlash(cwd);
  if (trimmed === "~") return "~";

  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length >= 2 && (parts[0] === "Users" || parts[0] === "home")) {
    const rest = parts.slice(2).join("/");
    return rest ? `~/${rest}` : "~";
  }
  if (
    parts.length >= 3 &&
    /^[A-Za-z]:$/.test(parts[0]) &&
    parts[1] === "Users"
  ) {
    const rest = parts.slice(3).join("/");
    return rest ? `~/${rest}` : "~";
  }
  return trimmed;
}

export function parentPath(path: string): string {
  const trimmed = trimSlash(path);
  if (/^\/\/[^/]+\/[^/]+$/.test(trimmed)) return trimmed;
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed}/`;
  const i = trimmed.lastIndexOf("/");
  if (i <= 0) return "/";
  const parent = trimmed.slice(0, i);
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}/`;
  return parent;
}

export function rebasePath(path: string, from: string, to: string): string {
  const normalized = trimSlash(path);
  const source = trimSlash(from);
  const dest = trimSlash(to);
  const key = pathKey(normalized);
  const sourceKey = pathKey(source);
  if (key === sourceKey) return /^[A-Za-z]:$/.test(dest) ? `${dest}/` : dest;
  if (key.startsWith(`${sourceKey}/`)) {
    return `${dest}${normalized.slice(source.length)}`;
  }
  return slash(path);
}

export function isEqualOrInside(path: string, root: string): boolean {
  const normalized = trimSlash(path);
  const base = trimSlash(root);
  const key = pathKey(normalized);
  const baseKey = pathKey(base);
  return key === baseKey || key.startsWith(`${baseKey}/`);
}

export function joinPath(parent: string, relative: string): string {
  const base = trimSlash(parent);
  const parts = relative
    .split(windowsPath(parent) ? /[/\\]/ : /\//)
    .filter((part) => part && part !== ".");
  let out = base;
  for (const part of parts) {
    if (part === "..") {
      out = parentPath(out);
      continue;
    }
    out = out === "/" ? `/${part}` : `${out}/${part}`;
  }
  return out;
}

const DOCUMENT_IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;

/** True for references that never name a file in the project. */
function isForeignImageReference(value: string): boolean {
  return (
    /^[a-z][a-z0-9+.-]*:/i.test(value) ||
    value.startsWith("//") ||
    value.startsWith("~") ||
    value.includes("\\") ||
    value.includes("\0")
  );
}

/**
 * The project file an image in a Markdown document refers to, as GitHub reads
 * it: relative to the document's folder, or to the project root when it starts
 * with `/`. The document is untrusted, so anything that is not a plain image
 * path inside `root` is refused: URLs of any scheme, `//host` and `~` paths,
 * backslashes, and `..` that climbs out of the project. `relative` is the
 * same file relative to `root`, which `read_project_image` (`fs.rs`) checks
 * again with symlinks followed. Caller: MarkdownImage in
 * `features/sessions/ui/AgentMarkdown.tsx`.
 */
export function resolveDocumentImage(
  src: string,
  documentPath: string,
  root: string,
): { path: string; relative: string } | undefined {
  let value = src.trim();
  if (!value || !documentPath || !root || root.trim() === "~") return undefined;
  if (isForeignImageReference(value)) return undefined;
  value = value.replace(/[?#][\s\S]*$/, "");
  try {
    value = decodeURIComponent(value);
  } catch {
    return undefined;
  }
  if (!value || isForeignImageReference(value)) return undefined;

  const base = trimSlash(root);
  const path = value.startsWith("/")
    ? joinPath(base, value)
    : joinPath(parentPath(documentPath), value);
  if (!isEqualOrInside(path, base) || pathKey(path) === pathKey(base))
    return undefined;
  if (!DOCUMENT_IMAGE_EXTENSION.test(path)) return undefined;
  const relative = path.slice(base.length).replace(/^\/+/, "");
  return relative ? { path, relative } : undefined;
}

/**
 * A session folder with `~` and `~/…` (or `~\…`) resolved against `home`; a
 * blank folder is `home` too. The app writes "no project" as `~`. A spawned
 * child gets it expanded by the Rust side (`harness.rs` expand_home), but a
 * harness that also names the folder inside a request must expand it itself.
 * Callers: `opencode.ts` openCodeDirectory, `incodeProtocol.ts` expandIncodeCwd.
 */
/** Whether `cwd` needs the home folder to be written out ([`expandHomeCwd`]): empty, `~`, or `~/…`. Pure. */
export function needsHomeDir(cwd: string): boolean {
  const trimmed = cwd.trim();
  return !trimmed || trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\");
}

export function expandHomeCwd(cwd: string, home: string): string {
  const trimmed = cwd.trim();
  if (!trimmed || trimmed === "~") return home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const separator = home.includes("\\") && !home.includes("/") ? "\\" : "/";
    return `${home.replace(/[\\/]+$/, "")}${separator}${trimmed.slice(2)}`;
  }
  return trimmed;
}

/**
 * The real OS home directory, primed once at startup from `fs.homeDir()`
 * (see `setHomeDir`). This module has no direct OS access of its own, so
 * until it is primed - or in a context that never primes it, like a test -
 * a `~/` reference falls back to `homeDirFromCwd`, which only works when the
 * project's own cwd happens to sit under a recognisable home.
 */
let cachedHomeDir: string | undefined;

/**
 * Record the OS's actual home directory so `~/` references resolve exactly,
 * instead of only being inferred from `cwd`. That inference fails whenever a
 * project lives outside the usual `/Users/<name>` or `/home/<name>` shape -
 * a custom install location, a container, a drive letter this module does
 * not recognise - even though the real home directory is known. Pass
 * `undefined` to clear it, e.g. between tests.
 */
export function setHomeDir(path: string | undefined): void {
  cachedHomeDir = path ? trimSlash(slash(path)) : undefined;
}

/** The home directory `setHomeDir` recorded; undefined before that, and in a test that never set one. */
export function knownHomeDir(): string | undefined {
  return cachedHomeDir;
}

/**
 * Home directory, recognised the same way `prettyCwd` finds one inside a
 * project path. This module has no direct OS access, so a `~/` reference can
 * only be expanded when the project's own cwd sits under a recognisable home.
 */
function homeDirFromCwd(cwd: string): string | undefined {
  const trimmed = trimSlash(cwd);
  if (trimmed === "~") return undefined;
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length >= 2 && (parts[0] === "Users" || parts[0] === "home")) {
    return `/${parts[0]}/${parts[1]}`;
  }
  if (
    parts.length >= 3 &&
    /^[A-Za-z]:$/.test(parts[0]) &&
    parts[1].toLowerCase() === "users"
  ) {
    return `${parts[0]}/${parts[1]}/${parts[2]}`;
  }
  return undefined;
}

/** Absolute path for a workspace file href, or `undefined` if it is not a local file. */
export function resolveWorkspacePath(
  href: string,
  cwd?: string,
): string | undefined {
  return parseWorkspaceFileReference(href, cwd, false)?.path;
}

/** Keep source positions while resolving a local Markdown file reference. */
export function resolveWorkspaceFileReference(
  href: string,
  cwd?: string,
): { path: string; navigation?: { line: number; column?: number } } | undefined {
  return parseWorkspaceFileReference(href, cwd, true);
}

function stripFileNavigation(
  raw: string,
  decodeUrl: boolean,
): { value: string; navigation?: { line: number; column?: number } } {
  let value = raw;
  // Strip heading anchors before decoding, keeping encoded '#' in filenames.
  if (decodeUrl) {
    const hash = value.indexOf("#");
    if (hash > 0 && !/^L\d+(?:-L\d+)?$/.test(value.slice(hash + 1)))
      value = value.slice(0, hash);
  }
  const location = value.match(/(?::(\d+)(?::(\d+))?|#L(\d+)(?:-L\d+)?)$/);
  const line = Number(location?.[1] ?? location?.[3]);
  const column = location?.[2] ? Number(location[2]) : undefined;
  const navigation =
    Number.isSafeInteger(line) && line > 0
      ? { line, ...(column && Number.isSafeInteger(column) ? { column } : {}) }
      : undefined;
  if (location) value = value.slice(0, location.index);
  return { value, navigation };
}

function decodeFileHref(raw: string, decodeUrl: boolean): { value: string; fileUrl: boolean } {
  let value = raw;
  const fileUrl = value.startsWith("file://");
  if (fileUrl) {
    value = value.slice("file://".length);
    if (value.startsWith("localhost/")) value = value.slice("localhost".length);
  }
  if (decodeUrl || fileUrl) {
    try {
      value = decodeURIComponent(value);
    } catch {
      // A literal percent sign is valid in a local filename.
    }
  }
  return { value: slash(value), fileUrl };
}

function isDisallowedPathToken(value: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[A-Za-z]:\//.test(value)) return true;
  if (!value || value === "." || value.startsWith("#") || value.startsWith("?") || value.includes("://")) {
    return true;
  }
  return !looksLikeFilePath(value);
}

function parseWorkspaceFileReference(
  href: string,
  cwd: string | undefined,
  decodeUrl: boolean,
) {
  const trimmed = href.trim();
  if (!trimmed) return undefined;

  const { value: withoutNav, navigation } = stripFileNavigation(trimmed, decodeUrl);
  let { value, fileUrl } = decodeFileHref(withoutNav, decodeUrl);

  // File URLs can also decode to UNC paths. Windows accepts mixed separators.
  if ((decodeUrl || fileUrl) && /^[\\/]{2}/.test(value)) return undefined;
  // A provider-relative `~/` reference means the user's home directory, not a
  // path relative to the project's cwd.
  if (value === "~" || value.startsWith("~/")) {
    const home = cachedHomeDir ?? (cwd ? homeDirFromCwd(cwd) : undefined);
    if (!home) return undefined;
    value = value === "~" ? home : joinPath(home, value.slice(2));
  }
  if (isDisallowedPathToken(value)) return undefined;

  if (/^[A-Za-z]:\//.test(value)) return { path: value, navigation };
  if (value.startsWith("/")) {
    return {
      path: /^\/[A-Za-z]:\//.test(value) ? value.slice(1) : value,
      navigation,
    };
  }
  if (!cwd || cwd === "~") return undefined;
  return { path: joinPath(cwd, value), navigation };
}

export function isExtensionlessFileName(value: string): boolean {
  return /^(dockerfile|makefile|gemfile|license)$/i.test(value);
}

export function looksLikeFilePath(value: string): boolean {
  if (value.startsWith("/") || /^[A-Za-z]:\//.test(value)) return true;
  if (value.includes("/")) return true;
  return isExtensionlessFileName(value) ||
    /\.[A-Za-z][A-Za-z0-9+]{0,11}$/.test(value);
}

export function prettyParent(path: string): string {
  return prettyCwd(parentPath(path));
}

/** Path relative to cwd when it lives under the project, otherwise unchanged. */
export function displayPath(path: string, cwd?: string): string {
  const normalized = trimSlash(path);
  const base = cwd ? trimSlash(cwd) : undefined;
  if (base && base !== "~") {
    const key = pathKey(normalized);
    const baseKey = pathKey(base);
    if (key === baseKey) {
      return normalized.split("/").filter(Boolean).pop() || normalized;
    }
    const prefix = `${base}/`;
    if (key.startsWith(`${baseKey}/`)) {
      return normalized.slice(prefix.length);
    }
  }
  return normalized;
}

/** Folder name for tab labels — `~` when the cwd is home. */
export function projectName(cwd: string): string {
  if (!cwd || prettyCwd(cwd) === "~") return "~";
  const trimmed = trimSlash(cwd);
  if (/^[A-Za-z]:$/.test(trimmed)) return trimmed;
  const parts = trimmed.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

/**
 * Identity for a project's saved appearance and data. Folder names repeat across
 * checkouts (`cortex/agentbase` and `cortex-finance/agentbase`), so the whole
 * path is the key — `projectName` is for display only.
 */
export function projectKey(cwd: string): string {
  return pathKey(cwd);
}
