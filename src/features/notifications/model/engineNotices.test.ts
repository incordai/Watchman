// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { engineNotice, engineNoticeCleared } from "./engineNotices";

describe("engine notices shown as toasts", () => {
  // The live test, 2026-11-18: a new project's auditor and proxy were added off and nothing said so.
  it("shows a project added off, not read aloud", () => {
    const notice = engineNotice({
      kind: "project_added",
      id: 7,
      title: "table-pool: the auditor and the proxy are off",
      body: "table-pool was added ... Turn them on in Automations",
    });
    expect(notice).toEqual({
      // Its identity is the kind and the subject, never the engine's per-raise id or count.
      id: "project-added:7",
      title: "table-pool: the auditor and the proxy are off",
      body: "table-pool was added ... Turn them on in Automations",
      count: 1,
      details: "",
      speak: false,
    });
  });

  it("keeps the proxy's reply read aloud and the documents notice silent, with their own titles when none is sent", () => {
    expect(engineNotice({ kind: "proxy_reply", id: 1, count: 2 })).toMatchObject({ id: "proxy-reply:1", count: 2, title: "Your proxy answered", speak: true });
    expect(engineNotice({ kind: "project_docs", id: 3 })).toMatchObject({ title: "Project documents to write first", speak: false });
  });

  // The live test, 2026-11-18: Insi's refusal for uncommitted changes was only in the engine's log.
  it("shows an Insi run that did not happen, with the engine's reason", () => {
    const notice = engineNotice({
      kind: "insi_run",
      id: 9,
      title: "Insi's run on table-pool failed",
      body: "failed (0s): needs a clean committed checkout\nCommit or stash the changes in table-pool, then run Insi again.",
    });
    expect(notice).toMatchObject({ id: "insi-run:9", title: "Insi's run on table-pool failed", speak: false });
    expect(notice?.body).toContain("Commit or stash");
  });

  // The live test, 2026-11-18: titles fell back to an agent's model and a stopped job was only logged.
  it("shows a stopped background job and the local model's fallback, silently", () => {
    expect(engineNotice({ kind: "job_failure", id: 1, title: "Conversation titles paused" })).toMatchObject({
      id: "job-failure:1",
      title: "Conversation titles paused",
      speak: false,
    });
    expect(engineNotice({ kind: "local_model_fallback", id: 2 })).toMatchObject({ title: "Titles use an agent's model", speak: false });
  });

  // The owner, 2026-11-22: the same notification kept coming back. The engine's key names the thing, so a repeat
  // (a new engine id after a restart, a higher count) is the same notice.
  it("identifies a notice by its kind and the engine's key, not by the engine's id or count", () => {
    const first = engineNotice({ kind: "local_model_fallback", id: 2, key: "local-model:this-machine", count: 1 });
    const later = engineNotice({ kind: "local_model_fallback", id: 90, key: "local-model:this-machine", count: 4 });
    expect(later!.id).toBe(first!.id);
    expect(later!.count).toBe(4);
  });

  it("ignores cleared or already-seen notices and reports the retired toast id when cleared", () => {
    const cleared = { kind: "job_failure", id: 14, key: "job:titles", cleared: true };
    expect(engineNotice(cleared)).toBeNull();
    expect(engineNoticeCleared(cleared)).toBe("job-failure:job:titles");
    expect(engineNoticeCleared({ kind: "job_failure", id: 14, cleared: true })).toBe("job-failure:14");
    expect(engineNotice({ kind: "job_failure", id: 14, key: "job:titles", seen: true })).toBeNull();
    expect(engineNoticeCleared({ kind: "job_failure", id: 14, key: "job:titles", seen: true })).toBeNull();
    expect(engineNoticeCleared({ kind: "job_failure", id: 14, key: "job:titles" })).toBeNull();
    expect(engineNoticeCleared({ kind: "model_failover", id: 14, cleared: true })).toBeNull();
  });

  it("shows no other kind here", () => {
    expect(engineNotice({ kind: "model_failover", id: 1 })).toBeNull();
    expect(engineNotice({ id: 1 })).toBeNull();
  });
});
