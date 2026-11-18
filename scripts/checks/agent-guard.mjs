// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The guard every agent tool depends on (GLOBAL RULE 22 check).
//
// Watchman's agent tools (src-tauri/src/agent_tools.rs agent_guard) send each
// terminal line and admin command through the memory engine's `hook pre-tool`
// before anything runs, and refuse when it does not answer (fail closed). So if
// the engine's guard breaks, every agent terminal command is refused. This
// asks the guard about a harmless command and passes only when it answers in
// a readable way, allow or refuse; a missing engine, a crash, a timeout or an
// unreadable answer fails. Registered in .incord/watch.toml.
//
// Run: node scripts/checks/agent-guard.mjs   (INCORD_ENGINE_BIN overrides the engine path)
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// The engine is `inmem`; `incord-memory-service` is the name a machine installed under the old name still
// has, so it is looked for second in each folder. It goes in the release after this one.
const NAMES = ["inmem", "incord-memory-service"];

function enginePath() {
  if (process.env.INCORD_ENGINE_BIN) return process.env.INCORD_ENGINE_BIN;
  const ext = process.platform === "win32" ? ".exe" : "";
  const dirs =
    process.platform === "win32"
      ? [join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Watchman")]
      : process.platform === "darwin"
        ? ["/Applications/Watchman.app/Contents/MacOS", join(homedir(), ".incord", "bin")]
        : [join(homedir(), ".local", "share", "watchman"), join(homedir(), ".incord", "bin")];
  return dirs.flatMap((dir) => NAMES.map((name) => join(dir, name + ext))).find((p) => existsSync(p));
}

function fail(why) {
  console.log(`FAIL: ${why}`);
  process.exit(1);
}

const engine = enginePath();
if (!engine) fail("no memory engine found to ask (set INCORD_ENGINE_BIN)");

const event = {
  hook_event_name: "PreToolUse",
  session_id: "watch-check-agent-guard",
  cwd: process.cwd(),
  tool_name: "Bash",
  tool_input: { command: "echo watch-check" },
};
const run = spawnSync(engine, ["hook", "pre-tool"], {
  input: JSON.stringify(event),
  encoding: "utf8",
  timeout: 25_000,
  windowsHide: true,
});
if (run.error) fail(`the guard did not run: ${run.error.message}`);
if (run.status === null) fail("the guard did not answer within 25 s");
if (run.status !== 0 && run.status !== 2) fail(`the guard crashed (exit ${run.status}): ${(run.stderr ?? "").trim().slice(0, 200)}`);
const out = (run.stdout ?? "").trim();
if (out) {
  try {
    JSON.parse(out);
  } catch {
    fail(`the guard answered something unreadable: ${out.slice(0, 200)}`);
  }
}
console.log(`ok: the guard answered (exit ${run.status}${out ? ", with a decision" : ""})`);
