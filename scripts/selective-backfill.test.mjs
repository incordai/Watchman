// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import assert from "node:assert/strict";
import test from "node:test";
import { formatItemText, isEphemeralProject, parseArgs } from "./selective-backfill.mjs";

test("isEphemeralProject filters retired and benchmark/probe folders but keeps real projects", () => {
  assert.equal(isEphemeralProject({ name: "watchman", retired: true, roots: ["D:\\Projects\\watchman"] }), true);
  assert.equal(isEphemeralProject({ name: "agy_p1", retired: false, roots: ["D:\\Projects\\watchman-benchmarks\\.tmp-bench\\harbor-jobs\\x\\agent\\agy_p1"] }), true);
  assert.equal(isEphemeralProject({ name: "mod-probe", retired: false, roots: ["D:\\incord-backup-20261020\\mod-probe"] }), true);
  assert.equal(isEphemeralProject({ name: "watchman", retired: false, roots: ["D:\\Projects\\watchman"] }), false);
  assert.equal(isEphemeralProject({ name: "incord-website", retired: false, roots: ["D:\\Projects\\incord-website"] }), false);
});

test("formatItemText extracts canonical text for mistake, decision, issue, and fact records", () => {
  const mistake = formatItemText("mistake", {
    topic: "deploy",
    claim: "Overwrote dl/ folder",
    outcome: "Download links broke",
    evidence: "rsync lacked --exclude dl/",
  });
  assert.match(mistake, /\[deploy\]/);
  assert.match(mistake, /Overwrote dl\/ folder/);
  assert.match(mistake, /Outcome: Download links broke/);

  const decision = formatItemText("decision", { decision: "Use Watchman brand only", why: "Cleaner UX" });
  assert.equal(decision, "Use Watchman brand only — Why: Cleaner UX");

  const issue = formatItemText("issue", { issue: "Stop loop", root_cause: ".claude untracked", fix: "Exclude .claude" });
  assert.equal(issue, "Stop loop — Cause: .claude untracked — Fix: Exclude .claude");

  assert.equal(formatItemText("fact", { text: "Port 9180 local HTTP" }), "Port 9180 local HTTP");
});

test("parseArgs parses export/import flags cleanly", () => {
  const { cmd, opts } = parseArgs(["node", "selective-backfill.mjs", "import", "--in", "x.json", "--delay-ms", "200", "--project", "Watchman", "--dry-run"]);
  assert.equal(cmd, "import");
  assert.equal(opts.inPath, "x.json");
  assert.equal(opts.delayMs, 200);
  assert.equal(opts.projectFilter, "watchman");
  assert.equal(opts.dryRun, true);
});
