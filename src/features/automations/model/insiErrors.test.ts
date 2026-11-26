// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { fetchProjectErrors, parseErrorsReply, setErrorIssueStatus } from "./insiErrors";

describe("insiErrors model", () => {
  it("parses project, dsn, frames, and breadcrumbs", () => {
    const parsed = parseErrorsReply({
      project: { id: "demo", key: "k123", repo: "D:/demo", name: "Demo", created_at: 10 },
      dsn: "http://k123@127.0.0.1:9185/demo",
      errors: [
        {
          id: "abc123",
          project_id: "demo",
          title: "TypeError: boom",
          culprit: "render (src/App.tsx:12)",
          level: "error",
          process: "webview",
          status: "open",
          count: 4,
          first_seen: 100,
          last_seen: 200,
          paths: ["src/App.tsx"],
          latest: {
            message: "boom",
            release: "1.0.0",
            frames: [{ filename: "src/App.tsx", function: "render", lineno: 12, colno: 5, in_app: true }],
            breadcrumbs: ["[ui.click] Save"],
          },
        },
      ],
    });
    expect(parsed.project?.id).toBe("demo");
    expect(parsed.dsn).toBe("http://k123@127.0.0.1:9185/demo");
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0].count).toBe(4);
    expect(parsed.errors[0].frames[0].filename).toBe("src/App.tsx");
    expect(parsed.errors[0].breadcrumbs).toEqual(["[ui.click] Save"]);
  });

  it("queries and updates issues against the local error server", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ project: null, dsn: null, errors: [] }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    try {
      const empty = await fetchProjectErrors("D:/repo", "open");
      expect(empty.errors).toEqual([]);
      expect(fetchSpy.mock.calls[0]?.[0]).toContain("/v1/errors?cwd=D%3A%2Frepo&status=open");

      await setErrorIssueStatus("err1", "demo", "resolve");
      expect(fetchSpy.mock.calls[1]?.[0]).toContain("/v1/errors/err1/resolve");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
