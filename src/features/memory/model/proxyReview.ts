// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import type { HarnessId, RuntimeMode, ToolPreview } from "../../sessions/model/session";
import { engineJson, MEMORY_ENGINE_ORIGIN, record } from "./memoryEngine";

/*
 * AUTO, DECIDED BY THE INCORD PROXY. For the agent CLIs the Incord engine runs
 * as its own (Claude, Codex, Antigravity), Watchman's Auto mode sends every
 * permission request to the owner's proxy instead of the vendor's reviewer, and
 * answers the CLI with the proxy's verdict. The proxy is the only reviewer: it
 * decides alone, and a card reaches the owner only when the engine's own gate
 * escalates it (a PIN guard, a severity above the owner's ceiling, low
 * confidence, spent rounds, or the proxy not in Decide mode).
 *
 * The card is raised exactly as the engine's own forward-all hook raises one
 * (`pre_tool.rs`, source "forward"), so the proxy reviews it the same way.
 */

/** The CLIs whose Auto is decided by the Incord proxy; every other keeps its platform's own. */
export const PROXY_REVIEW_HARNESSES: readonly HarnessId[] = ["claude", "codex", "antigravity"];

export const usesProxyReview = (harness: HarnessId, runtimeMode: RuntimeMode) =>
  runtimeMode === "auto" && PROXY_REVIEW_HARNESSES.includes(harness);

/** The engine's source for a forwarded tool call: the one its proxy review loop picks up. */
const FORWARD_SOURCE = "forward";
/** The severity the engine's own forward-all hook gives a tool call. */
const FORWARD_SEVERITY = 3;
const DETAIL_LIMIT = 4000;

export interface ProxyVerdict {
  verb: string;
  note: string;
  reason: string;
  by: string;
}

/** What the CLI is told for a verdict; null leaves the request for the owner. */
export function verdictDecision(verb: string): "allow" | "deny" | null {
  if (verb === "approve") return "allow";
  if (verb === "dismiss" || verb === "change") return "deny";
  return null;
}

/** The card's detail: what the agent wants to run or change, as the proxy will read it. */
export function requestDetail(title: string, kind: string | undefined, preview?: ToolPreview): string {
  const parts = [title];
  if (kind) parts.push(`Kind: ${kind}`);
  if (preview?.path) parts.push(`Path: ${preview.path}`);
  if (preview?.query) parts.push(`Query: ${preview.query}`);
  if (preview?.title && preview.title !== title) parts.push(preview.title);
  if (preview?.lines?.length) {
    parts.push(
      preview.lines
        .map((line) => `${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`)
        .join("\n"),
    );
  }
  const detail = parts.join("\n");
  return detail.length > DETAIL_LIMIT ? `${detail.slice(0, DETAIL_LIMIT)}\n… (truncated)` : detail;
}

let consoleStream: EventSource | null = null;

/**
 * Keeps Watchman counted as an owner console. The engine declines a card when
 * nobody is watching its console (`owner.rs` post_owner_enqueue: no live stream
 * and no push device), and it counts an open `/v1/owner/stream` as watching —
 * so Watchman holds one open, once, from the first card it raises. The
 * EventSource reconnects on its own if the engine restarts.
 */
export function watchOwnerConsole() {
  if (consoleStream || typeof EventSource === "undefined") return;
  consoleStream = new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.stream}`);
}

/**
 * Raises the card. Returns its token, or null when the engine declines it —
 * it does so when no owner console is watching, and then the owner is asked
 * directly, never allowed by default. A card whose question Watchman shows
 * elsewhere (a session's permission prompt) is `own`: kept out of the toasts.
 */
export async function raiseProxyCard(input: {
  title: string;
  detail: string;
  project: string;
  own?: boolean;
}): Promise<string | null> {
  const raised = await raiseCard(input);
  return "token" in raised ? raised.token : null;
}

/** As `raiseProxyCard`, but a card the engine declines comes back with the engine's reason. */
export async function raiseCard(input: {
  title: string;
  detail: string;
  project: string;
  own?: boolean;
}): Promise<{ token: string } | { declined: string }> {
  const body = record(
    await engineJson(ENGINE_API.owner.enqueue, {
      json: {
        title: input.title,
        detail: input.detail,
        severity: FORWARD_SEVERITY,
        source: FORWARD_SOURCE,
        project: input.project,
      },
    }),
  );
  if (body.ok !== true || typeof body.token !== "string") {
    const said = [body.reason, body.result, body.error].find((v) => typeof v === "string" && v);
    return { declined: typeof said === "string" ? said : JSON.stringify(body).slice(0, 200) };
  }
  if (input.own !== false) ownCards.add(body.token);
  return { token: body.token };
}

/** Cards Watchman raised for its own sessions, whose prompt already shows in that session. */
const ownCards = new Set<string>();
export const raisedByWatchman = (token: string) => ownCards.has(token);

/** One long-poll for the card's verdict; null while it is still undecided. */
export async function awaitProxyVerdict(token: string, timeoutSecs = 55): Promise<ProxyVerdict | null> {
  // The engine holds the poll up to `timeoutSecs`; wait a little past it.
  const body = record(
    await engineJson(ENGINE_API.owner.wait(token, timeoutSecs), {
      timeoutMs: (timeoutSecs + 10) * 1000,
    }),
  );
  if (body.decided !== true) return null;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return { verb: text(body.verb), note: text(body.note), reason: text(body.reason), by: text(body.by) };
}

/** Records the owner's own answer on the card, so it does not stay open in the console. */
export const settleProxyCard = (token: string, decision: "allow" | "deny") =>
  engineJson(ENGINE_API.owner.decide, {
    json: { token, verb: decision === "allow" ? "approve" : "dismiss", note: "", pin: "" },
  });
