// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CHAT_HARNESSES } from "./chatStore";
import { CHAT_ONLY_HARNESSES, HARNESSES, selectableHarnesses } from "../../sessions/model/session";

/*
 * THE CHAT PAGE USES THE SESSIONS' PATH (the owner, 2026-11-20: "why do you not use the same path we have in
 * sessions"): the same model catalogue, the same availability, the same binary resolution. Chat keeps no copy of
 * any of them. Each case names what breaks it.
 */
const chatDir = resolve(__dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__fixtures__" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

describe("the model catalogue", () => {
  // Fails if Copilot is missing from the chat's model choices.
  it("offers GitHub Copilot in the chat, as a session does", () => {
    expect(CHAT_HARNESSES).toContain("copilot");
    expect(selectableHarnesses(CHAT_HARNESSES)).toContain("copilot");
  });

  // Fails if the chat names a provider the sessions do not know (a second catalogue drifting from the first).
  it("has only providers a session has, besides the chat-only ones (Incord Mini, the API services)", () => {
    for (const id of CHAT_HARNESSES) expect(CHAT_ONLY_HARNESSES.includes(id) || HARNESSES.includes(id)).toBe(true);
  });

  // Fails if the chat's order differs from the session picker's.
  it("lists them in the sessions' order", () => {
    const sessionOrder = HARNESSES.filter((id) => (CHAT_HARNESSES as readonly string[]).includes(id));
    expect(selectableHarnesses(CHAT_HARNESSES).filter((id) => !CHAT_ONLY_HARNESSES.includes(id))).toEqual(sessionOrder);
  });
});

describe("no separate resolution in the chat", () => {
  // Fails if a Chat file looks up a CLI itself instead of the sessions' resolvers (`harness/core/child.ts`).
  it("calls no binary resolver of its own", () => {
    const own = sources(chatDir).filter((file) => /resolve\w*Binary|harness_resolve_|which_via|where\.exe/.test(readFileSync(file, "utf8")));
    expect(own).toEqual([]);
  });

  // Fails if the chat's picker asks anything but the one availability every page shares.
  it("asks the shared availability for which providers are installed", () => {
    const page = readFileSync(join(chatDir, "ui", "ChatPage.tsx"), "utf8");
    expect(page).toContain('from "../../../integrations/harness/core/availability"');
    expect(page).toContain("isHarnessAvailable");
    expect(page).not.toContain("useChatHarnesses");
    expect(() => readFileSync(join(chatDir, "ui", "useChatHarnesses.ts"))).toThrow();
  });
});
