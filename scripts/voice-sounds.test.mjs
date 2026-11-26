// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Run by `npm run test:scripts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { judgeSounds, licensedSounds } from "./voice-sounds.mjs";

const VOICE = fileURLToPath(new URL("../src-tauri/resources/voice/", import.meta.url));
const LICENCES = readFileSync(join(VOICE, "LICENSES.md"), "utf8");

test("a sound file with no LICENSES row is refused; the licensed ones ship", () => {
  const { ship, refused } = judgeSounds(["laugh-sweet.mp3", "giggle-female.mp3", "mystery.wav", "notes.txt"], LICENCES);
  assert.deepEqual(ship, ["giggle-female.mp3", "laugh-sweet.mp3"]);
  assert.deepEqual(refused.map((r) => r.file), ["mystery.wav"]);
  assert.match(refused[0].reason, /no row in the Sounds table/);
});

test("a row missing its licence or source does not count", () => {
  const table = "## Sounds\n\n| File | Sound | Source | Licence | Ravi's own |\n| --- | --- | --- | --- | --- |\n| `a.mp3` | a laugh |  | Pixabay | no |\n| `b.mp3` | b laugh | Pixabay | Pixabay Content License | no |\n";
  assert.deepEqual([...licensedSounds(table)], ["b.mp3"]);
});

test("every sound the app ships has its LICENSES row, and a resources glob that bundles it", () => {
  const shipped = readdirSync(join(VOICE, "sounds"));
  assert.deepEqual(judgeSounds(shipped, LICENCES).refused, []);
  assert.deepEqual(shipped.sort(), [
    "Watchman-full-1.mp3",
    "Watchman-full-2.mp3",
    "Watchman-full-3.mp3",
    "Watchman-full-4.mp3",
    "Watchman-short-2.mp3",
    "Watchman-short.mp3",
    "giggle-female.mp3",
    "laugh-girl.mp3",
    "laugh-sweet.mp3",
  ]);
  const conf = JSON.parse(readFileSync(fileURLToPath(new URL("../src-tauri/tauri.conf.json", import.meta.url)), "utf8"));
  for (const name of shipped) {
    const ext = name.split(".").pop();
    assert.equal(conf.bundle.resources[`resources/voice/sounds/*.${ext}`], "voice/sounds/", name);
  }
});

test("the laughs never go in the public character gallery", () => {
  const gallery = fileURLToPath(new URL("./voice-characters.mjs", import.meta.url));
  assert.doesNotMatch(readFileSync(gallery, "utf8"), /sounds/i);
});
