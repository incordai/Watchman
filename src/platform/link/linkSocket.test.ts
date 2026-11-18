// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { createBridge } from "../web/bridge";
import { engineFetch, OWNER_STREAM_EVENT } from "../web/engine";
import { ENGINE_ORIGIN } from "../../config/engineApi";
import { LinkSocket } from "./linkSocket";
import { engineSays, setupRelay, waitForSent, type FakeSocket } from "./testing/fakeRelay";
import type { LinkKey } from "./seal";

/** The engine's end of one session: answers what the phone sent, numbered in order. */
function engineEnd(socket: FakeSocket, key: LinkKey, sid: string) {
  let seq = 0;
  return {
    say: async (message: Record<string, unknown>) => {
      seq += 1;
      socket.frame({ t: "data", sid, b: await engineSays(key, sid, seq, message) });
    },
  };
}

async function linked() {
  const { client, sockets, key } = await setupRelay();
  const socket = sockets[0]!;
  socket.accept();
  socket.frame({ t: "ready", device_id: "d1", engines: [{ id: "pc", kind: "desktop", name: "Home PC", online: true }] });
  const opened = client.open("pc", key);
  socket.frame({ t: "opened", sid: "s1", engine: "pc" });
  await opened;
  const closed: string[] = [];
  const bridge = createBridge({
    connect: () => new LinkSocket(client),
    token: "unused-over-the-link",
    onClosed: (reason) => closed.push(reason),
  });
  return { client, sockets, socket, key, bridge, closed, engine: engineEnd(socket, key, "s1") };
}

describe("the web client over the phone link", () => {
  it("starts the engine's owner stream with a first request on the session", async () => {
    const { socket, key } = await linked();
    const [first] = await waitForSent(socket, key, "s1", 1);
    expect(first).toMatchObject({ k: "req", target: "engine", method: "GET", path: "/v1/owner/pending" });
  });

  it("carries a desktop command to the desktop and resolves with its answer", async () => {
    const { socket, key, bridge, engine } = await linked();
    const notes = bridge.internals.invoke("notes_list", {});
    const sent = await waitForSent(socket, key, "s1", 2);
    expect(sent[1]).toMatchObject({ k: "req", target: "desktop", method: "notes.list", params: {} });
    expect(JSON.stringify(sent[1])).not.toContain("unused-over-the-link");
    await engine.say({ k: "res", id: sent[1]!.id, ok: true, result: [{ id: "n1" }], target: "desktop" });
    await expect(notes).resolves.toEqual([{ id: "n1" }]);
  });

  it("rejects with the desktop's own message when it refuses", async () => {
    const { socket, key, bridge, engine } = await linked();
    const write = bridge.internals.invoke("notes_delete", { id: "n1" });
    const sent = await waitForSent(socket, key, "s1", 2);
    await engine.say({ k: "res", id: sent[1]!.id, ok: false, error: { code: "forbidden", message: "This device can only read." } });
    await expect(write).rejects.toBe("This device can only read.");
  });

  it("sends an engine fetch to the engine and gives back its response, put together from parts", async () => {
    const { socket, key, bridge, engine } = await linked();
    const fetchEngine = engineFetch(bridge.call, () => Promise.reject(new Error("not the engine")));
    const response = fetchEngine(`${ENGINE_ORIGIN}/v1/owner/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ choice: "allow" }),
    });
    const sent = await waitForSent(socket, key, "s1", 2);
    expect(sent[1]).toMatchObject({ k: "req", target: "engine", method: "POST", path: "/v1/owner/answer", headers: { "content-type": "application/json" }, enc: "b64" });
    expect(atob(String(sent[1]!.body))).toBe('{"choice":"allow"}');
    await engine.say({ k: "res", id: sent[1]!.id, part: 0, last: false, status: 200, headers: { "Content-Type": "application/json" }, body: '{"ok":', enc: "utf8" });
    await engine.say({ k: "res", id: sent[1]!.id, part: 1, last: true, body: btoa("true}"), enc: "b64" });
    const answer = await response;
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("application/json");
    await expect(answer.json()).resolves.toEqual({ ok: true });
  });

  it("hands the engine's owner events to the page as the owner stream", async () => {
    const { bridge, engine } = await linked();
    const seen: unknown[] = [];
    const handler = bridge.internals.transformCallback((data) => seen.push(data));
    await bridge.internals.invoke("plugin:event|listen", { event: OWNER_STREAM_EVENT, handler });
    const payload = { event: "pending", data: '{"id":"c1"}', id: "7" };
    await engine.say({ k: "event", stream: "owner", event: "pending", payload });
    await vi.waitFor(() => expect(seen).toEqual([{ event: OWNER_STREAM_EVENT, id: handler, payload }]));
  });

  it("asks the desktop for its topics again on the fresh session after a reconnect", async () => {
    const { client, sockets, socket, key, bridge, engine } = await linked();
    const handler = bridge.internals.transformCallback(() => undefined);
    const listening = bridge.internals.invoke("plugin:event|listen", { event: "pty-data", handler });
    const sent = await waitForSent(socket, key, "s1", 2);
    expect(sent[1]).toMatchObject({ target: "desktop", method: "events.subscribe", params: { topics: ["terminal"] } });
    await engine.say({ k: "res", id: sent[1]!.id, ok: true, result: { topics: ["terminal"] } });
    await listening;

    socket.drop();
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const again = sockets[1]!;
    again.accept();
    again.frame({ t: "ready", device_id: "d1", engines: [] });
    again.frame({ t: "opened", sid: "s2", engine: "pc" });
    expect(client.openChannel?.sid).toBe("s2");
    // The subscription is the session's first request, so it also starts the owner stream.
    const [first] = await waitForSent(again, key, "s2", 1);
    expect(first).toMatchObject({ seq: 1, target: "desktop", method: "events.subscribe", params: { topics: ["terminal"] } });
  });

  it("closes the bridge for good once the phone is signed out", async () => {
    const { socket, bridge, closed } = await linked();
    socket.drop("revoked", 4403);
    expect(closed).toEqual([expect.stringMatching(/removed from your account/)]);
    await expect(bridge.internals.invoke("notes_list", {})).rejects.toMatch(/removed from your account/);
  });
});
