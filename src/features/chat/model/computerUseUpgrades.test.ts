// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, beforeEach } from "vitest";
import {
  evaluateComputerUseSafety,
  hasMixedLatinCyrillic,
  isSensitiveFieldLabel,
  normalizeForShellDeny,
} from "./computerUseSafety";
import { matchInstantCommand, resetInstantCommandMemory } from "./instantCommands";
import {
  buildHybridGroundingMarks,
  StreamingActionDispatcher,
  StuckLoopDetector,
  verifyStepDone,
} from "./computerUseLoop";
import {
  addAppNote,
  buildScopedAppNotesPrompt,
  clearAllAppNotes,
  removeAppNotes,
} from "./appNotes";

describe("computerUseSafety — risk gate & multilingual sensitive fields", () => {
  it("hard-denies destructive Unix and Windows shell text even with obfuscation and confirmations off", () => {
    expect(normalizeForShellDeny("s\\udo${IFS}rm -rf /")).toBe("sudo rm -rf /");
    const unix = evaluateComputerUseSafety({
      tool: "type_text",
      arguments: { text: "s\\udo rm -rf /tmp/data" },
      confirmationsEnabled: false,
    });
    expect(unix.decision).toBe("deny");
    expect(unix.hardDeny).toBe(true);

    const win = evaluateComputerUseSafety({
      tool: "paste_text",
      arguments: { text: "powershell -enc SQBFAFgA" },
      confirmationsEnabled: false,
    });
    expect(win.decision).toBe("deny");
    expect(win.hardDeny).toBe(true);
  });

  it("requires confirmation for send, delete, pay, multiline submit, and multilingual credential fields", () => {
    expect(
      evaluateComputerUseSafety({
        tool: "key",
        arguments: { keys: ["cmd", "return"] },
      }).decision,
    ).toBe("confirm");

    expect(
      evaluateComputerUseSafety({
        tool: "key",
        arguments: { keys: ["shift", "del"] },
      }).decision,
    ).toBe("confirm");

    expect(
      evaluateComputerUseSafety({
        tool: "click_element",
        targetLabel: "Pay $49.00",
      }).decision,
    ).toBe("confirm");

    expect(
      evaluateComputerUseSafety({
        tool: "click_element",
        targetLabel: "Cancel",
      }).decision,
    ).toBe("allow");

    expect(
      evaluateComputerUseSafety({
        tool: "type_text",
        arguments: { text: "Hello\nWorld" },
      }).decision,
    ).toBe("confirm");

    // Multilingual sensitive fields + homoglyph detection
    expect(isSensitiveFieldLabel("पासवर्ड")).toBe(true);
    expect(isSensitiveFieldLabel("银行卡号")).toBe(true);
    expect(isSensitiveFieldLabel("Digit 1")).toBe(true);
    expect(hasMixedLatinCyrillic("\u0421ard Number")).toBe(true);
    expect(isSensitiveFieldLabel("\u0421ard Number")).toBe(true);
    expect(isSensitiveFieldLabel("Search movies")).toBe(false);
  });
});

describe("instantCommands — 0-ms voice navigation grammar", () => {
  beforeEach(() => {
    resetInstantCommandMemory();
  });

  it("matches scroll, page scroll, relative repeat (again / a little more), tabs, zoom, and chords", () => {
    const t0 = 1_000_000;
    const s1 = matchInstantCommand("please scroll down 6", { nowMs: t0, platform: "macOS" });
    expect(s1?.tool).toBe("scroll");
    expect(s1?.arguments).toEqual({ dx: 0, dy: 6 });

    const r1 = matchInstantCommand("again", { nowMs: t0 + 3_000, platform: "macOS" });
    expect(r1?.arguments).toEqual({ dx: 0, dy: 6 });

    const r2 = matchInstantCommand("a little more", { nowMs: t0 + 5_000, platform: "macOS" });
    expect(r2?.arguments).toEqual({ dx: 0, dy: 3 });

    // Expired repeat (>15s) returns null
    expect(matchInstantCommand("again", { nowMs: t0 + 30_000, platform: "macOS" })).toBeNull();

    const p1 = matchInstantCommand("scroll down half a page", { nowMs: t0 + 40_000 });
    expect(p1?.arguments).toEqual({ dx: 0, dy: 6 });

    const tab = matchInstantCommand("next tab");
    expect(tab?.tool).toBe("key");
    expect(tab?.arguments).toEqual({ keys: ["control", "tab"] });

    const zoomWin = matchInstantCommand("zoom in", { platform: "Windows" });
    expect(zoomWin?.arguments).toEqual({ keys: ["control", "="] });

    const zoomMac = matchInstantCommand("zoom out", { platform: "macOS" });
    expect(zoomMac?.arguments).toEqual({ keys: ["cmd", "-"] });

    const clickHere = matchInstantCommand("right click here", { pointer: { x: 400, y: 250 } });
    expect(clickHere?.tool).toBe("click");
    expect(clickHere?.arguments).toEqual({ x: 400, y: 250, button: "right", count: 1 });
  });

  it("rejects task-like sentences so they still route to the planner", () => {
    expect(matchInstantCommand("type a reply to Anna")).toBeNull();
    expect(matchInstantCommand("open settings and turn on dark mode")).toBeNull();
    expect(matchInstantCommand('type "hello world"')?.arguments).toEqual({ text: "hello world" });
  });
});

describe("computerUseLoop — stuck detector, hybrid grounding, verifyStepDone & streaming", () => {
  it("detects repeated no-op loops and resets on screen change", () => {
    const det = new StuckLoopDetector(3);
    expect(det.record("click", { x: 10, y: 20 }, false).stuck).toBe(false);
    expect(det.record("click", { x: 10, y: 20 }, false).stuck).toBe(false);
    const hit = det.record("click", { x: 10, y: 20 }, false);
    expect(hit.stuck).toBe(true);
    expect(hit.reason).toContain("Stuck loop");

    expect(det.record("click", { x: 10, y: 20 }, true).stuck).toBe(false);
  });

  it("uses AX elements first and falls back to Set-of-Mark grid when AX is empty", () => {
    const axMarks = buildHybridGroundingMarks({
      axElements: [{ id: 7, role: "button", name: "Save", x: 100, y: 50, width: 80, height: 30 }],
    });
    expect(axMarks).toHaveLength(1);
    expect(axMarks[0]).toMatchObject({ markId: "e7", source: "ax", x: 140, y: 65 });

    const somMarks = buildHybridGroundingMarks({
      axElements: [],
      windowRect: { x: 0, y: 0, width: 800, height: 600 },
      cols: 4,
      rows: 3,
    });
    expect(somMarks).toHaveLength(12);
    expect(somMarks[0]).toMatchObject({ markId: "#1", source: "som_grid" });
  });

  it("flags unverified done when mutating turn has zero luma and window change", () => {
    const fail = verifyStepDone({
      mutated: true,
      lumaDiff: 0.001,
      beforeWindows: [{ id: "window:1", kind: "window", app: "Notes", title: "Notes", x: 0, y: 0, width: 500, height: 400, onScreen: true }],
      afterWindows: [{ id: "window:1", kind: "window", app: "Notes", title: "Notes", x: 0, y: 0, width: 500, height: 400, onScreen: true }],
    });
    expect(fail.verified).toBe(false);
    expect(fail.feedback).toBeTruthy();

    const ok = verifyStepDone({
      mutated: true,
      lumaDiff: 0.04,
      beforeWindows: [],
      afterWindows: [],
    });
    expect(ok.verified).toBe(true);
  });

  it("streams action lines incrementally and halts immediately on AbortSignal", async () => {
    const ran: string[] = [];
    const ac = new AbortController();
    const dispatcher = new StreamingActionDispatcher(async (line) => {
      ran.push(line.tool);
      if (line.tool === "scroll") ac.abort();
    }, ac.signal);

    dispatcher.pushChunk('{"tool":"scroll","arguments":{"dy":4}}\n{"tool":"click"');
    dispatcher.pushChunk(',"arguments":{"x":1,"y":2}}\n');
    const count = await dispatcher.flush();
    expect(count).toBe(1);
    expect(ran).toEqual(["scroll"]);
  });
});

describe("appNotes — per-app auto-scoped prompt injection", () => {
  beforeEach(() => {
    clearAllAppNotes();
  });

  it("injects notes ONLY for the matching active app", () => {
    addAppNote("Mail", "Always sign emails with 'Best, Ravik'");
    addAppNote("Google Chrome", "Use Work profile");

    const mailPrompt = buildScopedAppNotesPrompt("Mail");
    expect(mailPrompt).toContain("Best, Ravik");
    expect(mailPrompt).not.toContain("Work profile");

    const notesPrompt = buildScopedAppNotesPrompt("Notes");
    expect(notesPrompt).toBe("");

    removeAppNotes("Mail");
    expect(buildScopedAppNotesPrompt("Mail")).toBe("");
  });
});
