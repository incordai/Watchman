import { knownHomeDir, slash } from "../../../shared/lib/paths";

/*
 * Places that are never a project folder and never a session's start folder
 * (the owner, 2026-11-12): the top of a drive (`C:\`, `D:\`, `/`), the home
 * folder, and the folders in it that hold the owner's own files (Desktop,
 * Downloads, Documents and the like). A project there made the memory engine
 * register the whole Desktop as one project, and an agent started there built
 * a game into it.
 *
 * This reads the text of a path, so it can answer at once wherever the window
 * decides (`recents.ts` looksLikeProject, which almost every project gate
 * goes through). The same rule, with symlinks followed, is `src-tauri/src/
 * project_places.rs`, asked for a folder just picked (`fs.ts`
 * refusedProjectPlace) and in front of every agent's start (`harness.rs`).
 * Compared without regard to case on every system.
 */

/** Folders inside a home folder that hold the owner's own files (`project_places.rs` PERSONAL). */
const PERSONAL: ReadonlyMap<string, string> = new Map(
  [
    "Desktop",
    "Downloads",
    "Documents",
    "Pictures",
    "Music",
    "Movies",
    "Videos",
    "Public",
    "Library",
    "Applications",
    "AppData",
  ].map((name): [string, string] => [name.toLowerCase(), name]),
);

/** The folders that hold home folders: `/Users`, `/home`, `C:\Users`. */
const HOMES_PARENT = ["users", "home"];

/** A drive mounted as a folder: `/Volumes/Backup`, `/mnt/c`. */
const MOUNTS = ["volumes", "mnt"];

const DRIVE_TOP = "the top of a drive";
const HOMES_FOLDER = "the folder that holds the home folders";
const HOME = "your home folder";

/**
 * Why a session may not start in `path`, or null: `refusedPlace` except for
 * the home folder, which is where a session with no project runs and where a
 * new project starts (`project_places.rs` refused_session_folder).
 */
export function refusedSessionPlace(path: string): string | null {
  const place = refusedPlace(path);
  return place === HOME ? null : place;
}

/** A path split into its root (`c:`, `/`, `//server/share`) and its folders, `.` and `..` taken out. */
function split(path: string): { root: string; names: string[] } | null {
  let text = path.trim();
  if (text.startsWith("\\\\?\\UNC\\")) text = `\\\\${text.slice("\\\\?\\UNC\\".length)}`;
  else if (text.startsWith("\\\\?\\")) text = text.slice("\\\\?\\".length);
  text = slash(text);
  let root: string;
  let rest: string;
  const drive = /^([A-Za-z]:)(?:\/|$)/.exec(text);
  const share = /^\/\/([^/]+)\/([^/]+)(?:\/|$)/.exec(text);
  if (drive) {
    root = drive[1].toLowerCase();
    rest = text.slice(drive[1].length);
  } else if (share) {
    root = `//${share[1]}/${share[2]}`.toLowerCase();
    rest = text.slice(share[0].length);
  } else if (text.startsWith("/")) {
    root = "/";
    rest = text;
  } else {
    return null;
  }
  const names: string[] = [];
  for (const name of rest.split("/")) {
    if (!name || name === ".") continue;
    if (name === "..") names.pop();
    else names.push(name);
  }
  return { root, names };
}

/** What the folders under a home folder are, when they are a refused place. */
function withinHome(rest: readonly string[]): string | null {
  const lower = rest.map((name) => name.toLowerCase());
  if (lower.length === 0) return HOME;
  const own = PERSONAL.get(lower[0]);
  if (lower.length === 1) {
    if (own) return `your ${own} folder`;
    if (lower[0].startsWith("onedrive")) return `your ${rest[0]} folder`;
    return null;
  }
  // The synced-folder service holds the Desktop and Documents of a machine that has them moved there.
  if (lower.length === 2 && lower[0].startsWith("onedrive") && PERSONAL.has(lower[1]))
    return `your ${rest[0]} ${rest[1]} folder`;
  return null;
}

/**
 * Why `path` is never a project or a session's start folder, in words the
 * owner reads ("your Desktop folder"), or null for a folder that may be one.
 * `~` and `~/Desktop` are read as the home folder's. The home folder is told
 * apart by its shape (`/Users/x`, `/home/x`, `C:\Users\x`, whoever's it is)
 * and as the system names it (`setHomeDir`).
 */
export function refusedPlace(path: string): string | null {
  const text = path.trim();
  if (text === "~") return HOME;
  if (text.startsWith("~/") || text.startsWith("~\\")) {
    const names = text.slice(2).split(/[\\/]+/).filter((name) => name && name !== ".");
    return withinHome(names);
  }
  const parts = split(text);
  if (!parts) return null;
  const { root, names } = parts;
  if (names.length === 0) return DRIVE_TOP;
  const first = names[0].toLowerCase();
  if (root === "/" && MOUNTS.includes(first) && names.length <= 2) return DRIVE_TOP;
  if (HOMES_PARENT.includes(first)) {
    if (names.length === 1) return HOMES_FOLDER;
    const place = withinHome(names.slice(2));
    if (place) return place;
  }
  const home = knownHomeDir();
  const known = home ? split(home) : null;
  if (known && known.root === root && names.length >= known.names.length) {
    const same = known.names.every((name, index) => name.toLowerCase() === names[index].toLowerCase());
    if (same) return withinHome(names.slice(known.names.length));
  }
  return null;
}
