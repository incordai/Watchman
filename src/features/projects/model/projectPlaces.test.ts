// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setHomeDir } from "../../../shared/lib/paths";
import { looksLikeProject, rememberProject } from "./recents";
import { refusedPlace, refusedSessionPlace } from "./projectPlaces";

/*
 * The owner's rule (2026-11-12): never a project folder, never a session start
 * folder: a drive's top, the home folder, Desktop, Downloads, Documents and the
 * like, on Windows, macOS and Linux paths, in any case, however written.
 * `src-tauri/src/project_places.rs` holds the same rule with symlinks followed.
 */

const WINDOWS_REFUSED = [
  "C:\\",
  "C:/",
  "C:",
  "D:\\",
  "d:\\",
  "C:\\Users",
  "C:\\Users\\ravik",
  "C:\\Users\\ravik\\",
  "C:\\Users\\ravik\\Desktop",
  "C:\\Users\\ravik\\Desktop\\",
  "C:/Users/ravik/Downloads",
  "c:\\users\\RAVIK\\documents",
  "C:\\Users\\ravik\\Pictures",
  "C:\\Users\\ravik\\Videos",
  "C:\\Users\\ravik\\Music",
  "C:\\Users\\ravik\\AppData",
  "C:\\Users\\ravik\\OneDrive",
  "C:\\Users\\ravik\\OneDrive\\Desktop",
  "C:\\Users\\ravik\\OneDrive - Company\\Documents",
  "C:\\Users\\ravik\\Desktop\\..",
  "C:\\Users\\ravik\\.\\Desktop",
  "\\\\?\\C:\\Users\\ravik\\Desktop",
  "\\\\server\\share",
  "\\\\server\\share\\",
  "\\\\?\\UNC\\server\\share",
];

const MAC_REFUSED = [
  "/",
  "/Users",
  "/Users/ravikash",
  "/Users/ravikash/",
  "/Users/ravikash/Desktop",
  "/Users/ravikash/desktop",
  "/Users/ravikash/DESKTOP/",
  "/Users/ravikash/Downloads",
  "/Users/ravikash/Documents",
  "/Users/ravikash/Movies",
  "/Users/ravikash/Library",
  "/Users/ravikash/Applications",
  "/Users/ravikash/Desktop/.",
  "/Users/ravikash/Desktop/sub/..",
  "/Volumes",
  "/Volumes/Backup",
  "~",
  "~/Desktop",
  "~\\Documents",
];

const LINUX_REFUSED = [
  "/home",
  "/home/ravi",
  "/home/ravi/Desktop",
  "/home/ravi/Downloads",
  "/home/ravi/Documents",
  "/home/ravi/Public",
  "/home/ravi/Videos",
  "/mnt/c",
  "/mnt",
];

const ACCEPTED = [
  "C:\\Users\\ravik\\Projects\\shop",
  "C:\\Users\\ravik\\Projects",
  "C:/Users/ravik/Desktop/my-game",
  "C:\\Users\\ravik\\OneDrive\\work",
  "D:\\Projects\\watchman",
  "C:\\work",
  "\\\\server\\share\\team\\app",
  "/Users/ravikash/Projects/shop",
  "/Users/ravikash/Desktop/my-game",
  "/Users/ravikash/code",
  "/Volumes/Backup/code",
  "/home/ravi/projects/shop",
  "/home/ravi/Desktop/game",
  "/mnt/c/Users/ravi/src",
  "/srv/app",
  "/opt/work",
  "~/Projects/shop",
  "~/Desktop/game",
];

describe("the places that are never a project", () => {
  afterEach(() => setHomeDir(undefined));

  it.each(WINDOWS_REFUSED)("refuses the Windows path %s", (path) => {
    expect(refusedPlace(path), path).not.toBeNull();
    expect(looksLikeProject(path), path).toBe(false);
  });

  it.each(MAC_REFUSED)("refuses the macOS path %s", (path) => {
    expect(refusedPlace(path), path).not.toBeNull();
    expect(looksLikeProject(path), path).toBe(false);
  });

  it.each(LINUX_REFUSED)("refuses the Linux path %s", (path) => {
    expect(refusedPlace(path), path).not.toBeNull();
    expect(looksLikeProject(path), path).toBe(false);
  });

  it.each(ACCEPTED)("still accepts the project folder %s", (path) => {
    expect(refusedPlace(path), path).toBeNull();
    expect(looksLikeProject(path), path).toBe(true);
  });

  it("names the place in words the owner reads", () => {
    expect(refusedPlace("C:\\")).toBe("the top of a drive");
    expect(refusedPlace("/")).toBe("the top of a drive");
    expect(refusedPlace("/Users/ravikash")).toBe("your home folder");
    expect(refusedPlace("/Users/ravikash/Desktop")).toBe("your Desktop folder");
    expect(refusedPlace("C:\\Users\\ravik\\downloads")).toBe("your Downloads folder");
    expect(refusedPlace("/Users")).toBe("the folder that holds the home folders");
  });

  it("refuses a home the system names, wherever it is, and its folders", () => {
    // Not under /Users or /home: only the recorded home can tell.
    expect(looksLikeProject("/data/people/ravi/Desktop")).toBe(true);
    setHomeDir("/data/people/ravi");
    expect(refusedPlace("/data/people/ravi")).toBe("your home folder");
    expect(refusedPlace("/data/people/RAVI/desktop")).toBe("your Desktop folder");
    expect(refusedPlace("/data/people/ravi/Documents")).toBe("your Documents folder");
    expect(refusedPlace("/data/people/ravi/Projects/shop")).toBeNull();
    expect(refusedPlace("/data/people/other/Projects")).toBeNull();
    setHomeDir("D:\\Users\\ravi");
    expect(refusedPlace("D:/Users/ravi/Desktop")).not.toBeNull();
    expect(refusedPlace("d:\\users\\ravi")).not.toBeNull();
    expect(refusedPlace("D:\\Users\\ravi\\Projects\\a")).toBeNull();
  });

  it("is not fooled by a folder that only starts like a refused one", () => {
    expect(refusedPlace("/Users/ravikash/Desktop-old")).toBeNull();
    expect(refusedPlace("/Users/ravikash/Desktops")).toBeNull();
    expect(refusedPlace("C:\\Users\\ravik\\DownloadsBackup")).toBeNull();
    expect(refusedPlace("/home/ravi/documents/work")).toBeNull();
  });

  it("keeps a refused place off the rail", () => {
    localStorage.clear();
    expect(rememberProject("/Users/ravikash/Desktop")).toEqual([]);
    expect(rememberProject("C:\\Users\\ravik\\Downloads")).toEqual([]);
    expect(rememberProject("/")).toEqual([]);
    const kept = rememberProject("/Users/ravikash/Projects/shop");
    expect(kept.map((item) => item.path)).toEqual(["/Users/ravikash/Projects/shop"]);
    expect(rememberProject("/Users/ravikash/Desktop").map((item) => item.path)).toEqual([
      "/Users/ravikash/Projects/shop",
    ]);
    localStorage.clear();
  });
});

describe("where a session may start", () => {
  // Fails if a session could start in the Desktop or a drive's top, or if the
  // home folder, where a session with no project runs, were refused too.
  it("allows the home folder and nothing else that is refused", () => {
    for (const home of ["~", "/Users/ravikash", "C:\\Users\\ravik", "/home/ravi"])
      expect(refusedSessionPlace(home), home).toBeNull();
    for (const place of ["/Users/ravikash/Desktop", "C:\\Users\\ravik\\Downloads", "/", "C:\\", "/Users", "~/Documents"])
      expect(refusedSessionPlace(place), place).not.toBeNull();
    expect(refusedSessionPlace("/Users/ravikash/Projects/shop")).toBeNull();
  });
});

describe("a refused place is checked before every project gate", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it("stays false for the stand-ins that were always refused", () => {
    for (const path of ["", "~", "/", "C:", "C:\\"]) expect(looksLikeProject(path), path).toBe(false);
    expect(looksLikeProject("/Applications/Watchman.app/Contents")).toBe(false);
  });
});
