import { describe, expect, it } from "vitest";
import { engineProjectFolders, mergeEngineProjects } from "./engineProjects";

describe("engine projects in the sidebar", () => {
  it("lists each engine project once, by its first folder, merging projects that share a folder", () => {
    expect(
      engineProjectFolders([
        { folders: ["D:\\Projects\\Chat\\incord-memory-service", "D:\\Projects\\Chat"] },
        { folders: ["D:\\Projects\\incord-website"] },
        { folders: ["d:/projects/incord-website"] },
        { folders: [] },
        { folders: ["C:\\"] },
      ]),
    ).toEqual(["D:/Projects/Chat/incord-memory-service", "D:/Projects/incord-website"]);
  });

  it("keeps opened projects first and adds every engine project they don't cover", () => {
    const merged = mergeEngineProjects(
      [{ path: "D:/Projects/watchman", openedAt: 5 }],
      ["D:/Projects/Watchman", "D:/Betting", "D:/incord-pos"],
      [],
    );
    expect(merged).toEqual([
      { path: "D:/Projects/watchman", openedAt: 5 },
      { path: "D:/Betting", openedAt: 0 },
      { path: "D:/incord-pos", openedAt: 0 },
    ]);
  });

  it("leaves out a project the owner archived here", () => {
    expect(mergeEngineProjects([], ["D:/Betting", "D:/incord-pos"], ["d:\\betting"])).toEqual([
      { path: "D:/incord-pos", openedAt: 0 },
    ]);
  });
});
