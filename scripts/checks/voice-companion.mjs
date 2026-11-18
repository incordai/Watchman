// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// What voice mode's clock does (GLOBAL RULE 22 check).
//
// VoiceMode.tsx asks src/features/voice/model/companion.ts every few seconds what
// the character should say by itself: how a long turn is going, that it is bored,
// and then that it leaves. This runs that logic through its timings, by its tests:
// each line at its threshold, none during speech or while the owner talks, none
// claiming a result, and the idle line once before it leaves. Registered in
// .incord/watch.toml.
//
// Run: node scripts/checks/voice-companion.mjs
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
const run = spawnSync(process.execPath, [vitest, "run", "src/features/voice/model/companion.test.ts"], {
  cwd: root,
  encoding: "utf8",
  timeout: 100_000,
});
if (run.error) fail(`could not run the tests: ${run.error.message}`);
if (run.status !== 0) fail(`the companion's tests failed:\n${run.stdout}${run.stderr}`);
console.log("OK: voice mode's clock says its lines at their times, and leaves when idle");
