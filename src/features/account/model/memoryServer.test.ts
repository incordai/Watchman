// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLOUD_ORIGIN, CLOUD_WEB_ORIGIN } from "../../../config/engineApi";
import {
  chooseMemoryServer,
  INCORD_CLOUD,
  memoryServer,
  onMemoryServerChange,
  readMemoryServer,
  resetMemoryServerForTests,
  serverOrigin,
} from "./memoryServer";

const STORAGE_KEY = "watchman.memoryServer.v1";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

let store: Storage;

beforeEach(() => {
  store = memoryStorage();
  resetMemoryServerForTests();
});

describe("a server address", () => {
  it("is https, or plain http on this machine, and comes back as just its origin", () => {
    expect(serverOrigin(" https://memory.example.test/ ")).toEqual({ origin: "https://memory.example.test" });
    expect(serverOrigin("https://memory.example.test:8443")).toEqual({ origin: "https://memory.example.test:8443" });
    expect(serverOrigin("http://localhost:8787")).toEqual({ origin: "http://localhost:8787" });
    expect(serverOrigin("http://127.0.0.1:8787/")).toEqual({ origin: "http://127.0.0.1:8787" });
    expect(serverOrigin("http://[::1]:8787")).toEqual({ origin: "http://[::1]:8787" });
  });

  it("is refused as the shell's gateway_origin refuses it", () => {
    for (const bad of [
      "",
      "memory.example.test",
      "http://memory.example.test",
      "ftp://memory.example.test",
      "https://user:pw@memory.example.test",
      "https://memory.example.test/api",
      "https://memory.example.test/?x=1",
      "https://memory.example.test/#top",
      "javascript:alert(1)",
    ]) {
      expect(serverOrigin(bad), bad).toHaveProperty("problem");
    }
  });
});

describe("the chosen server", () => {
  it("is Incord Cloud, from the build's configuration, until another is chosen", () => {
    expect(readMemoryServer(store)).toEqual({ kind: "incord", gateway: CLOUD_ORIGIN, web: CLOUD_WEB_ORIGIN });
  });

  it("is kept, read back, and announced once when it changes", () => {
    const heard = vi.fn();
    const stop = onMemoryServerChange(heard);
    expect(chooseMemoryServer({ kind: "own", gateway: "https://memory.example.test/", web: "https://example.test" }, store)).toBeNull();
    const own = { kind: "own", gateway: "https://memory.example.test", web: "https://example.test" };
    expect(memoryServer()).toEqual(own);
    expect(readMemoryServer(store)).toEqual(own);
    expect(heard).toHaveBeenCalledTimes(1);

    // The same server again changes nothing and says nothing.
    chooseMemoryServer({ kind: "own", gateway: "https://memory.example.test", web: "https://example.test/" }, store);
    expect(heard).toHaveBeenCalledTimes(1);

    expect(chooseMemoryServer({ kind: "incord" }, store)).toBeNull();
    expect(memoryServer()).toBe(INCORD_CLOUD);
    expect(store.getItem(STORAGE_KEY)).toBeNull();
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it("saves nothing and keeps the server in use when an address is refused", () => {
    expect(chooseMemoryServer({ kind: "own", gateway: "http://memory.example.test" }, store)).toMatch(/https/);
    expect(chooseMemoryServer({ kind: "own", gateway: "https://memory.example.test", web: "https://example.test/x" }, store)).toMatch(
      /^Website:/,
    );
    expect(store.getItem(STORAGE_KEY)).toBeNull();
    expect(memoryServer()).toBe(INCORD_CLOUD);
  });

  it("falls back to Incord Cloud when what was stored is unreadable or unsafe", () => {
    for (const stored of [
      "not json",
      "null",
      '"own"',
      '{"kind":"own"}',
      '{"kind":"own","gateway":"http://memory.example.test"}',
      '{"kind":"other","gateway":"https://memory.example.test"}',
    ]) {
      store.setItem(STORAGE_KEY, stored);
      expect(readMemoryServer(store), stored).toBe(INCORD_CLOUD);
    }
    store.setItem(STORAGE_KEY, '{"kind":"own","gateway":"https://memory.example.test","web":"javascript:alert(1)"}');
    expect(readMemoryServer(store)).toEqual({ kind: "own", gateway: "https://memory.example.test", web: "" });
  });
});
