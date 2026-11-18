// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { Note } from "../notes";
import {
  isBlankNote,
  noteDraft,
  noteErrorText,
  noteSaveRequest,
  remainingEdits,
  sameTags,
} from "./noteEditing";
import { enqueueNoteSave } from "./noteSaveQueue";
import { hasDroppedFiles, isRepeatDrop, overDropZone, toClientPoint } from "./noteDropZone";
import { filterNotes, initialSelectedId, keptSelectedId, withSavedNote } from "./notesListModel";

const note = (over: Partial<Note> = {}): Note => ({
  id: "n1",
  slug: "plan",
  title: "Plan",
  body: "Keep this text.",
  tags: ["ideas"],
  sourceCwd: "/work/Edefyn",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

describe("note editing helpers", () => {
  it("compares tags in order", () => {
    expect(sameTags(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameTags(["a", "b"], ["b", "a"])).toBe(false);
    expect(sameTags(["a"], ["a", "b"])).toBe(false);
  });

  it("knows a new untitled note", () => {
    expect(isBlankNote(note({ title: "Untitled", body: "  " }))).toBe(true);
    expect(isBlankNote(note({ title: "Untitled", body: "x" }))).toBe(false);
    expect(isBlankNote(note({ title: "Other", body: "" }))).toBe(false);
  });

  it("asks for no save when nothing differs, and sends the changes when they do", () => {
    const current = note();
    expect(noteSaveRequest(current, {}, null)).toBeNull();
    expect(noteSaveRequest(current, { tags: ["ideas"] }, { path: "/work/Edefyn" })).toBeNull();
    expect(noteSaveRequest(current, { body: "New" }, null)).toEqual({
      id: "n1",
      title: "Plan",
      body: "New",
      tags: ["ideas"],
    });
    expect(noteSaveRequest(current, {}, { path: "/work/Other" })).toEqual({
      id: "n1",
      title: "Plan",
      body: "Keep this text.",
      tags: ["ideas"],
      sourceCwd: "/work/Other",
    });
  });

  it("moves a note between its project and a chat group", () => {
    const inProject = note();
    expect(noteSaveRequest(inProject, {}, { group: "ws-office" })).toMatchObject({ chatGroup: "ws-office" });
    expect(noteSaveRequest(inProject, {}, { group: "ws-office" })).not.toHaveProperty("sourceCwd");
    const inGroup = note({ chatGroup: "ws-office" });
    expect(noteSaveRequest(inGroup, {}, { group: "ws-office" })).toBeNull();
    // Back to a project: the group is cleared, even the project it came from.
    expect(noteSaveRequest(inGroup, {}, { path: "/work/Edefyn" })).toMatchObject({
      sourceCwd: "/work/Edefyn",
      chatGroup: "",
    });
  });

  it("fills an empty title from the body", () => {
    const request = noteSaveRequest(note(), { title: "  ", body: "First line\nmore" }, null);
    expect(request?.title).toBe("First line");
  });

  it("keeps only the edits a finished save did not carry", () => {
    const tags = ["x"];
    expect(remainingEdits({ title: "B", body: "b", tags }, { title: "A", body: "b", tags })).toEqual({ title: "B" });
    expect(remainingEdits({}, { title: "A" })).toEqual({});
  });

  it("builds the shown note for Add to chat", () => {
    const draft = noteDraft(note(), { title: " ", body: "Body line", tags: ["t"], sourceCwd: undefined });
    expect(draft).toMatchObject({ id: "n1", title: "Body line", body: "Body line", tags: ["t"], sourceCwd: undefined });
  });

  it("gives an error's text", () => {
    expect(noteErrorText(new Error("boom"))).toBe("boom");
    expect(noteErrorText("plain")).toBe("plain");
  });
});

describe("the note save queue", () => {
  it("runs saves one after another and hands each the last saved note", async () => {
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = enqueueNoteSave("q", async () => {
      await held;
      order.push("first");
      return note({ id: "q", title: "Saved" });
    });
    const seen: (Note | undefined)[] = [];
    const second = enqueueNoteSave("q", (latest) => {
      seen.push(latest);
      order.push("second");
    });
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first", "second"]);
    expect(seen[0]?.title).toBe("Saved");
  });

  it("keeps going after a failed save", async () => {
    const failed = enqueueNoteSave("f", async () => {
      throw new Error("no");
    });
    let ran = false;
    const next = enqueueNoteSave("f", () => {
      ran = true;
    });
    await expect(failed).rejects.toThrow("no");
    await next;
    expect(ran).toBe(true);
  });
});

describe("the note's drop zone", () => {
  const view = { devicePixelRatio: 2, innerWidth: 100, innerHeight: 100 };
  const zone = { getBoundingClientRect: () => ({ left: 10, right: 70, top: 10, bottom: 50 }) as DOMRect };

  it("knows a drag that carries files", () => {
    expect(hasDroppedFiles(null)).toBe(false);
    expect(hasDroppedFiles({ types: ["Files"] } as unknown as DataTransfer)).toBe(true);
    expect(hasDroppedFiles({ types: ["application/x-moz-file"] } as unknown as DataTransfer)).toBe(true);
    expect(hasDroppedFiles({ types: ["text/plain"] } as unknown as DataTransfer)).toBe(false);
  });

  it("scales a physical position past the window back to CSS pixels", () => {
    expect(toClientPoint(40, 40, view)).toEqual({ x: 40, y: 40 });
    expect(toClientPoint(160, 40, view)).toEqual({ x: 80, y: 20 });
    expect(toClientPoint(160, 40, { ...view, devicePixelRatio: 1 })).toEqual({ x: 160, y: 40 });
  });

  it("tells whether a position is over the zone", () => {
    expect(overDropZone(null, 20, 20, view)).toBe(false);
    expect(overDropZone(zone, 20, 20, view)).toBe(true);
    expect(overDropZone(zone, 80, 20, view)).toBe(false);
    // Past the window: physical pixels, halved to (60, 20).
    expect(overDropZone(zone, 120, 40, view)).toBe(true);
  });

  it("treats a second drop within 250 ms as the same drop", () => {
    expect(isRepeatDrop(1000, 1249)).toBe(true);
    expect(isRepeatDrop(1000, 1250)).toBe(false);
  });
});

describe("the notes list", () => {
  const notes = [
    note({ id: "a", title: "Alpha", body: "one", slug: "alpha", tags: ["work"], sourceCwd: "/x/Edefyn" }),
    note({ id: "b", title: "Beta", body: "two", slug: "beta", tags: [], sourceCwd: undefined }),
  ];

  it("filters by title, body, slug, tag (with or without #) and project", () => {
    expect(filterNotes(notes, "  ")).toBe(notes);
    expect(filterNotes(notes, "BETA").map((n) => n.id)).toEqual(["b"]);
    expect(filterNotes(notes, "one").map((n) => n.id)).toEqual(["a"]);
    expect(filterNotes(notes, "#work").map((n) => n.id)).toEqual(["a"]);
    expect(filterNotes(notes, "edefyn").map((n) => n.id)).toEqual(["a"]);
    expect(filterNotes(notes, "zzz")).toEqual([]);
  });

  it("opens on the remembered note while it is cached, else the newest", () => {
    expect(initialSelectedId(notes, "b")).toBe("b");
    expect(initialSelectedId(notes, "gone")).toBe("a");
    expect(initialSelectedId(null, "gone")).toBe("gone");
    expect(initialSelectedId([], null)).toBeNull();
  });

  it("keeps the selection across a reload while the note is still there", () => {
    expect(keptSelectedId(notes, "b", null)).toBe("b");
    expect(keptSelectedId(notes, null, "b")).toBe("b");
    expect(keptSelectedId(notes, "gone", "b")).toBe("a");
    expect(keptSelectedId([], "b", null)).toBeNull();
  });

  it("puts a saved note in its place, newest first", () => {
    const saved = note({ id: "b", title: "Beta 2", updatedAt: 5 });
    expect(withSavedNote(notes, saved).map((n) => n.title)).toEqual(["Beta 2", "Alpha"]);
    const tie = [note({ id: "b" }), note({ id: "a" })];
    expect(withSavedNote(tie, note({ id: "z" })).map((n) => n.id)).toEqual(["a", "b"]);
  });
});
