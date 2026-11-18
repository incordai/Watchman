// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { sameCheckout, shellPath, visibleUserPrompt } from "./orchestration";

// The helpers the app shares with the one orchestrator, the engine's (the owner, 2026-11-18). These replace the tests
// of Watchman's own client-side orchestrator, removed that day: its run logic is tested where it now lives, in Inmem
// (`agents/orchestration/*_tests.rs`, ported from these), and the desktop's half in `engine/engineOrchestrator.test.ts`.

describe("the shared orchestration helpers", () => {
  it("quotes the control path only when the shell needs it", () => {
    expect(shellPath("/Applications/Watchman.app/Contents/MacOS/watchman")).toBe(
      "/Applications/Watchman.app/Contents/MacOS/watchman",
    );
    expect(shellPath("/Users/a b/Watchman")).toBe("'/Users/a b/Watchman'");
    expect(shellPath("C:/Program Files/Watchman/watchman.exe")).toBe('"C:/Program Files/Watchman/watchman.exe"');
    expect(shellPath("C:\\Tools\\watchman.exe")).toBe("C:\\Tools\\watchman.exe");
    // A backslash escapes in a POSIX shell, so bare would rewrite the path.
    expect(shellPath("/Users/a\\b/Watchman")).toBe("'/Users/a\\b/Watchman'");
    expect(shellPath("/Users/it's/Watchman")).toBe("'/Users/it'\\''s/Watchman'");
  });

  it("shows a worker's task text without the engine's assignment envelope", () => {
    const sent = "Build the auth pages.\n\n<watchman_assignment>\nYou are a worker managed by a Watchman lead.\n</watchman_assignment>";
    expect(visibleUserPrompt(sent)).toBe("Build the auth pages.");
    expect(visibleUserPrompt("No envelope here.")).toBe("No envelope here.");
  });

  it("compares checkouts across separators", () => {
    expect(sameCheckout("C:\\repo\\wt", "C:/repo/wt")).toBe(true);
    expect(sameCheckout("/repo/a", "/repo/b")).toBe(false);
  });
});
