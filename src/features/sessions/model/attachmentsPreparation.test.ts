// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import {
  attachmentPathText,
  attachmentsFromFiles,
  attachmentsFromPaths,
  MAX_EMBED_BYTES,
  persistableAttachment,
  prepareAttachments,
  promptBlocks,
} from "./attachments";
import type { Attachment } from "./session";

beforeEach(() => {
  invoke.mockReset();
});

describe("file attachment preparation", () => {
  it.each([
    ["report.pdf", "application/pdf"],
    ["transcript.md", "text/markdown"],
    ["server.log", "text/plain"],
  ])(
    "persists a pasted %s before handing it to the harness",
    async (name, mimeType) => {
      const path = `/tmp/watchman-attachments/${name}`;
      invoke.mockResolvedValue(path);
      const files = await attachmentsFromFiles([
        new File(["contents"], name, { type: mimeType }),
      ]);
      expect(invoke).toHaveBeenCalledWith("write_attachment", {
        name,
        data: "Y29udGVudHM=",
      });
      expect(files).toHaveLength(1);
      expect(files[0]).toMatchObject({ name, mimeType, kind: "file", path });
      expect(files[0].data).toBeUndefined();
      // Reading on this computer off: this checks the file is kept as it is.
      expect(await prepareAttachments(files, false)).toEqual(files);
      expect(persistableAttachment(files[0]).path).toBe(path);
      expect(invoke).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps large disk documents as paths without reading them into the prompt", async () => {
    invoke.mockResolvedValue([
      {
        path: "/tmp/large.md",
        name: "large.md",
        size: MAX_EMBED_BYTES + 1,
        isDir: false,
      },
    ]);
    const files = await prepareAttachments(
      await attachmentsFromPaths(["/tmp/large.md"]),
      false,
    );
    expect(files[0]).toMatchObject({
      path: "/tmp/large.md",
      mimeType: "text/markdown",
    });
    expect(files[0].data).toBeUndefined();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("retains the image path when byte loading fails", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "inspect_paths")
        return [
          {
            path: "/tmp/image.png",
            name: "image.png",
            size: 100,
            isDir: false,
          },
        ];
      throw new Error("read failed");
    });
    const files = await prepareAttachments(
      await attachmentsFromPaths(["/tmp/image.png"]),
      false,
    );
    expect(files[0]).toMatchObject({
      path: "/tmp/image.png",
      mimeType: "image/png",
    });
    expect(files[0].data).toBeUndefined();
  });
});

// The owner, 2026-11-03: documents, images, video and audio are read on this
// computer so the AI gets their text, not the file (`attachment_read.rs`).
describe("attachments read on this computer", () => {
  const pdf = (): Attachment => ({ id: "a1", name: "report.pdf", mimeType: "application/pdf", kind: "file", size: 9, path: "/w/report.pdf" });
  const png = (): Attachment => ({ id: "a2", name: "shot.png", mimeType: "image/png", kind: "image", size: 9, path: "/w/shot.png" });

  it("hands the agent a document's text instead of the file", async () => {
    invoke.mockImplementation(async (command: string) =>
      command === "attachment_read" ? { kind: "document", text: "Q3 revenue rose 12%", truncated: false, notes: [] } : null,
    );
    const [file] = await prepareAttachments([pdf()], true);
    expect(invoke).toHaveBeenCalledWith("attachment_read", { path: "/w/report.pdf" });
    expect(file.read?.text).toBe("Q3 revenue rose 12%");
    const [block] = promptBlocks("", [file]).slice(1);
    expect(block.type).toBe("text");
    const text = (block as { text: string }).text;
    expect(text).toContain("Q3 revenue rose 12%");
    expect(text).not.toContain("/w/report.pdf");
    expect(attachmentPathText(file)).toBe(text);
  });

  it("never runs OCR on images — always sends them as vision image attachments", async () => {
    invoke.mockImplementation(async (command: string) =>
      command === "attachment_read" ? { kind: "image", text: "Invoice 4417 total 12.00", truncated: true, notes: [] } : "aGVsbG8=",
    );
    const [file] = await prepareAttachments([png()], true);
    expect(invoke).not.toHaveBeenCalledWith("attachment_read", { path: "/w/shot.png" });
    expect(file.read).toBeUndefined();
    expect(file.data).toBe("aGVsbG8=");
    const blocks = promptBlocks("", [file]);
    expect(blocks.some((b) => b.type === "image")).toBe(true);
  });

  it("keeps a document as a file when nothing could be read, or when reading is off", async () => {
    invoke.mockImplementation(async (command: string) => (command === "attachment_read" ? null : "aGVsbG8="));
    const [unread] = await prepareAttachments([pdf()], true);
    expect(unread.read).toBeUndefined();
    invoke.mockClear();
    const [off] = await prepareAttachments([pdf()], false);
    expect(off.read).toBeUndefined();
    expect(invoke).not.toHaveBeenCalledWith("attachment_read", expect.anything());
  });
});
