// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { ENGINE_API } from "../../../config/engineApi";
import { refreshCloudSignedIn, signInCloud } from "../../account/model/cloudAuth";
import { memoryServer } from "../../account/model/memoryServer";
import { MEMORY_ENGINE_ORIGIN } from "../../memory/model/memoryEngine";
import type { DeviceAccess } from "./phoneAccess";

/**
 * Phones away from home, as Settings › Phones & devices (`../ui/PhoneLinkCard.tsx`)
 * manages them. Two halves, both reached through commands in
 * `src-tauri/src/runtime/link_local.rs`:
 *  - the memory engine holds this computer's link to the relay and pairs
 *    phones under its account (`/v1/link/*`). The engine refuses those routes
 *    to anything that sends an Origin header, as the window's `fetch` does,
 *    so Watchman's own side calls them (`engine_link`);
 *  - Watchman decides what each paired phone may do on this computer
 *    (`src-tauri/src/runtime/link_devices.rs`).
 * A phone paired at the relay but not allowed here is refused by Watchman.
 * Sibling: `phoneAccess.ts`, phones on the same network with a device token.
 */

/** The pairing the engine minted: `url` carries the secrets in its fragment. */
export type Pairing = {
  url: string;
  account: string;
  code: string;
  engine_id: string;
  engine_name: string;
  /** Unix seconds. */
  expires_at: number;
};

/** A phone paired at the relay (`GET /v1/link/devices`). */
export type RelayPhone = {
  device_id: string;
  name: string;
  created_at: number;
  last_seen: number | null;
};

export type LinkStatus = {
  /** The engine holds a phone-link sign-in (it may still be connecting). */
  linked?: boolean;
  connected: boolean;
  account: string | null;
  engine_id: string | null;
  relay: string | null;
  last_error: string | null;
};

/** `link_local.rs` LinkLocalStatus: Watchman's side of the link. */
export type LocalLinkStatus = { connected: boolean; lastError: string | null };

/** `link_devices.rs` LinkDevice. */
export type AllowedPhone = { id: string; name: string; access: DeviceAccess; addedAt: number };

/** A paired phone with what it may do here; `access` null is not let in. */
export type LinkPhone = RelayPhone & { access: DeviceAccess | null };

export function startPairing(): Promise<Pairing> {
  return invoke<Pairing>("phone_link_pair_start");
}

export async function relayPhones(): Promise<RelayPhone[]> {
  const answer = await invoke<{ devices?: RelayPhone[] }>("phone_link_relay_devices");
  return Array.isArray(answer?.devices) ? answer.devices : [];
}

export function linkStatus(): Promise<LinkStatus> {
  return invoke<LinkStatus>("phone_link_engine_status");
}

/**
 * Signs the phone link in with this Watchman's Incord sign-in, opening the
 * browser sign-in first when there is none (`account/model/cloudAuth.ts`). The
 * shell hands the token to the engine's `/v1/link/account`
 * (`cloud_session.rs` cloud_link_engine), which links the phone link only: no
 * memory sync, connected within seconds, no restart. Resolves to the account's
 * email; rejects with the engine's or the sign-in's reason.
 */
export async function signInPhoneLink(): Promise<string> {
  if (!(await refreshCloudSignedIn())) await signInCloud();
  const answer = (await invoke("cloud_link_engine", {
    base: memoryServer().gateway,
    engine: MEMORY_ENGINE_ORIGIN,
    linkPath: ENGINE_API.link.account,
  })) as { linked?: unknown; email?: unknown; error?: unknown };
  if (answer?.linked !== true) {
    throw new Error(typeof answer?.error === "string" && answer.error ? answer.error : "The engine did not say it linked.");
  }
  return typeof answer.email === "string" ? answer.email : "";
}

/** Signs the phone link out: no phone reaches this computer until the next sign-in. */
export function signOutPhoneLink(): Promise<unknown> {
  return invoke("phone_link_sign_out");
}

export function localLinkStatus(): Promise<LocalLinkStatus> {
  return invoke<LocalLinkStatus>("phone_link_status");
}

export function allowedPhones(): Promise<AllowedPhone[]> {
  return invoke<AllowedPhone[]>("phone_link_devices");
}

export function allowPhone(id: string, name: string, access: DeviceAccess): Promise<AllowedPhone> {
  return invoke<AllowedPhone>("phone_link_allow", { id, name, access });
}

/** Forgets the phone here, then unpairs it at the relay (`link_local.rs` phone_link_remove). */
export function removePhone(id: string): Promise<void> {
  return invoke<void>("phone_link_remove", { id });
}

/** The relay's phones, each with what this computer lets it do. */
export function mergePhones(relay: RelayPhone[], allowed: AllowedPhone[]): LinkPhone[] {
  return relay.map((phone) => ({
    ...phone,
    access: allowed.find((a) => a.id === phone.device_id)?.access ?? null,
  }));
}

/** The phone that paired while the code was shown: in `after`, not in `before`. */
export function newlyPaired(before: readonly RelayPhone[], after: readonly RelayPhone[]): RelayPhone | null {
  const known = new Set(before.map((p) => p.device_id));
  return after.find((p) => !known.has(p.device_id)) ?? null;
}
