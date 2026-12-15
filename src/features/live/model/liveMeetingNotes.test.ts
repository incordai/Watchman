// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { umaLiveShareUrl } from "./liveLinks";
import {
  extractMainMeetingPoints,
  formatMeetingNoteMarkdown,
  formatRecentMeetingContext,
  isAddressedToUma,
  type LiveMeetingSessionState,
} from "./liveMeetingNotes";
import {
  getUmaLiveStageChatContext,
  getUmaLiveStageChatEntries,
  getUmaMeetingUtteranceCount,
  initUmaLiveMeetingSession,
  recordUmaLiveStageChat,
  resetUmaLiveVoiceBridgeForTests,
} from "./umaLiveVoiceBridge";

describe("Public Meeting Link, Silent/On-Demand Mode & Meeting Notes", () => {
  it("builds a clean public share link for Uma Live meetings", () => {
    expect(umaLiveShareUrl("uma-roadmap-sync", "https://live.incord.ai")).toBe(
      "https://live.incord.ai/uma/roadmap-sync",
    );
    expect(umaLiveShareUrl("personal", "https://live.incord.ai/")).toBe(
      "https://live.incord.ai/uma/personal",
    );
  });

  it("detects when someone in a meeting addresses Uma or asks for AI opinion (and stays silent otherwise)", () => {
    // Addressed to Uma / AI -> should speak in on_demand mode
    expect(isAddressedToUma("Hey Uma, what do you think about launching Friday?")).toBe(true);
    expect(isAddressedToUma("Uma can you summarize our budget numbers?")).toBe(true);
    expect(isAddressedToUma("Let's ask ooma for her opinion on this architecture")).toBe(true);
    expect(isAddressedToUma("Ask the AI if we missed any edge cases")).toBe(true);
    expect(isAddressedToUma("Watchman, what do you think about option B?")).toBe(true);

    // Normal human-to-human meeting talk -> stay silent in on_demand mode
    expect(isAddressedToUma("I think we should launch the beta next Tuesday.")).toBe(false);
    expect(isAddressedToUma("Can you send me the revised design deck after this call?")).toBe(false);
    expect(isAddressedToUma("Yeah, sounds good, let's finalize pricing tomorrow.")).toBe(false);
  });

  it("builds a structured Watchman Meeting Note with title, time, summary, main points, decisions, action items, and transcript", () => {
    const start = Date.UTC(2026, 11, 15, 17, 30, 0);
    const session: LiveMeetingSessionState = {
      noteId: "meeting-test-1",
      roomId: "uma-q1-launch",
      title: "Q1 Product Launch Sync",
      startedAt: start,
      endedAt: start + 185_000,
      mode: "silent",
      isPublic: true,
      shareUrl: "https://live.incord.ai/uma/q1-launch",
      participants: ["Ravi", "Alex"],
      utterances: [
        { atMs: start + 10_000, speaker: "Ravi", text: "Yeah" },
        {
          atMs: start + 25_000,
          speaker: "Ravi",
          text: "We decided to ship the macOS screen picker update today and verify CI.",
        },
        {
          atMs: start + 80_000,
          speaker: "Alex",
          text: "I will update the public meeting share link documentation and test mobile pairing.",
        },
      ],
    };

    const points = extractMainMeetingPoints(session.utterances);
    expect(points).toHaveLength(2);
    expect(points[0]).toContain("Ravi");
    expect(points[1]).toContain("Alex");

    const note = formatMeetingNoteMarkdown(session);
    expect(note.title).toContain("Q1 Product Launch Sync");
    expect(note.body).toContain("## Summary");
    expect(note.body).toContain("## Main Points");
    expect(note.body).toContain("## Decisions");
    expect(note.body).toContain("## Action Items");
    expect(note.body).toContain("## Transcript");
    expect(note.body).toContain("https://live.incord.ai/uma/q1-launch");
    expect(note.body).toContain("Silent (STT & Notes only)");
    expect(note.tags).toContain("meeting");
    expect(note.tags).toContain("public-meeting");

    const ctx = formatRecentMeetingContext(session);
    expect(ctx).toContain("Q1 Product Launch Sync");
    expect(ctx).toContain("[00:25] Ravi:");
    expect(ctx).toContain("[01:20] Alex:");
  });

  it("keeps hang.live-style ephemeral chat inside Live while making it readable by Uma and Meeting Notes", () => {
    resetUmaLiveVoiceBridgeForTests();
    initUmaLiveMeetingSession({ roomId: "uma-demo", title: "Demo Sync", hostLabel: "Ravi" });

    recordUmaLiveStageChat("Ravi", "Drop the staging link here: v2 looks ready");
    recordUmaLiveStageChat("Alex", "Confirmed latency is under 120ms", "peer");

    expect(getUmaLiveStageChatEntries()).toHaveLength(2);
    expect(getUmaMeetingUtteranceCount()).toBe(2);

    const umaCtx = getUmaLiveStageChatContext();
    expect(umaCtx).toContain("EPHEMERAL LIVE STAGE CHAT");
    expect(umaCtx).toContain("Ravi: Drop the staging link here: v2 looks ready");
    expect(umaCtx).toContain("Alex: Confirmed latency is under 120ms");

    // Re-initializing or resetting clears ephemeral chat cleanly when Live closes.
    resetUmaLiveVoiceBridgeForTests();
    expect(getUmaLiveStageChatEntries()).toHaveLength(0);
  });
});
