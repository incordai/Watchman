// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { ENGINE_API, ENGINE_ORIGIN } from "../../config/engineApi";
import { createBridge, type SocketLike } from "./bridge";
import { engineEventSource, engineFetch, NOTIFICATIONS_EVENT, OWNER_STREAM_EVENT } from "./engine";

const reply = (status: number, body: string, contentType = "application/json") => ({
  status,
  contentType,
  bodyBase64: btoa(body),
});

it("sends an engine request to the desktop and hands back its answer as a Response", async () => {
  const call = vi.fn(async () => reply(200, '{"rules":[]}'));
  const browser = vi.fn();
  const fetch = engineFetch(call, browser as unknown as typeof globalThis.fetch);
  const response = await fetch(`${ENGINE_ORIGIN}${ENGINE_API.rules.list}?x=1`);
  expect(call).toHaveBeenCalledWith("engine.request", {
    method: "GET",
    path: `${ENGINE_API.rules.list}?x=1`,
    contentType: undefined,
    bodyBase64: undefined,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ rules: [] });
  expect(browser).not.toHaveBeenCalled();
});

it("carries a body, and the engine's refusal comes back as its status", async () => {
  const call = vi.fn(async () => reply(409, '{"error":"taken"}'));
  const fetch = engineFetch(call, vi.fn() as unknown as typeof globalThis.fetch);
  const response = await fetch(`${ENGINE_ORIGIN}${ENGINE_API.registry.spaces}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Ops" }),
  });
  expect(call).toHaveBeenCalledWith("engine.request", {
    method: "POST",
    path: ENGINE_API.registry.spaces,
    contentType: "application/json",
    bodyBase64: btoa('{"name":"Ops"}'),
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "taken" });
});

it("leaves every other request to the browser, and fails as a network error with the reason", async () => {
  const browser = vi.fn(async () => new Response("ok"));
  const call = vi.fn(async () => {
    throw "engine.request changes something; this device was added with read access";
  });
  const fetch = engineFetch(call, browser as unknown as typeof globalThis.fetch);
  await fetch("https://example.com/a");
  expect(browser).toHaveBeenCalledOnce();
  expect(call).not.toHaveBeenCalled();
  await expect(
    fetch(`${ENGINE_ORIGIN}${ENGINE_API.rules.edit}`, { method: "POST", body: "{}" }),
  ).rejects.toThrow(/read access/);
});

it("stops waiting when the caller cancels, as the browser's fetch would", async () => {
  // The desktop never answers: only the caller's signal can end the wait.
  const call = vi.fn(() => new Promise<never>(() => {}));
  const fetch = engineFetch(call, vi.fn() as unknown as typeof globalThis.fetch);
  const controller = new AbortController();
  const pending = fetch(`${ENGINE_ORIGIN}${ENGINE_API.account.health}`, { signal: controller.signal });
  controller.abort(new Error("the memory engine didn't answer within 15 s"));
  await expect(pending).rejects.toThrow("didn't answer within 15 s");
  expect(call).toHaveBeenCalledOnce();
});

/** A socket that records what was sent and lets a test answer. */
function fakeSocket() {
  const sent: Record<string, unknown>[] = [];
  const socket: SocketLike & { sent: typeof sent; open(): void; reply(message: unknown): void } = {
    readyState: 0,
    sent,
    send: (data) => sent.push(JSON.parse(data)),
    close: () => socket.onclose?.({ code: 1000, reason: "" }),
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    open() {
      socket.readyState = 1;
      socket.onopen?.({});
    },
    reply(message) {
      socket.onmessage?.({ data: JSON.stringify(message) });
    },
  };
  return socket;
}

it("opens the owner console's stream from the desktop, by event name, until closed", async () => {
  const socket = fakeSocket();
  const bridge = createBridge({ connect: () => socket, token: "t" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  socket.open();
  const browserSource = vi.fn();
  const EventSourceHere = engineEventSource(
    {
      invoke: bridge.internals.invoke,
      transformCallback: (callback) => bridge.internals.transformCallback(callback),
      unregisterListener: bridge.eventInternals.unregisterListener,
    },
    browserSource as unknown as typeof EventSource,
  );
  const stream = new EventSourceHere(`${ENGINE_ORIGIN}${ENGINE_API.owner.stream}`);
  const pending = vi.fn();
  const opened = vi.fn();
  stream.addEventListener("pending", pending);
  stream.onopen = opened;
  expect(socket.sent).toEqual([
    { id: "w1", method: "events.subscribe", params: { topics: ["owner"] }, token: "t" },
  ]);
  socket.reply({ id: "w1", ok: true, result: { subscription: "s1" } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(opened).toHaveBeenCalledOnce();
  expect(stream.readyState).toBe(1);

  const event = { event: "pending", data: '{"n":1}', id: "4" };
  socket.reply({ subscription: "s1", seq: 1, topic: "owner", event: OWNER_STREAM_EVENT, payload: event });
  expect(pending).toHaveBeenCalledOnce();
  const delivered = pending.mock.calls[0][0] as MessageEvent;
  expect([delivered.data, delivered.lastEventId]).toEqual(['{"n":1}', "4"]);

  stream.close();
  socket.reply({ subscription: "s1", seq: 2, topic: "owner", event: OWNER_STREAM_EVENT, payload: event });
  expect(pending).toHaveBeenCalledOnce();
  expect(stream.readyState).toBe(2);
  // Any other stream is the browser's own.
  new EventSourceHere("https://example.com/feed");
  expect(browserSource).toHaveBeenCalledOnce();
});

it("opens the engine's notification bus from the desktop, not from the phone's own loopback", async () => {
  const socket = fakeSocket();
  const bridge = createBridge({ connect: () => socket, token: "t" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  socket.open();
  const browserSource = vi.fn();
  const EventSourceHere = engineEventSource(
    {
      invoke: bridge.internals.invoke,
      transformCallback: (callback) => bridge.internals.transformCallback(callback),
      unregisterListener: bridge.eventInternals.unregisterListener,
    },
    browserSource as unknown as typeof EventSource,
  );
  const bus = new EventSourceHere(`${ENGINE_ORIGIN}${ENGINE_API.owner.notifications}`);
  const notified = vi.fn();
  bus.addEventListener("notification", notified);
  expect(browserSource).not.toHaveBeenCalled();
  expect(socket.sent).toEqual([
    { id: "w1", method: "events.subscribe", params: { topics: ["notifications"] }, token: "t" },
  ]);
  socket.reply({ id: "w1", ok: true, result: { subscription: "s1" } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const note = { event: "notification", data: '{"kind":"proxy_reply","id":"n1"}', id: null };
  socket.reply({ subscription: "s1", seq: 1, topic: "notifications", event: NOTIFICATIONS_EVENT, payload: note });
  expect(notified).toHaveBeenCalledOnce();
  expect((notified.mock.calls[0][0] as MessageEvent).data).toBe('{"kind":"proxy_reply","id":"n1"}');
  bus.close();
  socket.reply({ subscription: "s1", seq: 2, topic: "notifications", event: NOTIFICATIONS_EVENT, payload: note });
  expect(notified).toHaveBeenCalledOnce();
});
