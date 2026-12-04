// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { buildChatPrompt } from "./chatPrompt";
import {
  detectPersonalToolNeeds,
  extractWatchmanActionCalls,
  fetchPersonalContextBlock,
} from "./personalTools";

describe("detectPersonalToolNeeds", () => {
  it("detects email, calendar (including typos), whatsapp, and feed intents", () => {
    expect(detectPersonalToolNeeds("chek email or clader")).toEqual({
      calendar: true,
      email: true,
      whatsapp: false,
      feed: false,
    });
    expect(detectPersonalToolNeeds("any unread mail in my inbox?")).toEqual({
      calendar: false,
      email: true,
      whatsapp: false,
      feed: false,
    });
    expect(detectPersonalToolNeeds("what meetings are on my schedule today?")).toEqual({
      calendar: true,
      email: false,
      whatsapp: false,
      feed: false,
    });
    expect(detectPersonalToolNeeds("check my whatsapp messages")).toEqual({
      calendar: false,
      email: false,
      whatsapp: true,
      feed: false,
    });
    expect(detectPersonalToolNeeds("show pending drafts and alerts")).toEqual({
      calendar: false,
      email: false,
      whatsapp: false,
      feed: true,
    });
  });

  it("stays silent for ordinary non-personal prompts", () => {
    expect(detectPersonalToolNeeds("hi")).toEqual({
      calendar: false,
      email: false,
      whatsapp: false,
      feed: false,
    });
    expect(detectPersonalToolNeeds("explain photosynthesis in simple words")).toEqual({
      calendar: false,
      email: false,
      whatsapp: false,
      feed: false,
    });
  });
});

describe("fetchPersonalContextBlock", () => {
  it("combines Apple Calendar, Inagent feed, and newest-first DnaEpisodicEvent rows", async () => {
    const block = await fetchPersonalContextBlock("check my email and clader and whatsapp", undefined, {
      fetchCalendar: async () => [
        {
          id: "ev-1",
          title: "Design Review",
          calendarName: "Work",
          startIso: "2026-12-04T15:00:00Z",
          endIso: "2026-12-04T15:30:00Z",
          location: "Zoom",
        },
      ],
      fetchFeed: async () => [
        {
          id: "card-1",
          kind: "watch",
          connector: "gmail",
          status: "open",
          title: "Invoice from Acme",
          body: "Please confirm receipt by Friday.",
          created_at_unix: 1796340000,
        },
      ],
      fetchEpisodic: async () => [
        {
          event_id: "ep-old",
          ts: "2026-12-01T10:00:00Z",
          platform: "gmail",
          action_kind: "received",
          contact_id: "alex@example.com",
          distilled_signal: "Older email thread about launch",
        },
        {
          event_id: "ep-new",
          ts: "2026-12-03T20:00:00Z",
          platform: "gmail",
          action_kind: "received",
          contact_id: "sam@example.com",
          distilled_signal: "Latest contract ready to sign",
        },
        {
          event_id: "ep-wa",
          ts: "2026-12-03T21:00:00Z",
          platform: "whatsapp",
          action_kind: "received",
          contact_id: "Mom",
          distilled_signal: "Call me after dinner",
        },
      ],
    });

    expect(block).toContain("<watchman_live_personal_data>");
    expect(block).toContain("NEVER claim you lack tools or access");
    expect(block).toContain("Design Review");
    expect(block).toContain("Invoice from Acme");
    expect(block).toContain("Latest contract ready to sign");
    expect(block).toContain("Call me after dinner");
    // Newest episodic email comes before older one.
    expect(block.indexOf("Latest contract ready to sign")).toBeLessThan(
      block.indexOf("Older email thread about launch"),
    );
  });

  it("reports explicit empty results instead of claiming missing tools", async () => {
    const block = await fetchPersonalContextBlock("check my email and calendar", undefined, {
      fetchCalendar: async () => [],
      fetchFeed: async () => [],
      fetchEpisodic: async () => [],
    });

    expect(block).toContain("0 upcoming events found");
    expect(block).toContain("0 recent inbox alert cards or episodic emails found");
  });

  it("returns empty string when prompt does not ask for personal data", async () => {
    const block = await fetchPersonalContextBlock("what is the quadratic formula?");
    expect(block).toBe("");
  });
});

describe("extractWatchmanActionCalls", () => {
  it("parses valid watchman HTTP actions, rejects unknown ones, and strips the fence", () => {
    const raw = [
      "I will refresh your inbox and draft that reply now.",
      "```watchman",
      '{"tool":"sync_inbox","args":{}}',
      '{"tool":"draft_reply","args":{"platform":"email","target":"sam@example.com","subject":"Re: Contract","draft_text":"Looks good!"}}',
      '{"tool":"rm_rf","args":{"path":"/"}}',
      "not json",
      "```",
      "Done!",
    ].join("\n");

    const { calls, cleanText } = extractWatchmanActionCalls(raw);
    expect(calls).toEqual([
      { tool: "sync_inbox", args: {} },
      {
        tool: "draft_reply",
        args: {
          platform: "email",
          target: "sam@example.com",
          subject: "Re: Contract",
          draft_text: "Looks good!",
        },
      },
    ]);
    expect(cleanText).not.toContain("```watchman");
    expect(cleanText).toContain("I will refresh your inbox");
    expect(cleanText).toContain("Done!");
  });
});

describe("buildChatPrompt universal tools across API (Z.AI) and CLI models", () => {
  it("never tells API / Z.AI models 'You cannot run tools' when Watchman HTTP tools are active", () => {
    const prompt = buildChatPrompt({
      history: [],
      message: "check my email or clader",
      memory: [],
      agentTools: false,
      watchmanTools: true,
      personalContext: "<watchman_live_personal_data>\n0 upcoming events found\n</watchman_live_personal_data>",
    });
    expect(prompt).not.toContain("You cannot run tools");
    expect(prompt).toContain("Watchman connects you to live local tools over HTTP");
    expect(prompt).toContain("<watchman_live_personal_data>");
    expect(prompt.indexOf("<watchman_live_personal_data>")).toBeLessThan(
      prompt.indexOf("User: check my email or clader"),
    );
  });

  it("never tells API models 'You cannot run tools' when autoWhiteboard or explicit whiteboard is active", () => {
    const autoWb = buildChatPrompt({
      history: [],
      message: "show quadratic formula",
      memory: [],
      agentTools: false,
      autoWhiteboard: true,
    });
    expect(autoWb).not.toContain("You cannot run tools");
    expect(autoWb).toContain("Watchman connects you to live local tools over HTTP");
  });
});
