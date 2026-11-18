// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { withoutAgentAttribution } from "./agentAttribution";

/*
 * Commits made in Watchman are the owner's (the owner, 2026-10-27): no agent's co-author trailer or
 * "Generated with" line. Claude Code is told so at launch (`claudeProtocol.ts` OWNER_ONLY_ATTRIBUTION);
 * Codex 0.167 has no such switch and tells its model to end every commit message with
 * `Co-authored-by: Codex <noreply@openai.com>` (its `<git_attribution>` instruction, read from its binary
 * 2026-11-17), so Watchman takes both agents' lines out of the messages it writes and shows.
 */
describe("a commit message without an agent's credit", () => {
  // Fails if Codex's trailer stays, or the blank line before the trailer block is left dangling.
  it("loses Codex's trailer and credit line", () => {
    expect(withoutAgentAttribution("Fix the login redirect\n\nStop the loop.\n\nCo-authored-by: Codex <noreply@openai.com>\n")).toBe(
      "Fix the login redirect\n\nStop the loop.",
    );
    expect(withoutAgentAttribution("Fix it\n\nGenerated with [Codex](https://openai.com/codex/)\n\nCo-authored-by: Codex <noreply@openai.com>")).toBe("Fix it");
    expect(withoutAgentAttribution("Fix it\n\nGenerated with Codex.")).toBe("Fix it");
  });

  // Fails if Claude Code's trailer or credit line (any model name, either site) stays.
  it("loses Claude Code's trailer and credit line", () => {
    expect(
      withoutAgentAttribution(
        "Fix it\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n\nCo-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>",
      ),
    ).toBe("Fix it");
    expect(withoutAgentAttribution("Fix it\n\nCo-Authored-By: Claude <noreply@anthropic.com>")).toBe("Fix it");
  });

  // Fails if anything else changes: a person's co-author, other trailers, an agent named in the body.
  it("keeps everything else as it was", () => {
    const own = "Fix it\n\nCodex reviewed this.\n\nCo-authored-by: Ravi <ravi@example.com>\nSigned-off-by: Ravi <ravi@example.com>";
    expect(withoutAgentAttribution(own)).toBe(own);
    expect(withoutAgentAttribution(`${own}\nCo-authored-by: Codex <noreply@openai.com>`)).toBe(own);
    expect(withoutAgentAttribution("Co-authored-by: Codex <noreply@example.com> is a fake")).toBe("Co-authored-by: Codex <noreply@example.com> is a fake");
    expect(withoutAgentAttribution("")).toBe("");
  });
});
