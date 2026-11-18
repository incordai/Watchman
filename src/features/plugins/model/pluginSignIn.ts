// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "../../memory/model/memoryEngine";

/*
 * Plugin sign-in (Settings › Plugins, `ui/PluginSignIn.tsx`): the keys and
 * OAuth sign-ins of the plugin tool servers agents reach through the engine's
 * index (context7, greptile, github). The owner pastes a server's key once,
 * or signs in in the browser; the engine keeps it in its own store and
 * answers only whether it is set (engine `api/plugin_auth_api.rs`, routes
 * config/engineApi.ts `pluginAuth`). A key typed here is sent once and never
 * kept or read back.
 */

export type PluginKey = {
  /** The `${VAR}` the plugin's `.mcp.json` names. */
  name: string;
  set: boolean;
  /** Where the value comes from: the engine's store, its environment, or nowhere. */
  from: "engine" | "environment" | null;
};

export type PluginOAuth = {
  /** The server takes no key, so it may sign in with OAuth. */
  possible: boolean;
  signedIn: boolean;
  /** It refused a call asking for an OAuth sign-in. */
  needed: boolean;
  expiresAtMs: number | null;
  /** A browser sign-in is under way. */
  waiting: boolean;
  /** Why the last browser sign-in failed. */
  error: string | null;
};

export type PluginSignIn = {
  server: string;
  plugin: string;
  category: string;
  transport: "http" | "program";
  keys: PluginKey[];
  oauth: PluginOAuth;
  /** "needs sign-in: …" naming what is missing, or null. */
  signIn: string | null;
};

const text = (value: unknown) => (typeof value === "string" ? value : "");
const textOrNull = (value: unknown) => (typeof value === "string" && value ? value : null);

/** One server as the engine answers it; a value field, were one ever sent, is not read. */
export function parsePluginSignIn(value: unknown): PluginSignIn {
  const v = record(value);
  const oauth = record(v.oauth);
  return {
    server: text(v.server),
    plugin: text(v.plugin),
    category: text(v.category),
    transport: v.transport === "program" ? "program" : "http",
    keys: list(v.keys).map((k) => {
      const key = record(k);
      return {
        name: text(key.name),
        set: key.set === true,
        from: key.from === "engine" || key.from === "environment" ? key.from : null,
      };
    }),
    oauth: {
      possible: oauth.possible === true,
      signedIn: oauth.signed_in === true,
      needed: oauth.needed === true,
      expiresAtMs: typeof oauth.expires_at_ms === "number" ? oauth.expires_at_ms : null,
      waiting: oauth.waiting === true,
      error: textOrNull(oauth.error),
    },
    signIn: textOrNull(v.sign_in),
  };
}

export async function listPluginSignIns(): Promise<PluginSignIn[]> {
  const answer = record(await engineJson(ENGINE_API.pluginAuth.list));
  return list(answer.servers).map(parsePluginSignIn).filter((s) => s.server);
}

/** Keeps `value` as the key `name` for `server`; an empty value removes it. */
export async function savePluginKey(server: string, name: string, value: string): Promise<PluginSignIn> {
  const answer = record(await engineJson(ENGINE_API.pluginAuth.key, { json: { server, name, value } }));
  return parsePluginSignIn(answer.server);
}

/** Starts the browser sign-in: the address to open. */
export async function startPluginSignIn(server: string): Promise<string> {
  const url = text(record(await engineJson(ENGINE_API.pluginAuth.oauth, { json: { server } })).url);
  if (!url.startsWith("https://") && !url.startsWith("http://127.0.0.1")) {
    throw new Error("the engine gave no sign-in address");
  }
  return url;
}

export async function signOutPlugin(server: string): Promise<PluginSignIn> {
  const answer = record(await engineJson(ENGINE_API.pluginAuth.signOut, { json: { server } }));
  return parsePluginSignIn(answer.server);
}

/** The short state a server's row shows. */
export function signInBadge(entry: PluginSignIn): { label: string; ok: boolean } {
  if (entry.oauth.waiting) return { label: "Signing in…", ok: false };
  if (entry.signIn) return { label: "Needs sign-in", ok: false };
  if (entry.oauth.signedIn) return { label: "Signed in", ok: true };
  if (entry.keys.length && entry.keys.every((k) => k.set)) return { label: "Key set", ok: true };
  return { label: "Ready", ok: true };
}

/** How a key's state reads: never its value. */
export function keyState(key: PluginKey): string {
  if (key.from === "engine") return "set";
  if (key.from === "environment") return "set (from the environment)";
  return "not set";
}
