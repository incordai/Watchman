// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/** Default loopback address where `insi errors serve` listens. */
export const INSI_ERRORS_ORIGIN = "http://127.0.0.1:9185";
const REQUEST_TIMEOUT_MS = 5_000;

export type ErrorIssueStatus = "open" | "resolved" | "ignored";
export type ErrorStatusFilter = ErrorIssueStatus | "all";

export interface InsiErrorProject {
  id: string;
  key: string;
  repo: string;
  name: string;
  createdAt: number;
}

export interface InsiErrorFrame {
  filename: string;
  function: string | null;
  lineno: number | null;
  colno: number | null;
  inApp: boolean;
}

export interface InsiErrorIssue {
  id: string;
  projectId: string;
  title: string;
  culprit: string;
  level: string;
  process: string;
  status: ErrorIssueStatus;
  count: number;
  firstSeen: number;
  lastSeen: number;
  paths: string[];
  message: string;
  release: string | null;
  frames: InsiErrorFrame[];
  breadcrumbs: string[];
}

export interface ProjectErrorsReply {
  project: InsiErrorProject | null;
  dsn: string | null;
  errors: InsiErrorIssue[];
}

export interface InsiErrorsServerStatus {
  running: boolean;
  origin: string;
  managed: boolean;
  insiFound: boolean;
  error: string | null;
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const num = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function parseProject(value: unknown): InsiErrorProject | null {
  const r = rec(value);
  const id = str(r.id);
  const key = str(r.key);
  if (!id || !key) return null;
  return {
    id,
    key,
    repo: str(r.repo),
    name: str(r.name) || id,
    createdAt: num(r.created_at),
  };
}

function parseFrame(value: unknown): InsiErrorFrame {
  const r = rec(value);
  return {
    filename: str(r.filename),
    function: typeof r.function === "string" ? r.function : null,
    lineno: typeof r.lineno === "number" ? r.lineno : null,
    colno: typeof r.colno === "number" ? r.colno : null,
    inApp: r.in_app !== false,
  };
}

function parseIssue(value: unknown): InsiErrorIssue | null {
  const r = rec(value);
  const id = str(r.id);
  const projectId = str(r.project_id);
  if (!id || !projectId) return null;
  const latest = rec(r.latest);
  const rawStatus = str(r.status, "open");
  const status: ErrorIssueStatus =
    rawStatus === "resolved" || rawStatus === "ignored" ? rawStatus : "open";
  return {
    id,
    projectId,
    title: str(r.title) || "Unnamed error",
    culprit: str(r.culprit),
    level: str(r.level, "error"),
    process: str(r.process, "app"),
    status,
    count: Math.max(1, num(r.count, 1)),
    firstSeen: num(r.first_seen),
    lastSeen: num(r.last_seen),
    paths: arr(r.paths).filter((p): p is string => typeof p === "string"),
    message: str(latest.message),
    release: typeof latest.release === "string" ? latest.release : null,
    frames: arr(latest.frames).map(parseFrame),
    breadcrumbs: arr(latest.breadcrumbs).filter((b): b is string => typeof b === "string"),
  };
}

/** Parse `GET /v1/errors?cwd=...` or `POST /v1/projects` JSON cleanly. */
export function parseErrorsReply(value: unknown): ProjectErrorsReply {
  const r = rec(value);
  return {
    project: parseProject(r.project),
    dsn: typeof r.dsn === "string" && r.dsn ? r.dsn : null,
    errors: arr(r.errors).map(parseIssue).filter((i): i is InsiErrorIssue => i !== null),
  };
}

async function errorServerJson(path: string, init?: RequestInit & { json?: unknown }): Promise<unknown> {
  const { json, ...rest } = init ?? {};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Insi error server timed out")), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${INSI_ERRORS_ORIGIN}${path}`, {
      ...rest,
      signal: controller.signal,
      ...(json === undefined
        ? {}
        : {
            method: rest.method ?? "POST",
            headers: { "content-type": "application/json", ...(rest.headers ?? {}) },
            body: JSON.stringify(json),
          }),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let msg = text.trim();
      try {
        const parsed = rec(JSON.parse(text));
        const err = str(parsed.error).trim();
        const guide = str(parsed.guide).trim();
        if (err && guide) msg = `${err} — ${guide}`;
        else if (err) msg = err;
        else if (guide) msg = guide;
      } catch {
        // Keep plain text message.
      }
      throw new Error(msg || `Insi error server answered ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function ensureInsiErrorsServer(): Promise<InsiErrorsServerStatus> {
  return invoke<InsiErrorsServerStatus>("insi_errors_ensure");
}

export async function fetchProjectErrors(
  cwd: string,
  status: ErrorStatusFilter = "open",
): Promise<ProjectErrorsReply> {
  const q = new URLSearchParams({ cwd, status });
  const raw = await errorServerJson(`/v1/errors?${q.toString()}`);
  return parseErrorsReply(raw);
}

export async function registerErrorProject(repo: string, name?: string): Promise<ProjectErrorsReply> {
  const raw = await errorServerJson("/v1/projects", {
    json: name ? { repo, name } : { repo },
  });
  return parseErrorsReply(raw);
}

export async function setErrorIssueStatus(
  issueId: string,
  projectId: string,
  action: "resolve" | "ignore" | "reopen",
): Promise<void> {
  await errorServerJson(`/v1/errors/${encodeURIComponent(issueId)}/${action}`, {
    json: { project_id: projectId },
  });
}
