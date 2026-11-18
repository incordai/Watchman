// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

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

export const removeProviderKey = (provider: KeyProvider, name: string) =>
  invoke<void>("provider_key_delete", { provider, name });
