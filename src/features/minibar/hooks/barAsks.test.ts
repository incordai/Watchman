// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { newSession, type Block, type Session } from "../../sessions/model/session";
import { approvalSubject } from "../../notifications/model/approvalToast";
import { barAsks } from "./useMinimizeToBar";

// Ravi, 2026-11-02: the floating bar's approval card said only "Edit", never
// what was being edited.

const CWD = "D:/Projects/watchman";

/** An Edit waiting on the owner as the approval event leaves it: the file in its preview, no detail yet. */
const edit = (tool: Partial<NonNullable<Block["tool"]>> = {}): Block => ({
  id: "b1",
  role: "tool",
  text: "",
  tool: {
    callId: "c1",
    title: "Edit",
    kind: "edit",
    status: "pending",
    preview: { kind: "write", path: `${CWD}/src/app/shell/RailPageMenu.tsx`, additions: 2, deletions: 1 },
    ...tool,
  },
  approval: { requestId: 7 },
});

const session = (block: Block): Session => ({
  ...newSession("claude", CWD),
  id: "s-1",
  title: "Incord logo and clay orange rebrand",
  blocks: [block],
});

describe("an approval's subject", () => {
  it("names the file an Edit touches, relative to the project, before any detail has come", () => {
    expect(approvalSubject(edit(), CWD)).toBe("src/app/shell/RailPageMenu.tsx");
  });

  it("adds the tool's detail under the file, once", () => {
    expect(approvalSubject(edit({ detail: "replace the wordmark colour" }), CWD)).toBe(
      "src/app/shell/RailPageMenu.tsx\nreplace the wordmark colour",
    );
    const path = `${CWD}/src/app/shell/RailPageMenu.tsx`;
    expect(approvalSubject(edit({ preview: { kind: "write", path }, detail: "src/app/shell/RailPageMenu.tsx" }), CWD)).toBe(
      "src/app/shell/RailPageMenu.tsx",
    );
  });

  it("names a command or a search by what it runs", () => {
    expect(approvalSubject(edit({ title: "Bash", kind: "execute", preview: { kind: "shell", query: "npm test" } }), CWD)).toBe(
      "npm test",
    );
  });

  it("has nothing to say about a tool with neither", () => {
    expect(approvalSubject(edit({ preview: undefined }), CWD)).toBeUndefined();
    expect(approvalSubject(undefined, CWD)).toBeUndefined();
  });
});

describe("the floating bar's approval card", () => {
  it("says what is being edited under the tool's name", () => {
    const [ask] = barAsks([session(edit())]);
    expect(ask).toMatchObject({ kind: "approval", requestId: 7, text: "Edit" });
    expect(ask!.detail).toBe("src/app/shell/RailPageMenu.tsx");
  });
});
