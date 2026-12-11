// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "./memoryEngine";

/* ── Guard: per-check enforcement of risky agent actions ─────────────────── */

export interface GuardCheck {
  key: string;
  title: string;
  desc: string;
  /** True = the terminal won't ask (allow-always); false = strict. */
  always: boolean;
}

export interface GuardState {
  checks: GuardCheck[];
  onceArmed: boolean;
  autopilot: boolean;
  /** True = hard guards stay enforced; interactive owner accept/reject popups & waits are skipped. */
  ownerApprovalOff: boolean;
  /** Number of identical silent guard blocks (1..=10, default 2) before Proxy/Owner steps in. */
  repeatBlockLimit: number;
  /** Number of Proxy revision rounds (1..=10, default 2) before escalating straight to Owner. */
  maxReviseRounds: number;
  /** Where the guard keeps its flag files, when the engine reports it. */
  dir: string | null;
}

function parseLimit(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(10, Math.round(raw)));
}

export function parseGuardState(rawBody: unknown): GuardState {
  const body = record(rawBody);
  const checks = list(body.rules).flatMap((raw) => {
    const r = record(raw);
    return typeof r.key === "string"
      ? [
          {
            key: r.key,
            title: typeof r.title === "string" ? r.title : r.key,
            desc: typeof r.desc === "string" ? r.desc : "",
            always: r.always === true,
          },
        ]
      : [];
  });
  return {
    checks,
    onceArmed: body.once_armed === true,
    autopilot: body.autopilot === true,
    ownerApprovalOff: body.owner_approval_off === true,
    repeatBlockLimit: parseLimit(body.repeat_block_limit, 2),
    maxReviseRounds: parseLimit(body.max_revise_rounds, 2),
    dir: typeof body.dir === "string" ? body.dir : null,
  };
}

export async function fetchGuardState(): Promise<GuardState> {
  return parseGuardState(await engineJson(ENGINE_API.guard.enforcement));
}

const setEnforcement = (json: Record<string, unknown>) =>
  engineJson(ENGINE_API.guard.enforcement, { json });

export const setGuardCheck = (key: string, always: boolean) =>
  setEnforcement({ key, always });
export const setAllGuardChecks = (always: boolean) => setEnforcement({ all: always });
export const armGuardOnce = () => setEnforcement({ once: true });
export const setAutopilot = (on: boolean) => setEnforcement({ autopilot: on });
export const setOwnerApprovalOff = (off: boolean) => setEnforcement({ owner_approval_off: off });
export const setGuardEscalationLimits = (limits: {
  repeatBlockLimit?: number;
  maxReviseRounds?: number;
}) =>
  setEnforcement({
    ...(limits.repeatBlockLimit !== undefined
      ? { repeat_block_limit: Math.max(1, Math.min(10, Math.round(limits.repeatBlockLimit))) }
      : {}),
    ...(limits.maxReviseRounds !== undefined
      ? { max_revise_rounds: Math.max(1, Math.min(10, Math.round(limits.maxReviseRounds))) }
      : {}),
  });

export interface ApprovedEditEntry {
  id: string;
  path: string;
  symbol?: string | null;
  gate: string;
  note: string;
  approved_by: string;
  created_ms: number;
}

export async function fetchApprovedEdits(cwd: string): Promise<ApprovedEditEntry[]> {
  if (!cwd.trim()) return [];
  const body = record(await engineJson(ENGINE_API.guard.approvals(cwd)));
  return list(body.entries).flatMap((raw) => {
    const r = record(raw);
    return typeof r.id === "string" && typeof r.path === "string"
      ? [
          {
            id: r.id,
            path: r.path,
            symbol: typeof r.symbol === "string" ? r.symbol : null,
            gate: typeof r.gate === "string" ? r.gate : "*",
            note: typeof r.note === "string" ? r.note : "",
            approved_by: typeof r.approved_by === "string" ? r.approved_by : "owner",
            created_ms: typeof r.created_ms === "number" ? r.created_ms : 0,
          },
        ]
      : [];
  });
}

export async function addApprovedEdit(params: {
  cwd: string;
  path: string;
  symbol?: string;
  gate?: string;
  note?: string;
}): Promise<unknown> {
  return engineJson(ENGINE_API.guard.approvals(), {
    method: "POST",
    json: params,
  });
}

export async function revokeApprovedEdit(cwd: string, id: string): Promise<unknown> {
  return engineJson(ENGINE_API.guard.approvals(), {
    method: "DELETE",
    json: { cwd, id },
  });
}

/* ── Rules: the working rules delivered to every agent ───────────────────── */

export interface RuleItem {
  /** The engine's own id for the rule; not a position in the list. */
  id: string;
  text: string;
}

export interface RuleTestResult {
  rules: string[];
  /** True when the engine could not rank and would send the complete set. */
  complete: boolean;
}

export async function fetchRules(): Promise<RuleItem[]> {
  return list(record(await engineJson(ENGINE_API.rules.list)).rules).flatMap(
    (raw) => {
      const r = record(raw);
      return typeof r.id === "string" && r.id && typeof r.text === "string"
        ? [{ id: r.id, text: r.text }]
        : [];
    },
  );
}

/** The engine names a rule by its `id` to change or remove it (`422 missing field id` otherwise). */
export const addRule = (text: string) => engineJson(ENGINE_API.rules.edit, { json: { text } });
export const editRule = (id: string, text: string) =>
  engineJson(ENGINE_API.rules.edit, { method: "PATCH", json: { id, text } });
export const deleteRule = (id: string) =>
  engineJson(ENGINE_API.rules.edit, { method: "DELETE", json: { id } });

/** Which rules would fire for a task or an action: the selection the hooks use. */
export async function testRules(
  query: string,
  action: string,
  topK = 3,
): Promise<RuleTestResult> {
  const body = record(
    await engineJson(ENGINE_API.rules.select(topK, action, query)),
  );
  return {
    rules: list(body.rules).filter((r): r is string => typeof r === "string"),
    complete: body.complete === true,
  };
}

/**
 * The guard's action catalog, in its own words. A rule pinned to one of these
 * arrives the moment that action is attempted, off the same classification that
 * gates the command.
 */
export const RULE_ACTIONS: { key: string; label: string }[] = [
  { key: "git_commit", label: "Git commit" },
  { key: "git_push", label: "Git push" },
  { key: "git_destructive", label: "Destructive git" },
  { key: "file_delete", label: "Delete files" },
  { key: "db_destructive", label: "Destructive database" },
  { key: "deploy", label: "Deploy / publish" },
  { key: "remote_transfer", label: "Remote transfer" },
  { key: "ssh_mutation", label: "Remote server (SSH)" },
  { key: "sudo", label: "Privileged (sudo)" },
  { key: "chmod", label: "World-writable chmod" },
  { key: "stage_data", label: "Stage data files" },
  { key: "shell_source_edit", label: "Edit source via the shell" },
  { key: "own_config_write", label: "Overwrite the owner's own settings" },
  { key: "package_install", label: "Install a dependency" },
  { key: "test_run", label: "Run the tests" },
  { key: "build_release", label: "Release build" },
];

const ALWAYS_TAG = "[always]";
const TAG_PATTERN = /\[always\]|\[on:[^\]]*\]/gi;

/** The delivery tags written into a rule's text. */
export function parseRuleTags(text: string): { always: boolean; actions: string[] } {
  const lower = text.toLowerCase();
  const on = lower.match(/\[on:([^\]]*)\]/);
  return {
    always: lower.includes(ALWAYS_TAG),
    actions: on
      ? on[1]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
  };
}

/** A rule's text with its delivery tags removed, for editing. */
export function ruleBody(text: string): string {
  return text.replace(TAG_PATTERN, "").trim();
}

/**
 * Write the tags back onto the rule, replacing any it had. They live in the
 * text itself so a rule stays one thing through sync, export and every agent.
 */
export function withRuleTags(text: string, always: boolean, actions: string[]): string {
  const body = ruleBody(text);
  const tags = [always ? ALWAYS_TAG : "", actions.length ? `[on: ${actions.join(", ")}]` : ""]
    .filter(Boolean)
    .join(" ");
  return tags ? `${body}\n${tags}` : body;
}

/** A short badge and heading for a rule card: its number and its title. */
export function ruleHeading(text: string): { badge: string; title: string } {
  const global = text.match(/GLOBAL RULE\s+(\d+)\s*[—:-]\s*(.+)/i);
  if (global) return { badge: global[1], title: global[2].split(/[:.]/)[0].trim() };
  const master = text.match(/MASTER RULE\s*[—:-]?\s*(.+)/i);
  if (master) return { badge: "★", title: master[1].split(/[:.]/)[0].trim() };
  const plain = text.replace(/^[a-z][a-z -]*:\s*/i, "").trim();
  return { badge: "•", title: plain.split(/[:.]/)[0].trim().slice(0, 48) };
}
