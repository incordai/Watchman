// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/*
 * The memory engine Watchman ships and keeps running, as the desktop reports
 * it (`src-tauri/src/memory_engine/`): whether it is being prepared, started,
 * replaced or connected to the agents, and what went wrong along the way.
 * `memory_engine_status` reads it, `memory_engine_repair` runs the check
 * again, and every change arrives as the `memory-engine-status` event.
 * Shown in Settings › Account (`AccountPage.tsx`).
 */

/** `host.rs` `Stage`. */
export type EngineHostStage =
  | "idle"
  | "checking"
  | "external"
  | "replacing"
  | "preparing"
  | "starting"
  | "provisioning"
  | "ready"
  | "error";

/** One line of the engine's `setup --json`. */
export interface EngineSetupStep {
  step: string;
  label: string;
  status: string;
  detail: string;
}

/** `host.rs` `EngineStatus`. */
export interface EngineHostStatus {
  stage: EngineHostStage;
  message: string;
  origin: string;
  engine: string | null;
  logFile: string;
  supervised: boolean;
  problems: string[];
  output: string[];
  steps: EngineSetupStep[];
}

export const ENGINE_HOST_EVENT = "memory-engine-status";

const STAGES: readonly EngineHostStage[] = [
  "idle",
  "checking",
  "external",
  "replacing",
  "preparing",
  "starting",
  "provisioning",
  "ready",
  "error",
];

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const str = (value: unknown) => (typeof value === "string" ? value : "");

/** `value` as a status, or null when it is not one. */
export function parseEngineHostStatus(value: unknown): EngineHostStatus | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const stage = STAGES.find((s) => s === v.stage);
  if (!stage) return null;
  const steps = Array.isArray(v.steps)
    ? v.steps.flatMap((raw) => {
        if (!raw || typeof raw !== "object") return [];
        const s = raw as Record<string, unknown>;
        return typeof s.step === "string" && typeof s.status === "string"
          ? [{ step: s.step, label: str(s.label), status: s.status, detail: str(s.detail) }]
          : [];
      })
    : [];
  return {
    stage,
    message: str(v.message),
    origin: str(v.origin),
    engine: typeof v.engine === "string" ? v.engine : null,
    logFile: str(v.logFile),
    supervised: v.supervised === true,
    problems: strings(v.problems),
    output: strings(v.output),
    steps,
  };
}

/** The steps of the engine's setup that failed (app/systemSetup.ts `watchEngineSetup`, `AccountPage.tsx`). */
export function setupFailures(status: EngineHostStatus): EngineSetupStep[] {
  return status.steps.filter((s) => s.status === "failed");
}

/** How the stage reads in the card: its dot and its few words. */
export function describeEngineHost(status: EngineHostStatus): { tone: "ok" | "warn" | "bad" | "off"; label: string } {
  switch (status.stage) {
    case "ready":
      return status.problems.length
        ? { tone: "warn", label: "Running, with problems" }
        : { tone: "ok", label: "Running" };
    case "external":
      return { tone: "ok", label: "Using the engine already running" };
    case "error":
      return { tone: "bad", label: "Not running" };
    case "idle":
      return { tone: "off", label: "Not checked yet" };
    case "checking":
      return { tone: "off", label: "Checking…" };
    case "replacing":
      return { tone: "warn", label: "Replacing the running engine…" };
    case "preparing":
      return { tone: "warn", label: "Preparing…" };
    case "starting":
      return { tone: "warn", label: "Starting…" };
    case "provisioning":
      return { tone: "warn", label: "Connecting agents…" };
  }
}

/** Whether a pass is under way, so the card offers no second one. */
export const engineHostBusy = (status: EngineHostStatus) =>
  !["idle", "ready", "external", "error"].includes(status.stage);

export async function fetchEngineHostStatus(): Promise<EngineHostStatus | null> {
  return parseEngineHostStatus(await invoke("memory_engine_status"));
}

export async function repairEngineHost(): Promise<void> {
  await invoke("memory_engine_repair");
}

/** A pass that has finished, however it ended: the engine is as up as it will get. */
const settled = (status: EngineHostStatus) => status.stage !== "idle" && !engineHostBusy(status);

/**
 * Run `task` once Watchman's check of its engine has settled: at once when it
 * already has, else when its status first says so. The desktop may be
 * starting or replacing the engine as the window opens, and a read made in
 * those seconds fails although the engine is moments from answering; a
 * caller that reads the engine once at startup waits for this instead
 * (App.tsx: the sidebar's project list, the Orchestrator's recovery). Where
 * there is no such check (a phone, a desktop that answers nothing) `task`
 * runs at once, as it did before. Returns a function that cancels a task not
 * yet run.
 */
export function onceEngineSettled(task: () => void): () => void {
  let done = false;
  let unlisten: UnlistenFn | null = null;
  const run = () => {
    if (done) return;
    done = true;
    unlisten?.();
    task();
  };
  onEngineHostStatus((status) => {
    if (settled(status)) run();
  }).then(
    (stop) => {
      if (done) stop();
      else unlisten = stop;
    },
    () => run(),
  );
  fetchEngineHostStatus().then(
    (status) => {
      if (!status || settled(status)) run();
    },
    () => run(),
  );
  return () => {
    done = true;
    unlisten?.();
  };
}

export function onEngineHostStatus(handler: (status: EngineHostStatus) => void): Promise<UnlistenFn> {
  return listen<unknown>(ENGINE_HOST_EVENT, (event) => {
    const status = parseEngineHostStatus(event.payload);
    if (status) handler(status);
  });
}
