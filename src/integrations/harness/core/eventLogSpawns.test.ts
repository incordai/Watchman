// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Only a chat's agent is logged in the session event log (`src-tauri/src/session_events.rs`).
 * The helper spawns (a title, a model probe, a skills scan, a one-shot text reply, a sign-in)
 * are not sessions and must not ask for it, and every chat spawn of every provider must. This
 * reads the provider sources, since each provider's chat start-up is too tied to its own
 * handshake to share one fake; each provider's own test (`*SessionLog.test.ts`,
 * `acpAgentsLog.test.ts`, `antigravityCliLog.test.ts`) drives the real start.
 */

const harness = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(`${harness}${path}`, "utf8");

const providerFiles = readdirSync(`${harness}providers`, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((dir) =>
    readdirSync(`${harness}providers/${dir.name}`)
      .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
      .map((name) => `providers/${dir.name}/${name}`),
  );

/** What asks for the log: the option itself, or the helper that builds it. */
const asksForLog = (source: string) => /eventLog|antigravitySpawnOptions/.test(source);

/** Where a chat's agent is started or its stream opened, by provider. */
const chatStarts = [
  "providers/claude/claude.ts",
  "providers/codex/codex.ts",
  "providers/cursor/cursor.ts",
  "providers/grok/grok.ts",
  "providers/hermes/hermes.ts",
  "providers/copilot/copilot.ts",
  "providers/incode/incode.ts",
  "providers/fx/fx.ts",
  "providers/antigravity/antigravity.ts",
  "providers/antigravity/antigravityCli.ts",
  "providers/pi/piFamily.ts",
  "providers/opencode/opencode.ts",
  "providers/opencode/opencodeClient.ts",
];

describe("which spawns are logged", () => {
  it.each(chatStarts)("%s asks the desktop to log the chat's agent", (path) => {
    expect(asksForLog(read(path))).toBe(true);
  });

  /**
   * FAILS if a helper (a title, a catalog probe, a skills scan, a one-shot reply, a sign-in)
   * starts asking for the log, which would store its lines as a session's.
   */
  it("leaves every helper spawn out", () => {
    const helpers = [
      ...providerFiles.filter(
        (path) =>
          /(Text|Catalog|Title|Skills|Seed|Newest|Git)\.ts$/.test(path) &&
          // OpenCode's text reply files hold a client of their own, never a chat's.
          !chatStarts.includes(path),
      ),
      "core/auth.ts",
    ];
    expect(helpers.length).toBeGreaterThan(10);
    for (const path of helpers) {
      expect(asksForLog(read(path)), `${path} is a helper and is not logged`).toBe(false);
    }
  });

  it("starts the chat's agent only where it asks for the log", () => {
    // A file that starts an agent and is neither a helper nor one of the chat starts above would
    // be a new kind of spawn nobody decided on.
    const starters = providerFiles.filter((path) => /\bspawnChild\(/.test(read(path)));
    const helperName = /(Text|Catalog|Title|Skills)\.ts$/;
    const undecided = starters.filter((path) => !chatStarts.includes(path) && !helperName.test(path));
    expect(undecided).toEqual([]);
  });
});
