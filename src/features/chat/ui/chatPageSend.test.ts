// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { buildTranscriptBlocks } from "./chatPageSend";
import type { ChatThread } from "../model/chatStore";

describe("buildTranscriptBlocks", () => {
  it("hides the leading Topic line on assistant chat messages while preserving user messages", () => {
    const thread: ChatThread = {
      id: "wchat-1",
      workspaceId: "personal",
      title: "Profile",
      createdAt: 1,
      updatedAt: 2,
      messages: [
        { id: "u1", role: "user", text: "Topic: user typed this literally", at: 1 },
        {
          id: "a1",
          role: "assistant",
          text: "Topic: Personal profile summary\n\nRavi, you live in Honduras.",
          at: 2,
        },
        { id: "a2", role: "assistant", text: "", at: 3 },
      ],
    };

    const settled = buildTranscriptBlocks(thread, null);
    expect(settled[0]!.text).toBe("Topic: user typed this literally");
    expect(settled[1]!.text).toBe("Ravi, you live in Honduras.");

    // While streaming: hides partial Topic prefix and completed Topic line
    const streamingPartial = buildTranscriptBlocks(thread, { id: "a2", text: "Topic: weather" });
    expect(streamingPartial[2]!.text).toBe("");

    const streamingBody = buildTranscriptBlocks(thread, {
      id: "a2",
      text: "Topic: weather\n\nRain expected at 4 PM.",
    });
    expect(streamingBody[2]!.text).toBe("Rain expected at 4 PM.");
  });

  it("hides AI View & Thinking blocks by default and reveals what AI saw when slid open", () => {
    const thread: ChatThread = {
      id: "wchat-2",
      workspaceId: "personal",
      title: "Booking",
      createdAt: 1,
      updatedAt: 2,
      messages: [
        {
          id: "u1",
          role: "user",
          text: "Book a flight for me",
          at: 1,
          usage: {
            startedAt: 1,
            durationMs: 1200,
            parts: [{ label: "Answer · Gemini" }],
            aiTrace: {
              privacyProtected: true,
              tokensProtected: ["{{OWNER_NAME}}", "{{CARD_1}}"],
              sentProfile: "## Who you are working with\n{{OWNER_NAME}} · lives in {{OWNER_LOCATION}}",
              sentPromptPreview: "Book a flight for {{OWNER_NAME}}",
              thinking: "Checked local vault catalog for payment approval requirement.",
              toolsUsed: ["profile_ai_view"],
            },
          },
        },
      ],
    };

    const hidden = buildTranscriptBlocks(thread, null, false);
    expect(hidden).toHaveLength(1);
    expect(hidden.some((b) => b.role === "reasoning")).toBe(false);

    const revealed = buildTranscriptBlocks(thread, null, true);
    expect(revealed).toHaveLength(2);
    expect(revealed[1]!.role).toBe("reasoning");
    expect(revealed[1]!.text).toContain("Privacy Shield: ON");
    expect(revealed[1]!.text).toContain("{{OWNER_NAME}}");
    expect(revealed[1]!.text).toContain("{{CARD_1}}");
    expect(revealed[1]!.text).toContain("Checked local vault catalog");
  });
});
