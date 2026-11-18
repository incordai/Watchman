// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENGINE_API } from "../../config/engineApi";

const engineJson = vi.fn();
vi.mock("../../features/memory/model/memoryEngine", () => ({ engineJson: (...args: unknown[]) => engineJson(...args) }));

const { keyBytes, notificationPermission, renewPush, subscribePush } = await import("./phonePermissions");

/** The engine's key, URL-safe and unpadded as `vapid_public` is: bytes fb ff bf 01. */
const ENGINE_KEY = "-_-_AQ";
const ENGINE_BYTES = [0xfb, 0xff, 0xbf, 0x01];

/** A phone's push manager holding `held` (a subscription made with `heldKey`), or nothing. */
function fakePush(heldKey: number[] | null) {
  const made = { toJSON: () => ({ endpoint: "https://push.example/new", keys: { p256dh: "p", auth: "a" } }), options: {} };
  const held =
    heldKey === null
      ? null
      : {
          options: { applicationServerKey: new Uint8Array(heldKey).buffer },
          toJSON: () => ({ endpoint: "https://push.example/held", keys: { p256dh: "p", auth: "a" } }),
          unsubscribe: vi.fn(() => Promise.resolve(true)),
        };
  const pushManager = {
    getSubscription: vi.fn(() => Promise.resolve(held)),
    subscribe: vi.fn(() => Promise.resolve(made)),
  };
  return { pushManager, held };
}

function phone(pushManager: unknown, permission = "granted") {
  vi.stubGlobal("navigator", { userAgent: "Android", maxTouchPoints: 5, serviceWorker: { ready: Promise.resolve({ pushManager }) } });
  vi.stubGlobal("window", { Notification: {}, PushManager: {}, matchMedia: () => ({ matches: false }) });
  vi.stubGlobal("Notification", { permission });
}

beforeEach(() => {
  engineJson.mockReset();
  engineJson.mockImplementation((path: string) =>
    Promise.resolve(path === ENGINE_API.owner.meta ? { vapid_public: ENGINE_KEY } : { ok: true }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("keyBytes", () => {
  it("reads URL-safe base64 with or without its padding", () => {
    expect([...keyBytes(ENGINE_KEY)]).toEqual(ENGINE_BYTES);
    expect([...keyBytes("AQI")]).toEqual([1, 2]);
    expect([...keyBytes("AQI=")]).toEqual([1, 2]);
  });
});

describe("subscribePush", () => {
  it("subscribes a phone with no subscription and records it with the engine", async () => {
    const { pushManager } = fakePush(null);
    phone(pushManager);
    await subscribePush();
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
    const options = pushManager.subscribe.mock.calls[0]?.[0] as unknown as { userVisibleOnly: boolean; applicationServerKey: Uint8Array };
    expect(options.userVisibleOnly).toBe(true);
    expect([...options.applicationServerKey]).toEqual(ENGINE_BYTES);
    expect(engineJson).toHaveBeenLastCalledWith(ENGINE_API.owner.subscribe, {
      json: { endpoint: "https://push.example/new", keys: { p256dh: "p", auth: "a" } },
    });
  });

  it("replaces a subscription made with another engine's key", async () => {
    const { pushManager, held } = fakePush([9, 9, 9, 9]);
    phone(pushManager);
    await subscribePush();
    expect(held?.unsubscribe).toHaveBeenCalledTimes(1);
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
    expect(engineJson).toHaveBeenLastCalledWith(ENGINE_API.owner.subscribe, {
      json: expect.objectContaining({ endpoint: "https://push.example/new" }),
    });
  });

  it("keeps a subscription made with this engine's key, and records it again", async () => {
    const { pushManager, held } = fakePush(ENGINE_BYTES);
    phone(pushManager);
    await subscribePush();
    expect(held?.unsubscribe).not.toHaveBeenCalled();
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(engineJson).toHaveBeenLastCalledWith(ENGINE_API.owner.subscribe, {
      json: expect.objectContaining({ endpoint: "https://push.example/held" }),
    });
  });

  it("says so, and subscribes nothing, when the engine has no key", async () => {
    engineJson.mockResolvedValue({});
    const { pushManager } = fakePush(null);
    phone(pushManager);
    await expect(subscribePush()).rejects.toThrow("no notification key");
    expect(pushManager.subscribe).not.toHaveBeenCalled();
  });
});

describe("renewPush", () => {
  it("asks the engine nothing on a phone that hasn't allowed notifications", async () => {
    const { pushManager } = fakePush(null);
    phone(pushManager, "default");
    await renewPush();
    expect(engineJson).not.toHaveBeenCalled();
    expect(pushManager.subscribe).not.toHaveBeenCalled();
  });

  it("renews the subscription on a phone that has", async () => {
    const { pushManager } = fakePush(null);
    phone(pushManager, "granted");
    await renewPush();
    expect(engineJson).toHaveBeenCalledWith(ENGINE_API.owner.subscribe, expect.anything());
  });
});

describe("notificationPermission", () => {
  it("tells an iPhone in Safari to add the app to the Home Screen first", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)", maxTouchPoints: 5 });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    expect(notificationPermission()).toBe("install-first");
  });

  it("says a desktop browser without push can't do it", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (X11; Linux x86_64)", maxTouchPoints: 0 });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    expect(notificationPermission()).toBe("unsupported");
  });
});
