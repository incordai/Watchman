import { afterEach, describe, expect, it, vi } from "vitest";
import { importLinkKey, open as openSealed, seal as sealRaw, type LinkKey } from "./seal";
import { RelayClient, type LinkChannel, type SocketLike } from "./relayClient";

const enc = new TextEncoder();
const dec = new TextDecoder();

/** A socket the test drives as the relay. */
class FakeSocket implements SocketLike {
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number, reason?: string) {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }
  // The relay's side.
  accept() {
    this.readyState = 1;
    this.onopen?.({});
  }
  frame(value: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
  drop(reason = "network", code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function setup() {
  const sockets: FakeSocket[] = [];
  const key = await importLinkKey(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const client = new RelayClient({
    url: "wss://relay.test/v1/link/u/acct/phone",
    deviceToken: "dev-token",
    connect: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    timing: { pingMs: 30_000, deadMs: 90_000, backoffMinMs: 1_000, backoffMaxMs: 30_000 },
    random: () => 1,
  });
  return { client, sockets, key };
}

/** The engine's reply to the phone: sealed `{v, sid, dir:"e2p", seq, ...}`. */
const engineSays = (key: LinkKey, sid: string, seq: number, message: Record<string, unknown>) =>
  sealRaw(key, enc.encode(JSON.stringify({ v: 1, sid, dir: "e2p", seq, ...message })));

const lastData = async (socket: FakeSocket, key: LinkKey) => {
  // Sealing is async WebCrypto: wait for the frame rather than for one tick.
  const frame = await vi.waitFor(() => {
    const found = [...socket.sent].reverse().find((f) => f.t === "data");
    if (!found) throw new Error("no data frame sent yet");
    return found;
  });
  return JSON.parse(dec.decode(await openSealed(key, String(frame.b))));
};

async function openSession() {
  const { client, sockets, key } = await setup();
  const socket = sockets[0]!;
  socket.accept();
  socket.frame({ t: "ready", engines: [{ id: "pc", kind: "desktop", name: "Home PC", online: true }] });
  const opened = client.open("pc", key);
  socket.frame({ t: "opened", sid: "s1" });
  const channel = await opened;
  return { client, sockets, socket, key, channel };
}

afterEach(() => vi.useRealTimers());

describe("the phone's relay socket", () => {
  it("signs in with the device token as its first frame, then lists the engines", async () => {
    const { client, sockets } = await setup();
    sockets[0]!.accept();
    expect(sockets[0]!.sent[0]).toEqual({ t: "auth", token: "dev-token" });
    sockets[0]!.frame({ t: "ready", device_id: "d1", engines: [{ id: "pc", kind: "desktop", name: "Home PC", online: true }] });
    expect(client.current).toEqual({ kind: "ready", deviceId: "d1", engines: [{ id: "pc", kind: "desktop", name: "Home PC", online: true }] });
  });

  it("carries a sealed request to the engine and resolves with its sealed answer", async () => {
    const { socket, key, channel } = await openSession();
    const answer = channel.request({ k: "req", target: "desktop", method: "notes.list", params: {} });
    await flush();
    const sent = await lastData(socket, key);
    expect([sent.sid, sent.dir, sent.seq, sent.method]).toEqual(["s1", "p2e", 1, "notes.list"]);
    socket.frame({ t: "data", sid: "s1", b: await engineSays(key, "s1", 1, { k: "res", id: sent.id, ok: true, result: ["n1"] }) });
    expect((await answer).result).toEqual(["n1"]);
  });

  it("ends the session on a replayed frame, fails what was waiting, and opens a fresh one", async () => {
    const { socket, key, channel } = await openSession();
    const first = await engineSays(key, "s1", 1, { k: "event", stream: "owner", event: "pending", payload: {} });
    socket.frame({ t: "data", sid: "s1", b: first });
    await flush();
    const waiting = channel.request({ k: "req", target: "desktop", method: "notes.list", params: {} });
    await flush();
    socket.frame({ t: "data", sid: "s1", b: first }); // the relay replays it
    await expect(waiting).rejects.toMatch(/replayed/);
    expect(socket.sent.at(-1)).toEqual({ t: "open", engine: "pc" });
  });

  it("reconnects after a drop, signs in again and reopens the engine by itself", async () => {
    vi.useFakeTimers();
    const { client, sockets } = await openSession();
    const channels: (LinkChannel | null)[] = [];
    client.onChannel((channel) => channels.push(channel));
    sockets[0]!.drop();
    expect(client.current.kind).toBe("offline");
    expect(channels).toEqual([null]);
    vi.advanceTimersByTime(1_000);
    const again = sockets[1]!;
    again.accept();
    expect(again.sent[0]).toEqual({ t: "auth", token: "dev-token" });
    again.frame({ t: "ready", engines: [] });
    expect(again.sent.at(-1)).toEqual({ t: "open", engine: "pc" });
    again.frame({ t: "opened", sid: "s2" });
    expect(channels.at(-1)?.sid).toBe("s2");
  });

  it("signs out when the device is revoked while connected (4403) and never reconnects", async () => {
    vi.useFakeTimers();
    const { client, sockets } = await openSession();
    sockets[0]!.drop("revoked", 4403);
    expect(client.current).toMatchObject({ kind: "signed-out", reason: expect.stringMatching(/removed/) });
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("signs out when the relay refuses the token at sign-in (4401)", async () => {
    vi.useFakeTimers();
    const { client, sockets } = await setup();
    sockets[0]!.accept();
    sockets[0]!.drop("unauthorized", 4401);
    expect(client.current).toMatchObject({ kind: "signed-out", reason: expect.stringMatching(/isn't paired/) });
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("reconnects after the relay closes it as idle (4408)", async () => {
    vi.useFakeTimers();
    const { sockets } = await openSession();
    sockets[0]!.drop("idle", 4408);
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);
  });

  it("waits the longest backoff after being refused for too many connections (4429)", async () => {
    vi.useFakeTimers();
    const { sockets } = await openSession();
    sockets[0]!.drop("too many connections", 4429);
    vi.advanceTimersByTime(29_999);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
  });

  it("answers the relay's ping", async () => {
    const { socket } = await openSession();
    socket.frame({ t: "ping" });
    expect(socket.sent.at(-1)).toEqual({ t: "pong" });
  });

  it("opens a fresh session when the relay says this one closed", async () => {
    const { client, socket } = await openSession();
    const channels: (LinkChannel | null)[] = [];
    client.onChannel((channel) => channels.push(channel));
    socket.frame({ t: "error", code: "session_closed", sid: "s1" });
    expect(channels).toEqual([null]);
    expect(socket.sent.at(-1)).toEqual({ t: "open", engine: "pc" });
    socket.frame({ t: "opened", sid: "s2", engine: "pc" });
    expect(channels.at(-1)?.sid).toBe("s2");
  });

  it("fails an open the relay refuses, but not on an error about some frame", async () => {
    const { client, sockets, key } = await setup();
    sockets[0]!.accept();
    sockets[0]!.frame({ t: "ready", device_id: "d1", engines: [] });
    const opened = client.open("pc", key);
    sockets[0]!.frame({ t: "error", code: "rate_limited" });
    sockets[0]!.frame({ t: "error", code: "engine_offline", engine: "other" });
    sockets[0]!.frame({ t: "error", code: "engine_offline", engine: "pc" });
    await expect(opened).rejects.toMatch(/isn't connected/);
  });

  it("reopens the chosen engine when it comes back online", async () => {
    const { client, socket } = await openSession();
    const channels: (LinkChannel | null)[] = [];
    client.onChannel((channel) => channels.push(channel));
    socket.frame({ t: "engine", id: "pc", online: false });
    socket.frame({ t: "error", code: "session_closed", sid: "s1" });
    socket.frame({ t: "error", code: "engine_offline", engine: "pc" });
    socket.sent.length = 0;
    socket.frame({ t: "engine", id: "pc", online: true });
    expect(socket.sent).toEqual([{ t: "open", engine: "pc" }]);
    socket.frame({ t: "opened", sid: "s3", engine: "pc" });
    expect(channels.at(-1)?.sid).toBe("s3");
  });

  it("closes a link the relay has gone silent on for 90 seconds", async () => {
    vi.useFakeTimers();
    const { client, sockets } = await setup();
    sockets[0]!.accept();
    sockets[0]!.frame({ t: "ready", engines: [] });
    vi.advanceTimersByTime(30_000);
    expect(sockets[0]!.sent.at(-1)).toEqual({ t: "ping" });
    vi.advanceTimersByTime(90_000);
    expect(sockets[0]!.closedWith?.code).toBe(4000);
    expect(client.current.kind).not.toBe("signed-out");
  });
});
