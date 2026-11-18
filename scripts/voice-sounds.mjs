// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Copies the recorded sounds voice mode ships (the laughs, src/features/voice/
// model/clipSounds.ts) from a folder into the app's resources:
//
//   node scripts/voice-sounds.mjs <folder of .mp3/.wav/.ogg files>
//
// Every file must have a row in the Sounds table of
// src-tauri/resources/voice/LICENSES.md (its file name, what it is, where it
// came from, its licence, and whether it is the owner's own); a file with no
// row is refused, with a line saying so, and the script exits 1. The licensed
// ones are copied to src-tauri/resources/voice/sounds/, where tauri.conf.json's
// bundle.resources ships them inside the app only, never as a download.
// Tested by voice-sounds.test.mjs (`npm run test:scripts`).

import { copyFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const isSoundFile = (name) => /\.(mp3|wav|ogg)$/i.test(name);

/** The file names the LICENSES Sounds table has a row for. */
export function licensedSounds(licences) {
  const section = licences.split(/^## /m).find((part) => part.startsWith("Sounds"));
  if (!section) return new Set();
  const names = new Set();
  for (const line of section.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    // | `file` | sound | source | licence | own |
    const file = /^`([^`]+)`$/.exec(cells[1] ?? "")?.[1];
    if (file && cells.length >= 7 && cells.slice(2, 6).every(Boolean)) names.add(file);
  }
  return names;
}

/** Which of `files` may ship (a row in the licences) and which are refused. */
export function judgeSounds(files, licences) {
  const licensed = licensedSounds(licences);
  const ship = [];
  const refused = [];
  for (const name of [...files].filter(isSoundFile).sort()) {
    if (licensed.has(name)) ship.push(name);
    else refused.push({ file: name, reason: "it has no row in the Sounds table of src-tauri/resources/voice/LICENSES.md" });
  }
  return { ship, refused };
}

const VOICE = fileURLToPath(new URL("../src-tauri/resources/voice/", import.meta.url));

function main(argv) {
  const [folder] = argv;
  if (!folder || argv.length !== 1) {
    console.error("usage: node scripts/voice-sounds.mjs <folder of .mp3/.wav/.ogg files>");
    process.exit(2);
  }
  const { ship, refused } = judgeSounds(readdirSync(folder), readFileSync(join(VOICE, "LICENSES.md"), "utf8"));
  mkdirSync(join(VOICE, "sounds"), { recursive: true });
  for (const name of ship) {
    copyFileSync(join(folder, name), join(VOICE, "sounds", name));
    console.log(`copied ${name}`);
  }
  for (const r of refused) console.log(`refused ${r.file}: ${r.reason}`);
  if (refused.length) process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
