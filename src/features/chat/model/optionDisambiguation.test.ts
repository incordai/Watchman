// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import {
  clearAllPendingDisambiguations,
  detectAndStoreAmbiguousRequest,
  extractOptionsFromAssistantText,
  parseOptionChoiceLetter,
  resolveOptionDisambiguationReply,
} from "./optionDisambiguation";
import { registerCodingBridgeHost } from "./codingBridge";

afterEach(() => {
  clearAllPendingDisambiguations();
  registerCodingBridgeHost(null);
});

describe("Option A / Option B / Option C voice & chat disambiguation", () => {
  it("parses voice & text option replies including STT homophones without false positives", () => {
    expect(parseOptionChoiceLetter("Option A")).toBe("A");
    expect(parseOptionChoiceLetter("option bee")).toBe("B");
    expect(parseOptionChoiceLetter("option sea")).toBe("C");
    expect(parseOptionChoiceLetter("first one")).toBe("A");
    expect(parseOptionChoiceLetter("second")).toBe("B");
    expect(parseOptionChoiceLetter("3")).toBe("C");
    expect(parseOptionChoiceLetter("cancel")).toBe("cancel");
    // Bare greeting must NOT match Option A
    expect(parseOptionChoiceLetter("hey")).toBeNull();
    expect(parseOptionChoiceLetter("see you later")).toBeNull();
  });

  it("offers Option A (Chrome) vs Option B (Watchman) vs Option C (Clipboard) for a Twitter post when Chrome is open, and resolves Option A cleanly", async () => {
    const detected = detectAndStoreAmbiguousRequest({
      chatId: "chat-1",
      userText: "create a twitter post about Watchman v1.1",
      activeExternalBrowser: "Google Chrome",
      watchmanBrowserEnabled: true,
    });
    expect(detected).not.toBeNull();
    expect(detected!.reply).toContain("**Option A**");
    expect(detected!.reply).toContain("Google Chrome");
    expect(detected!.reply).toContain("**Option B**");
    expect(detected!.reply).toContain("Watchman");
    expect(detected!.reply).toContain("**Option C**");

    const resolved = await resolveOptionDisambiguationReply({
      chatId: "chat-1",
      userText: "Option A",
    });
    expect(resolved.kind).toBe("clarified");
    if (resolved.kind === "clarified") {
      expect(resolved.chosenLetter).toBe("A");
      expect(resolved.clarifiedPrompt).toContain('browser="Google Chrome"');
    }
  });

  it("does NOT interrupt when user explicitly names the target browser", () => {
    const detected = detectAndStoreAmbiguousRequest({
      chatId: "chat-1",
      userText: "create a twitter post in chrome about Watchman",
      activeExternalBrowser: "Google Chrome",
      watchmanBrowserEnabled: true,
    });
    expect(detected).toBeNull();
  });

  it("disambiguates opening a website when both Chrome and Watchman Browser are active", async () => {
    const detected = detectAndStoreAmbiguousRequest({
      chatId: "chat-2",
      userText: "open x.com",
      activeExternalBrowser: "Google Chrome",
      watchmanBrowserEnabled: true,
    });
    expect(detected).not.toBeNull();
    expect(detected!.reply).toContain("Option A");
    expect(detected!.reply).toContain("Option B");

    const resolved = await resolveOptionDisambiguationReply({
      chatId: "chat-2",
      userText: "second one",
    });
    expect(resolved.kind).toBe("clarified");
    if (resolved.kind === "clarified") {
      expect(resolved.chosenLetter).toBe("B");
      expect(resolved.clarifiedPrompt).toBe("open x.com in Watchman Browser");
    }
  });

  it("disambiguates when >= 2 coding sessions are open and resolves by Option letter or keyword", async () => {
    registerCodingBridgeHost({
      listSessions: () => [
        {
          id: "s1",
          title: "Fix Auth",
          cwd: "/repo/api",
          project: "api",
          harness: "claude",
          model: "sonnet",
          busy: false,
          queuedCount: 0,
          hasDraft: false,
          lastUserPrompt: "",
          lastAssistantSnippet: "",
        },
        {
          id: "s2",
          title: "Redesign UI",
          cwd: "/repo/web",
          project: "web",
          harness: "claude",
          model: "sonnet",
          busy: true,
          queuedCount: 0,
          hasDraft: false,
          lastUserPrompt: "",
          lastAssistantSnippet: "",
        },
      ],
    } as unknown as Parameters<typeof registerCodingBridgeHost>[0]);

    const detected = detectAndStoreAmbiguousRequest({
      chatId: "chat-3",
      userText: "tell my coding session to run the tests",
      activeExternalBrowser: null,
      watchmanBrowserEnabled: false,
    });
    expect(detected).not.toBeNull();
    expect(detected!.reply).toContain("Option A");
    expect(detected!.reply).toContain("Option B");

    const resolved = await resolveOptionDisambiguationReply({
      chatId: "chat-3",
      userText: "option b",
    });
    expect(resolved.kind).toBe("clarified");
    if (resolved.kind === "clarified") {
      expect(resolved.clarifiedPrompt).toContain('session_id="s2"');
    }
  });

  it("extracts and resolves spontaneous LLM-generated Option A/B/C prompts", async () => {
    const prior = [
      "How would you like to deploy?",
      "- **Option A**: Deploy to staging first",
      "- **Option B**: Deploy straight to production",
    ].join("\n");
    const opts = extractOptionsFromAssistantText(prior);
    expect(opts).toHaveLength(2);

    const resolved = await resolveOptionDisambiguationReply({
      chatId: "chat-4",
      userText: "Option B",
      lastAssistantText: prior,
    });
    expect(resolved.kind).toBe("clarified");
    if (resolved.kind === "clarified") {
      expect(resolved.chosenLetter).toBe("B");
      expect(resolved.clarifiedPrompt).toContain("Deploy straight to production");
    }
  });
});
