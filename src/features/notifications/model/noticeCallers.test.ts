// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/*
 * THE OWNER'S RULE (2026-11-22): every notification says, in plain words, what happened and what to do; a reason
 * as a program said it goes behind "Show details". `reportError(key, title, text)` takes `{ say, details }`; a bare
 * string is the raw reason and gets only the generic sentence. This keeps a caller from passing a raw reason bare.
 */
function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== ".backups") sources(path, found);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) found.push(path);
  }
  return found;
}

// It reads every source file under src, so like the other whole-tree scans (`noHardcodedAddresses.test.ts`) it has a minute:
// in the full parallel run the 5 s default is too short for the reads alone (two such scans failed that way, 2026-11-22).
it("no caller passes a bare reason to reportError: each gives its own plain sentence", () => {
  const bare: string[] = [];
  for (const file of sources(join(process.cwd(), "src"))) {
    if (file.replace(/\\/g, "/").endsWith("notifications/model/errorNotices.ts")) continue;
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      // `reportError(key, title, reasonText(reason))`, on one line: the third argument is a raw reason.
      if (/reportError\([^{]*,\s*(reasonText|errorText|String)\(/.test(line)) bare.push(`${file}:${index + 1}`);
    });
  }
  expect(bare).toEqual([]);
}, 60_000);
