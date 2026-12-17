// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import { setIncuTestDriver, resetIncuSession } from "./incuClient";
import {
  clearAllPendingDisambiguations,
  parseOptionChoiceLetter,
  resolveOptionDisambiguationReply,
} from "./optionDisambiguation";
import { splitCompoundIncuTasks } from "./incuTaskQueue";
import {
  parseVisualAppBrowseIntent,
  runVisualAppBrowseAndOfferOptions,
} from "./visualScreenOptions";

afterEach(() => {
  setIncuTestDriver(null);
  resetIncuSession();
  clearAllPendingDisambiguations();
});

describe("Visual-First Screen Options (Apple TV -> Option A/B/C -> Visual Click & Play)", () => {
  it("recognizes accent-noisy Apple TV browse request as a single atomic visual task", () => {
    const raw = "open appel tv and serch for new moves";
    expect(splitCompoundIncuTasks(raw)).toEqual([]);

    const intent = parseVisualAppBrowseIntent(raw);
    expect(intent).toEqual({
      appName: "TV",
      displayName: "Apple TV",
      isMediaApp: true,
      query: "new movies",
    });
  });

  it("parses spoken open/play/watch Option letters cleanly", () => {
    expect(parseOptionChoiceLetter("opens c")).toBe("C");
    expect(parseOptionChoiceLetter("open c")).toBe("C");
    expect(parseOptionChoiceLetter("play b")).toBe("B");
    expect(parseOptionChoiceLetter("watch option a")).toBe("A");
    expect(parseOptionChoiceLetter("option sea")).toBe("C");
  });

  it("opens Apple TV, scans visible movies via visual_find, offers Option A/B/C, and plays Option C on 'opens c'", async () => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    let scanCount = 0;

    setIncuTestDriver(async (tool, args) => {
      calls.push({ tool, args });
      if (tool === "open_app") {
        return { ok: true, content: [{ type: "text", text: JSON.stringify({ opened: args.name }) }] };
      }
      if (tool === "visual_click") {
        return { ok: true, content: [{ type: "text", text: JSON.stringify({ clicked: args.query }) }] };
      }
      if (tool === "visual_find") {
        scanCount += 1;
        if (scanCount === 1) {
          // Live Apple TV screen with menu bar noise, sidebar noise, metadata badges, and 3 real movies
          return {
            ok: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  backend: "apple_vision_ocr",
                  screen: { width: 1440, height: 900 },
                  targets: [
                    { track_id: 1, label: "File", x: 60, y: 8, width: 32, height: 16, confidence: 0.99 },
                    { track_id: 2, label: "Watch Now", x: 30, y: 120, width: 90, height: 18, confidence: 0.98 },
                    { track_id: 3, label: "4K", x: 340, y: 420, width: 28, height: 16, confidence: 0.95 },
                    { track_id: 4, label: "12:45 PM", x: 1340, y: 10, width: 64, height: 16, confidence: 0.99 },
                    { track_id: 10, label: "F1 The Movie", x: 280, y: 300, width: 220, height: 34, confidence: 0.97 },
                    { track_id: 11, label: "The Gorge", x: 560, y: 300, width: 190, height: 32, confidence: 0.96 },
                    { track_id: 12, label: "Wolfs", x: 820, y: 300, width: 170, height: 30, confidence: 0.95 },
                  ],
                }),
              },
            ],
          };
        }
        // Second visual_find after clicking Movie C ("Wolfs"): detail screen with Play button
        return {
          ok: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                backend: "apple_vision_ocr",
                screen: { width: 1440, height: 900 },
                targets: [
                  { track_id: 21, label: "Wolfs", x: 180, y: 200, width: 180, height: 40, confidence: 0.98 },
                  { track_id: 22, label: "Play", x: 200, y: 460, width: 120, height: 36, confidence: 0.99 },
                ],
              }),
            },
          ],
        };
      }
      return { ok: true, content: [{ type: "text", text: "{}" }] };
    });

    const intent = parseVisualAppBrowseIntent("open appel tv and serch for new moves")!;
    const offered = await runVisualAppBrowseAndOfferOptions({
      chatId: "chat-tv",
      userText: "open appel tv and serch for new moves",
      intent,
      settleMs: 0,
    });

    expect(offered.ok).toBe(true);
    expect(offered.optionsCount).toBe(3);
    expect(offered.reply).toContain("**Option A**: F1 The Movie");
    expect(offered.reply).toContain("**Option B**: The Gorge");
    expect(offered.reply).toContain("**Option C**: Wolfs");
    expect(offered.reply).not.toContain("Watch Now");
    expect(offered.reply).not.toContain("12:45 PM");

    // Now the user says "opens c" -> clicks "Wolfs" AND clicks the visible "Play" button!
    const picked = await resolveOptionDisambiguationReply({
      chatId: "chat-tv",
      userText: "opens c",
    });
    expect(picked.kind).toBe("executed");
    if (picked.kind === "executed") {
      expect(picked.ok).toBe(true);
      expect(picked.chosenLetter).toBe("C");
      expect(picked.reply).toContain("Started playing Option C: **Wolfs** in Apple TV");
    }

    expect(calls.some((c) => c.tool === "open_app" && c.args.name === "TV")).toBe(true);
    expect(calls.some((c) => c.tool === "visual_click" && c.args.query === "Wolfs")).toBe(true);
    expect(calls.some((c) => c.tool === "visual_click" && c.args.query === "Play")).toBe(true);
  });
});
