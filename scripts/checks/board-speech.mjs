// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// What the board-speech poll does (GLOBAL RULE 22 check).
//
// src/features/whiteboard/model/voiceOnBoard.ts asks the board shown in Whiteboard mode, on a timer, for the lines
// written on it to be spoken. This runs that logic by its tests: the poll starts with the board shown and voice on,
// each new line is spoken once, and the poll stops when the board is left or the voice is closed. Registered in
// .incord/watch.toml.
//
// Run: node scripts/checks/board-speech.mjs
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function fail(why) {
  console.log(`FAIL: ${why}`);
  process.exit(1);
}

/** Vitest in this checkout's node_modules, or the nearest one above it (a worktree shares its parent's). */
function vitestPath() {
  for (let dir = root; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", "vitest", "vitest.mjs");
    if (existsSync(candidate)) return candidate;
    if (dirname(dir) === dir) return null;
  }
}

const vitest = vitestPath();
if (!vitest) fail("vitest is not installed here");
const run = spawnSync(process.execPath, [vitest, "run", "src/features/whiteboard/model/voiceOnBoard.test.ts"], {
  cwd: root,
  encoding: "utf8",
  timeout: 100_000,
});
if (run.error) fail(`could not run the tests: ${run.error.message}`);
if (run.status !== 0) fail(`the board voice's tests failed:\n${run.stdout}${run.stderr}`);
console.log("OK: the board's speech is polled while the board is shown, spoken once, and no longer polled once left");
