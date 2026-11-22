// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// THE INCORD X SEARCH PAGE'S TIMERS DO THEIR JOB (registered in .incord/watch.toml). The page runs two timers of its own
// (src/features/browser/ui/IncordSearchHome.tsx): the "Coming soon" line types itself out and stops at its end, and a hovered
// category types its topics and stops when the pointer leaves. Their tests drive both on a fake clock: this runs them and
// exits non-zero when either no longer types, never stops, or leaves the page moving.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const run = spawnSync("npx", ["vitest", "run", "src/features/browser/ui/IncordSearchHome.test.ts"], {
  cwd: root,
  encoding: "utf8",
  shell: process.platform === "win32",
});
const out = `${run.stdout ?? ""}${run.stderr ?? ""}`;
const summary = out.split("\n").filter((line) => /Test Files|Tests\s|FAIL|×/.test(line)).join("\n");
if (run.status !== 0) {
  console.error(`The search page's typing timers failed their check:\n${summary || out.slice(-2000)}`);
  process.exit(1);
}
console.log(`The search page's typing timers work:\n${summary}`);
