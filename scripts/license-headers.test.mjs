// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Every own code file carries the license header (the owner, 2026-11-18), so a new file cannot slip in without it;
// third-party code (vendor/, the whiteboard) keeps its own license and is never given ours. Run by `npm run test:scripts`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hasLicense, ownCodeFiles, SKIP, withHeader } from "./license-headers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("every own code file opens with the license header", () => {
  const files = ownCodeFiles();
  assert.ok(files.length > 1000, `the sources were found (${files.length})`);
  const missing = files.filter((f) => !hasLicense(readFileSync(join(root, f), "utf8")));
  assert.deepEqual(missing, [], "run `node scripts/license-headers.mjs`");
});

test("third-party code is never given our header", () => {
  assert.deepEqual(SKIP, ["vendor/", "src-tauri/resources/whiteboard/"]);
  assert.equal(ownCodeFiles().some((f) => SKIP.some((s) => f.startsWith(s))), false);
});

test("a #! line stays first and the file's line endings are kept", () => {
  assert.deepEqual(withHeader("#!/bin/sh\r\necho hi\r\n", ".sh").split("\r\n").slice(0, 3), [
    "#!/bin/sh",
    "# Copyright (c) 2026-2027 Incord Ai.",
    "# https://incord.ai",
  ]);
  assert.ok(withHeader("const a = 1;\n", ".ts").startsWith("// Copyright (c) 2026-2027 Incord Ai.\n"));
  // A Rust inner attribute is not a `#!` line: the header goes above it.
  assert.ok(withHeader("#![allow(dead_code)]\nfn a() {}\n", ".rs").startsWith("// Copyright (c) 2026-2027 Incord Ai.\n"));
});
