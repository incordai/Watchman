// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { LinkKey } from "./seal";
import type { LinkEngineInfo, PairedPhone } from "./pairing";

/*
 * What a paired phone keeps between visits: its device token, the link key and
 * the engine it opens. The key is a non-extractable CryptoKey, which IndexedDB
 * stores by structured clone without ever exposing its bytes; localStorage
 * could only hold the raw key. One record per browser.
 *
 * Written by `web/install.ts` after `pairing.ts` pairPhone; read on every
 * visit; cleared when the relay says the device was revoked or never paired.
 * Sibling: the LAN client's token in `web/deviceToken.ts` (localStorage).
 */

export interface LinkStorage {
  load(): Promise<PairedPhone | null>;
  save(phone: PairedPhone): Promise<void>;
  clear(): Promise<void>;
}

const DB_NAME = "watchman-link";
const STORE = "phone";
const RECORD = "paired";
const VERSION = 1;

type Stored = {
  v: 1;
  account: string;
  deviceId: string;
  deviceToken: string;
  key: CryptoKey;
  keyId: Uint8Array;
  engine: string;
  engines: LinkEngineInfo[];
};

const asRequest = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

function openDb(factory: IDBFactory): Promise<IDBDatabase> {
  const request = factory.open(DB_NAME, VERSION);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
  };
  return asRequest(request);
}

async function withStore<T>(factory: IDBFactory, mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb(factory);
  try {
    const tx = db.transaction(STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    const result = await asRequest(use(tx.objectStore(STORE)));
    await done;
    return result;
  } finally {
    db.close();
  }
}

const fromStored = (raw: unknown): PairedPhone | null => {
  const s = raw as Partial<Stored> | undefined;
  if (!s || s.v !== 1 || !(s.key instanceof CryptoKey) || !(s.keyId instanceof Uint8Array)) return null;
  if (typeof s.account !== "string" || typeof s.deviceId !== "string" || typeof s.deviceToken !== "string" || typeof s.engine !== "string") return null;
  const link: LinkKey = { key: s.key, id: s.keyId };
  return { account: s.account, deviceId: s.deviceId, deviceToken: s.deviceToken, link, engine: s.engine, engines: Array.isArray(s.engines) ? s.engines : [] };
};

/** The browser's IndexedDB, or `factory` in its place. */
export function indexedDbStorage(factory: IDBFactory = indexedDB): LinkStorage {
  return {
    load: () => withStore(factory, "readonly", (store) => store.get(RECORD)).then(fromStored),
    save: async (phone) => {
      const record: Stored = {
        v: 1,
        account: phone.account,
        deviceId: phone.deviceId,
        deviceToken: phone.deviceToken,
        key: phone.link.key,
        keyId: phone.link.id,
        engine: phone.engine,
        engines: phone.engines,
      };
      await withStore(factory, "readwrite", (store) => store.put(record, RECORD));
    },
    clear: async () => {
      await withStore(factory, "readwrite", (store) => store.delete(RECORD));
    },
  };
}

/** Kept in memory only: for tests, and for a browser whose storage is blocked. */
export function memoryStorage(): LinkStorage {
  let kept: PairedPhone | null = null;
  return {
    load: async () => kept,
    save: async (phone) => {
      kept = phone;
    },
    clear: async () => {
      kept = null;
    },
  };
}
