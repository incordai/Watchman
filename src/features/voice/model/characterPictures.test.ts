// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Which picture Settings › Voice shows for the chosen character (characterDownloads.ts pictureId).
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), convertFileSrc: (path: string) => `asset://${path}` }));

import { BUILT_IN_PICTURE, pictureId } from "./characterDownloads";
import { asPet } from "../../terminal/arcade/petGallery";

describe("the chosen character's picture", () => {
  it("is the built-in one's for the built-in character", () => {
    expect(pictureId("")).toBe(BUILT_IN_PICTURE);
  });

  it("is a gallery download's by its file name, on any OS", () => {
    expect(pictureId("/Users/r/Library/Application Support/ai.incord.watchman/voice-characters/aoi.vrm")).toBe("aoi");
    expect(pictureId("C:\\Users\\r\\AppData\\Roaming\\ai.incord.watchman\\voice-characters\\Sora-Red.vrm")).toBe("sora-red");
  });

  it("is none for the owner's own file, even named like a gallery character", () => {
    expect(pictureId("/Users/r/Desktop/aoi.vrm")).toBe("");
  });
});

describe("a downloaded pet's picture address", () => {
  it("carries its hash, so a picture the gallery changed is read anew", () => {
    const pet = { id: "dario", displayName: "Dario", description: "", sheetPath: "/p/pets/dario/spritesheet.webp" };
    expect(asPet({ ...pet, sha256: "ea54d6cd01ab658316be" }).sheetUrl).toBe("asset:///p/pets/dario/spritesheet.webp?v=ea54d6cd01ab");
    // A pet.json from before the hash was kept: the plain address.
    expect(asPet(pet).sheetUrl).toBe("asset:///p/pets/dario/spritesheet.webp");
  });
});
