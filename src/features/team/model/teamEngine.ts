// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { MEMORY_ENGINE_ORIGIN, fetchEngine, list, record } from "../../memory/model/memoryEngine";

/*
 * Teams, as the local Incord engine serves them. A team is shared memory across
 * people: its membership lives on the Incord cloud (the engine forwards
 * `/v1/memory/teams/*` to the gateway with the account link it holds), and its
 * sync runs peer to peer from a folder bound on each machine
 * (`/v1/memory/p2p/*`, answered here). Routes and shapes follow the engine
 * (`router.rs`, `p2p/bind_api.rs`, `p2p/teams_proxy.rs`, `api/owner_feed.rs`)
 * and the Incord dashboard's client (`incord-dashboard/src/api.ts`).
 */

const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const optNum = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const bool = (value: unknown) => value === true;

/** A refusal from the engine, carrying the sentence it gave (`ErrorBody.error`). */
export class TeamError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "TeamError";
  }
}

/**
 * A JSON call to the local engine. Unlike the memory pages' `engineJson`, a
 * refusal keeps the engine's own words — "this machine isn't linked to an
 * Incord account yet" is the fix, where "answered 400" is not.
 */
export async function teamCall(
  path: string,
  init?: { method?: string; json?: unknown; signal?: AbortSignal },
): Promise<Record<string, unknown>> {
  const { json, method, signal } = init ?? {};
  const response = await fetchEngine(path, {
    method: method ?? (json === undefined ? "GET" : "POST"),
    signal,
    ...(json === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(json) }),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const fields = record(body);
    const nested = record(fields.error);
    const said = str(fields.error) || str(nested.message) || str(fields.message);
    throw new TeamError(said || `memory engine answered ${response.status}`, response.status);
  }
  return record(body);
}

export const errorText = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);

/* ── Teams and members (the gateway, through the engine) ─────────────────── */

export interface Team {
  id: string;
  name: string;
  owner_id: string;
  /** owner, member, viewer (read-only). */
  role: string;
}

export interface TeamMember {
  user_id: string;
  email: string;
  role: string;
}

export function parseTeams(body: unknown): Team[] {
  return list(record(body).teams)
    .map((raw) => {
      const t = record(raw);
      return { id: str(t.id), name: str(t.name), owner_id: str(t.owner_id), role: str(t.role) };
    })
    .filter((t) => t.id);
}

export function parseMembers(body: unknown): TeamMember[] {
  return list(record(body).members)
    .map((raw) => {
      const m = record(raw);
      return { user_id: str(m.user_id), email: str(m.email), role: str(m.role) };
    })
    .filter((m) => m.user_id);
}

/** `GET /v1/memory/teams`. */
export const fetchTeams = async (signal?: AbortSignal) =>
  parseTeams(await teamCall(ENGINE_API.teams.list, { signal }));

/** `POST /v1/memory/teams` — a team IS its bound folder, so both are required; its key is minted here. */
export const createTeam = async (name: string, folder: string) =>
  record(await teamCall(ENGINE_API.teams.list, { json: { name, folder } }));

/** `DELETE /v1/memory/teams/{id}` (owner). */
export const deleteTeam = (id: string) => teamCall(ENGINE_API.teams.team(id), { method: "DELETE" });

/** `GET /v1/memory/teams/{id}/members`. */
export const fetchMembers = async (id: string) =>
  parseMembers(await teamCall(ENGINE_API.teams.members(id)));

/** `POST /v1/memory/teams/{id}/members` — add an existing Incord account by email. */
export const addMember = async (id: string, email: string) =>
  str((await teamCall(ENGINE_API.teams.members(id), { json: { email } })).added);

/** `DELETE /v1/memory/teams/{id}/members/{user}`. */
export const removeMember = (id: string, userId: string) =>
  teamCall(ENGINE_API.teams.member(id, userId), { method: "DELETE" });

/** `POST /v1/memory/teams/{id}/members/{user}/role` — "viewer" is read-only: every peer refuses their writes. */
export const setMemberRole = (id: string, userId: string, role: "member" | "viewer") =>
  teamCall(ENGINE_API.teams.memberRole(id, userId), { json: { role } });

/** `POST /v1/memory/teams/{id}/merge-policy`. */
export const setMergePolicy = (id: string, policy: "owner" | "all") =>
  teamCall(ENGINE_API.teams.mergePolicy(id), { json: { policy } });

export interface InviteCode {
  code: string;
  uses: number;
  expiresInHours: number;
}

const parseInvite = (body: Record<string, unknown>): InviteCode => ({
  code: str(body.code),
  uses: num(body.uses),
  expiresInHours: num(body.expires_in_hours),
});

/** `POST /v1/memory/teams/{id}/invites` — a crew invitation. */
export const createInvite = async (id: string, uses: number, ttlHours: number) =>
  parseInvite(await teamCall(ENGINE_API.teams.invites(id), { json: { uses, ttl_hours: ttlHours } }));

/** `POST /v1/memory/teams/{id}/owner-invites` — pairs the owner's own device (the server caps it at 5 uses, 24 h). */
export const createOwnerInvite = async (id: string, uses: number, ttlHours: number) =>
  parseInvite(
    await teamCall(ENGINE_API.teams.ownerInvites(id), { json: { uses, ttl_hours: ttlHours } }),
  );

export interface Joined {
  teamId: string;
  name: string;
  role: string;
}

/** `POST /v1/memory/teams/join` — redeem an invitation code (needs a linked account). */
export async function joinWithCode(code: string): Promise<Joined> {
  const body = await teamCall(ENGINE_API.teams.join, { json: { code } });
  return { teamId: str(body.team_id), name: str(body.name), role: str(body.role) };
}

/** `POST /v1/memory/teams/{id}/sync-pause` — stop or allow one device; an empty node means every device. */
export const setSyncPaused = (id: string, nodeId: string, paused: boolean) =>
  teamCall(ENGINE_API.teams.syncPause(id), { json: { node_id: nodeId, paused } });

/* ── Invitation bundles (made and read on this machine only) ──────────────── */

/*
 * An invitation as the owner shares it: the gateway's code, with the team key
 * (and, pairing the owner's own device, the owner key) folded in so the
 * receiver needs one paste. Only the bare code is ever sent to the server.
 * Same format as the dashboard's `makeBundle` / `readBundle`, so a code made in
 * either app redeems in the other.
 */

export type BundleKind = "crew" | "owner";

export interface Bundle {
  kind: BundleKind | null;
  code: string;
  teamKey: string;
  ownerKey: string;
}

export function makeBundle(code: string, teamKey: string, kind: BundleKind, ownerKey = ""): string {
  if (!teamKey) return code;
  const payload: Record<string, string> = { t: kind, c: code, k: teamKey };
  if (ownerKey) payload.o = ownerKey;
  return btoa(JSON.stringify(payload));
}

export function readBundle(raw: string): Bundle {
  const s = raw.trim().replace(/^INCORD-(CREW|OWNER)-/i, "");
  try {
    const o = record(JSON.parse(atob(s)));
    if (typeof o.c === "string" && o.c) {
      return {
        kind: o.t === "crew" || o.t === "owner" ? o.t : null,
        code: o.c,
        teamKey: str(o.k),
        ownerKey: str(o.o),
      };
    }
  } catch {
    // Not a bundle: a bare code.
  }
  return { kind: null, code: s, teamKey: "", ownerKey: "" };
}

/** A team key: 32 bytes, base64 — 44 characters ending in "=". */
export const looksLikeTeamKey = (s: string) => /^[A-Za-z0-9+/]{43}=$/.test(s.trim());
/** An owner's node key, as a team's owner id: 64 hex characters. */
export const looksLikeNodeKey = (s: string) => /^[0-9a-fA-F]{64}$/.test(s.trim());

/* ── This machine's sync (the local engine, peer to peer) ─────────────────── */

export interface TeamGrants {
  chat: boolean;
  memory: boolean;
  decisions: boolean;
}

export interface Binding {
  teamId: string;
  folder: string;
  project: string;
  boundAt: number;
  hasKey: boolean;
  /** Share of this folder's files that match the teammates' (0-100), or null before a teammate is met. */
  codeMatch: number | null;
  codeMismatch: boolean;
  /** The owner removed this device from the team. */
  removed: boolean;
  grants: TeamGrants | null;
}

export interface Bindings {
  bindings: Binding[];
  nodeId: string;
  memberId: string;
}

export function parseBindings(body: unknown): Bindings {
  const b = record(body);
  return {
    nodeId: str(b.node_id),
    memberId: str(b.member_id),
    bindings: list(b.bindings)
      .map((raw) => {
        const r = record(raw);
        const g = r.grants && typeof r.grants === "object" ? record(r.grants) : null;
        return {
          teamId: str(r.team_id),
          folder: str(r.folder),
          project: str(r.project),
          boundAt: num(r.bound_at),
          hasKey: bool(r.has_key),
          codeMatch: optNum(r.code_match),
          codeMismatch: bool(r.code_mismatch),
          removed: bool(r.removed),
          grants: g ? { chat: bool(g.chat), memory: bool(g.memory), decisions: bool(g.decisions) } : null,
        };
      })
      .filter((r) => r.teamId),
  };
}

/** `GET /v1/memory/p2p/bindings` — also this machine's node and member ids. */
export const fetchBindings = async (signal?: AbortSignal) =>
  parseBindings(await teamCall(ENGINE_API.p2p.bindings, { signal }));

/**
 * `POST /v1/memory/p2p/bind` — sync a folder for a team. The owner's first bind
 * mints the key (`generateKey`); a joiner pastes the team key and the owner's
 * node key, which is what lets it verify the roster the owner signs.
 */
export const bindFolder = (
  teamId: string,
  folder: string,
  opts: { teamKey?: string; generateKey?: boolean; ownerKey?: string } = {},
) =>
  teamCall(ENGINE_API.p2p.bind, {
    json: {
      team_id: teamId,
      folder,
      team_key: opts.teamKey || undefined,
      generate_key: opts.generateKey ?? false,
      owner_key: opts.ownerKey || undefined,
    },
  });

/** `POST /v1/memory/p2p/unbind` — stop syncing here; nothing stored is deleted. */
export const unbindFolder = (teamId: string) => teamCall(ENGINE_API.p2p.unbind, { json: { team_id: teamId } });

/** `GET /v1/memory/p2p/bindings/{id}/key` — the team key, from this machine only. */
export const revealTeamKey = async (teamId: string) =>
  str((await teamCall(ENGINE_API.p2p.teamKey(teamId))).team_key);

/** `POST /v1/memory/p2p/bindings/{id}/rotate` — no key mints a new one (owner); a key adopts the owner's. */
export async function rotateTeamKey(teamId: string, teamKey?: string): Promise<boolean> {
  const body = await teamCall(ENGINE_API.p2p.rotateKey(teamId), {
    json: { team_key: teamKey || undefined },
  });
  return bool(body.rotated);
}

/** `POST /v1/memory/p2p/bindings/{id}/grants` — what the team key carries. */
export const setGrants = (teamId: string, grants: Partial<TeamGrants>) =>
  teamCall(ENGINE_API.p2p.grants(teamId), { json: grants });

export interface FolderListing {
  path: string;
  parent: string | null;
  dirs: { name: string; path: string }[];
}

/** `GET /v1/memory/p2p/browse?path=` — "" lists the drives. */
export async function browseFolders(path: string): Promise<FolderListing> {
  const body = await teamCall(ENGINE_API.p2p.browse(path));
  return {
    path: str(body.path),
    parent: typeof body.parent === "string" ? body.parent : null,
    dirs: list(body.dirs)
      .map((raw) => ({ name: str(record(raw).name), path: str(record(raw).path) }))
      .filter((d) => d.path),
  };
}

/* ── The team's machines (`bind_api.rs` `peers`) ──────────────────────────── */

export interface TeamPeer {
  nodeId: string;
  addr: string;
  /** public, private or loopback; "" when it has no address. */
  scope: string;
  /** ISO-3166-1 alpha-2, or null when it genuinely has none. Never guessed. */
  country: string | null;
  relayOnly: boolean;
  role: string;
  canWrite: boolean;
  protocol: number | null;
  compatible: boolean;
  healthy: boolean;
  lastSeenMs: number;
  paused: boolean;
}

export interface SelfNode {
  nodeId: string;
  addr: string;
  relayOnly: boolean;
  scope: string;
  country: string | null;
  countryFrom: string;
}

export interface TeamPeers {
  teamId: string;
  /** This machine syncs the team. */
  bound: boolean;
  /** An IP-to-country database is configured. */
  geoEnabled: boolean;
  self: SelfNode | null;
  peers: TeamPeer[];
}

const country = (value: unknown) => (typeof value === "string" && value ? value : null);

export function parsePeers(body: unknown): TeamPeers {
  const b = record(body);
  const s = b.self && typeof b.self === "object" ? record(b.self) : null;
  return {
    teamId: str(b.team_id),
    bound: bool(b.bound),
    geoEnabled: bool(b.geo_enabled),
    self: s
      ? {
          nodeId: str(s.node_id),
          addr: str(s.addr),
          relayOnly: bool(s.relay_only),
          scope: str(s.scope),
          country: country(s.country),
          countryFrom: str(s.country_from),
        }
      : null,
    peers: list(b.peers)
      .map((raw) => {
        const p = record(raw);
        return {
          nodeId: str(p.node_id),
          addr: str(p.addr),
          scope: str(p.scope),
          country: country(p.country),
          relayOnly: bool(p.relay_only),
          role: str(p.role),
          canWrite: bool(p.can_write),
          protocol: optNum(p.protocol),
          // Absent means the engine did not say otherwise; only an explicit false excludes.
          compatible: p.compatible !== false,
          healthy: p.healthy !== false,
          lastSeenMs: num(p.last_seen_ms),
          paused: bool(p.paused),
        };
      })
      .filter((p) => p.nodeId),
  };
}

/** `GET /v1/memory/p2p/teams/{id}/peers` — the team's machines as this node sees them. */
export const fetchPeers = async (teamId: string, signal?: AbortSignal) =>
  parsePeers(await teamCall(ENGINE_API.p2p.peers(teamId), { signal }));

/** A peer counts as live when it speaks our protocol and is reachable, directly or by relay. */
export const peerLive = (p: TeamPeer) => p.compatible && (p.relayOnly || p.healthy);

/**
 * Is this machine actually syncing the team (the dashboard's `deviceIsSyncing`):
 * bound, known to the engine as itself, and — once there are teammates — in
 * touch with at least one of them.
 */
export function deviceSyncing(peers: TeamPeers, nodeId: string): boolean {
  if (!peers.bound || !nodeId || peers.self?.nodeId !== nodeId) return false;
  return peers.peers.length === 0 || peers.peers.some(peerLive);
}

/* ── Code versions and merges (`p2p/merge_api.rs`) ────────────────────────── */

export interface MergeCandidate {
  convId: string;
  file: string;
  versions: number;
}

export interface CodeVersion {
  chunk: string;
  symbol: string;
  authorId: string;
  mine: boolean;
  at: number;
  preview: string;
}

export interface MergeProposal {
  id: string;
  file: string;
  by: string;
  at: number;
  keep: string[];
  effective: boolean;
  approvedBy: string[];
}

export interface MergeState {
  policy: "owner" | "all";
  ownerId: string;
  writers: string[];
  proposals: MergeProposal[];
}

const strings = (value: unknown) => list(value).filter((v): v is string => typeof v === "string");

export async function fetchMergeCandidates(teamId: string): Promise<MergeCandidate[]> {
  const body = await teamCall(ENGINE_API.p2p.candidates(teamId));
  return list(body.candidates).map((raw) => {
    const c = record(raw);
    return { convId: str(c.conv_id), file: str(c.file), versions: num(c.versions) };
  });
}

export async function fetchCodeVersions(teamId: string, convId: string): Promise<CodeVersion[]> {
  const body = await teamCall(ENGINE_API.p2p.versions(teamId, convId));
  return list(body.versions).map((raw) => {
    const v = record(raw);
    return {
      chunk: str(v.chunk),
      symbol: str(v.symbol),
      authorId: str(v.author_id),
      mine: bool(v.mine),
      at: num(v.at),
      preview: str(v.preview),
    };
  });
}

export async function fetchMergeState(teamId: string): Promise<MergeState> {
  const body = await teamCall(ENGINE_API.p2p.merges(teamId));
  return {
    policy: body.merge_policy === "all" ? "all" : "owner",
    ownerId: str(body.owner_id),
    writers: strings(body.writers),
    proposals: list(body.proposals).map((raw) => {
      const p = record(raw);
      return {
        id: str(p.id),
        file: str(p.file),
        by: str(p.by),
        at: num(p.at),
        keep: strings(p.keep),
        effective: bool(p.effective),
        approvedBy: strings(p.approved_by),
      };
    }),
  };
}

/** Returns how many other versions were retired at once (0 means it waits for approvals). */
export async function proposeMerge(teamId: string, file: string, keep: string[]): Promise<number> {
  const body = await teamCall(ENGINE_API.p2p.proposeMerge(teamId), { json: { file, keep } });
  return num(body.retired_now);
}

export async function approveMerge(teamId: string, proposal: string): Promise<number> {
  const body = await teamCall(ENGINE_API.p2p.approveMerge(teamId), { json: { proposal } });
  return num(body.retired_now);
}

/* ── The owner's key (`api/owner_feed.rs`) ────────────────────────────────── */

export interface OwnerKey {
  hasKey: boolean;
  key: string;
  /** The engine refused to reveal it to this caller, and says why. */
  withheld: string;
}

/** `GET /v1/owner/key` — seals the guard's cards and the proxy's notes for the owner. */
export async function fetchOwnerKey(): Promise<OwnerKey> {
  const body = await teamCall(ENGINE_API.owner.key);
  return {
    hasKey: bool(body.has_key),
    key: str(body.owner_key),
    withheld: body.withheld === true ? str(body.why) || "withheld" : "",
  };
}

/** `POST /v1/owner/key` — "" mints the first key (refused if one exists); a key adopts the owner's other device's. */
export const setOwnerKey = (ownerKey: string) => teamCall(ENGINE_API.owner.key, { json: { owner_key: ownerKey } });

/** `GET /v1/owner/channel` — the team still pinned to carry the owner's decisions, or "". */
export const fetchOwnerChannel = async () => str((await teamCall(ENGINE_API.owner.channel)).pinned);

/**
 * `POST /v1/owner/channel` — the team whose key carries the owner's decisions;
 * "" unpins it, so decisions stop riding any team key.
 */
export const setOwnerChannel = (teamId: string) => teamCall(ENGINE_API.owner.channel, { json: { team_id: teamId } });

/** Folders the engine already watches (`GET /v1/owner/proxy` briefs), offered as one-tap choices. */
export async function fetchWatchedFolders(): Promise<string[]> {
  const body = await teamCall(ENGINE_API.owner.proxy);
  return list(body.briefs)
    .map((raw) => str(record(raw).project))
    .filter(Boolean);
}

/* ── Live updates ─────────────────────────────────────────────────────────── */

/**
 * Calls `onChange` whenever the engine announces a roster or membership change
 * (the `teams` event on `/v1/owner/stream`), and once after a reconnect so a
 * change missed while disconnected is caught up. Returns the unsubscribe.
 */
export function watchTeams(onChange: () => void): () => void {
  let source: EventSource | null = null;
  let retry: number | null = null;
  let closed = false;
  let connectedBefore = false;
  const open = () => {
    if (closed || typeof EventSource === "undefined") return;
    source = new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.stream}`);
    source.onopen = () => {
      if (connectedBefore) onChange();
      connectedBefore = true;
    };
    source.addEventListener("teams", () => onChange());
    source.onerror = () => {
      source?.close();
      source = null;
      if (!closed) retry = window.setTimeout(open, 5000);
    };
  };
  open();
  return () => {
    closed = true;
    if (retry !== null) window.clearTimeout(retry);
    source?.close();
  };
}

/** A node id, short enough to read. */
export const shortNode = (id: string, n = 8) => (id.length > n ? id.slice(0, n) : id);
