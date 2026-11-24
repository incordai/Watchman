// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { isWebClient } from "../../../platform/web/mode";

/*
 * THE OWNER APP'S KEY, the one way the engine tells Watchman itself from an agent on this machine (engine
 * `api/baseline_api.rs` owner_app_calls): an agent's own call has the API key too, never this one. Sent on what only the
 * owner's app may do: an answer to a card (`ownerConsole.ts` decideCard), the owner's import (`ownerImport.ts`), and what
 * Watchman reports it did for an orchestration run (`orchEngine.ts` done).
 */

/** The header the owner app's key travels in (engine `api/baseline_api.rs` OWNER_KEY_HEADER). */
export const OWNER_KEY_HEADER = "x-incord-owner-key";

/** The owner app's key as a header. Rejects where the app cannot read it. */
export async function ownerAppKeyHeader(): Promise<Record<string, string>> {
  return { [OWNER_KEY_HEADER]: await invoke<string>("engine_owner_key") };
}

/**
 * [`ownerAppKeyHeader`], or none where the app has no key to read (a browser, or the phone, which answers over its paired
 * link): the engine then refuses what needs it, and says so.
 */
export async function ownerAppHeaders(): Promise<Record<string, string>> {
  if (isWebClient()) return {};
  try {
    return await ownerAppKeyHeader();
  } catch {
    return {};
  }
}
