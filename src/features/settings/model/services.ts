// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { fetchEngineHealth } from "../../account/model/accountEngine";
import { webReaderAvailable } from "../../chat/model/webReader";
import { probeHarnessAvailability } from "../../../integrations/harness/core/availability";
import { isHarnessAvailable } from "../../../integrations/harness/core/availabilityState";

/*
 * SETTINGS › SERVICES (the owner, 2026-11-15): every Incord service, as the website
 * shows them (incord-website src/components/home/features.tsx, products.ts), each a box
 * linked up to Watchman, and only the ones Watchman is really connected to say so. A
 * service Watchman has no connection for yet is said to be not connected, never shown
 * as working.
 */

export type ServiceId = "inmem" | "incode" | "inbrowse" | "inagent" | "insi" | "inveda" | "inlang" | "manthan";

/** The checks Watchman has today, each answering whether that service is live on this machine. */
export type ServiceChecks = {
  /** The memory engine answers its health route. */
  engine: () => Promise<boolean>;
  /** Inbrowse, the bundled web reader, is on this machine. */
  webReader: () => Promise<boolean>;
  /** The Incode CLI is installed. */
  incode: () => Promise<boolean>;
  /** Inagent, the bundled Personal Assistant service, is running or present beside Watchman. */
  inagent: () => Promise<boolean>;
  /** Insi, the bundled intelligent loop & local error server, is running or present beside Watchman. */
  insi: () => Promise<boolean>;
};

export type Service = {
  id: ServiceId;
  name: string;
  tagline: string;
  /** The check that says it is connected; none where Watchman has no connection for it yet. */
  check?: keyof ServiceChecks;
  /** What "not connected" means for it, when it has a check. */
  whenDown?: string;
};

/** In the website's order. */
export const SERVICES: readonly Service[] = [
  { id: "inmem", name: "Inmem", tagline: "Agent memory", check: "engine", whenDown: "the memory engine is not answering" },
  { id: "incode", name: "Incode", tagline: "Coding harness", check: "incode", whenDown: "Incode is not installed" },
  { id: "inbrowse", name: "Inbrowse", tagline: "Headless browser", check: "webReader", whenDown: "Inbrowse is not on this machine" },
  { id: "inagent", name: "Inagent", tagline: "Agent harness", check: "inagent", whenDown: "Inagent is not on this machine" },
  { id: "insi", name: "Insi", tagline: "Intelligent loop", check: "insi", whenDown: "Insi is not on this machine" },
  { id: "inveda", name: "Inveda", tagline: "One-call facts" },
  { id: "inlang", name: "Inlang", tagline: "No-code UI" },
  { id: "manthan", name: "Manthan", tagline: "Smart model API" },
];

export type ServiceState = { connected: boolean; note: string };

/** Watchman's own checks, as the app runs them. */
export const LIVE_CHECKS: ServiceChecks = {
  engine: async () => (await fetchEngineHealth()).ok,
  webReader: async () => {
    try {
      const status = await invoke<{ running: boolean; inbrowseFound: boolean }>("inbrowse_status");
      if (status?.running || status?.inbrowseFound) return true;
    } catch {
      // Fall back to binary availability check when command is unavailable (e.g. web/tests).
    }
    return webReaderAvailable();
  },
  incode: async () => {
    await probeHarnessAvailability();
    return isHarnessAvailable("incode");
  },
  inagent: async () => {
    const status = await invoke<{ running: boolean; inagentFound: boolean }>("inagent_status");
    return Boolean(status?.running || status?.inagentFound);
  },
  insi: async () => {
    const status = await invoke<{ running: boolean; insiFound: boolean }>("insi_errors_status");
    return Boolean(status?.running || status?.insiFound);
  },
};

async function passes(check: () => Promise<boolean>): Promise<boolean> {
  try {
    return await check();
  } catch {
    // A check that cannot answer is not a connection.
    return false;
  }
}

/** Every service's state, its checks run side by side. */
export async function checkServices(checks: ServiceChecks): Promise<Record<ServiceId, ServiceState>> {
  const entries = await Promise.all(
    SERVICES.map(async (service): Promise<[ServiceId, ServiceState]> => {
      if (!service.check) return [service.id, { connected: false, note: "Not connected · not in Watchman yet" }];
      const connected = await passes(checks[service.check]);
      return [service.id, connected ? { connected, note: "Connected" } : { connected, note: `Not connected · ${service.whenDown}` }];
    }),
  );
  return Object.fromEntries(entries) as Record<ServiceId, ServiceState>;
}
