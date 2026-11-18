// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Finding 18, end to end: what readApprovalAloud hands on keeps the path whole
 * through `speak`'s own cleaning, in both places an approval is said.
 */
const said = vi.hoisted(() => ({ queue: [] as string[], notification: [] as string[] }));

vi.mock("./speechQueue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./speechQueue")>()),
  speechQueue: {
    say: async (_rank: number, words: string) => {
      said.queue.push(words);
    },
  },
}));
vi.mock("./notificationSpeech", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./notificationSpeech")>()),
  speakNotification: async (words: string) => {
    said.notification.push(words);
  },
}));

const { readApprovalAloud } = await import("./readAloud");
const { sayableText } = await import("./speakable");

describe("an approval's path", () => {
  beforeEach(() => {
    said.queue.length = 0;
    said.notification.length = 0;
  });

  it("is said whole as a notification", async () => {
    await readApprovalAloud("claude", { title: "Run `rm -rf /etc/app.conf`" });
    expect(sayableText(said.notification[0]!)).toBe("Claude Code is asking to: Run rm etc app.conf.");
  });

  it("is said whole in voice mode, with how to answer", async () => {
    await readApprovalAloud("claude", { title: "Write file", preview: { kind: "write", path: "/etc/hosts" } }, false, true);
    expect(sayableText(said.queue[0]!)).toBe("Claude Code is asking to: Write file, on etc hosts. Say approve or deny.");
  });
});
