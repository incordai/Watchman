// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { CLOUD_API } from "../../../config/engineApi";
import { CloudError, cloudCall } from "../../account/model/cloudAuth";
import type { DeviceAccess } from "./phoneAccess";
import type { Pairing } from "./phoneLink";

/**
 * The owner's cloud box: Watchman and its memory engine on a server, which a
 * phone pairs with like it pairs with this computer. Asked of the Incord
 * gateway with this computer's sign-in (`cloudAuth.ts` cloudCall; routes in
 * `CLOUD_API.cloudBox`). Shown by Settings › Phones & devices
 * (`../ui/CloudBoxCard.tsx`). Sibling: `phoneLink.ts`, pairing with this
 * computer's own engine.
 */

export type CloudBoxState = "none" | "creating" | "ready" | "failed";

export type CloudBox = {
  state: CloudBoxState;
  /** The gateway's words on the state, such as why a create failed. */
  detail: string;
  /** Unix seconds, when the state last changed. */
  updatedAt: number | null;
};

const STATES: readonly CloudBoxState[] = ["none", "creating", "ready", "failed"];

function parseBox(body: Record<string, unknown>): CloudBox {
  const state = STATES.find((s) => s === body.state);
  if (!state) throw new Error("Incord cloud sent a cloud box state Watchman doesn't know.");
  return {
    state,
    detail: typeof body.detail === "string" ? body.detail : "",
    updatedAt: typeof body.updated_at === "number" ? body.updated_at : null,
  };
}

function parsePairing(body: Record<string, unknown>): Pairing {
  const text = (key: string) => (typeof body[key] === "string" ? (body[key] as string) : "");
  const expires = body.expires_at;
  if (!text("url") || !text("code") || typeof expires !== "number") {
    throw new Error("Incord cloud's pairing was missing its link or code.");
  }
  return {
    url: text("url"),
    account: text("account"),
    code: text("code"),
    engine_id: text("engine_id"),
    engine_name: text("engine_name"),
    expires_at: expires,
  };
}

/** What the owner is told for each refusal the gateway documents. */
export function cloudBoxErrorText(reason: unknown): string {
  if (reason instanceof CloudError) {
    switch (reason.status) {
      case 402:
        return "A cloud box needs an Incord memory plan.";
      case 403:
        return "Sign in to your Incord account on this computer to manage your cloud box.";
      case 404:
        return "Cloud boxes aren't available on this Incord server.";
      case 409:
        return "Your cloud box isn't ready yet.";
      case 504:
        return "Your cloud box didn't answer in time. Try again.";
      default:
        return reason.message;
    }
  }
  return reason instanceof Error ? reason.message : String(reason);
}

export async function fetchCloudBox(): Promise<CloudBox> {
  return parseBox(await cloudCall(CLOUD_API.cloudBox.box));
}

/** Creates the box, or repairs a failed one. Safe to ask twice. */
export async function createCloudBox(): Promise<CloudBox> {
  const reply = await cloudCall(CLOUD_API.cloudBox.box, { method: "POST" });
  return parseBox({ detail: "", updated_at: null, ...reply });
}

/** A pairing for a phone, minted by the box's own engine. The url's fragment holds its key. */
export async function pairCloudBox(): Promise<Pairing> {
  return parsePairing(await cloudCall(CLOUD_API.cloudBox.pair, { method: "POST" }));
}

/** A phone paired with the box, and what the owner lets it do there; null is not let in yet. */
export type CloudBoxPhone = {
  deviceId: string;
  name: string;
  lastSeen: number | null;
  access: DeviceAccess | null;
};

const ACCESS: readonly DeviceAccess[] = ["full", "read"];

/**
 * The box's paired phones. A phone that scanned the box's code reaches its
 * agents only once the owner lets it in here (the gateway calls the box's
 * owner-only `link.phones.*`, `src-tauri/src/runtime/link_phones.rs`).
 */
export async function fetchCloudBoxPhones(): Promise<CloudBoxPhone[]> {
  const body = await cloudCall(CLOUD_API.cloudBox.devices);
  const devices = Array.isArray(body.devices) ? body.devices : [];
  return devices.flatMap((raw) => {
    const d = raw as Record<string, unknown>;
    if (typeof d.device_id !== "string" || !d.device_id) return [];
    return [
      {
        deviceId: d.device_id,
        name: typeof d.name === "string" && d.name ? d.name : "Phone",
        lastSeen: typeof d.last_seen === "number" ? d.last_seen : null,
        access: ACCESS.find((a) => a === d.access) ?? null,
      },
    ];
  });
}

/** Lets the paired phone in with `access`, or changes what it may do. */
export async function allowCloudBoxPhone(deviceId: string, access: DeviceAccess): Promise<void> {
  await cloudCall(CLOUD_API.cloudBox.allow(deviceId), { method: "POST", json: { access } });
}

/** Unpairs the phone from the box and stops it reaching it. */
export async function removeCloudBoxPhone(deviceId: string): Promise<void> {
  await cloudCall(CLOUD_API.cloudBox.device(deviceId), { method: "DELETE" });
}
