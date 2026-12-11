// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, record } from "../../memory/model/memoryEngine";

/*
 * ACTIVITY HEARTBEAT TIMEOUT (Settings › Agents › Heartbeat):
 * Controls Watchman's activity-aware stall detector (`inmem timeout --idle --retries --fallback-model`),
 * stored in the engine (`app/settings.rs` `HeartbeatTimeoutSettings`) so desktop GUI and headless CLI
 * (`inmem config get|set heartbeat_timeout`) share one source of truth.
 */

export interface HeartbeatTimeoutConfig {
  idleTimeoutSecs: number;
  extendSecs: number;
  retries: number;
  fallbackModel: string;
}

export const HEARTBEAT_TIMEOUT_DEFAULT: HeartbeatTimeoutConfig = {
  idleTimeoutSecs: 300,
  extendSecs: 300,
  retries: 1,
  fallbackModel: "",
};

export const HEARTBEAT_IDLE_CHOICES: readonly number[] = [60, 120, 180, 300, 600, 900];
export const HEARTBEAT_EXTEND_CHOICES: readonly number[] = [60, 180, 300, 600];
export const HEARTBEAT_RETRY_CHOICES: readonly number[] = [0, 1, 2, 3];

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
};

export function parseHeartbeatTimeout(body: unknown): HeartbeatTimeoutConfig {
  const root = record(body);
  const s = record(root.settings ?? root);
  return {
    idleTimeoutSecs: clampInt(s.idle_timeout_secs, HEARTBEAT_TIMEOUT_DEFAULT.idleTimeoutSecs, 30, 1800),
    extendSecs: clampInt(s.extend_secs, HEARTBEAT_TIMEOUT_DEFAULT.extendSecs, 30, 1800),
    retries: clampInt(s.retries, HEARTBEAT_TIMEOUT_DEFAULT.retries, 0, 5),
    fallbackModel: typeof s.fallback_model === "string" ? s.fallback_model.trim() : "",
  };
}

export async function fetchHeartbeatTimeout(): Promise<HeartbeatTimeoutConfig> {
  return parseHeartbeatTimeout(await engineJson(ENGINE_API.settings.heartbeatTimeout));
}

export async function saveHeartbeatTimeout(
  patch: Partial<HeartbeatTimeoutConfig>,
): Promise<HeartbeatTimeoutConfig> {
  const payload: Record<string, unknown> = {};
  if (patch.idleTimeoutSecs !== undefined) payload.idle_timeout_secs = patch.idleTimeoutSecs;
  if (patch.extendSecs !== undefined) payload.extend_secs = patch.extendSecs;
  if (patch.retries !== undefined) payload.retries = patch.retries;
  if (patch.fallbackModel !== undefined) payload.fallback_model = patch.fallbackModel.trim();
  return parseHeartbeatTimeout(await engineJson(ENGINE_API.settings.heartbeatTimeout, { json: payload }));
}

export function secondsLabel(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.round(seconds / 60);
  return mins === 1 ? "1 minute" : `${mins} minutes`;
}

export function retriesLabel(retries: number): string {
  if (retries <= 0) return "0 (no retry)";
  return `${retries} (${retries + 1} attempts)`;
}
