// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * UNIVERSAL PURE-HTTP PERSONAL TOOLS FOR EVERY CHAT MODEL:
 * Works identically across ALL Chat harnesses — direct API models (Z.AI, OpenAI,
 * Anthropic, Gemini, OpenRouter, etc.), Claude CLI, Codex CLI, Antigravity CLI,
 * and Local models — with ZERO MCP overhead.
 *
 * 1. Before the model runs: detects when the user asks about Email, Calendar,
 *    WhatsApp, or personal notifications/messages and fetches live local data
 *    directly over HTTP from `inagent` (`:9186`), `inmem` (`:9180`), and
 *    Watchman's native Apple Calendar bridge.
 * 2. After the model replies: executes any ```watchman``` HTTP action blocks
 *    (draft_reply, email_cleanup, sync_inbox) via `inagent` REST APIs and
 *    strips the fence cleanly from the displayed reply.
 */

import { invoke } from "@tauri-apps/api/core";
import { engineJson } from "../../memory/model/memoryEngine";
import {
  draftSocialAction,
  fetchSystemCalendarEvents,
  inagentHttp,
  triggerWatchCollect,
  type ActivityCard,
  type SystemCalendarEvent,
} from "./inagentClient";
import { appLog } from "../../../shared/appLog";

export interface PersonalToolNeeds {
  calendar: boolean;
  email: boolean;
  whatsapp: boolean;
  feed: boolean;
}

export interface WatchmanActionCall {
  tool: "draft_reply" | "email_cleanup" | "sync_inbox" | "create_calendar_event";
  args: Record<string, unknown>;
}

export interface WatchmanActionResult {
  executed: string[];
  failed: { tool: string; error: string }[];
}

const CALENDAR_RE =
  /\b(?:cal[ea]nd[ae]r|clader|calder|schedul\w*|meetings?|appointments?|agenda|events?\s+(?:today|tomorrow|this\s+week|upcoming)|what(?:'s| is)\s+on\s+(?:my\s+)?(?:day|today|tomorrow|this\s+week|schedule))\b/i;

const EMAIL_RE =
  /\b(?:e-?mails?|g-?mail|inbox|unread\s+(?:mail|messages?)|mail\s+(?:box|check|from|today)|check\s+(?:my\s+)?mail)\b/i;

const WHATSAPP_RE =
  /\b(?:whats\s*app|wapp|recent\s+(?:messages?|chats?|texts?)|check\s+(?:my\s+)?(?:messages?|chats?|dms?)|any\s+new\s+(?:messages?|texts?))\b/i;

const FEED_RE =
  /\b(?:notifications?|alerts?|pending\s+(?:drafts?|approvals?)|activity\s+feed|personal\s+feed|any\s+updates?\s+(?:from|in)\s+(?:my\s+)?(?:inbox|mail|whatsapp|calendar))\b/i;

/** Detects which live personal data sources a chat message is asking about (typo-tolerant). */
export function detectPersonalToolNeeds(message: string): PersonalToolNeeds {
  const text = message.trim();
  if (text.length < 4) return { calendar: false, email: false, whatsapp: false, feed: false };
  return {
    calendar: CALENDAR_RE.test(text),
    email: EMAIL_RE.test(text),
    whatsapp: WHATSAPP_RE.test(text),
    feed: FEED_RE.test(text),
  };
}

export function hasAnyPersonalToolNeed(needs: PersonalToolNeeds): boolean {
  return needs.calendar || needs.email || needs.whatsapp || needs.feed;
}

interface EpisodicItem {
  id?: string;
  event_id?: string;
  platform?: string;
  action_kind?: string;
  contact_id?: string | null;
  distilled_signal?: string;
  title?: string;
  summary?: string;
  sender?: string;
  from?: string;
  subject?: string;
  ts?: string | number;
  timestamp?: string | number;
  created_at?: number;
  occurred_at?: number;
  snippet?: string;
  text?: string;
}

function episodicTimestampMs(e: EpisodicItem): number {
  const raw = e.ts ?? e.occurred_at ?? e.created_at ?? e.timestamp;
  if (typeof raw === "number" && raw > 0) return raw > 1e12 ? raw : raw * 1000;
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    if (!Number.isNaN(ms)) return ms;
  }
  return 0;
}

function formatEpisodicLine(label: string, e: EpisodicItem): string {
  const when = formatWhen(e.ts ?? e.occurred_at ?? e.created_at ?? e.timestamp);
  const signal = (e.distilled_signal || e.summary || e.snippet || e.text || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
  const head = e.title || e.subject || e.sender || e.from || e.contact_id || e.action_kind || label;
  if (signal && head && !signal.toLowerCase().startsWith(head.toLowerCase())) {
    return `- [${label}${when ? ` · ${when}` : ""}] ${head} — ${signal}`;
  }
  return `- [${label}${when ? ` · ${when}` : ""}] ${signal || head}`;
}

function formatWhen(ts: string | number | null | undefined): string {
  if (typeof ts === "number" && ts > 0) {
    const ms = ts > 1e12 ? ts : ts * 1000;
    return new Date(ms).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  if (typeof ts === "string" && ts.trim()) {
    const parsed = Date.parse(ts);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    return ts.trim();
  }
  return "";
}

async function fetchAllFeedCards(signal?: AbortSignal): Promise<ActivityCard[]> {
  try {
    const res = await inagentHttp("GET", "/v1/personal/feed?all=true", undefined, signal);
    if (!res.ok) return [];
    const parsed = (res.data ?? {}) as { cards?: unknown };
    return Array.isArray(parsed.cards) ? (parsed.cards as ActivityCard[]) : [];
  } catch {
    return [];
  }
}

async function fetchEpisodicEvents(signal?: AbortSignal): Promise<EpisodicItem[]> {
  try {
    const raw = (await engineJson("/v1/memory/dna/snapshot", { signal, timeoutMs: 6_000 })) as {
      snapshot?: { dna_events_episodic?: unknown };
      dna_events_episodic?: unknown;
    };
    const list = raw?.snapshot?.dna_events_episodic ?? raw?.dna_events_episodic;
    return Array.isArray(list) ? (list as EpisodicItem[]) : [];
  } catch {
    return [];
  }
}

export interface PersonalContextDeps {
  fetchCalendar?: (days: number) => Promise<SystemCalendarEvent[]>;
  fetchFeed?: (signal?: AbortSignal) => Promise<ActivityCard[]>;
  fetchEpisodic?: (signal?: AbortSignal) => Promise<EpisodicItem[]>;
}

/**
 * Fetches live local Email, Calendar, WhatsApp, and Feed context over pure HTTP
 * + native Calendar bridge so EVERY model (Z.AI API, OpenAI, Anthropic, Claude,
 * Codex, Antigravity, Local) has real-time access with zero MCP.
 */
export async function fetchPersonalContextBlock(
  message: string,
  signal?: AbortSignal,
  deps: PersonalContextDeps = {},
): Promise<string> {
  const needs = detectPersonalToolNeeds(message);
  if (!hasAnyPersonalToolNeed(needs)) return "";

  const needFeedOrEpisodic = needs.email || needs.whatsapp || needs.feed || needs.calendar;
  const [calendarEvents, feedCards, episodic] = await Promise.all([
    needs.calendar
      ? (deps.fetchCalendar ?? fetchSystemCalendarEvents)(14).catch(() => [] as SystemCalendarEvent[])
      : Promise.resolve([] as SystemCalendarEvent[]),
    needFeedOrEpisodic
      ? (deps.fetchFeed ?? fetchAllFeedCards)(signal).catch(() => [] as ActivityCard[])
      : Promise.resolve([] as ActivityCard[]),
    needs.email || needs.whatsapp || needs.calendar
      ? (deps.fetchEpisodic ?? fetchEpisodicEvents)(signal).catch(() => [] as EpisodicItem[])
      : Promise.resolve([] as EpisodicItem[]),
  ]);
  const sortedEpisodic = [...episodic].sort((a, b) => episodicTimestampMs(b) - episodicTimestampMs(a));

  const sections: string[] = [
    "<watchman_live_personal_data>",
    "Watchman fetched this LIVE personal data from the user's connected local services (Inagent + Inmem + System Calendar) for this turn. Answer directly from this real data — NEVER claim you lack tools or access to email, calendar, or WhatsApp.",
    `Local clock right now: ${new Date().toLocaleString([], { weekday: "long", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`,
  ];

  if (needs.calendar) {
    const calCards = feedCards.filter(
      (c) => c.kind === "calendar" || String(c.connector ?? "").toLowerCase().includes("calendar"),
    );
    const calEpisodic = sortedEpisodic
      .filter((e) => String(e.platform ?? "").toLowerCase().includes("calendar"))
      .slice(0, 8);
    if (calendarEvents.length > 0 || calCards.length > 0 || calEpisodic.length > 0) {
      const lines = [
        ...calendarEvents.slice(0, 12).map((ev) => {
          const loc = ev.location ? ` @ ${ev.location}` : "";
          return `- [Calendar: ${ev.calendarName}] ${ev.startIso} -> ${ev.endIso} · ${ev.title}${loc}`;
        }),
        ...calCards.slice(0, 8).map((c) => {
          const when = formatWhen(c.timestamp ?? c.created_at_unix);
          return `- [Calendar Feed${when ? ` · ${when}` : ""}] ${c.title}${c.body ? ` — ${c.body.slice(0, 180)}` : ""}`;
        }),
        ...calEpisodic.map((e) => formatEpisodicLine("Calendar DNA", e)),
      ];
      sections.push(`Upcoming Calendar Events (next 14 days):\n${lines.join("\n")}`);
    } else {
      sections.push("Upcoming Calendar Events (next 14 days): 0 upcoming events found in connected Apple Calendar / Calendar feed.");
    }
  }

  if (needs.email) {
    const emailCards = feedCards.filter((c) => {
      const conn = String(c.connector ?? "").toLowerCase();
      return conn.includes("mail") || conn === "gmail" || conn === "email" || conn === "imap";
    });
    const emailEpisodic = sortedEpisodic
      .filter((e) => {
        const p = String(e.platform ?? "").toLowerCase();
        return p.includes("mail") || p === "gmail" || p === "email" || p === "imap";
      })
      .slice(0, 15);

    const lines: string[] = [];
    for (const c of emailCards.slice(0, 12)) {
      const when = formatWhen(c.timestamp ?? c.created_at_unix);
      const preview = (c.body || "").replace(/\s+/g, " ").trim().slice(0, 200);
      lines.push(`- [Inbox Card${when ? ` · ${when}` : ""}] ${c.title}${preview ? ` — ${preview}` : ""}`);
    }
    for (const e of emailEpisodic.slice(0, 12)) {
      lines.push(formatEpisodicLine("Email DNA", e));
    }
    if (lines.length > 0) {
      sections.push(`Recent Emails (from connected Gmail / Apple Mail via Inagent & DNA):\n${lines.join("\n")}`);
    } else {
      sections.push("Recent Emails: 0 recent inbox alert cards or episodic emails found right now (you can offer to run a fresh inbox sync via ```watchman```).");
    }
  }

  if (needs.whatsapp) {
    const waCards = feedCards.filter((c) => String(c.connector ?? "").toLowerCase().includes("whatsapp"));
    const waEpisodic = sortedEpisodic
      .filter((e) => String(e.platform ?? "").toLowerCase().includes("whatsapp"))
      .slice(0, 15);
    const lines: string[] = [];
    for (const c of waCards.slice(0, 12)) {
      const when = formatWhen(c.timestamp ?? c.created_at_unix);
      const preview = (c.body || "").replace(/\s+/g, " ").trim().slice(0, 200);
      lines.push(`- [WhatsApp${when ? ` · ${when}` : ""}] ${c.title}${preview ? ` — ${preview}` : ""}`);
    }
    for (const e of waEpisodic.slice(0, 12)) {
      lines.push(formatEpisodicLine("WhatsApp DNA", e));
    }
    if (lines.length > 0) {
      sections.push(`Recent WhatsApp Messages:\n${lines.join("\n")}`);
    } else {
      sections.push("Recent WhatsApp Messages: 0 recent WhatsApp messages found in the local feed/DNA right now.");
    }
  }

  if (needs.feed && !needs.email && !needs.whatsapp) {
    if (feedCards.length > 0) {
      const lines = feedCards.slice(0, 12).map((c) => {
        const when = formatWhen(c.timestamp ?? c.created_at_unix);
        return `- [${c.connector}/${c.kind}${when ? ` · ${when}` : ""}] ${c.title}`;
      });
      sections.push(`Recent Personal Assistant Feed:\n${lines.join("\n")}`);
    } else {
      sections.push("Recent Personal Assistant Feed: 0 pending items right now.");
    }
  }

  sections.push(
    [
      "If the user explicitly asks to draft a reply, sync their inbox/calendar now, clean up/trash/archive emails, or create a calendar event, you may include ONE fenced ```watchman``` JSON-lines block (executed via Watchman's fast local HTTP API and stripped before display):",
      "```watchman",
      '{"tool":"sync_inbox","args":{}}',
      '{"tool":"draft_reply","args":{"platform":"email","target":"person@example.com","subject":"Re: ...","draft_text":"..."}}',
      '{"tool":"create_calendar_event","args":{"title":"Meeting","start_iso":"2026-12-05T10:00:00Z","end_iso":"2026-12-05T11:00:00Z"}}',
      "```",
    ].join("\n"),
  );
  sections.push("</watchman_live_personal_data>");
  return sections.join("\n\n");
}

const WATCHMAN_FENCE_RE = /```watchman[ \t]*\r?\n([\s\S]*?)```/gi;
const ALLOWED_ACTIONS = new Set<WatchmanActionCall["tool"]>([
  "draft_reply",
  "email_cleanup",
  "sync_inbox",
  "create_calendar_event",
]);

function parseActionObj(raw: unknown): WatchmanActionCall | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const name = (typeof rec.tool === "string" ? rec.tool : typeof rec.name === "string" ? rec.name : "").trim();
  if (!ALLOWED_ACTIONS.has(name as WatchmanActionCall["tool"])) return null;
  const rawArgs = rec.args ?? rec.arguments ?? {};
  const args =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};
  return { tool: name as WatchmanActionCall["tool"], args };
}

export function extractWatchmanActionCalls(reply: string): {
  calls: WatchmanActionCall[];
  cleanText: string;
} {
  const calls: WatchmanActionCall[] = [];
  const cleanText = reply
    .replace(WATCHMAN_FENCE_RE, (_match, body: string) => {
      for (const line of body.trim().split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = parseActionObj(JSON.parse(trimmed));
          if (parsed && calls.length < 8) calls.push(parsed);
        } catch {
          // Ignore malformed lines.
        }
      }
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { calls, cleanText };
}

export async function runWatchmanActionCalls(
  calls: readonly WatchmanActionCall[],
  opts: {
    signal?: AbortSignal;
    onTool?: (name: string) => void;
  } = {},
): Promise<WatchmanActionResult> {
  const executed: string[] = [];
  const failed: { tool: string; error: string }[] = [];
  for (const call of calls) {
    opts.signal?.throwIfAborted();
    const label = `watchman.${call.tool}`;
    opts.onTool?.(label);
    try {
      if (call.tool === "sync_inbox") {
        const res = await triggerWatchCollect({}, opts.signal);
        if (!res.ok) throw new Error(res.error);
      } else if (call.tool === "draft_reply") {
        const platformRaw = String(call.args.platform ?? "email").toLowerCase();
        const platform = (
          ["x", "whatsapp", "email", "linkedin", "reddit", "github", "telegram"].includes(platformRaw)
            ? platformRaw
            : "email"
        ) as "x" | "whatsapp" | "email" | "linkedin" | "reddit" | "github" | "telegram";
        const res = await draftSocialAction(
          {
            platform,
            owner_prompt: String(call.args.owner_prompt ?? call.args.draft_text ?? ""),
            target: typeof call.args.target === "string" ? call.args.target : undefined,
            subject: typeof call.args.subject === "string" ? call.args.subject : undefined,
            contact_name: typeof call.args.contact_name === "string" ? call.args.contact_name : undefined,
            draft_text: typeof call.args.draft_text === "string" ? call.args.draft_text : undefined,
            is_reply: call.args.is_reply === true,
          },
          opts.signal,
        );
        if (!res.ok) throw new Error(res.error);
      } else if (call.tool === "email_cleanup") {
        const res = await inagentHttp("POST", "/v1/personal/email/cleanup", call.args, opts.signal);
        if (!res.ok) throw new Error(`email_cleanup HTTP ${res.status}: ${res.error.slice(0, 160)}`);
      } else if (call.tool === "create_calendar_event") {
        await invoke("calendar_create_event", {
          title: String(call.args.title ?? "Event"),
          startIso: String(call.args.start_iso ?? call.args.startIso ?? ""),
          endIso: String(call.args.end_iso ?? call.args.endIso ?? ""),
          calendarName: typeof call.args.calendar_name === "string" ? call.args.calendar_name : undefined,
          location: typeof call.args.location === "string" ? call.args.location : undefined,
          notes: typeof call.args.notes === "string" ? call.args.notes : undefined,
        });
      }
      executed.push(label);
    } catch (reason) {
      if (opts.signal?.aborted) throw reason;
      const msg = reason instanceof Error ? reason.message : String(reason);
      appLog("chat.watchman_action_error", `${label}: ${msg}`);
      failed.push({ tool: label, error: msg });
    }
  }
  return { executed, failed };
}
