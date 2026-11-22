// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "./notes";

/**
 * Every request the engine got: method, path and body. Answered with `status`
 * (200 unless set); a folder's project is `project`, and a chat group the
 * engine registers is the space `registered`.
 */
const engine = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; path: string; body: Record<string, unknown> | null }>,
  status: 200,
  project: "edefyn-p1",
  registered: "office-m1",
  notices: [] as Array<{ key: string; title: string; detail: string }>,
}));

vi.mock("../memory/model/memoryEngine", async (importOriginal) => {
  const real = await importOriginal<typeof import("../memory/model/memoryEngine")>();
  return {
    ...real,
    fetchEngine: (path: string, init?: { method?: string; body?: string }) => {
      engine.calls.push({ method: init?.method ?? "GET", path, body: init?.body ? JSON.parse(init.body) : null });
      const answer = path.startsWith("/v1/memory/registry/resolve")
        ? { binding: { project_id: engine.project } }
        : path === "/v1/memory/registry/spaces"
          ? { space: { id: engine.registered, name: "Office", kind: "chat" } }
          : {};
      return Promise.resolve(new Response(JSON.stringify(answer), { status: engine.status }));
    },
  };
});
vi.mock("../notifications/model/errorNotices", () => ({
  reportError: (key: string, title: string, text: string | { say: string; details?: string }) =>
    engine.notices.push({ key, title, detail: typeof text === "string" ? text : `${text.say} ${text.details ?? ""}` }),
  clearError: () => undefined,
}));

const { catchUpNotes, forgetNote, NOTE_MEMORY_DELAY_MS, noteMemoryText, rememberNote } = await import("./noteMemory");
const { CHAT_STORE_KEY, loadChatState, resetChatStateCache } = await import("../chat/model/chatStore");

/** The Chat window's groups: Personal first, Office with its memory, Family not yet registered. */
function seedChatGroups() {
  localStorage.setItem(
    CHAT_STORE_KEY,
    JSON.stringify({
      workspaces: [
        { id: "ws-personal", name: "Personal", createdAt: 1 },
        { id: "ws-office", name: "Office", createdAt: 2, memoryId: "office-m1" },
        { id: "ws-family", name: "Family", createdAt: 3 },
      ],
      chats: [],
      activeWorkspaceId: "ws-office",
    }),
  );
  resetChatStateCache();
}

const note = (over: Partial<Note> = {}): Note => ({
  id: "n1",
  slug: "n1",
  title: "Groceries",
  body: "milk, eggs",
  tags: ["home"],
  createdAt: 1_000,
  updatedAt: 2_000,
  ...over,
});

const saves = () => engine.calls.filter((c) => c.method === "POST");
const forgets = () => engine.calls.filter((c) => c.method === "DELETE");
/** Lets the pause pass and every queued memory write finish. */
async function settle() {
  await vi.advanceTimersByTimeAsync(NOTE_MEMORY_DELAY_MS);
  await vi.runAllTimersAsync();
}

beforeEach(() => {
  vi.useFakeTimers();
  engine.calls.length = 0;
  engine.notices.length = 0;
  engine.status = 200;
  engine.project = "edefyn-p1";
  engine.registered = "office-m1";
  localStorage.clear();
  seedChatGroups();
});
afterEach(async () => {
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  localStorage.clear();
});

describe("a note in memory where it was made (the owner, 2026-11-02)", () => {
  it("with no project or group is saved to the personal chat, once typing pauses, as it is last", async () => {
    rememberNote(note({ body: "milk", updatedAt: 2_000 }));
    rememberNote(note({ body: "milk, eggs", updatedAt: 2_500 }));
    await vi.advanceTimersByTimeAsync(NOTE_MEMORY_DELAY_MS - 1);
    expect(engine.calls).toHaveLength(0);
    await settle();

    // The old copy is forgotten first, then the note as it is now is saved: one of each.
    expect(forgets()).toHaveLength(1);
    expect(forgets()[0]!.path).toContain("wnote-n1");
    expect(saves()).toHaveLength(1);
    const body = saves()[0]!.body!;
    expect(body.user_chat).toBe(true);
    expect(body).not.toHaveProperty("space");
    expect(body).not.toHaveProperty("cwd");
    expect(body.conv_id).toBe("wnote-n1");
    const [message] = body.messages as Array<{ role: string; content: string; client_msg_id: string }>;
    expect(message!.role).toBe("user");
    expect(message!.content).toBe("Note: Groceries\nTags: home\n\nmilk, eggs");
    expect(message!.client_msg_id).toBe("wnote-n1:v2500");
  });

  it("takes a deleted note out of memory, and drops its save still waiting", async () => {
    rememberNote(note());
    await forgetNote("n1");
    await settle();
    expect(saves()).toHaveLength(0);
    expect(forgets()).toHaveLength(1);
    expect(forgets()[0]!.path).toContain("wnote-n1");
  });

  it("saves an empty note as nothing, only forgetting what memory had", async () => {
    rememberNote(note({ title: "Untitled", body: "  ", tags: [] }));
    await settle();
    expect(saves()).toHaveLength(0);
    expect(forgets()).toHaveLength(1);
    expect(noteMemoryText({ title: "", body: "", tags: [] })).toBe("");
  });

  it("catches up on load: saves notes memory doesn't hold, skips ones it does, forgets deleted ones", async () => {
    rememberNote(note({ id: "kept", updatedAt: 5 }));
    rememberNote(note({ id: "gone", updatedAt: 6 }));
    await settle();
    engine.calls.length = 0;

    catchUpNotes([note({ id: "kept", updatedAt: 5 }), note({ id: "new", updatedAt: 7 })]);
    await settle();
    expect(saves().map((c) => c.body!.conv_id)).toEqual(["wnote-new"]);
    expect(forgets().map((c) => c.path.includes("wnote-gone") || c.path.includes("wnote-new"))).toEqual([true, true]);
    expect(engine.calls.some((c) => c.path.includes("wnote-kept"))).toBe(false);
  });

  it("says so when memory refuses, and saves the note again on the next load", async () => {
    engine.status = 500;
    rememberNote(note());
    await settle();
    expect(engine.notices).toHaveLength(1);
    expect(engine.notices[0]!.title).toBe("Couldn't save a note to chat memory");
    expect(engine.notices[0]!.detail).toContain("Groceries");

    engine.status = 200;
    engine.calls.length = 0;
    catchUpNotes([note()]);
    await settle();
    expect(saves()).toHaveLength(1);
  });

  it("is a forgotten note that was never saved, not an error (404)", async () => {
    engine.status = 404;
    await forgetNote("never");
    await settle();
    expect(engine.notices).toHaveLength(0);
  });
});

/** The saves of note turns (not the registry's own POSTs). */
const batches = () => engine.calls.filter((c) => c.method === "POST" && c.path === "/v1/memory/messages/batch");

describe("each note in its own place's memory", () => {
  it("made in a code session is saved to its project's memory, as the session's turns are", async () => {
    rememberNote(note({ sourceCwd: "D:/Projects/Edefyn" }));
    await settle();

    const resolve = engine.calls.find((c) => c.path.startsWith("/v1/memory/registry/resolve"))!;
    expect(resolve.path).toContain("cwd=D%3A%2FProjects%2FEdefyn");
    expect(batches()).toHaveLength(1);
    const body = batches()[0]!.body!;
    expect(body.space).toBe("edefyn-p1");
    expect(body).not.toHaveProperty("user_chat");
    expect(body.conv_id).toBe("wnote-n1--edefyn-p1");
    expect(engine.notices).toHaveLength(0);
  });

  it("made from the Chat tab is saved to its group's memory, and Personal to the owner's own chat", async () => {
    rememberNote(note({ id: "office", chatGroup: "ws-office", sourceCwd: "D:/Projects/Edefyn" }));
    rememberNote(note({ id: "mine", chatGroup: "ws-personal" }));
    await settle();

    const office = batches().find((c) => c.body!.conv_id === "wnote-office--office-m1")!.body!;
    expect(office.space).toBe("office-m1");
    expect(office).not.toHaveProperty("user_chat");
    const mine = batches().find((c) => c.body!.conv_id === "wnote-mine")!.body!;
    expect(mine.user_chat).toBe(true);
    expect(mine).not.toHaveProperty("space");
    // A group's note never asks which project a folder is in.
    expect(engine.calls.some((c) => c.path.startsWith("/v1/memory/registry/resolve"))).toBe(false);
  });

  it("in a group without memory yet registers the group first and keeps its id for the Chat window", async () => {
    engine.registered = "family-m1";
    rememberNote(note({ chatGroup: "ws-family" }));
    await settle();

    const registered = engine.calls.find((c) => c.path === "/v1/memory/registry/spaces")!;
    expect(registered.body).toEqual({ name: "Family", kind: "chat" });
    expect(batches()[0]!.body!.space).toBe("family-m1");
    expect(loadChatState().workspaces.find((w) => w.id === "ws-family")!.memoryId).toBe("family-m1");
  });

  it("moved to another place is saved there first, then forgotten where it was", async () => {
    rememberNote(note({ sourceCwd: "D:/Projects/Edefyn", updatedAt: 5 }));
    await settle();
    engine.calls.length = 0;

    // Moved to Office: a place change keeps `updatedAt` (Rust upsert_note).
    rememberNote(note({ sourceCwd: "D:/Projects/Edefyn", chatGroup: "ws-office", updatedAt: 5 }));
    await settle();

    const order = engine.calls
      .filter((c) => c.method !== "GET")
      .map((c) => `${c.method} ${c.method === "POST" ? c.body!.conv_id : c.path}`);
    expect(order).toEqual([
      "DELETE /v1/memory/conversations/wnote-n1--office-m1",
      "POST wnote-n1--office-m1",
      "DELETE /v1/memory/conversations/wnote-n1--edefyn-p1",
    ]);
  });

  it("catches up per place: a note saved to Personal before places moves to its project, a moved note follows", async () => {
    // As the map was kept before places: the note's updatedAt only, everything in Personal.
    localStorage.setItem("watchman.notes.inMemory", JSON.stringify({ old: 7, stays: 8, office: 9 }));
    const notes = [
      note({ id: "old", sourceCwd: "D:/Projects/Edefyn", updatedAt: 7 }),
      note({ id: "stays", updatedAt: 8 }),
      note({ id: "office", chatGroup: "ws-office", updatedAt: 9 }),
    ];
    catchUpNotes(notes);
    await settle();

    expect(batches().map((c) => [c.body!.conv_id, c.body!.space ?? "user_chat"])).toEqual([
      ["wnote-old--edefyn-p1", "edefyn-p1"],
      ["wnote-office--office-m1", "office-m1"],
    ]);
    expect(forgets().map((c) => c.path)).toContain("/v1/memory/user_chat/conversations/wnote-old");
    expect(forgets().map((c) => c.path)).toContain("/v1/memory/user_chat/conversations/wnote-office");
    expect(engine.calls.some((c) => c.path.includes("wnote-stays"))).toBe(false);

    // Caught up, nothing more to do; a group that was removed sends its note to Personal.
    engine.calls.length = 0;
    catchUpNotes(notes);
    await settle();
    expect(engine.calls).toHaveLength(0);
    const groups = loadChatState();
    localStorage.setItem(
      CHAT_STORE_KEY,
      JSON.stringify({ ...groups, workspaces: groups.workspaces.filter((w) => w.id !== "ws-office") }),
    );
    resetChatStateCache();
    engine.calls.length = 0;
    catchUpNotes(notes);
    await settle();
    expect(batches().map((c) => c.body!.conv_id)).toEqual(["wnote-office"]);
    expect(batches()[0]!.body!.user_chat).toBe(true);
    expect(forgets().map((c) => c.path)).toContain("/v1/memory/conversations/wnote-office--office-m1");
  });

  it("deleted, is forgotten in the memory it was saved to", async () => {
    rememberNote(note({ sourceCwd: "D:/Projects/Edefyn" }));
    await settle();
    engine.calls.length = 0;
    await forgetNote("n1");
    expect(forgets().map((c) => c.path)).toEqual(["/v1/memory/conversations/wnote-n1--edefyn-p1"]);
  });
});
