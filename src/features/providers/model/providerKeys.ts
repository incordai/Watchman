// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { appLog } from "../../../shared/appLog";

/*
 * API keys for provider CLIs, kept in the OS credential store by the Rust side
 * (`src-tauri/src/provider_keys.rs`) and handed only to the CLI that reads
 * them. The UI can save and remove a key, and learn whether one is set — it
 * never gets a saved key back.
 */

/**
 * The CLIs that take API keys here. Claude Code and Codex are left out on
 * purpose: an API key in their environment switches a subscription sign-in to
 * API billing.
 */
export const KEY_PROVIDERS = ["incode", "fx", "grok"] as const;
export type KeyProvider = (typeof KEY_PROVIDERS)[number];

export type ProviderKeyStatus = { name: string; set: boolean };

/** Which of the provider's key variables have a saved key (Incord Code's come from its admin.json). */
export const providerKeysStatus = (provider: KeyProvider) =>
  invoke<ProviderKeyStatus[]>("provider_keys_status", { provider });

export const saveProviderKey = (provider: KeyProvider, name: string, value: string) =>
  invoke<void>("provider_key_set", { provider, name, value });

const INCODE_SYNC_TRIES = 4;
const INCODE_SYNC_RETRY_MS = 30_000;

/**
 * Copy Incode's API keys into the memory engine once at start (`provider_keys.rs` `incode_keys_engine_sync`; the owner,
 * 2026-11-26: every job runs on Z.ai, OpenRouter, the Anthropic API or Manthan through Incode, with Watchman closed
 * too). Saving or removing a key copies it at once; this catches a change made while the engine was away. Retried
 * while the engine starts; the last failure is logged. Called by `app/App.tsx`, beside the research keys' sync.
 */
export function syncIncodeKeysAtStart(
  sync: () => Promise<void> = () => invoke<void>("incode_keys_engine_sync"),
  log: (what: string) => void = (what) => appLog("incode.keys", what),
  tries = INCODE_SYNC_TRIES,
): void {
  sync().catch((e: unknown) => {
    if (tries > 1) setTimeout(() => syncIncodeKeysAtStart(sync, log, tries - 1), INCODE_SYNC_RETRY_MS);
    else log(e instanceof Error ? e.message : String(e));
  });
}

export const removeProviderKey = (provider: KeyProvider, name: string) =>
  invoke<void>("provider_key_delete", { provider, name });
