// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { engineNotice } from "./engineNotices";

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
      id: "project-added:7:1",
      title: "table-pool: the auditor and the proxy are off",
      body: "table-pool was added ... Turn them on in Automations",
      speak: false,
    });
  });

  it("keeps the proxy's reply read aloud and the documents notice silent, with their own titles when none is sent", () => {
    expect(engineNotice({ kind: "proxy_reply", id: 1, count: 2 })).toMatchObject({ id: "proxy-reply:1:2", title: "Your proxy answered", speak: true });
    expect(engineNotice({ kind: "project_docs", id: 3 })).toMatchObject({ title: "Project documents to write first", speak: false });
  });

  it("shows no other kind here", () => {
    expect(engineNotice({ kind: "job_failure", id: 1 })).toBeNull();
    expect(engineNotice({ id: 1 })).toBeNull();
  });
});
