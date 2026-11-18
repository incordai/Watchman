// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { createBridge } from "../../platform/web/bridge";
import { LinkSocket } from "../../platform/link/linkSocket";
import { engineSays, phoneSent, setupRelay, type FakeSocket } from "../../platform/link/testing/fakeRelay";
import type { LinkKey } from "../../platform/link/seal";
import type { RelayClient } from "../../platform/link/relayClient";
import {
  listSessionsByProject,
  persistFingerprint,
  readSession,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import type { Session } from "../../features/sessions/model/session";
import {
  desktopCopyToShow,
  keyedCoalescer,
  readSessionChange,
  SESSIONS_CHANGED,
  watchDesktopSessions,
} from "./desktopSessions";

/*
 * The phone following the desktop's sessions over the real link path: the
 * relay client, the sealed session, `LinkSocket`, the web bridge and Tauri's
 * own `invoke` / `listen`, against a desktop that answers as
 * `runtime/link_local.rs` does — an event reaches the phone only on a topic it
 * subscribed to, and a subscription ends with its session.
 */

const PROJECT = "/work/app";

type Record_ = { id: string; cwd: string; title: string; updatedAt: number; blocks: { id: string; role: string; text: string }[] };

function record(id: string, title: string, texts: string[], updatedAt = 1): Record_ {
  return {
    id,
    cwd: PROJECT,
    title,
    updatedAt,
    blocks: texts.map((text, index) => ({ id: `${id}-b${index}`, role: index % 2 === 0 ? "user" : "assistant", text })),
  };
}

function summary(row: Record_): SessionSummary {
  return {
    id: row.id,
    cwd: row.cwd,
    harness: "claude",
    model: "default",
    runtimeMode: "supervised",
    title: row.title,
    createdAt: 1,
    updatedAt: row.updatedAt,
  };
}

function fullRecord(row: Record_) {
  return { ...summary(row), modelSettings: {}, blocks: row.blocks, createdAt: 1 };
}

/** Which runtime topic an event is on (`runtime/events.rs` TOPICS). */
const TOPIC_OF: Record<string, string> = { [SESSIONS_CHANGED]: "sessions" };

/** The desktop's end of one sealed session, answering as Watchman does over `/v1/link/local`. */
function desktopEnd(socket: FakeSocket, key: LinkKey, sid: string, rows: Map<string, Record_>) {
  let seq = 0;
  // Frames are sealed one after another, so they arrive numbered in order.
  let chain: Promise<unknown> = Promise.resolve();
  const say = (message: Record<string, unknown>) => {
    chain = chain.then(async () => {
      seq += 1;
      socket.frame({ t: "data", sid, b: await engineSays(key, sid, seq, message) });
    });
    return chain;
  };
  const answered = new Set<string>();
  const topics = new Set<string>();
  const asked: Record<string, unknown>[] = [];
  let stopped = false;

  const answer = (req: Record<string, unknown>): Record<string, unknown> => {
    const id = String(req.id);
    if (req.target === "engine") return { k: "res", id, status: 200, headers: {}, body: "[]", enc: "utf8" };
    const params = (req.params ?? {}) as Record<string, unknown>;
    switch (req.method) {
      case "events.subscribe":
        for (const topic of (params.topics as string[]) ?? []) topics.add(topic);
        return { k: "res", id, ok: true, result: { subscription: `sub-${id}`, topics: params.topics } };
      case "sessions.list":
        return { k: "res", id, ok: true, result: [...rows.values()].filter((r) => r.cwd === params.cwd).map(summary) };
      case "sessions.get": {
        const row = rows.get(String(params.sessionId));
        return row
          ? { k: "res", id, ok: true, result: fullRecord(row) }
          : { k: "res", id, ok: false, error: { code: "not_found", message: "no such session" } };
      }
      // What the phone reads a session with (`runtime/session_pages.rs`): a
      // session this small comes whole, nothing older left out.
      case "sessions.getTail": {
        const row = rows.get(String(params.sessionId));
        return row
          ? { k: "res", id, ok: true, result: { ...fullRecord(row), olderBlocks: 0 } }
          : { k: "res", id, ok: false, error: { code: "not_found", message: "no such session" } };
      }
      default:
        return { k: "res", id, ok: false, error: { code: "not_found", message: `no method ${String(req.method)}` } };
    }
  };

  void (async () => {
    while (!stopped) {
      for (const req of await phoneSent(socket, key, sid)) {
        const id = String(req.id);
        if (answered.has(id)) continue;
        answered.add(id);
        asked.push(req);
        await say(answer(req));
      }
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  })();

  return {
    asked,
    topics,
    /** As the hub publishes: only to a phone subscribed to the event's topic. */
    emit: async (event: string, payload: unknown) => {
      if (!topics.has(TOPIC_OF[event] ?? "")) return false;
      await say({ k: "event", stream: "desktop", sub: "sub", event, payload });
      return true;
    },
    stop: () => {
      stopped = true;
    },
  };
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.unstubAllGlobals();
});

/** A paired phone with the app's bridge in place, linked to a desktop holding `rows`. */
async function phoneLinkedTo(rows: Map<string, Record_>) {
  const { client, sockets, key } = await setupRelay();
  const socket = sockets[0]!;
  socket.accept();
  socket.frame({ t: "ready", device_id: "d1", engines: [{ id: "pc", kind: "desktop", name: "Home PC", online: true }] });
  const opened = client.open("pc", key);
  socket.frame({ t: "opened", sid: "s1", engine: "pc" });
  await opened;
  const desktop = desktopEnd(socket, key, "s1", rows);
  stops.push(desktop.stop, () => client.stop());
  const bridge = createBridge({ connect: () => new LinkSocket(client), token: "link" });
  // What `installLink.ts` does: Tauri's `invoke` and `listen` go through the bridge.
  vi.stubGlobal("window", {
    __TAURI_INTERNALS__: bridge.internals,
    __TAURI_EVENT_PLUGIN_INTERNALS__: bridge.eventInternals,
  });
  return { client, sockets, key, desktop };
}

/** The desktop comes back after the link dropped: a fresh relay socket and session `sid`. */
async function reconnect(client: RelayClient, sockets: FakeSocket[], key: LinkKey, sid: string, rows: Map<string, Record_>) {
  sockets[0]!.drop();
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  const again = sockets[1]!;
  again.accept();
  again.frame({ t: "ready", device_id: "d1", engines: [] });
  const desktop = desktopEnd(again, key, sid, rows);
  stops.push(desktop.stop);
  again.frame({ t: "opened", sid, engine: "pc" });
  expect(client.openChannel?.sid).toBe(sid);
  return desktop;
}

describe("the phone follows the desktop's sessions", () => {
  it("shows a chat started on the desktop without a reload", async () => {
    const rows = new Map([["a", record("a", "Older chat", ["hi"])]]);
    const { desktop } = await phoneLinkedTo(rows);
    // The phone's session list, as `App.tsx` refreshHistory keeps it.
    let shown = (await listSessionsByProject(PROJECT)).map((row) => row.id);
    expect(shown).toEqual(["a"]);
    stops.push(
      watchDesktopSessions({
        refreshList: async () => {
          shown = (await listSessionsByProject(PROJECT)).map((row) => row.id);
        },
        refreshProjects: async () => undefined,
        refreshOpen: async () => undefined,
      }),
    );
    // A new chat on the desktop: the window saves it and announces it
    // (`session_store.rs` CHANGED). Announced again until the phone shows it,
    // since the phone's subscription is still on its way when the first goes.
    rows.set("b", record("b", "Started on the desktop", ["build it"], 2));
    await vi.waitFor(async () => {
      await desktop.emit(SESSIONS_CHANGED, { sessionId: "b", cwd: PROJECT });
      expect(shown).toEqual(["a", "b"]);
    });
    // It heard because it asked to (`bridge.ts` EVENT_TOPICS).
    expect(desktop.topics.has("sessions")).toBe(true);
  });

  it("reads again what changed while the link was down, once it reconnects", async () => {
    const rows = new Map([["a", record("a", "Older chat", ["hi"])]]);
    const { client, sockets, key, desktop } = await phoneLinkedTo(rows);
    let shown = (await listSessionsByProject(PROJECT)).map((row) => row.id);
    stops.push(
      watchDesktopSessions({
        refreshList: async () => {
          shown = (await listSessionsByProject(PROJECT)).map((row) => row.id);
        },
        refreshProjects: async () => undefined,
        refreshOpen: async () => undefined,
      }),
    );
    await vi.waitFor(() => expect(desktop.topics.has("sessions")).toBe(true));
    desktop.stop();

    // Saved on the desktop while the phone could not hear it.
    rows.set("c", record("c", "While you were away", ["go"], 3));
    const back = await reconnect(client, sockets, key, "s2", rows);

    // The fresh session subscribes again, and the phone reads its list again.
    await vi.waitFor(() => expect(back.topics.has("sessions")).toBe(true));
    await vi.waitFor(() => expect(shown).toEqual(["a", "c"]));
  });

  it("shows the desktop's new turn in a session the phone has open", async () => {
    const rows = new Map([["a", record("a", "Open on both", ["first question", "first answer"])]]);
    const { desktop } = await phoneLinkedTo(rows);
    // Opened on the phone as `App.tsx` ensureOpenSession does: the saved copy, marked saved.
    let open = (await readSession("a"))!;
    const saved = new Map([["a", persistFingerprint(open)]]);
    stops.push(
      watchDesktopSessions({
        refreshList: async () => undefined,
        refreshProjects: async () => undefined,
        refreshOpen: async (sessionId) => {
          if (sessionId !== "a") return;
          const before = open;
          const stored = await readSession("a");
          const next = desktopCopyToShow({ before, current: open, stored, savedFingerprint: saved.get("a"), saving: false });
          if (!next) return;
          saved.set("a", persistFingerprint(next));
          open = next;
        },
      }),
    );
    // The desktop's next turn in it, saved and announced.
    rows.set("a", record("a", "Open on both", ["first question", "first answer", "second question", "second answer"], 2));
    await vi.waitFor(async () => {
      await desktop.emit(SESSIONS_CHANGED, { sessionId: "a", cwd: PROJECT });
      expect(open.blocks.map((block) => block.text)).toEqual(["first question", "first answer", "second question", "second answer"]);
    });
  });
});

describe("which copy of an open session the phone shows", () => {
  const base = (): Session =>
    ({
      id: "a",
      cwd: PROJECT,
      harness: "claude",
      model: "default",
      modelSettings: {},
      runtimeMode: "supervised",
      title: "t",
      blocks: [{ id: "b0", role: "user", text: "hi" }],
      busy: false,
    }) as Session;
  const newer = (): Session => ({ ...base(), blocks: [...base().blocks, { id: "b1", role: "assistant", text: "hello" }] });

  it("takes the desktop's copy when the phone holds nothing of its own", () => {
    const phone = base();
    const stored = newer();
    expect(desktopCopyToShow({ before: phone, current: phone, stored, savedFingerprint: persistFingerprint(phone), saving: false })).toBe(stored);
  });

  it("keeps the phone's copy while the phone runs a turn in it", () => {
    const phone = { ...base(), busy: true };
    expect(desktopCopyToShow({ before: phone, current: phone, stored: newer(), savedFingerprint: persistFingerprint(phone), saving: false })).toBeNull();
  });

  it("keeps the phone's copy when it has changes not yet saved", () => {
    const phone = base();
    expect(desktopCopyToShow({ before: phone, current: phone, stored: newer(), savedFingerprint: "older", saving: false })).toBeNull();
    expect(desktopCopyToShow({ before: phone, current: phone, stored: newer(), savedFingerprint: persistFingerprint(phone), saving: true })).toBeNull();
  });

  it("keeps the phone's copy when it changed while the desktop's was read", () => {
    const phone = base();
    const changed = { ...base() };
    expect(desktopCopyToShow({ before: phone, current: changed, stored: newer(), savedFingerprint: persistFingerprint(changed), saving: false })).toBeNull();
  });

  it("does not swap in a copy that says nothing new", () => {
    const phone = base();
    expect(desktopCopyToShow({ before: phone, current: phone, stored: base(), savedFingerprint: persistFingerprint(phone), saving: false })).toBeNull();
  });
});

describe("reading the announcement", () => {
  it("reads the desktop's payload and treats the link's resync as everything", () => {
    expect(readSessionChange({ sessionId: "a", cwd: PROJECT })).toEqual({ sessionId: "a", cwd: PROJECT, resync: false });
    expect(readSessionChange({ sessionId: null, cwd: PROJECT })).toEqual({ sessionId: null, cwd: PROJECT, resync: false });
    expect(readSessionChange({ resync: true })).toEqual({ sessionId: null, cwd: null, resync: true });
    expect(readSessionChange(null)).toEqual({ sessionId: null, cwd: null, resync: true });
  });

  it("reads the running turns' tails after a resync's re-read, and only on a resync", async () => {
    const calls: string[] = [];
    let announce: ((payload: unknown) => void) | null = null;
    let finishOpen: () => void = () => undefined;
    const stop = watchDesktopSessions(
      {
        refreshList: async () => undefined,
        refreshProjects: async () => undefined,
        refreshOpen: (sessionId) =>
          new Promise<void>((resolve) => {
            calls.push(`open:${sessionId}`);
            finishOpen = resolve;
          }),
        refreshStreams: async () => {
          calls.push("streams");
        },
      },
      async (handler) => {
        announce = handler;
        return () => undefined;
      },
    );
    await vi.waitFor(() => expect(announce).not.toBeNull());
    // An ordinary change re-reads the session and nothing else.
    announce!({ sessionId: "a", cwd: PROJECT });
    await vi.waitFor(() => expect(calls).toEqual(["open:a"]));
    finishOpen();
    // A resync: the tails come only once the re-read, which replaces the copy, is done.
    announce!({ resync: true });
    await vi.waitFor(() => expect(calls).toEqual(["open:a", "open:null"]));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).not.toContain("streams");
    finishOpen();
    await vi.waitFor(() => expect(calls).toEqual(["open:a", "open:null", "streams"]));
    stop();
  });

  it("runs a burst of re-reads as one more after the one running, never two at once", async () => {
    const run = keyedCoalescer();
    let running = 0;
    let most = 0;
    let runs = 0;
    let release: () => void = () => undefined;
    const task = async () => {
      running += 1;
      most = Math.max(most, running);
      runs += 1;
      await new Promise<void>((resolve) => (release = resolve));
      running -= 1;
    };
    run("list", task);
    run("list", task);
    run("list", task);
    release();
    await vi.waitFor(() => expect(runs).toBe(2));
    release();
    await vi.waitFor(() => expect(running).toBe(0));
    expect(runs).toBe(2);
    expect(most).toBe(1);
  });
});
