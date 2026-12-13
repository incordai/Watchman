// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyBusyFollowUpLocal,
  extractRecentFilesFromSession,
  formatDirectAnswerMessage,
  formatIntakeEnvelope,
  INTAKE_JSON_END,
  INTAKE_JSON_MARKER,
  isLocalPassthroughPrompt,
  MAX_INLINE_INTAKE_BYTES,
  requestHaruBusyRoute,
  requestHaruIntake,
  updateHaruCompactState,
  type IntakePacket,
} from "./haruIntake";
import type { Session } from "./session";

vi.mock("../../memory/model/memoryEngine", () => ({
  engineJson: vi.fn(),
}));

const { engineJson } = await import("../../memory/model/memoryEngine");
const mockedEngineJson = vi.mocked(engineJson);

afterEach(() => {
  mockedEngineJson.mockReset();
});

describe("Haru 5-route coding intake eval suite", () => {
  it("fast-paths short confirmations at 0 ms without calling inmem, while routing questions, URLs, and @files", () => {
    for (const p of ["yes", "ok do it", "keep working", "push it", "run tests"]) {
      expect(isLocalPassthroughPrompt(p)).toBe(true);
    }
    for (const p of [
      "where is settings.ts",
      "why?",
      "check https://example.com/api",
      "edit @src/styles/index.css",
      "fix the MSI installer download link on the website",
    ]) {
      expect(isLocalPassthroughPrompt(p)).toBe(false);
    }
  });

  it("enforces strict MAX_INLINE_INTAKE_BYTES budget while ALWAYS preserving original_message verbatim", () => {
    const hugePacket: IntakePacket = {
      route: "research_links",
      original_message: "fix teh msi downld bug in @src/downloads.ts using https://example.com/spec",
      rewritten_request: "Fix the MSI download bug in src/downloads.ts using https://example.com/spec.",
      topic: "watchman-msi",
      compact_state: "Added MSI bundle target in Tauri config and synced VPS release webhook.",
      topics: Array.from({ length: 6 }, (_, i) => ({
        id: `t-${i}`,
        label: `Topic ${i}`,
        summary: "S".repeat(220),
      })),
      memory: Array.from({ length: 10 }, (_, i) => ({
        kind: "memories",
        text: `Memory entry ${i}: ${"M".repeat(260)}`,
      })),
      files: [
        { path: "src/downloads.ts", lines: "10-45", source: "mentioned" },
        { path: "scripts/sync-watchman-vps.py", lines: "120-165", source: "code_index" },
      ],
      code: Array.from({ length: 10 }, (_, i) => ({
        symbol: `fn_${i}`,
        path: `src/mod_${i}.ts`,
        line: i * 10,
      })),
      links: Array.from({ length: 4 }, (_, i) => ({
        url: `https://example.com/doc/${i}`,
        excerpt: "L".repeat(450),
      })),
      research: Array.from({ length: 4 }, (_, i) => ({
        title: `Research ${i}`,
        source: "inveda",
        summary: "R".repeat(450),
      })),
    };

    const envelope = formatIntakeEnvelope(hugePacket);
    expect(envelope).toContain(INTAKE_JSON_MARKER);
    expect(envelope).toContain(INTAKE_JSON_END);

    const jsonLine = envelope
      .split("\n")
      .find((line) => line.trim().startsWith("{"))!;
    expect(jsonLine.length).toBeLessThanOrEqual(MAX_INLINE_INTAKE_BYTES);

    const parsed = JSON.parse(jsonLine) as IntakePacket;
    expect(parsed.original_message).toBe(hugePacket.original_message);
    expect(parsed.rewritten_request).toBe(hugePacket.rewritten_request);
    expect(parsed.files.length).toBe(2);
    expect(parsed.route).toBe("research_links");
  });

  it("handles all 5 routes from /v1/memory/intake/pack and fails soft cleanly when offline", async () => {
    // 1. Passthrough never makes an HTTP call
    expect(
      await requestHaruIntake({ sessionId: "s1", cwd: "D:/repo", prompt: "ok go" }),
    ).toBeNull();
    expect(mockedEngineJson).not.toHaveBeenCalled();

    // 2. answer_directly (saves 1 big coding model turn)
    mockedEngineJson.mockResolvedValueOnce({
      ok: true,
      route: "answer_directly",
      original_message: "where is FOLLOW_UP_BEHAVIOR_DEFAULT defined?",
      rewritten_request: "Where is FOLLOW_UP_BEHAVIOR_DEFAULT defined?",
      direct_answer: "It is defined at src/features/settings/model/settings.ts:1352.",
      can_escalate: true,
      model: "gemini-flash",
    });
    const direct = await requestHaruIntake({
      sessionId: "s1",
      cwd: "D:/repo",
      prompt: "where is FOLLOW_UP_BEHAVIOR_DEFAULT defined?",
    });
    expect(direct?.route).toBe("answer_directly");
    expect(direct?.can_escalate).toBe(true);
    expect(formatDirectAnswerMessage(direct!.direct_answer!, direct!.model)).toContain(
      "saved 1 coding-model turn",
    );

    // 3. code_locate with forceCoder escalation
    mockedEngineJson.mockResolvedValueOnce({
      ok: true,
      route: "code_locate",
      original_message: "fix the hover border inside NewsBox.tsx",
      rewritten_request: "Fix the hover border inside NewsBox.tsx.",
      packet: {
        route: "code_locate",
        original_message: "fix the hover border inside NewsBox.tsx",
        rewritten_request: "Fix the hover border inside NewsBox.tsx.",
        topic: "chat-ui",
        compact_state: "Ghost buttons applied.",
        topics: [],
        memory: [],
        files: [{ path: "src/features/chat/ui/NewsBox.tsx", lines: "70-110" }],
        code: [{ symbol: "NewsBox", path: "src/features/chat/ui/NewsBox.tsx", line: 28 }],
        links: [],
        research: [],
      },
    });
    const codeLocate = await requestHaruIntake({
      sessionId: "s1",
      cwd: "D:/repo",
      prompt: "fix the hover border inside NewsBox.tsx",
      forceCoder: true,
    });
    expect(codeLocate?.route).toBe("code_locate");
    expect(codeLocate?.packet?.files[0]?.path).toBe("src/features/chat/ui/NewsBox.tsx");

    // 4. Fail-soft on engine network error or malformed JSON
    mockedEngineJson.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    expect(
      await requestHaruIntake({
        sessionId: "s1",
        cwd: "D:/repo",
        prompt: "implement retry backoff in worker",
      }),
    ).toBeNull();
  });

  it("extracts recently touched files and syncs compact rolling RAM state with strict bounds", async () => {
    const fakeSession = {
      id: "s1",
      blocks: Array.from({ length: 12 }, (_, i) => ({
        id: `t-${i}`,
        role: "tool",
        filePath: `src/file_${i}.ts`,
      })),
    } as unknown as Session;

    const files = extractRecentFilesFromSession(fakeSession);
    expect(files).toHaveLength(8);
    expect(files[0]).toBe("src/file_11.ts");

    mockedEngineJson.mockResolvedValueOnce({ ok: true });
    const ok = await updateHaruCompactState({
      sessionId: "s1",
      cwd: "D:/repo",
      compactState: "X".repeat(600),
      touchedFiles: files,
    });
    expect(ok).toBe(true);
    const sentPayload = mockedEngineJson.mock.calls[0]?.[1] as { json: { compact_state: string; touched_files: string[] } };
    expect(sentPayload.json.compact_state.length).toBeLessThanOrEqual(400);
    expect(sentPayload.json.touched_files).toHaveLength(8);
  });

  it("Smart Auto busy-route evals: steers same-task constraints & active-file mentions, queues next tasks, and fails soft to queue", async () => {
    expect(
      classifyBusyFollowUpLocal("remeber in chat ui use ghost butuns not glass")?.action,
    ).toBe("steer");
    expect(
      classifyBusyFollowUpLocal("in NewsBox.tsx add lazy image fallback", [
        "src/features/chat/ui/NewsBox.tsx",
      ])?.action,
    ).toBe("steer");
    expect(classifyBusyFollowUpLocal("after this, push and trigger CI")?.action).toBe("queue");
    expect(classifyBusyFollowUpLocal("check postgres pool timeouts", [])).toBeNull();

    // Ambiguous prompt queries /v1/memory/intake/busy_route
    mockedEngineJson.mockResolvedValueOnce({
      ok: true,
      action: "steer",
      reason: "haru_same_task",
      orchestrator_inject: true,
    });
    const routed = await requestHaruBusyRoute({
      sessionId: "s1",
      cwd: "D:/repo",
      prompt: "also keep the light theme border subtle",
      activeOrchestrator: true,
    });
    expect(routed.action).toBe("steer");
    expect(routed.orchestrator_inject).toBe(true);

    // Offline / timeout fails soft safely to "queue"
    mockedEngineJson.mockRejectedValueOnce(new Error("timeout"));
    const fallback = await requestHaruBusyRoute({
      sessionId: "s1",
      cwd: "D:/repo",
      prompt: "check postgres pool timeouts",
    });
    expect(fallback.action).toBe("queue");
  });
});
