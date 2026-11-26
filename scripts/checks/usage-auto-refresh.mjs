// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// What the footer's timers do (GLOBAL RULE 22 check).
//
// src/app/shell/useUsageLimits.ts reads every shown CLI's usage again every 10 minutes, and
// src/features/providers/model/incordCredits.ts the Incord and API balances. This runs them by their test: both read
// again after 10 minutes while the footer is up, and neither reads once it is gone. Registered in .incord/watch.toml.
//
// Run: node scripts/checks/usage-auto-refresh.mjs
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
const run = spawnSync(process.execPath, [vitest, "run", "src/app/shell/usageAutoRefresh.test.ts"], {
  cwd: root,
  encoding: "utf8",
  timeout: 100_000,
});
if (run.error) fail(`could not run the test: ${run.error.message}`);
if (run.status !== 0) fail(`the footer's refresh test failed:\n${run.stdout}${run.stderr}`);
console.log("OK: the footer reads the usage and the balances every 10 minutes, and stops when it is gone");
