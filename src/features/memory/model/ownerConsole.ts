// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { ENGINE_API } from "../../../config/engineApi";
import { isWebClient } from "../../../platform/web/mode";
import { engineJson, list, record } from "./memoryEngine";
import { optionLook, type OptionVisual } from "../../sessions/model/questionVisuals";

/*
 * The Incord owner console, as the proxy chat reads it: the feed the owner and
 * the proxy talk in, the decision cards waiting on the owner, and the auditor's
 * findings. Shapes and routes follow the engine (`api/owner.rs`,
 * `api/owner_feed.rs`, `api/settings_api.rs`) and the Incord dashboard's
 * client (`incord-dashboard/src/api.ts`).
 */

const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * `owner_web.rs` `project_matches`, ported: a card or post belongs to the chosen
 * project when its project is the same path or name, or shares its last segment.
 */
export function projectMatches(selected: string, candidate: string): boolean {
  const key = (s: string) => s.replace(/\\/g, "/").trim().toLowerCase();
  const base = (s: string) => s.split("/").filter(Boolean).pop() ?? "";
  const want = key(selected);
  if (!want) return true;
  const have = key(candidate);
  if (!have) return false;
  return have === want || base(have) === want || base(have) === base(want);
}

/* ── Feed: the owner ↔ proxy conversation ─────────────────────────────────── */

export interface FeedPost {
  id: string;
  /** Unix seconds. */
  at: number;
  by: string;
  /** ask, prd, status, question, processing, proxy, idle… */
  kind: string;
  project: string;
  text: string;
  replyTo: string;
}

export function parseFeed(body: unknown): FeedPost[] {
  return list(record(body).posts).map((raw) => {
    const p = record(raw);
    return {
      id: str(p.id),
      at: num(p.at),
      by: str(p.by),
      kind: str(p.kind),
      project: str(p.project),
      text: str(p.text),
      replyTo: str(p.reply_to),
    };
  });
}

/** The project's conversation, oldest first, merged from every kind that carries it. */
export async function fetchProjectFeed(project: string): Promise<FeedPost[]> {
  const posts = parseFeed(await engineJson(ENGINE_API.owner.feed));
  return posts.filter((p) => projectMatches(project, p.project)).sort((a, b) => a.at - b.at);
}

/**
 * Sends the owner's message. `prd` is the belief conversation (PRD, roadmap,
 * the proxy's questions — answer one with its id as `replyTo`); `ask` is a
 * question about what the proxy did or will do. The proxy answers both.
 */
export const postToProxy = (text: string, project: string, kind: "ask" | "prd", replyTo = "") =>
  engineJson(ENGINE_API.owner.post, {
    json: { text, project, kind, by: "owner", reply_to: replyTo },
  });

/* ── Decision cards ───────────────────────────────────────────────────────── */

/**
 * One option of an agent's multiple-choice question (`owner_web.rs` `CardQuestion`), with the
 * picture its description's lines gave (`questionVisuals.ts` optionLook), drawn as a tile by
 * `DecisionCard.tsx`; the description no longer holds those lines.
 */
export interface CardOption extends OptionVisual {
  label: string;
  description: string;
}

/** A question the agent asked, with the choices it offered. */
export interface CardQuestion {
  question: string;
  /** A short name for the question, used to say which answer is which. */
  header: string;
  /** Any number of options may be picked; otherwise exactly one. */
  multiSelect: boolean;
  options: CardOption[];
}

/**
 * A decision waiting on the owner (`owner_web.rs` `StoredDecision`). `source`
 * names the kind (guard, standing, guard-advice, forward, continuation,
 * ship-gate, audit, agent, handoff); `questions` makes it a choice card.
 */
export interface OwnerCard {
  token: string;
  itemId: string;
  title: string;
  detail: string;
  severity: number;
  source: string;
  project: string;
  /** Unix seconds. */
  createdAt: number;
  /** Unix seconds; the engine refuses an answer after it. 0 when it did not say. */
  expiresAt: number;
  /**
   * Unix seconds until which the agent that raised it is still waiting for the
   * answer (the guard's or stop hook's wait); 0 when nobody waits on it. Null
   * from an engine that does not report it.
   */
  waitUntil: number | null;
  pinRequired: boolean;
  /** The proxy has looked at it (a card it is still reviewing is not yet the owner's). */
  proxyReviewed: boolean;
  /** The proxy's recommendation and reasoning, when it escalated the card. */
  proxyNote: string;
  /** How many times the proxy and the agent have gone back and forth on it. */
  round: number;
  /** owner, proxy or sync, once answered. */
  decidedBy: string;
  /** approve, dismiss, hold, info or change:<note>, once answered. */
  verb: string;
  questions: CardQuestion[];
  /**
   * The agent CLI's own session id (a Watchman session's `providerSessionId`)
   * for a guard or standing card; "" for every other kind or an older engine.
   */
  sessionId: string;
  /** The folder the agent ran in, verbatim; "" when the engine did not say. */
  cwd: string;
  /** Unix seconds; 0 until decided. */
  decidedAt: number;
  /** Unix seconds; 0 until an approval was handed to its agent. */
  deliveredAt: number;
  /** "watchman" or "prompt", once delivered. */
  deliveredBy: string;
  /**
   * An approved guard card's hand-over, on /history only: "awaiting" (armed
   * here and not yet handed over, the one state to act on), "delivered",
   * "spent" or "remote". "" elsewhere.
   */
  delivery: string;
}

function parseQuestion(raw: unknown): CardQuestion {
  const q = record(raw);
  return {
    question: str(q.question),
    header: str(q.header),
    multiSelect: q.multi_select === true,
    options: list(q.options)
      .map((o): CardOption => {
        const option = record(o);
        const label = str(option.label);
        const look = optionLook(label, str(option.description), option);
        return { label, description: look.description, ...look.visual };
      })
      .filter((o) => o.label !== ""),
  };
}

export function parseCard(raw: unknown): OwnerCard {
  const c = record(raw);
  return {
    token: str(c.token),
    itemId: str(c.item_id),
    title: str(c.title),
    detail: str(c.detail),
    severity: num(c.severity),
    source: str(c.source),
    project: str(c.project),
    createdAt: num(c.created_at),
    expiresAt: num(c.expires_at),
    waitUntil: typeof c.wait_until === "number" && Number.isFinite(c.wait_until) ? c.wait_until : null,
    pinRequired: c.pin_required === true,
    proxyReviewed: c.proxy_reviewed === true,
    proxyNote: str(c.proxy_note),
    round: num(c.round),
    decidedBy: str(c.decided_by),
    verb: str(c.verb),
    questions: list(c.questions)
      .map(parseQuestion)
      .filter((q) => q.question !== "" && q.options.length > 0),
    sessionId: str(c.session_id),
    cwd: str(c.cwd),
    decidedAt: num(c.decided_at),
    deliveredAt: num(c.delivered_at),
    deliveredBy: str(c.delivered_by),
    delivery: str(c.delivery),
  };
}

export async function fetchPendingCards(): Promise<OwnerCard[]> {
  return list(await engineJson(ENGINE_API.owner.pending)).map(parseCard);
}

/** The cards already decided, newest first (the engine keeps up to 200). */
export async function fetchDecidedCards(): Promise<OwnerCard[]> {
  return list(record(await engineJson(ENGINE_API.owner.history)).decided).map(parseCard);
}

/**
 * Takes a late approval's one delivery for Watchman. True only when the claim
 * was won: the caller resumes the agent then, and never otherwise. Any refusal
 * (`already_delivered` by the agent's own next prompt, `agent_still_waiting`,
 * `spent`, `not_local`, not an approved guard card) is false, since resuming
 * would deliver it twice or deliver nothing.
 */
export async function claimDelivery(token: string): Promise<boolean> {
  const body = record(
    await engineJson(ENGINE_API.owner.delivered, { json: { token, by: "watchman" } }),
  );
  return body.ok === true;
}

/**
 * The owner's answers (`owner_web.rs` `parse_web_verb`): approve or dismiss;
 * `info` asks the proxy to explain the card in its chat and leaves it open;
 * `change` carries the owner's own words (a revision, or the chosen options).
 */
export type CardVerb = "approve" | "dismiss" | "info" | "change";

/** What the engine's refusals mean, in the owner's words (`ReplyOutcome`). */
const REFUSALS: Record<string, string> = {
  pin_required: "This card needs your PIN.",
  Expired: "This card has expired; the agent will ask again if it still needs you.",
  AlreadyUsed: "This card was already answered.",
  UnknownToken: "This card no longer exists.",
  Unparseable: "That answer needs some words.",
  Unauthorized: "The engine did not accept this console's answer.",
};

/** Thrown when the engine refuses an answer, so the card can ask for the PIN. */
export class CardRefused extends Error {
  constructor(readonly result: string) {
    super(REFUSALS[result] ?? `The engine did not take the answer (${result || "unknown"}).`);
    this.name = "CardRefused";
  }
}

/**
 * Answers a card. The engine replies 200 with `ok:false` for a refusal (a PIN it
 * needs, a card already answered or expired), so that is thrown as `CardRefused`.
 */
export async function decideCard(token: string, verb: CardVerb, note = "", pin = "") {
  const body = record(
    await engineJson(ENGINE_API.owner.decide, { json: { token, verb, note, pin }, headers: await ownerAppHeaders() }),
  );
  if (body.ok !== true) throw new CardRefused(str(body.result));
}

/** The header the owner app's key travels in (engine `api/baseline_api.rs` OWNER_KEY_HEADER). */
const OWNER_KEY_HEADER = "x-incord-owner-key";

/**
 * THE OWNER IN PERSON (the engine's fourth review, 2026-11-24, A): the owner app's key on every answer the desktop sends, so
 * the engine takes it as the owner's own; the commit gates' cards are answered by nobody else (engine `api/owner.rs`
 * post_owner_decide). None where the app has no key to read (a browser, or the phone, which answers over its paired link).
 * Called by [`decideCard`].
 */
async function ownerAppHeaders(): Promise<Record<string, string>> {
  if (isWebClient()) return {};
  try {
    return { [OWNER_KEY_HEADER]: await invoke<string>("engine_owner_key") };
  } catch {
    return {};
  }
}

/* ── Auditor findings ─────────────────────────────────────────────────────── */

export interface FindingRound {
  author: string;
  text: string;
  at: number;
}

export interface Finding {
  id: string;
  file: string;
  symbol: string;
  category: string;
  severity: number;
  /** open, disputed, reaffirmed, approved, resolved, withdrawn, needs_human */
  status: string;
  rounds: FindingRound[];
  updatedAt: number;
}

export const OPEN_FINDING_STATUSES = ["open", "disputed", "reaffirmed", "approved", "needs_human"];

/** The tab a finding sits in on the Audit page (`ConsoleChat.tsx` AuditorChat). */
export type FindingTab = "open" | "needs" | "solved";

/**
 * Open ones are still argued, "needs" waits on the owner, solved ones (fixed or
 * withdrawn) are kept apart so they never mix with live work (the owner,
 * 2026-10-24: "separate solved issues in a tab, not mixed all together"). A
 * status this build does not know stays visible as open.
 */
export function findingTab(status: string): FindingTab {
  if (status === "needs_human") return "needs";
  if (status === "resolved" || status === "withdrawn") return "solved";
  return "open";
}

export function parseFindings(body: unknown): Finding[] {
  return list(record(body).findings).map((raw) => {
    const f = record(raw);
    return {
      id: str(f.id),
      file: str(f.file),
      symbol: str(f.symbol),
      category: str(f.category),
      severity: num(f.severity),
      status: str(f.status),
      rounds: list(f.rounds).map((r) => {
        const round = record(r);
        return { author: str(round.author), text: str(round.text), at: num(round.at) };
      }),
      updatedAt: num(f.updated_at),
    };
  });
}

/** The findings under one audited folder. */
export async function fetchFindings(folder: string): Promise<Finding[]> {
  return parseFindings(
    await engineJson(ENGINE_API.audit.findings(folder)),
  );
}

/**
 * The owner withdraws a finding. Nothing here applies one: the engine edits no project file (2026-11-16), the
 * project's coding agent is handed findings between its turns, and Insi tries fixes on its own runs.
 */
export const dismissFinding = async (id: string) => {
  const body = record(await engineJson(ENGINE_API.audit.dismissFinding(id), { json: {} }));
  if (body.ok === false) throw new Error("The engine did not dismiss the finding.");
  return str(body.status);
};

/**
 * Deletes the solved findings (resolved or withdrawn) under one folder and says
 * how many went; open ones and those waiting on the owner stay. Its own engine
 * route, never `findings/clear`: that one also drops needs-human findings, in
 * every project, and an engine too old for this route answers 404 rather than
 * reading the request as "clear everything".
 */
export async function clearSolvedFindings(folder: string): Promise<number> {
  const body = record(await engineJson(ENGINE_API.audit.clearSolved, { json: { cwd: folder } }));
  return num(body.cleared);
}
