// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { CLOUD_ORIGIN, CLOUD_WEB_ORIGIN } from "../../../config/engineApi";

/*
 * Which server this machine's memory syncs to: Incord Cloud (a paid memory
 * plan), or a gateway the owner runs from the Incord server code. Chosen in
 * Settings › Account › Memory server and kept in this window's storage.
 *
 * The sign-in, every signed-in call and cloud sync all go to the chosen
 * gateway (`cloudAuth.ts`, `accountEngine.ts` startCloudSync). The shell binds
 * a session to the gateway that issued it (`cloud_session.rs`), so switching
 * reads as signed out until the owner signs in to the other server.
 */

export type MemoryServerKind = "incord" | "own";

export interface MemoryServer {
  kind: MemoryServerKind;
  /** The gateway's origin: sign-in, account and sync. */
  gateway: string;
  /** The server's website, where the browser lands after signing in; empty when it has none. */
  web: string;
}

const STORAGE_KEY = "watchman.memoryServer.v1";

/** Incord Cloud, from the build's configuration (`engineApi.ts`). */
export const INCORD_CLOUD: MemoryServer = { kind: "incord", gateway: CLOUD_ORIGIN, web: CLOUD_WEB_ORIGIN };

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * `text` as a server origin, or why it can't be one: https, or plain http on
 * this machine; scheme, host and port only. The same rule as the shell's
 * `cloud_session.rs` gateway_origin, so nothing saved here is refused there.
 */
export function serverOrigin(text: string): { origin: string } | { problem: string } {
  const trimmed = text.trim();
  if (!trimmed) return { problem: "Enter the server's address." };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { problem: "That is not an address. Start it with https://" };
  }
  const local = LOOPBACK.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return { problem: "The server must be an https address (plain http only on this machine)." };
  }
  if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    return { problem: "Enter just the scheme, host and port, e.g. https://memory.example.com" };
  }
  return { origin: url.origin };
}

function storageOrNull(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** What was saved, or Incord Cloud when nothing valid was. */
export function readMemoryServer(store: Storage | null = storageOrNull()): MemoryServer {
  let raw: unknown = null;
  try {
    raw = JSON.parse(store?.getItem(STORAGE_KEY) ?? "null");
  } catch {
    return INCORD_CLOUD;
  }
  if (!raw || typeof raw !== "object") return INCORD_CLOUD;
  const saved = raw as Record<string, unknown>;
  if (saved.kind !== "own" || typeof saved.gateway !== "string") return INCORD_CLOUD;
  const gateway = serverOrigin(saved.gateway);
  if (!("origin" in gateway)) return INCORD_CLOUD;
  const web = typeof saved.web === "string" && saved.web ? serverOrigin(saved.web) : null;
  return { kind: "own", gateway: gateway.origin, web: web && "origin" in web ? web.origin : "" };
}

let current: MemoryServer | null = null;
const listeners = new Set<() => void>();

/** The server in use; the same object until it changes. */
export function memoryServer(): MemoryServer {
  current ??= readMemoryServer();
  return current;
}

/** Called whenever the server changes. Returns the unsubscribe. */
export function onMemoryServerChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Switches to Incord Cloud, or to the owner's server at `gateway` (and its
 * website, optional). Returns why not when an address is refused; nothing is
 * saved then.
 */
export function chooseMemoryServer(
  choice: { kind: "incord" } | { kind: "own"; gateway: string; web?: string },
  store: Storage | null = storageOrNull(),
): string | null {
  let next: MemoryServer = INCORD_CLOUD;
  if (choice.kind === "own") {
    const gateway = serverOrigin(choice.gateway);
    if ("problem" in gateway) return gateway.problem;
    let web = "";
    if (choice.web?.trim()) {
      const site = serverOrigin(choice.web);
      if ("problem" in site) return `Website: ${site.problem}`;
      web = site.origin;
    }
    next = { kind: "own", gateway: gateway.origin, web };
  }
  try {
    if (next.kind === "incord") store?.removeItem(STORAGE_KEY);
    else store?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    return "The choice could not be saved on this machine.";
  }
  const before = memoryServer();
  current = next;
  if (before.kind !== next.kind || before.gateway !== next.gateway || before.web !== next.web) {
    for (const listener of listeners) listener();
  }
  return null;
}

/** Forgets the cached choice, so the next read comes from storage. For tests. */
export function resetMemoryServerForTests(): void {
  current = null;
}
