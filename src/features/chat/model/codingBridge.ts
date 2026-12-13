// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * PURE-HTTP / LOCAL WORKSPACE CODING BRIDGE FOR UMA (0 MCP):
 * Gives the Personal Assistant ("Uma"), Chat, Proxy, and Auditor a unified live
 * view of every active coding station via shared Station RAM Memory
 * (`GET /v1/memory/intake/state`), live terminal feeds (`GET /v1/agents/live`),
 * Watchman's open coding sessions, and inter-agent messaging (`POST /v1/agents/message`).
 *
 * When Uma sends a task or change to a Watchman coding session, it routes through
 * `submitSession` — automatically using Smart Auto via Haru (steer vs queue) and
 * Haru Intake JSON so active coding work is NEVER aborted.
 */

import { engineJson } from "../../memory/model/memoryEngine";
import type { Session } from "../../sessions/model/session";
import { sessionDraftBlock } from "../../sessions/model/session";
import { loadWakeIdentity } from "../../voice/model/wakeWord";

export interface StationRamState {
  session_id: string;
  cwd: string;
  project: string;
  topic: string;
  compact_state: string;
  recent_files: string[];
  last_access_unix: number;
}

export interface LiveAgentItem {
  kind: string;
  text: string;
  at_ms?: number;
}

export interface LiveAgentSession {
  session: string;
  cwd: string;
  last_ms: number;
  items: LiveAgentItem[];
}

export interface LiveAgentPeer {
  session: string;
  idle_secs: number;
}

export interface CodingSessionSummary {
  id: string;
  title: string;
  cwd: string;
  project: string;
  harness: string;
  model: string;
  busy: boolean;
  queuedCount: number;
  hasDraft: boolean;
  lastUserPrompt: string;
  lastAssistantSnippet: string;
}

export interface CodingSessionTurn {
  role: "user" | "assistant";
  text: string;
}

export interface CodingSessionRead {
  id: string;
  title: string;
  cwd: string;
  project: string;
  busy: boolean;
  turns: CodingSessionTurn[];
}

export interface CodingBridgeHost {
  listSessions(): CodingSessionSummary[];
  readSession(id: string, limit?: number): Promise<CodingSessionRead | null>;
  sendToSession(
    id: string,
    prompt: string,
  ): Promise<{ ok: boolean; detail: string }>;
  draftToSession(
    id: string,
    prompt: string,
  ): Promise<{ ok: boolean; detail: string }>;
}

export interface LiveCodingSnapshot {
  text: string;
  sessions: CodingSessionSummary[];
  ramStates: StationRamState[];
  liveAgents: LiveAgentSession[];
}

export interface CodingDispatchResult {
  ok: boolean;
  mode: "sent" | "drafted" | "peer_sent" | "ambiguous" | "not_found" | "error";
  targetId?: string;
  targetName?: string;
  detail: string;
}

let activeBridgeHost: CodingBridgeHost | null = null;

export function registerCodingBridgeHost(host: CodingBridgeHost | null): void {
  activeBridgeHost = host;
}

export function getCodingBridgeHost(): CodingBridgeHost | null {
  return activeBridgeHost;
}

function projectNameFromCwd(cwd: string): string {
  const norm = cwd.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!norm) return "workspace";
  return norm.split("/").pop() || norm;
}

function lastTextByRole(session: Session, role: "user" | "assistant", maxChars: number): string {
  for (let i = session.blocks.length - 1; i >= 0; i -= 1) {
    const b = session.blocks[i]!;
    if (b.role !== role || b.draft) continue;
    const text = (b.text ?? "").replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, maxChars);
  }
  return "";
}

/** Build a compact summary list from Watchman's live open sessions array. */
export function summarizeOpenSessions(sessions: readonly Session[]): CodingSessionSummary[] {
  const out: CodingSessionSummary[] = [];
  for (const s of sessions) {
    if (s.orchestrationLeadId) continue;
    out.push({
      id: s.id,
      title: s.title || projectNameFromCwd(s.cwd),
      cwd: s.cwd,
      project: projectNameFromCwd(s.cwd),
      harness: s.harness,
      model: s.model,
      busy: !!s.busy,
      queuedCount: s.queuedMessages?.length ?? 0,
      hasDraft: !!sessionDraftBlock(s),
      lastUserPrompt: lastTextByRole(s, "user", 180),
      lastAssistantSnippet: lastTextByRole(s, "assistant", 200),
    });
  }
  return out;
}

/** Extract the last N user/assistant turns from a Session for Uma's `coding_read_session`. */
export function readSessionTurns(session: Session, limit = 6): CodingSessionRead {
  const cap = Math.max(1, Math.min(limit, 12));
  const turns: CodingSessionTurn[] = [];
  for (const b of session.blocks) {
    if (b.draft) continue;
    if (b.role !== "user" && b.role !== "assistant") continue;
    const text = (b.text ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    turns.push({ role: b.role, text: text.slice(0, 420) });
  }
  return {
    id: session.id,
    title: session.title || projectNameFromCwd(session.cwd),
    cwd: session.cwd,
    project: projectNameFromCwd(session.cwd),
    busy: !!session.busy,
    turns: turns.slice(-cap),
  };
}

/** `GET /v1/memory/intake/state` — read shared rolling Station RAM Memory across active stations. */
export async function fetchStationRamStates(
  filter: { sessionId?: string; cwd?: string } = {},
  signal?: AbortSignal,
): Promise<StationRamState[]> {
  const params = new URLSearchParams();
  if (filter.sessionId?.trim()) params.set("session_id", filter.sessionId.trim());
  if (filter.cwd?.trim()) params.set("cwd", filter.cwd.trim());
  const qs = params.toString();
  const path = qs ? `/v1/memory/intake/state?${qs}` : "/v1/memory/intake/state";
  try {
    const res = (await engineJson(path, {
      method: "GET",
      signal,
      timeoutMs: 1_500,
    })) as { ok?: boolean; sessions?: StationRamState[] } | null;
    return Array.isArray(res?.sessions) ? res.sessions : [];
  } catch {
    return [];
  }
}

/** `GET /v1/agents/live` — live feed of prompts/tools/replies across terminal & Watchman agents. */
export async function fetchLiveTerminalAgents(
  signal?: AbortSignal,
): Promise<LiveAgentSession[]> {
  try {
    const res = (await engineJson("/v1/agents/live", {
      method: "GET",
      signal,
      timeoutMs: 1_500,
    })) as { sessions?: LiveAgentSession[] } | null;
    return Array.isArray(res?.sessions) ? res.sessions : [];
  } catch {
    return [];
  }
}

/** `GET /v1/agents/peers` — live inter-agent messaging peers (same endpoint Proxy/Auditor use). */
export async function fetchLiveAgentPeers(
  cwd = "",
  signal?: AbortSignal,
): Promise<LiveAgentPeer[]> {
  const qs = cwd.trim() ? `?cwd=${encodeURIComponent(cwd.trim())}` : "";
  try {
    const res = (await engineJson(`/v1/agents/peers${qs}`, {
      method: "GET",
      signal,
      timeoutMs: 1_500,
    })) as { live?: LiveAgentPeer[] } | null;
    return Array.isArray(res?.live) ? res.live : [];
  } catch {
    return [];
  }
}

/**
 * `POST /v1/agents/live` — fire-and-forget live prompt/reply capture so Uma, Proxy, Auditor,
 * and mobile console always see coding-chat inputs & replies without bloating Personal DNA.
 */
export function emitCodingLiveEvent(
  session: string,
  cwd: string,
  kind: "prompt" | "reply",
  text: string,
): void {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 380);
  if (!session.trim() || !clean) return;
  void engineJson("/v1/agents/live", {
    method: "POST",
    json: { session: session.trim(), cwd: cwd.trim(), kind, text: clean },
    timeoutMs: 800,
  }).catch(() => undefined);
}

/** `POST /v1/agents/message` — send a direct note to an external live terminal agent peer. */
export async function sendAgentPeerMessage(
  to: string,
  text: string,
  cwd = "",
  from?: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean; detail: string }> {
  const sender = (from || loadWakeIdentity().name || "Uma").trim();
  try {
    const res = (await engineJson("/v1/agents/message", {
      method: "POST",
      json: {
        to: to.trim(),
        text: text.trim(),
        ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
        from: sender,
      },
      signal,
      timeoutMs: 3_000,
    })) as { sent_to?: unknown; live?: boolean } | null;
    return {
      ok: true,
      detail: `Delivered note to live agent peer ${to} (${res?.live === false ? "queued for next hook step" : "live"}).`,
    };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Destructive/high-risk commands that Uma should place in `coding_draft` (composer review)
 * instead of auto-executing directly on a coding session.
 */
const DESTRUCTIVE_CODING_RE =
  /\b(?:git\s+push\s+(?:--force|-f)\b|rm\s+-rf\b|drop\s+(?:table|database)\b|delete\s+(?:repo|repository|branch|production|prod)\b|reset\s+--hard\b|publish\s+(?:to\s+)?(?:npm|crates|prod|production|release)\b|deploy\s+to\s+(?:prod|production)\b)/i;

export function isDestructiveCodingInstruction(prompt: string): boolean {
  return DESTRUCTIVE_CODING_RE.test(prompt);
}

function matchTargetSession(
  sessions: readonly CodingSessionSummary[],
  target?: string,
  project?: string,
): { matched: CodingSessionSummary | null; ambiguous: CodingSessionSummary[] } {
  if (sessions.length === 0) return { matched: null, ambiguous: [] };
  const t = (target ?? "").trim().toLowerCase();
  const p = (project ?? "").trim().toLowerCase();

  if (t) {
    const exactId = sessions.find((s) => s.id.toLowerCase() === t);
    if (exactId) return { matched: exactId, ambiguous: [] };
    const byName = sessions.filter(
      (s) =>
        s.project.toLowerCase() === t ||
        s.title.toLowerCase().includes(t) ||
        s.cwd.toLowerCase().replace(/\\/g, "/").includes(t),
    );
    if (byName.length === 1) return { matched: byName[0]!, ambiguous: [] };
    if (byName.length > 1) {
      const busy = byName.filter((s) => s.busy);
      if (busy.length === 1) return { matched: busy[0]!, ambiguous: [] };
      return { matched: null, ambiguous: byName };
    }
  }

  if (p) {
    const byProject = sessions.filter(
      (s) =>
        s.project.toLowerCase() === p ||
        s.cwd.toLowerCase().replace(/\\/g, "/").includes(p) ||
        s.title.toLowerCase().includes(p),
    );
    if (byProject.length === 1) return { matched: byProject[0]!, ambiguous: [] };
    if (byProject.length > 1) {
      const busy = byProject.filter((s) => s.busy);
      if (busy.length === 1) return { matched: busy[0]!, ambiguous: [] };
      return { matched: null, ambiguous: byProject };
    }
  }

  // No explicit target specified:
  // - If only 1 open session -> unambiguous!
  // - If multiple sessions all in the same project -> pick the busy one if unique, else newest.
  // - If 2+ distinct projects are open -> ask the owner rather than sending to the wrong repo!
  if (sessions.length === 1) return { matched: sessions[0]!, ambiguous: [] };
  const distinctProjects = new Set(sessions.map((s) => s.project.toLowerCase()));
  if (distinctProjects.size === 1) {
    const busy = sessions.filter((s) => s.busy);
    return { matched: busy[0] ?? sessions[0]!, ambiguous: [] };
  }
  return { matched: null, ambiguous: [...sessions] };
}

/**
 * Send or draft a coding instruction from Uma to an open Watchman coding session
 * (routed through Smart Auto queue/steer so active work is never aborted) or to a
 * live external terminal CLI peer via `POST /v1/agents/message`.
 */
export async function dispatchCodingMessageFromUma(args: {
  target?: string;
  project?: string;
  prompt: string;
  forceDraft?: boolean;
  fromName?: string;
  signal?: AbortSignal;
}): Promise<CodingDispatchResult> {
  const prompt = args.prompt.trim();
  if (!prompt) {
    return { ok: false, mode: "error", detail: "coding_send requires a non-empty prompt." };
  }
  const sender = (args.fromName || loadWakeIdentity().name || "Uma").trim();
  const taggedPrompt = `[From ${sender}]: ${prompt}`;
  const destructive = isDestructiveCodingInstruction(prompt);
  const shouldDraft = args.forceDraft === true || destructive;

  const host = activeBridgeHost;
  const openSessions = host ? host.listSessions() : [];
  const { matched, ambiguous } = matchTargetSession(openSessions, args.target, args.project);

  if (ambiguous.length > 1) {
    const names = [...new Set(ambiguous.map((s) => `${s.project} (${s.title})`))].slice(0, 5);
    return {
      ok: false,
      mode: "ambiguous",
      detail: `Multiple coding stations are active (${names.join(", ")}). Ask the owner which project/session to send this to.`,
    };
  }

  if (matched && host) {
    if (shouldDraft) {
      const drafted = await host.draftToSession(matched.id, taggedPrompt);
      return {
        ok: drafted.ok,
        mode: drafted.ok ? "drafted" : "error",
        targetId: matched.id,
        targetName: `${matched.project} — ${matched.title}`,
        detail: drafted.ok
          ? destructive
            ? `Saved as a draft in ${matched.project} (${matched.title}) for owner review because the instruction looks high-impact/destructive.`
            : `Saved draft in ${matched.project} (${matched.title}) for owner review.`
          : drafted.detail,
      };
    }
    const sent = await host.sendToSession(matched.id, taggedPrompt);
    return {
      ok: sent.ok,
      mode: sent.ok ? "sent" : "error",
      targetId: matched.id,
      targetName: `${matched.project} — ${matched.title}`,
      detail: sent.ok
        ? matched.busy
          ? `Delivered to busy coding session ${matched.project} (${matched.title}) via Smart Auto queue/steer.`
          : `Sent to coding session ${matched.project} (${matched.title}).`
        : sent.detail,
    };
  }

  // Fallback: check live external terminal CLI agents via `POST /v1/agents/message` (like Proxy/Auditor).
  if (!shouldDraft) {
    const liveAgents = await fetchLiveTerminalAgents(args.signal);
    const want = (args.target || args.project || "").trim().toLowerCase();
    const matchingPeers = want
      ? liveAgents.filter(
          (a) =>
            a.session.toLowerCase() === want ||
            projectNameFromCwd(a.cwd).toLowerCase() === want ||
            a.cwd.toLowerCase().replace(/\\/g, "/").includes(want),
        )
      : liveAgents;
    if (matchingPeers.length === 1) {
      const peer = matchingPeers[0]!;
      const peerRes = await sendAgentPeerMessage(peer.session, taggedPrompt, peer.cwd, sender, args.signal);
      return {
        ok: peerRes.ok,
        mode: peerRes.ok ? "peer_sent" : "error",
        targetId: peer.session,
        targetName: projectNameFromCwd(peer.cwd),
        detail: peerRes.detail,
      };
    }
    if (matchingPeers.length > 1) {
      const names = [...new Set(matchingPeers.map((p) => `${projectNameFromCwd(p.cwd)} (${p.session})`))].slice(0, 5);
      return {
        ok: false,
        mode: "ambiguous",
        detail: `Multiple live terminal coding agents are running (${names.join(", ")}). Ask the owner which one to message.`,
      };
    }
  }

  return {
    ok: false,
    mode: "not_found",
    detail: "No matching open coding station or live terminal coding agent was found.",
  };
}

/**
 * Build a concise, bounded live snapshot of all coding stations from:
 * 1. Watchman open coding sessions (live busy/idle, queue depth, last user prompt)
 * 2. Shared Station RAM Memory (`GET /v1/memory/intake/state`)
 * 3. Live terminal agents (`GET /v1/agents/live`)
 */
export async function buildLiveCodingSnapshot(
  signal?: AbortSignal,
): Promise<LiveCodingSnapshot> {
  const sessions = activeBridgeHost ? activeBridgeHost.listSessions() : [];
  const [ramStates, liveAgents] = await Promise.all([
    fetchStationRamStates({}, signal),
    fetchLiveTerminalAgents(signal),
  ]);

  const ramBySession = new Map<string, StationRamState>();
  const ramByProject = new Map<string, StationRamState>();
  for (const r of ramStates) {
    if (r.session_id) ramBySession.set(r.session_id, r);
    if (r.project) ramByProject.set(r.project.toLowerCase(), r);
  }

  const lines: string[] = [];
  const coveredSessionIds = new Set<string>();

  for (const s of sessions.slice(0, 6)) {
    coveredSessionIds.add(s.id);
    const ram = ramBySession.get(s.id) ?? ramByProject.get(s.project.toLowerCase());
    const status = s.busy
      ? `BUSY${s.queuedCount > 0 ? ` (${s.queuedCount} queued)` : ""}`
      : s.hasDraft
        ? "IDLE (has draft)"
        : "IDLE";
    const topicPart = ram?.topic ? ` · topic: ${ram.topic}` : "";
    const statePart = ram?.compact_state
      ? ` · RAM state: ${ram.compact_state.slice(0, 180)}`
      : s.lastAssistantSnippet
        ? ` · latest: ${s.lastAssistantSnippet.slice(0, 160)}`
        : "";
    const promptPart = s.lastUserPrompt ? ` · last input: "${s.lastUserPrompt.slice(0, 140)}"` : "";
    const filesPart =
      ram && ram.recent_files.length > 0
        ? ` · files: ${ram.recent_files.slice(0, 3).join(", ")}`
        : "";
    lines.push(
      `- [${status}] ${s.project} ("${s.title}", id=${s.id}, ${s.harness}/${s.model})${topicPart}${promptPart}${statePart}${filesPart}`,
    );
  }

  // Add any live Station RAM entries not already represented by an open Watchman tab.
  for (const r of ramStates.slice(0, 6)) {
    if (r.session_id && coveredSessionIds.has(r.session_id)) continue;
    const filesPart = r.recent_files.length > 0 ? ` · files: ${r.recent_files.slice(0, 3).join(", ")}` : "";
    lines.push(
      `- [RAM] ${r.project || "station"} (id=${r.session_id || "cwd"}, topic=${r.topic || "active"}): ${r.compact_state.slice(0, 180)}${filesPart}`,
    );
  }

  // Add external live terminal CLI agents (Claude/Codex/Agy outside Watchman UI).
  for (const a of liveAgents.slice(0, 4)) {
    if (coveredSessionIds.has(a.session)) continue;
    const last = a.items[a.items.length - 1];
    const lastText = last ? `${last.kind}: ${last.text.slice(0, 140)}` : "active";
    lines.push(
      `- [TERMINAL] ${projectNameFromCwd(a.cwd)} (session=${a.session}): ${lastText}`,
    );
  }

  const text =
    lines.length > 0
      ? `Live Coding Stations & Shared Station RAM Memory (0 MCP, live right now):\n${lines.join("\n")}`
      : "Live Coding Stations & Shared Station RAM Memory: No active coding stations or terminal agents are running right now.";

  return { text, sessions, ramStates, liveAgents };
}
