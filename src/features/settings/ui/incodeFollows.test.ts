// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { incodeFollows, incodeModelValue } from "../../providers/model/incodeFollow";
import type { HarnessId } from "../../sessions/model/session";

// The owner, 2026-11-27: Incode's tab said "Opus" on every job with no default of its own. With nothing chosen there,
// Incode follows the CLI the owner works with when it can drive it, else the first installed one it drives; the
// engine runs the same rule (AgentModels::incode_model_for).
describe("the CLI Incode follows for a job with nothing chosen", () => {
  const installed = (...clis: HarnessId[]) => (cli: HarnessId) => clis.includes(cli);

  it("follows the active CLI when Incode can drive it and it is installed", () => {
    expect(incodeFollows("codex", installed("claude", "codex"))).toBe("codex");
    expect(incodeFollows("antigravity", installed("antigravity"))).toBe("antigravity");
  });

  it("else the first installed CLI it drives, in its own order", () => {
    expect(incodeFollows("copilot", installed("copilot", "codex", "claude"))).toBe("claude");
    expect(incodeFollows("codex", installed("antigravity"))).toBe("antigravity");
    expect(incodeFollows(null, installed("codex"))).toBe("codex");
  });

  it("is none when Incode can drive none of the installed CLIs", () => {
    expect(incodeFollows("copilot", installed("copilot"))).toBeNull();
  });

  it("names the followed CLI's model the way Incode takes it", () => {
    expect(incodeModelValue("claude", "claude-opus-5-5")).toBe("claude-code::claude-opus-5-5");
    expect(incodeModelValue("copilot", "x")).toBeNull();
  });
});
