// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { DEFAULT_AVATAR, type AvatarPreferences } from "../model/avatar";
import {
  characterDescription,
  filesDescription,
  options,
  usableAvatarFiles,
  withFiles,
  withFolders,
  withoutPath,
} from "./voiceAvatarSettingModel";

const prefs = (over: Partial<AvatarPreferences> = {}): AvatarPreferences => ({
  ...DEFAULT_AVATAR,
  folders: ["/a"],
  files: ["/b/one.vrm"],
  ...over,
});

describe("the Voice avatar setting's helpers", () => {
  it("offers none first, then the files, and keeps a chosen file whose folder is gone", () => {
    const files = [{ path: "/a/ann.vrm", label: "ann" }];
    expect(options(files, "/a/ann.vrm", "Built in")).toEqual([
      { value: "", label: "Built in" },
      { value: "/a/ann.vrm", label: "ann" },
    ]);
    const kept = options(files, "/gone/bob.vrm", "Built in");
    expect(kept.map((o) => o.value)).toEqual(["", "/a/ann.vrm", "/gone/bob.vrm"]);
    expect(options([], "", "Built in")).toEqual([{ value: "", label: "Built in" }]);
  });

  it("adds folders and files once each", () => {
    expect(withFolders(prefs(), ["/a", "/c"]).folders).toEqual(["/a", "/c"]);
    expect(withFiles(prefs(), ["/b/one.vrm", "/d/wave.vrma"]).files).toEqual(["/b/one.vrm", "/d/wave.vrma"]);
  });

  it("keeps only characters and clips from the picked files", () => {
    expect(usableAvatarFiles(["/x/a.vrm", "/x/b.vrma", "/x/c.png"])).toEqual(["/x/a.vrm", "/x/b.vrma"]);
  });

  it("removes a path from the folders and the files", () => {
    const next = withoutPath(prefs(), "/a");
    expect(next.folders).toEqual([]);
    expect(next.files).toEqual(["/b/one.vrm"]);
    expect(withoutPath(prefs(), "/b/one.vrm").files).toEqual([]);
  });

  it("counts the animations and credits the character in the descriptions", () => {
    expect(filesDescription(0)).toContain("plays on its own. Your files");
    expect(filesDescription(3)).toContain("plays on its own (3 in all). Your files");
    expect(characterDescription(null)).toMatch(/one of yours\.$/);
    expect(characterDescription("Ann by Bo")).toMatch(/one of yours\. Credit: Ann by Bo$/);
  });
});
