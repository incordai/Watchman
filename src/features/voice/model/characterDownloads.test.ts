// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { creditFor, downloadedCharacters, type OfferedCharacter } from "./characterDownloads";

/*
 * The downloadable characters come from the character gallery, a repository
 * apart from Watchman (src-tauri/character-gallery.json), whose catalog
 * scripts/voice-characters.mjs builds and tests (voice-characters.test.mjs:
 * exactly the seven, sora-yellow and sana refused). The size and hash check
 * is voice_characters.rs's, with its own tests.
 */

const gallery = JSON.parse(readFileSync(join(process.cwd(), "src-tauri", "character-gallery.json"), "utf8")) as Record<string, unknown>;
const pets = JSON.parse(readFileSync(join(process.cwd(), "src-tauri", "pet-gallery.json"), "utf8")) as Record<string, unknown>;

const character = (id: string, credit: string | null, path: string | null): OfferedCharacter => ({
  id,
  label: id.charAt(0).toUpperCase() + id.slice(1),
  name: id,
  file: `${id}.vrm`,
  author: "someone",
  licence: "Commercial use, redistribution and modification allowed; credit not required.",
  licenceUrl: "https://hub.vroid.com/license?credit=unnecessary",
  credit,
  sha256: "0".repeat(64),
  bytes: 1,
  path,
});

describe("the downloadable characters", () => {
  it("come from the characters' own GitHub repository, set up as the pets' gallery is", () => {
    expect(gallery.base).toBe("https://raw.githubusercontent.com/incordai/watchman-characters/main");
    expect(gallery.catalog).toBe("catalog.json");
    expect(gallery.repository).toBe("https://github.com/incordai/watchman-characters");
    expect(Object.keys(gallery).sort()).toEqual(Object.keys(pets).sort());
  });

  it("offers the downloaded ones as characters, with the credit of the one chosen", () => {
    const offered = [
      character("aoi", null, null),
      character("hana", "「知らん女2024」 by 奈落ゆい (VRoid Hub)", "/data/hana.vrm"),
      character("mei", null, "/data/mei.vrm"),
    ];
    expect(downloadedCharacters(offered)).toEqual([
      { path: "/data/hana.vrm", label: "Hana" },
      { path: "/data/mei.vrm", label: "Mei" },
    ]);
    expect(creditFor(offered, "/data/hana.vrm")).toBe("「知らん女2024」 by 奈落ゆい (VRoid Hub)");
    expect(creditFor(offered, "/data/mei.vrm")).toBeNull();
    expect(creditFor(offered, "")).toBeNull();
    expect(downloadedCharacters(null)).toEqual([]);
  });
});
