// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/**
 * Phone access and the devices allowed to connect, as Settings › Phones &
 * devices (`../ui/PhonesPage.tsx`) manages them. The commands live in
 * `src-tauri/src/runtime/phone_access.rs`; the devices are the runtime's own
 * (`runtime/devices.rs`), which `watchman-cli call devices.*` also manages.
 */

/** `phone_access.rs` `Status`. */
export type PhoneAccessStatus = {
  enabled: boolean;
  port: number;
  /** Whether the port is open now. */
  listening: boolean;
  /** Why phone access isn't as saved, if it isn't. */
  error: string | null;
  /** Where a phone on this network opens Watchman. */
  urls: string[];
};

export type DeviceAccess = "read" | "full";

/** `devices.rs` `DeviceInfo`: never the token. */
export type Device = {
  id: string;
  name: string;
  createdAt: number;
  access: DeviceAccess;
};

export const MIN_PHONE_PORT = 1024;
export const MAX_PHONE_PORT = 65535;

export function validPhonePort(port: number): boolean {
  return Number.isInteger(port) && port >= MIN_PHONE_PORT && port <= MAX_PHONE_PORT;
}

export function phoneAccessStatus(): Promise<PhoneAccessStatus> {
  return invoke<PhoneAccessStatus>("phone_access_status");
}

export function setPhoneAccess(
  enabled: boolean,
  port: number,
): Promise<PhoneAccessStatus> {
  return invoke<PhoneAccessStatus>("phone_access_set", { enabled, port });
}

export function listDevices(): Promise<Device[]> {
  return invoke<Device[]>("phone_devices_list");
}

/** The token comes back this once; Watchman keeps only its hash. */
export function addDevice(
  name: string,
  access: DeviceAccess,
): Promise<{ device: Device; token: string }> {
  return invoke("phone_devices_add", { name, access });
}

/** Also closes the device's open connections. */
export function revokeDevice(id: string): Promise<boolean> {
  return invoke<boolean>("phone_devices_revoke", { id });
}
