// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  parseHandoff,
  parseProjects,
  parseRecent,
  parseReport,
  provenByTool,
  timeAgo,
} from "./toolRecords";

// Shapes captured from the running engine's /v1/memory/watchman/* routes.
describe("tool records", () => {
  it("reads one row per project, falling back to folder keys on an older engine", () => {
    const rows = parseProjects({
      projects: [
        { task: "proj-memory", name: "Memory", records: 28440, last_captured_ms: 5, is_project: true, folders: ["proj-memory"] },
      ],
      tasks: [{ task: "D:/x", records: 1 }],
    });
    expect(rows).toEqual([
      { task: "proj-memory", name: "Memory", records: 28440, lastCapturedMs: 5, isProject: true, folders: ["proj-memory"] },
    ]);
    expect(parseProjects({ tasks: [{ task: "D:/x", records: 1 }] })[0]).toMatchObject({ task: "D:/x", name: "D:/x" });
    expect(
      parseProjects({
        projects: [
          { task: "chat-workspace-6g8se8", name: "chat-workspace", records: 5, last_captured_ms: 9, is_project: true, folders: [] },
          { task: "inveda-8sxwp9", name: "inveda", records: 3, last_captured_ms: 8, is_project: true, folders: [] },
        ],
      }).map((p) => p.task),
    ).toEqual(["inveda-8sxwp9"]);
  });

  it("reads the report's proof figures", () => {
    const report = parseReport({
      records: 28440,
      deterministic_fraction_of_witnessed: 0.275,
      witnessed: { deterministic: 93, divergent: 245, total: 338, unwitnessed: 3833 },
      by_kind: { tool_call: { deterministic: 93, divergent: 245, unwitnessed: 3833, effectful: 22781 } },
      producer_models: ["claude-opus-5-5"],
    });
    expect(report.deterministicFraction).toBe(0.275);
    expect(report.witnessed.total).toBe(338);
    expect(report.toolCalls.unwitnessed).toBe(3833);
    expect(report.producerModels).toEqual(["claude-opus-5-5"]);
    expect(parseReport({}).deterministicFraction).toBeNull();
  });

  it("reads recent runs and solved calls", () => {
    const [run] = parseRecent({
      recent: [{ record_id: "w-1", started_at_ms: 9, producer_model: "claude-opus-5-5", spans: [{ name: "PowerShell" }, { name: "Read" }] }],
    });
    expect(run).toEqual({ id: "w-1", startedAtMs: 9, model: "claude-opus-5-5", tools: ["PowerShell", "Read"] });
    const [call] = parseHandoff({ items: [{ name: "Read", input: { file_path: "a" }, output: "x", observations: 2 }] });
    expect(call).toEqual({ name: "Read", input: '{"file_path":"a"}', output: "x", observations: 2 });
  });

  it("ranks tools by proven calls", () => {
    const solved = [
      { name: "Read", input: "", output: "", observations: 2 },
      { name: "Bash", input: "", output: "", observations: 5 },
      { name: "Read", input: "", output: "", observations: 4 },
    ];
    expect(provenByTool(solved)).toEqual([{ label: "Read", value: 6 }, { label: "Bash", value: 5 }]);
  });

  it("says how fresh a capture is", () => {
    expect(timeAgo(0)).toBe("never");
    expect(timeAgo(1_000, 1_000 + 3 * 3600_000)).toBe("3h ago");
  });
});
