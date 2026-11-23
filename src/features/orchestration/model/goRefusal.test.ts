// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { OrchEngineError } from "../engine/orchEngine";
import { goRefusalReason, goRefusedPrompt } from "./goRefusal";

// THE OWNER, 2026-11-22, on the Mac: Go answered a bare "409" four times. A refused Go goes to the lead with the engine's own
// words. Each test names what fails it.
describe("goRefusal", () => {
  const OLD_PROJECT =
    "The checkout is on main, the default branch. Work on an old project goes on its own branch and pull request, never on main (the owner's rule): start the lead in a worktree on a new branch, then press Go again.";

  // Fails if a refusal's reason is lost, or a failure that is no refusal is handed to the lead.
  it("hands over the engine's reason for a refusal, and nothing for a failure", () => {
    expect(goRefusalReason(new OrchEngineError(409, `The memory engine answered 409: ${OLD_PROJECT}`, OLD_PROJECT))).toBe(OLD_PROJECT);
    expect(goRefusalReason(new OrchEngineError(400, "x", "Too many workers for this machine."))).toBe("Too many workers for this machine.");
    expect(goRefusalReason(new OrchEngineError(500, "x", "database locked"))).toBeNull();
    expect(goRefusalReason(new OrchEngineError(409, "x", "   "))).toBeNull();
    expect(goRefusalReason(new Error("network down"))).toBeNull();
  });

  // Fails if the lead is not told the engine's words, to fix what it can and ask for Go, or to explain what is out of reach.
  it("tells the lead the reason word for word, to fix it or explain it, and not to start the work itself", () => {
    const prompt = goRefusedPrompt(OLD_PROJECT);
    expect(prompt).toContain(`<engine_refusal>\n${OLD_PROJECT}\n</engine_refusal>`);
    expect(prompt).toMatch(/fix this yourself/);
    expect(prompt).toMatch(/press Go again/);
    expect(prompt).toMatch(/out of your reach, explain/);
    expect(prompt).toMatch(/Do not start any work of the card yourself/);
  });
});
