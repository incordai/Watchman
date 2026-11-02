// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "./notes";

/** Every request the engine got: method, path and body. Answered with `status` (200 unless set). */
const engine = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; path: string; body: Record<string, unknown> | null }>,
  status: 200,
  notices: [] as Array<{ key: string; title: string; detail: string }>,
}));

vi.mock("../memory/model/memoryEngine", async (importOriginal) => {
  const real = await importOriginal<typeof import("../memory/model/memoryEngine")>();
  return {
    ...real,
    fetchEngine: (path: string, init?: { method?: string; body?: string }) => {
      engine.calls.push({ method: init?.method ?? "GET", path, body: init?.body ? JSON.parse(init.body) : null });
      return Promise.resolve(new Response("{}", { status: engine.status }));
    },
  };
});
vi.mock("../notifications/model/errorNotices", () => ({
  reportError: (key: string, title: string, detail: string) => engine.notices.push({ key, title, detail }),
  clearError: () => undefined,
}));

const { catchUpNotes, forgetNote, NOTE_MEMORY_DELAY_MS, noteMemoryText, rememberNote } = await import("./noteMemory");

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
  localStorage.clear();
});
afterEach(async () => {
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  localStorage.clear();
});

describe("a note in the owner's chat memory (the owner, 2026-11-02)", () => {
  it("is saved to the personal chat, never a project, once typing pauses, as it is last", async () => {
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
