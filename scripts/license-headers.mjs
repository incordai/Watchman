#!/usr/bin/env node
// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// THE LICENSE HEADER ON EVERY CODE FILE (the owner, 2026-11-18): Watchman is under the Apache License 2.0 with the
// Commons Clause (LICENSE), so each of its own code files opens with the copyright and SPDX lines below. Third-party
// code keeps its own licenses and is never touched: `vendor/` (portable-pty) and the whiteboard
// (`src-tauri/resources/whiteboard/`, gr-whiteboard by GoodRelax).
//
//   node scripts/license-headers.mjs          add the header where it is missing
//   node scripts/license-headers.mjs --check  list the files without it and exit 1 if any (changes nothing)
//
// A file whose first lines already carry an SPDX line is left as it is. A `#!` line stays first. Each file keeps its
// own line endings. Its test is `scripts/license-headers.test.mjs`, run with the other script tests.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const LINES = [
  "Copyright (c) 2026-2027 Incord Ai.",
  "https://incord.ai",
  "",
  "SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0",
];
const SLASH = new Set([".rs", ".js", ".mjs", ".cjs", ".ts", ".tsx"]);
const HASH = new Set([".sh", ".py"]);
export const SKIP = ["vendor/", "src-tauri/resources/whiteboard/"];

/** The header in a file's comment style, joined with its line ending. */
function header(ext, eol) {
  const mark = SLASH.has(ext) ? "//" : "#";
  return LINES.map((l) => (l ? `${mark} ${l}` : mark)).join(eol) + eol;
}

function extOf(path) {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? "" : path.slice(dot);
}

/** Whether `text` already carries a license line near its top. */
export function hasLicense(text) {
  return text.split(/\r?\n/, 12).some((l) => l.includes("SPDX-License-Identifier"));
}

/** `text` with the header added, after a `#!` line when there is one. */
export function withHeader(text, ext) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const head = header(ext, eol);
  // A script's `#!` line stays first; a Rust inner attribute (`#![allow(...)]`) is no such line.
  if (text.startsWith("#!") && !text.startsWith("#![")) {
    const end = text.indexOf("\n") + 1;
    return text.slice(0, end) + head + eol + text.slice(end);
  }
  return head + eol + text;
}

/** The repository's own code files: tracked, of a code type, outside the third-party folders. */
export function ownCodeFiles() {
  return execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((f) => f && (SLASH.has(extOf(f)) || HASH.has(extOf(f))) && !SKIP.some((s) => f.startsWith(s)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes("--check");
  const files = ownCodeFiles();
  const missing = [];
  for (const file of files) {
    const path = join(root, file);
    const text = readFileSync(path, "utf8");
    if (hasLicense(text)) continue;
    missing.push(file);
    if (!check) writeFileSync(path, withHeader(text, extOf(file)));
  }
  if (check) {
    for (const file of missing) console.log(file);
    console.log(`${missing.length} of ${files.length} code files have no license header`);
    process.exit(missing.length ? 1 : 0);
  }
  console.log(`added the license header to ${missing.length} of ${files.length} code files`);
}
