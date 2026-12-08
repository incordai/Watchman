// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import type { ConnectorOwnerKind } from "../../../config/engineApi";
import { agentMailLabel, agentMailProblem, agentMailRequest, blankAgentMail, type AgentMailDraft } from "./agentMail";

/*
 * Connectors, and who uses them.
 *
 * A connector is one signed-in account or source (a database, a mailbox,
 * GitHub, X, Reddit, LinkedIn…), set up once in Settings › Connectors.
 * Companies and agents then USE connectors (to fill their memory, or to act
 * through the account), and Chat Research may read through the ones
 * Settings › Research names (research/researchSettings.ts).
 *
 * Watchman keeps them, on this machine: the records in its own store and the
 * secrets in the OS credential store, both by src-tauri/src/connectors.rs.
 * A secret is sent once, from the connector dialog, and never read back here.
 * "My account" connectors sign in through a Watchman log-in window whose
 * session stays in that window's profile (src-tauri/src/social_login.rs);
 * Reddit and X can instead use their official APIs with the user's own keys.
 */

/**
 * Sites read through the member's own session in a Watchman log-in window
 * (`src-tauri/src/social_login.rs` `SITES` — keep the two lists the same).
 */
export const SOCIAL_SITES = [
  "x",
  "linkedin",
  "youtube",
  "instagram",
  "facebook",
  "tiktok",
  "reddit",
  "whatsapp",
  "telegram",
  "gmail_web",
] as const;
export type SocialSite = (typeof SOCIAL_SITES)[number];
export const isSocialSite = (kind: string): kind is SocialSite => (SOCIAL_SITES as readonly string[]).includes(kind);

export type ConnectorKind = "database" | "email" | "agent_mail" | "github" | "discord" | SocialSite;

/** How a connector signs in, as connectors.rs keeps it. An agent mail service is a mail "server" or "resend". */
export type ConnectorAuth = "credentials" | "token" | "login-window" | "api" | "server" | "resend";

/** Live keeps pulling new data as it lands; once copies what is there now. */
export type ConnectorMode = "live" | "once";

export interface ConnectorOwner {
  kind: ConnectorOwnerKind;
  /** The company's or agent's id — its key in memory. */
  id: string;
  /** For a company: one department, or the company as a whole when absent. */
  departmentId?: string;
}

/** A site's official API, as a second way in beside the log-in window. */
export interface ApiWay {
  /** The secret fields, as connectors.rs names them. */
  fields: { name: string; label: string; placeholder: string }[];
  help: string;
}

export interface ConnectorKindInfo {
  id: ConnectorKind;
  label: string;
  description: string;
  /** How the source signs in by default. */
  auth: "credentials" | "token" | "login-window" | "server";
  /** Its official API, where it has one Watchman can use. */
  api?: ApiWay;
}

export const CONNECTOR_KINDS: readonly ConnectorKindInfo[] = [
  {
    id: "database",
    label: "Database",
    description: "SQLite, Postgres or MySQL. Every row becomes searchable memory.",
    auth: "credentials",
  },
  {
    id: "email",
    label: "Email",
    description: "Gmail, iCloud, Yahoo or any IMAP mailbox, with an app password.",
    auth: "credentials",
  },
  {
    id: "agent_mail",
    label: "Email for agents",
    description: "Your mail server or Resend: agents' test inboxes, and your own addresses like info@ and support@.",
    auth: "server",
  },
  {
    id: "github",
    label: "GitHub",
    description: "Issues, pull requests and discussions, with a personal access token.",
    auth: "token",
  },
  {
    id: "discord",
    label: "Discord",
    description: "Watch channels, welcome members, post GitHub releases, and reply with text or voice notes.",
    auth: "token",
  },
  {
    id: "x",
    label: "X (Twitter)",
    description: "Posts and threads, through your own login or the X API.",
    auth: "login-window",
    api: {
      fields: [{ name: "X_BEARER_TOKEN", label: "Bearer token", placeholder: "AAAA…" }],
      help: "developer.x.com › your app › Keys and tokens › Bearer token (app-only). Recent search covers the last 7 days.",
    },
  },
  {
    id: "linkedin",
    label: "LinkedIn",
    description: "Your posts, messages and connections, through your own login.",
    auth: "login-window",
  },
  {
    id: "youtube",
    label: "YouTube",
    description: "Your channel, videos, comments and subscriptions, through your own login.",
    auth: "login-window",
  },
  {
    id: "instagram",
    label: "Instagram",
    description: "Your posts, comments and messages, through your own login.",
    auth: "login-window",
  },
  {
    id: "facebook",
    label: "Facebook",
    description: "Your posts, pages and messages, through your own login.",
    auth: "login-window",
  },
  {
    id: "tiktok",
    label: "TikTok",
    description: "Your videos, comments and messages, through your own login.",
    auth: "login-window",
  },
  {
    id: "reddit",
    label: "Reddit",
    description: "Posts and comments, through your own login or Reddit's official API.",
    auth: "login-window",
    api: {
      fields: [
        { name: "REDDIT_CLIENT_ID", label: "Client id", placeholder: "Under the app's name" },
        { name: "REDDIT_CLIENT_SECRET", label: "Client secret", placeholder: "secret" },
      ],
      help: "reddit.com/prefs/apps › create an app of type script; the id is under its name, the secret beside \"secret\".",
    },
  },
  {
    id: "whatsapp",
    label: "WhatsApp Web",
    description: "Your chats and messages, through your own WhatsApp Web login.",
    auth: "login-window",
  },
  {
    id: "telegram",
    label: "Telegram Web",
    description: "Your chats, groups and channels, through your own Telegram Web login.",
    auth: "login-window",
  },
  {
    id: "gmail_web",
    label: "Gmail Web",
    description: "Your Gmail inbox and threads, through your own browser login.",
    auth: "login-window",
  },
];

/**
 * The kinds companies and agents put to use (memory, access) and build an agent on. "Email for agents" is not one of them: it
 * is Watchman's own agents' mail, opened to them per address in its own switches (`agentMail.ts`).
 */
export const USABLE_KINDS: readonly ConnectorKindInfo[] = CONNECTOR_KINDS.filter((kind) => kind.id !== "agent_mail");
export const isUsableConnector = (c: Pick<Connector, "kind">): boolean => c.kind !== "agent_mail";

export const connectorKind = (id: ConnectorKind): ConnectorKindInfo =>
  CONNECTOR_KINDS.find((kind) => kind.id === id) ?? CONNECTOR_KINDS[0]!;

/** Shown beside "My account": what signing in exposes the account to. */
export const ACCOUNT_RISK_NOTE =
  "* Signing in lets research read this site as you. The site may limit or lock accounts that look automated.";

/* ── Drafts: what each form collects ───────────────────────────────────── */

export type DbType = "sqlite" | "postgres" | "mysql";

export interface DatabaseDraft {
  dbType: DbType;
  /** SQLite: the .db file. */
  path: string;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  /** Blank = every table. */
  table: string;
  /** Overrides `table` when set. */
  query: string;
  /** Blank = detected. */
  pkColumn: string;
  /** Lets a live source pick up only new rows. */
  cursorColumn: string;
  titleColumn: string;
}

export const blankDatabase = (): DatabaseDraft => ({
  dbType: "sqlite",
  path: "",
  host: "",
  port: "",
  database: "",
  username: "",
  password: "",
  table: "",
  query: "",
  pkColumn: "",
  cursorColumn: "",
  titleColumn: "",
});

export const DEFAULT_PORTS: Record<Exclude<DbType, "sqlite">, string> = { postgres: "5432", mysql: "3306" };

/** The connection string a database is opened with (it may hold the password, so it is kept as a secret). */
export function databaseConnString(draft: DatabaseDraft): string {
  if (draft.dbType === "sqlite") return draft.path.trim();
  const port = draft.port.trim() || DEFAULT_PORTS[draft.dbType];
  const user = draft.username.trim();
  const auth = user ? `${encodeURIComponent(user)}${draft.password ? `:${encodeURIComponent(draft.password)}` : ""}@` : "";
  return `${draft.dbType}://${auth}${draft.host.trim()}:${port}/${draft.database.trim()}`;
}

export type EmailProvider = "gmail" | "icloud" | "yahoo" | "other";

/** Each provider's IMAP server, all over TLS on 993. "Other" is typed in. */
export const EMAIL_PROVIDERS: readonly { id: EmailProvider; label: string; host: string; appPasswordHelp: string }[] = [
  {
    id: "gmail",
    label: "Gmail",
    host: "imap.gmail.com",
    appPasswordHelp: "Google Account › Security › 2-Step Verification › App passwords.",
  },
  {
    id: "icloud",
    label: "iCloud",
    host: "imap.mail.me.com",
    appPasswordHelp: "account.apple.com › Sign-In and Security › App-Specific Passwords.",
  },
  {
    id: "yahoo",
    label: "Yahoo",
    host: "imap.mail.yahoo.com",
    appPasswordHelp: "Yahoo Account › Security › Generate app password.",
  },
  { id: "other", label: "Other (IMAP)", host: "", appPasswordHelp: "Your mail provider's IMAP server and password." },
];

export interface EmailDraft {
  provider: EmailProvider;
  address: string;
  appPassword: string;
  /** Only for "other". */
  host: string;
  port: string;
  /** Blank = the inbox. */
  folder: string;
}

export const blankEmail = (): EmailDraft => ({
  provider: "gmail",
  address: "",
  appPassword: "",
  host: "",
  port: "993",
  folder: "",
});

export interface GithubDraft {
  token: string;
  /** owner/name, comma separated; blank = every repository the token can read. */
  repos: string;
}

export const blankGithub = (): GithubDraft => ({ token: "", repos: "" });

export interface DiscordDraft {
  token: string;
  guildId: string;
  serverName: string;
  watchChannels: string;
  welcomeChannelId: string;
  releasesChannelId: string;
  versionStatChannelId: string;
  githubRepos: string;
  voiceGuideUrl: string;
  voiceReplies: boolean;
  ttsVoice: string;
}

export const blankDiscord = (): DiscordDraft => ({
  token: "",
  guildId: "",
  serverName: "",
  watchChannels: "",
  welcomeChannelId: "",
  releasesChannelId: "",
  versionStatChannelId: "",
  githubRepos: "",
  voiceGuideUrl: "",
  voiceReplies: true,
  ttsVoice: "af_heart",
});

/** A social site: "My account" in its log-in window, or (Reddit, X) its official API with the user's keys. */
export interface SessionDraft {
  way: "account" | "api";
  /** The login window's browser profile (see `socialLogin.ts`). */
  profile: string;
  signedIn: boolean;
  /** The API way's secret fields, by connectors.rs name. */
  apiFields: Record<string, string>;
  /** A name to tell this account apart in the list. */
  account: string;
}

export const blankSession = (): SessionDraft => ({ way: "account", profile: "", signedIn: false, apiFields: {}, account: "" });

export type ConnectorDraft =
  | { kind: "database"; value: DatabaseDraft }
  | { kind: "email"; value: EmailDraft }
  | { kind: "agent_mail"; value: AgentMailDraft }
  | { kind: "github"; value: GithubDraft }
  | { kind: "discord"; value: DiscordDraft }
  | { kind: SocialSite; value: SessionDraft };

/**
 * Whether `draft` is a social site's sign-in draft, narrowing the WHOLE draft (its value is a `SessionDraft`). `isSocialSite` on
 * the kind alone narrows only the kind: with the agent mail draft in the union, the dialog's `value.profile` no longer type-checked.
 */
export const isSocialDraft = (draft: ConnectorDraft): draft is { kind: SocialSite; value: SessionDraft } => isSocialSite(draft.kind);

export function blankDraft(kind: ConnectorKind): ConnectorDraft {
  switch (kind) {
    case "database":
      return { kind, value: blankDatabase() };
    case "email":
      return { kind, value: blankEmail() };
    case "agent_mail":
      return { kind, value: blankAgentMail() };
    case "github":
      return { kind, value: blankGithub() };
    case "discord":
      return { kind, value: blankDiscord() };
    default:
      return { kind, value: blankSession() };
  }
}

/** What is still missing, in words; null when the draft can be saved. */
export function draftProblem(draft: ConnectorDraft): string | null {
  switch (draft.kind) {
    case "database": {
      const d = draft.value;
      if (d.dbType === "sqlite") return d.path.trim() ? null : "Enter the path to the database file.";
      if (!d.host.trim()) return "Enter the database host.";
      if (!d.database.trim()) return "Enter the database name.";
      if (d.port.trim() && !/^\d{1,5}$/.test(d.port.trim())) return "The port is a number.";
      return null;
    }
    case "email": {
      const d = draft.value;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.address.trim())) return "Enter the email address.";
      if (!d.appPassword) return "Enter the app password.";
      if (d.provider === "other") {
        if (!d.host.trim()) return "Enter the IMAP server.";
        if (!/^\d{1,5}$/.test(d.port.trim())) return "The port is a number.";
      }
      return null;
    }
    case "agent_mail":
      return agentMailProblem(draft.value);
    case "github": {
      const d = draft.value;
      if (!d.token.trim()) return "Paste a personal access token.";
      const bad = splitList(d.repos).find((repo) => !/^[\w.-]+\/[\w.-]+$/.test(repo));
      return bad ? `"${bad}" is not owner/name.` : null;
    }
    case "discord": {
      const d = draft.value;
      if (!d.token.trim()) return "Paste your Discord bot token.";
      if (!/^\d{15,22}$/.test(d.guildId.trim())) return "Enter a valid numeric Discord Server (Guild) ID.";
      const badRepo = splitList(d.githubRepos).find((repo) => !/^[\w.-]+\/[\w.-]+$/.test(repo));
      if (badRepo) return `"${badRepo}" is not owner/name.`;
      if (d.voiceGuideUrl.trim() && !/^https?:\/\/\S+$/i.test(d.voiceGuideUrl.trim())) {
        return "Voice guide URL must start with https:// or http://.";
      }
      return null;
    }
    default: {
      const api = connectorKind(draft.kind).api;
      if (draft.value.way === "api" && api) {
        const missing = api.fields.find((f) => !draft.value.apiFields[f.name]?.trim());
        return missing ? `Enter the ${missing.label.toLowerCase()}.` : null;
      }
      return draft.value.signedIn ? null : "Log in first.";
    }
  }
}

const splitList = (text: string) =>
  text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

/** A label for the list that never carries a secret. */
export function draftLabel(draft: ConnectorDraft): string {
  switch (draft.kind) {
    case "database": {
      const d = draft.value;
      const where = d.dbType === "sqlite" ? d.path.trim().split(/[\\/]/).pop() || "database" : `${d.host.trim()}/${d.database.trim()}`;
      return `${d.dbType === "sqlite" ? "SQLite" : d.dbType === "postgres" ? "Postgres" : "MySQL"} · ${where}`;
    }
    case "email":
      return draft.value.address.trim();
    case "agent_mail":
      return agentMailLabel(draft.value);
    case "github": {
      const repos = splitList(draft.value.repos);
      return repos.length ? `GitHub · ${repos.join(", ")}` : "GitHub · all repositories";
    }
    case "discord": {
      const name = draft.value.serverName.trim() || draft.value.guildId.trim();
      return name ? `Discord · ${name}` : "Discord Bot";
    }
    default: {
      const way = draft.value.way === "api" ? " API" : "";
      return `${connectorKind(draft.kind).label}${way}${draft.value.account ? ` · ${draft.value.account}` : ""}`;
    }
  }
}

/** What connectors.rs `connector_create` takes: public settings apart from secrets. */
export type CreateRequest = {
  kind: ConnectorKind;
  auth: ConnectorAuth;
  label: string;
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  profile: string;
};

/** The request for a new connector. Its secrets go to the OS credential store and are never read back. */
export function createRequest(draft: ConnectorDraft): CreateRequest {
  const label = draftLabel(draft);
  switch (draft.kind) {
    case "database": {
      const d = draft.value;
      return {
        kind: "database",
        auth: "credentials",
        label,
        config: {
          db_type: d.dbType,
          ...(d.query.trim() ? { query: d.query.trim() } : d.table.trim() ? { table: d.table.trim() } : {}),
          ...(d.pkColumn.trim() ? { pk_column: d.pkColumn.trim() } : {}),
          ...(d.cursorColumn.trim() ? { cursor_column: d.cursorColumn.trim() } : {}),
          ...(d.titleColumn.trim() ? { title_column: d.titleColumn.trim() } : {}),
        },
        secrets: { DATABASE_URL: databaseConnString(d) },
        profile: "",
      };
    }
    case "email": {
      const d = draft.value;
      const preset = EMAIL_PROVIDERS.find((p) => p.id === d.provider);
      return {
        kind: "email",
        auth: "credentials",
        label,
        config: {
          protocol: "imap",
          host: d.provider === "other" ? d.host.trim() : preset?.host ?? "",
          port: Number(d.provider === "other" ? d.port.trim() : "993"),
          tls: true,
          username: d.address.trim(),
          ...(d.folder.trim() ? { folder: d.folder.trim() } : {}),
        },
        secrets: { EMAIL_APP_PASSWORD: d.appPassword },
        profile: "",
      };
    }
    case "agent_mail":
      return { ...agentMailRequest(draft.value), label };
    case "github":
      return {
        kind: "github",
        auth: "token",
        label,
        config: { repos: splitList(draft.value.repos) },
        secrets: { GITHUB_TOKEN: draft.value.token.trim() },
        profile: "",
      };
    case "discord": {
      const d = draft.value;
      return {
        kind: "discord",
        auth: "token",
        label,
        config: {
          guild_id: d.guildId.trim(),
          ...(splitList(d.watchChannels).length ? { watch_channels: splitList(d.watchChannels) } : {}),
          ...(d.welcomeChannelId.trim() ? { welcome_channel_id: d.welcomeChannelId.trim() } : {}),
          ...(d.releasesChannelId.trim() ? { releases_channel_id: d.releasesChannelId.trim() } : {}),
          ...(d.versionStatChannelId.trim() ? { version_stat_channel_id: d.versionStatChannelId.trim() } : {}),
          ...(splitList(d.githubRepos).length ? { github_repos: splitList(d.githubRepos) } : {}),
          ...(d.voiceGuideUrl.trim() ? { voice_guide_url: d.voiceGuideUrl.trim() } : {}),
          voice_replies: d.voiceReplies,
          ...(d.ttsVoice.trim() ? { tts_voice: d.ttsVoice.trim() } : {}),
        },
        secrets: { DISCORD_BOT_TOKEN: d.token.trim() },
        profile: "",
      };
    }
    default: {
      const d = draft.value;
      const api = connectorKind(draft.kind).api;
      if (d.way === "api" && api) {
        return {
          kind: draft.kind,
          auth: "api",
          label,
          config: { account: d.account.trim() },
          secrets: Object.fromEntries(api.fields.map((f) => [f.name, (d.apiFields[f.name] ?? "").trim()])),
          profile: "",
        };
      }
      return {
        kind: draft.kind,
        auth: "login-window",
        label,
        config: { account: d.account.trim() },
        secrets: {},
        profile: d.profile,
      };
    }
  }
}

/** What a company or an agent does with a connector. */
export type ConnectorUseKind = "memory" | "access";

/** The request that puts a connector to use for a company, a department or an agent. */
export function useRequest(connectorId: string, owner: ConnectorOwner, use: ConnectorUseKind, mode: ConnectorMode) {
  return {
    connectorId,
    ownerKind: owner.kind,
    ownerId: owner.id,
    departmentId: owner.departmentId ?? null,
    useKind: use,
    mode,
  };
}

/* ── What Watchman's store reports ─────────────────────────────────────── */

/** A connector's own health: whether its sign-in still works. */
export type ConnectorStatus = "ok" | "error" | "expired";

export interface Connector {
  id: string;
  kind: ConnectorKind;
  label: string;
  auth: ConnectorAuth;
  status: ConnectorStatus;
  error: string;
  /** A log-in window connector's browser profile; empty for other ways. */
  profile: string;
  /** Its public settings, never a secret (an agent mail service's addresses and who may use them). */
  config: Record<string, unknown>;
}

/** How one use of a connector is doing. */
export type UseStatus = "ok" | "syncing" | "error" | "never";

export interface ConnectorUse {
  id: string;
  connectorId: string;
  use: ConnectorUseKind;
  mode: ConnectorMode;
  /** For a company: the department it fills, or null for the company as a whole. */
  departmentId: string | null;
  status: UseStatus;
  /** ms since epoch, or null before the first sync. */
  lastSyncAt: number | null;
  itemsSynced: number;
  error: string;
}

const KINDS = new Set<ConnectorKind>(CONNECTOR_KINDS.map((k) => k.id));
const AUTHS = new Set<ConnectorAuth>(["credentials", "token", "login-window", "api", "server", "resend"]);
const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const rowsOf = (body: unknown, field: string): Record<string, unknown>[] => {
  const rows = body && typeof body === "object" ? (body as Record<string, unknown>)[field] : null;
  return Array.isArray(rows) ? rows.filter((r): r is Record<string, unknown> => !!r && typeof r === "object") : [];
};

/** Reads `{ connectors: [...] }`; a malformed row is left out, never the whole list. */
export function parseConnectors(body: unknown): Connector[] {
  return rowsOf(body, "connectors").flatMap((r): Connector[] => {
    const id = str(r.id);
    const kind = str(r.kind) as ConnectorKind;
    if (!id || !KINDS.has(kind)) return [];
    const status = r.status === "expired" || r.status === "error" ? r.status : "ok";
    const auth = AUTHS.has(r.auth as ConnectorAuth) ? (r.auth as ConnectorAuth) : connectorKind(kind).auth;
    const config = r.config && typeof r.config === "object" && !Array.isArray(r.config) ? (r.config as Record<string, unknown>) : {};
    return [{ id, kind, label: str(r.label) || connectorKind(kind).label, auth, status, error: str(r.error), profile: str(r.profile), config }];
  });
}

const USE_STATUSES = new Set<UseStatus>(["ok", "syncing", "error", "never"]);

/** Reads `{ uses: [...] }`, the same way. */
export function parseUses(body: unknown): ConnectorUse[] {
  return rowsOf(body, "uses").flatMap((r): ConnectorUse[] => {
    const id = str(r.id);
    const connectorId = str(r.connector_id);
    if (!id || !connectorId) return [];
    const owner = r.owner && typeof r.owner === "object" ? (r.owner as Record<string, unknown>) : {};
    const status = str(r.status) as UseStatus;
    const lastSync = num(r.last_sync_at);
    return [
      {
        id,
        connectorId,
        use: r.use === "access" ? "access" : "memory",
        mode: r.mode === "once" ? "once" : "live",
        departmentId: str(owner.department_id) || null,
        status: USE_STATUSES.has(status) ? status : "never",
        // Seconds in the store.
        lastSyncAt: lastSync === null ? null : lastSync * 1000,
        itemsSynced: num(r.items_synced) ?? 0,
        error: str(r.error),
      },
    ];
  });
}

/* ── Watchman's store (src-tauri/src/connectors.rs) ────────────────────── */

export async function listConnectors(): Promise<Connector[]> {
  return parseConnectors({ connectors: await invoke<unknown[]>("connectors_list") });
}

export async function createConnector(draft: ConnectorDraft): Promise<string> {
  return invoke<string>("connector_create", { ...createRequest(draft) });
}

/** Whether the connector still works, in words naming it. */
export async function testConnector(id: string): Promise<{ ok: boolean; message: string }> {
  const body = await invoke<{ ok?: unknown; message?: unknown }>("connector_test", { id });
  return { ok: body.ok === true, message: str(body.message) };
}

export async function removeConnector(id: string): Promise<void> {
  await invoke<void>("connector_remove", { id });
}

export async function listUses(owner: Pick<ConnectorOwner, "kind" | "id">): Promise<ConnectorUse[]> {
  return parseUses({ uses: await invoke<unknown[]>("connector_uses_list", { ownerKind: owner.kind, ownerId: owner.id }) });
}

export async function addUse(
  connectorId: string,
  owner: ConnectorOwner,
  use: ConnectorUseKind,
  mode: ConnectorMode,
): Promise<string> {
  return invoke<string>("connector_use_add", useRequest(connectorId, owner, use, mode));
}

export async function syncUse(id: string): Promise<number | null> {
  return num(await invoke<unknown>("connector_use_sync", { id }));
}

export async function removeUse(id: string): Promise<void> {
  await invoke<void>("connector_use_remove", { id });
}
