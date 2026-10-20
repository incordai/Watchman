import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "./memoryEngine";
import { fetchProviders } from "./providerHooks";

/*
 * How Claude Code runs the engine's memory, rules and guard (engine
 * `claude_mod_api.rs`, route config/engineApi.ts `memory.claudeMod`): its
 * settings hooks, or the Incord mod. Only one runs: while the settings hooks
 * are in place the mod stands down, and switching to the mod takes them out.
 * The engine applies a switch at once and answers with the fresh status plus
 * one line per thing it changed. Shown in Settings › Providers
 * (settings/ui/SettingsView.tsx `ClaudeDeliverySetting`); defaulted to the mod
 * once by app/systemSetup.ts `runClaudeDeliveryDefault`. Claude Code is the
 * only provider with a choice: every other one reaches the engine through
 * hooks its setup wires. Whether an agent runs Incord at all is
 * ./providerHooks.ts; while Claude Code is off there, a switch here is refused.
 */

/** `hooks`: Claude Code's settings.json runs the engine (the default). `mod`: the Incord mod does. */
export type ClaudeDelivery = "hooks" | "mod";

export interface ClaudeModStatus {
  delivery: ClaudeDelivery;
  /** Where the mod's files live, and whether they are the ones this engine ships. */
  files: { dir: string; version: string | null; current: boolean };
  /** One per Claude profile: is the mod installed there, and is it this engine's version. */
  profiles: { profile: string; dir: string; installed: boolean; version: string | null; current: boolean }[];
}

export interface InstallStep {
  id: string;
  label: string;
  status: "ok" | "skipped" | "failed";
  detail: string;
}

const str = (value: unknown) => (typeof value === "string" ? value : "");
const version = (value: unknown) => (typeof value === "string" && value ? value : null);

/** The status; a delivery the engine does not name is read as the default, the settings hooks. */
export function parseClaudeMod(body: unknown): ClaudeModStatus {
  const raw = record(body);
  const files = record(raw.files);
  return {
    delivery: raw.delivery === "mod" ? "mod" : "hooks",
    files: { dir: str(files.dir), version: version(files.version), current: files.current === true },
    profiles: list(raw.profiles)
      .map(record)
      .filter((p) => str(p.dir))
      .map((p) => ({
        profile: str(p.profile) || str(p.dir),
        dir: str(p.dir),
        installed: p.installed === true,
        version: version(p.version),
        current: p.current === true,
      })),
  };
}

/** What a switch changed, line by line; a status the engine does not name is a failure, never a success. */
export function parseInstallSteps(body: unknown): InstallStep[] {
  return list(record(body).steps)
    .map(record)
    .map((s, index) => ({
      id: str(s.id) || `step-${index}`,
      label: str(s.label) || str(s.id),
      status: s.status === "ok" || s.status === "skipped" ? s.status : "failed",
      detail: str(s.detail),
    }));
}

export async function fetchClaudeMod(): Promise<ClaudeModStatus> {
  return parseClaudeMod(await engineJson(ENGINE_API.memory.claudeMod));
}

export type DeliveryChange = { ok: boolean; status: ClaudeModStatus; steps: InstallStep[] };

/** A switch worked only when the engine says so and no step failed (this one, or ./providerHooks.ts on/off). */
export function switchWorked(change: { ok: boolean; steps: InstallStep[] }): boolean {
  return change.ok && change.steps.every((step) => step.status !== "failed");
}

/**
 * Switches which one delivers; the engine's status after the change, and what
 * it did. The owner's choice is final: the one-time default below never runs
 * after it.
 */
export async function setClaudeDelivery(delivery: ClaudeDelivery): Promise<DeliveryChange> {
  const body = await engineJson(ENGINE_API.memory.claudeMod, { json: { delivery } });
  markDeliveryChosen();
  return { ok: record(body).ok === true, status: parseClaudeMod(body), steps: parseInstallSteps(body) };
}

/*
 * The mod is Watchman's default for Claude Code: it hands memory to the model
 * whole, where a settings hook's large answer reaches it only as a preview.
 * The engine itself keeps the hooks as its default (a managed Claude Code does
 * not run a user's mod, and without hooks it would have no guard), so
 * Watchman asks for the mod once, on the first launch that reaches the engine
 * (main.tsx, the main window). If the switch fails it stays on hooks, the
 * owner is told, and it is not tried again; the owner can switch either way
 * in Settings › Providers.
 */
const DEFAULTED_KEY = "watchman.claudeDeliveryDefaulted";

function markDeliveryChosen() {
  try {
    localStorage.setItem(DEFAULTED_KEY, String(Date.now()));
  } catch {
    // Storage unavailable: the default may be offered again next launch, and the engine answers it the same.
  }
}

function deliveryChosen(): boolean {
  try {
    return localStorage.getItem(DEFAULTED_KEY) != null;
  } catch {
    return true;
  }
}

/**
 * The owner turned Incord off for Claude Code (./providerHooks.ts), where the
 * engine refuses a delivery switch. An engine without the providers route
 * has no such choice, so a failed read is not "off"; an unreachable engine
 * fails the status read that follows instead.
 */
async function claudeTurnedOff(): Promise<boolean> {
  try {
    return (await fetchProviders()).some((p) => p.id === "claude" && !p.on);
  } catch {
    return false;
  }
}

/** What the one-time default came to. */
export type DefaultOutcome =
  /** Asked before, or chosen by the owner: nothing done. */
  | { kind: "settled" }
  /** Already on the mod. */
  | { kind: "already" }
  /** The owner turned Incord off for Claude Code: nothing done, asked again on a launch after it is on. */
  | { kind: "off" }
  | { kind: "switched"; change: DeliveryChange }
  /** The engine refused or a step failed: left on hooks, not tried again. */
  | { kind: "failed"; change: DeliveryChange | null; reason: string };

/**
 * Moves Claude Code to the mod, once. An engine that cannot be reached yet is
 * not an answer, so that launch decides nothing and the next one asks again.
 */
export async function defaultClaudeToMod(): Promise<DefaultOutcome> {
  if (deliveryChosen()) return { kind: "settled" };
  if (await claudeTurnedOff()) return { kind: "off" };
  const current = await fetchClaudeMod();
  if (current.delivery === "mod") {
    markDeliveryChosen();
    return { kind: "already" };
  }
  let change: DeliveryChange;
  try {
    change = await setClaudeDelivery("mod");
  } catch (reason) {
    markDeliveryChosen();
    return { kind: "failed", change: null, reason: reason instanceof Error ? reason.message : String(reason) };
  }
  if (switchWorked(change)) return { kind: "switched", change };
  const failedStep = change.steps.find((step) => step.status === "failed");
  return {
    kind: "failed",
    change,
    reason: failedStep ? `${failedStep.label}: ${failedStep.detail}` : "the engine did not apply it",
  };
}
