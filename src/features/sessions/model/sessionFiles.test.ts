// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { newSession, type Attachment, type Session } from "./session";
import { keepSessionAttachments, withKeptAttachments } from "./sessionFiles";

const pastedImage: Attachment = {
  id: "img",
  name: "image.png",
  mimeType: "image/png",
  kind: "image",
  size: 3,
  data: "cG5n",
};
const stagedFile: Attachment = {
  id: "pdf",
  name: "report.pdf",
  mimeType: "application/pdf",
  kind: "file",
  size: 3,
  path: "/tmp/watchman-attachments/1-2-report.pdf",
};
const ownersFile: Attachment = {
  id: "own",
  name: "photo.jpg",
  mimeType: "image/jpeg",
  kind: "image",
  size: 3,
  path: "/home/owner/photo.jpg",
};

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: { sessionId: string; path?: string; name?: string }) => {
    const kept = `/data/session-files/${args.sessionId}/attachments`;
    if (cmd === "session_attachment_write") return Promise.resolve(`${kept}/9-${args.name}`);
    if (cmd === "session_attachment_adopt")
      return Promise.resolve(
        args.path?.startsWith("/tmp/watchman-attachments/") ? `${kept}/9-report.pdf` : args.path,
      );
    return Promise.reject(new Error(`unexpected ${cmd}`));
  });
});

describe("a turn's pasted files", () => {
  it("are kept in the conversation's folder; the owner's own files stay where they are", async () => {
    const kept = await keepSessionAttachments("s1", [pastedImage, stagedFile, ownersFile]);
    expect(invoke).toHaveBeenCalledWith("session_attachment_write", {
      sessionId: "s1",
      name: "image.png",
      data: "cG5n",
    });
    expect(invoke).toHaveBeenCalledWith("session_attachment_adopt", {
      sessionId: "s1",
      path: stagedFile.path,
    });
    expect(kept.map((file) => file.path)).toEqual([
      "/data/session-files/s1/attachments/9-image.png",
      "/data/session-files/s1/attachments/9-report.pdf",
      "/home/owner/photo.jpg",
    ]);
    // The image is still sent as it was pasted.
    expect(kept[0]!.data).toBe("cG5n");
    expect(kept[2]).toBe(ownersFile);
  });

  it("are sent as they were when they cannot be kept, and nothing changes when nothing moves", async () => {
    invoke.mockRejectedValue(new Error("no such command"));
    const files = [pastedImage, stagedFile];
    expect(await keepSessionAttachments("s1", files)).toBe(files);
    invoke.mockImplementation((_cmd: string, args: { path: string }) => Promise.resolve(args.path));
    const own = [ownersFile];
    expect(await keepSessionAttachments("s1", own)).toBe(own);
  });

  it("are pointed at by the transcript once kept, matched by attachment", () => {
    const session: Session = {
      ...newSession("claude", "/repo"),
      blocks: [
        { id: "u1", role: "user", text: "look", attachments: [pastedImage, ownersFile] },
        { id: "a1", role: "assistant", text: "ok" },
      ],
    } as Session;
    const kept = [{ ...pastedImage, path: "/data/session-files/s1/attachments/9-image.png" }, ownersFile];
    const next = withKeptAttachments(session, kept);
    expect(next.blocks[0]!.attachments).toEqual([
      { ...pastedImage, path: "/data/session-files/s1/attachments/9-image.png" },
      ownersFile,
    ]);
    expect(next.blocks[1]).toBe(session.blocks[1]);
    expect(withKeptAttachments(next, kept)).toBe(next);
  });
});
