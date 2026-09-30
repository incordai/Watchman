import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "./memoryEngine";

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

export interface OwnerCard {
  token: string;
  title: string;
  detail: string;
  severity: number;
  source: string;
  project: string;
  createdAt: number;
  pinRequired: boolean;
  /** The proxy has looked at it (a card it is still reviewing is not yet the owner's). */
  proxyReviewed: boolean;
  proxyNote: string;
  round: number;
}

export function parseCard(raw: unknown): OwnerCard {
  const c = record(raw);
  return {
    token: str(c.token),
    title: str(c.title),
    detail: str(c.detail),
    severity: num(c.severity),
    source: str(c.source),
    project: str(c.project),
    createdAt: num(c.created_at),
    pinRequired: c.pin_required === true,
    proxyReviewed: c.proxy_reviewed === true,
    proxyNote: str(c.proxy_note),
    round: num(c.round),
  };
}

export async function fetchPendingCards(): Promise<OwnerCard[]> {
  return list(await engineJson(ENGINE_API.owner.pending)).map(parseCard);
}

/**
 * Answers a card. The engine replies 200 with `ok:false` for a refusal (a PIN it
 * needs, a card already answered or expired), so that is surfaced as an error.
 */
export async function decideCard(token: string, verb: "approve" | "dismiss", pin = "") {
  const body = record(
    await engineJson(ENGINE_API.owner.decide, { json: { token, verb, note: "", pin } }),
  );
  if (body.ok !== true) {
    const result = str(body.result);
    throw new Error(
      result === "pin_required"
        ? "This card needs your PIN; answer it in the Incord console."
        : `The engine did not take the answer (${result || "unknown"}).`,
    );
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

const findingAction = async (id: string, action: "apply" | "dismiss") => {
  const body = record(
    await engineJson(ENGINE_API.audit.findingAction(id, action), { json: {} }),
  );
  if (body.ok === false) throw new Error(`The engine did not ${action} the finding.`);
  return str(body.status);
};

/** The fixer applies the fix; the test command decides whether it stays. */
export const applyFinding = (id: string) => findingAction(id, "apply");
export const dismissFinding = (id: string) => findingAction(id, "dismiss");
