// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { boardVoiceTarget } from "./boardVoice";

/*
 * Whiteboard mode's voice character (boardVoice.ts) posts from Watchman's window to the board on this computer,
 * 127.0.0.1:47830, the board's own port. fetch falls under the app's connect-src, which allowed only the memory
 * engine; without the board's origin there, the post is refused in the built app. Only the board's port is added,
 * on this computer, never a wildcard.
 */

type Security = { csp: string; devCsp: string };
const security = (
  JSON.parse(readFileSync(join(process.cwd(), "src-tauri", "tauri.conf.json"), "utf8")) as { app: { security: Security } }
).app.security;

function directive(csp: string, name: string): string[] {
  const found = csp
    .split(";")
    .map((part) => part.trim().split(/\s+/))
    .find(([key]) => key === name);
  return found ? found.slice(1) : [];
}

describe("the app's CSP lets Watchman's voice reach the board on this computer", () => {
  const board = boardVoiceTarget("http://127.0.0.1:47830/#t=SECRETtoken1234567&wm=1")!;
  for (const which of ["csp", "devCsp"] as const) {
    it(`${which}: connect-src allows the board's origin`, () => {
      const sources = directive(security[which], "connect-src");
      expect(sources).toContain(new URL(board.endpoint).origin);
      expect(sources).toContain("http://localhost:47830");
    });

    it(`${which}: and nothing wider: no wildcard, no other port of this computer`, () => {
      const sources = directive(security[which], "connect-src");
      expect(sources.some((source) => source.includes("*"))).toBe(false);
      for (const source of sources.filter((s) => /127\.0\.0\.1|localhost/.test(s))) {
        // The engine (9180), Insi's local error list (9185, `insi_errors.rs`, the Runtime errors tab), the board (47830),
        // the dev server (1420, dev only), and Tauri's own ipc and asset hosts.
        expect(source).toMatch(
          which === "csp"
            ? /:(9180|9185|47830)$|^https?:\/\/(ipc|asset)\.localhost$/
            : /:(9180|9185|47830|1420)$|^https?:\/\/(ipc|asset)\.localhost$/,
        );
      }
    });
  }
});
