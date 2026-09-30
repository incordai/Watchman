import { ENGINE_API, type ConnectorOwnerKind } from "../../../config/engineApi";
import { teamCall } from "../../team/model/teamEngine";

/*
 * Connectors, and who uses them.
 *
 * A connector is one signed-in account or source (a database, a mailbox,
 * GitHub, X, LinkedIn), set up once in Settings › Connectors. Companies and
 * agents then USE connectors: to fill their memory (a company, one of its
 * departments, or an agent — each kept apart by its id, like a project), or
 * to let an agent act through the account.
 *
 * Everything runs on this machine. X and LinkedIn are read through a Watchman
 * login window whose session never leaves this machine; the rest take
 * credentials the local engine keeps.
 *
 * Routes come from `ENGINE_API.connectors` and `ENGINE_API.connectorUses`;
 * the request and response shapes are documented there.
 */

/**
 * Sites read through the member's own session in a Watchman log-in window
 * (`src-tauri/src/social_login.rs` `SITES` — keep the two lists the same).
 */
export const SOCIAL_SITES = ["x", "linkedin", "youtube", "instagram", "facebook", "tiktok", "reddit"] as const;
export type SocialSite = (typeof SOCIAL_SITES)[number];
export const isSocialSite = (kind: string): kind is SocialSite => (SOCIAL_SITES as readonly string[]).includes(kind);

export type ConnectorKind = "database" | "email" | "github" | SocialSite;

/** Live keeps pulling new data as it lands; once copies what is there now. */
export type ConnectorMode = "live" | "once";

export interface ConnectorOwner {
  kind: ConnectorOwnerKind;
  /** The company's or agent's id — its key in memory. */
  id: string;
  /** For a company: one department, or the company as a whole when absent. */
  departmentId?: string;
}

export interface ConnectorKindInfo {
  id: ConnectorKind;
  label: string;
  description: string;
  /** How the source signs in. */
  auth: "credentials" | "token" | "login-window";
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
    id: "github",
    label: "GitHub",
    description: "Issues, pull requests and discussions, with a personal access token.",
    auth: "token",
  },
  {
    id: "x",
    label: "X (Twitter)",
    description: "Your posts, mentions and messages, through your own login.",
    auth: "login-window",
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
    description: "Your posts, comments and messages, through your own login.",
    auth: "login-window",
  },
];

export const connectorKind = (id: ConnectorKind): ConnectorKindInfo =>
  CONNECTOR_KINDS.find((kind) => kind.id === id) ?? CONNECTOR_KINDS[0]!;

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

/** The connection string the engine opens, built the way the old dashboard built it (`Company.tsx` `buildConn`). */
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

/** X and LinkedIn: the session lives in Watchman's login window; only that it is signed in is recorded. */
export interface SessionDraft {
  /** The login window's browser profile (see `socialLogin.ts`). */
  profile: string;
  signedIn: boolean;
  /** A name to tell this account apart in the list. */
  account: string;
}

export const blankSession = (): SessionDraft => ({ profile: "", signedIn: false, account: "" });

export type ConnectorDraft =
  | { kind: "database"; value: DatabaseDraft }
  | { kind: "email"; value: EmailDraft }
  | { kind: "github"; value: GithubDraft }
  | { kind: SocialSite; value: SessionDraft };

export function blankDraft(kind: ConnectorKind): ConnectorDraft {
  switch (kind) {
    case "database":
      return { kind, value: blankDatabase() };
    case "email":
      return { kind, value: blankEmail() };
    case "github":
      return { kind, value: blankGithub() };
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
    case "github": {
      const d = draft.value;
      if (!d.token.trim()) return "Paste a personal access token.";
      const bad = splitList(d.repos).find((repo) => !/^[\w.-]+\/[\w.-]+$/.test(repo));
      return bad ? `"${bad}" is not owner/name.` : null;
    }
    default:
      return draft.value.signedIn ? null : "Log in first.";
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
    case "github": {
      const repos = splitList(draft.value.repos);
      return repos.length ? `GitHub · ${repos.join(", ")}` : "GitHub · all repositories";
    }
    default:
      return `${connectorKind(draft.kind).label}${draft.value.account ? ` · ${draft.value.account}` : ""}`;
  }
}

/** The engine body for a new connector. Secrets go only to the local engine, which keeps them. */
export function createRequest(draft: ConnectorDraft) {
  return { kind: draft.kind, label: draftLabel(draft), config: draftConfig(draft) };
}

/** What a company or an agent does with a connector. */
export type ConnectorUseKind = "memory" | "access";

/** The engine body that puts a connector to use for a company, a department or an agent. */
export function useRequest(connectorId: string, owner: ConnectorOwner, use: ConnectorUseKind, mode: ConnectorMode) {
  return {
    connector_id: connectorId,
    owner: { kind: owner.kind, id: owner.id, ...(owner.departmentId ? { department_id: owner.departmentId } : {}) },
    use,
    mode,
  };
}

function draftConfig(draft: ConnectorDraft): Record<string, unknown> {
  switch (draft.kind) {
    case "database": {
      const d = draft.value;
      return {
        db_type: d.dbType,
        conn_string: databaseConnString(d),
        ...(d.query.trim() ? { query: d.query.trim() } : d.table.trim() ? { table: d.table.trim() } : {}),
        ...(d.pkColumn.trim() ? { pk_column: d.pkColumn.trim() } : {}),
        ...(d.cursorColumn.trim() ? { cursor_column: d.cursorColumn.trim() } : {}),
        ...(d.titleColumn.trim() ? { title_column: d.titleColumn.trim() } : {}),
      };
    }
    case "email": {
      const d = draft.value;
      const preset = EMAIL_PROVIDERS.find((p) => p.id === d.provider);
      return {
        protocol: "imap",
        host: d.provider === "other" ? d.host.trim() : preset?.host ?? "",
        port: Number(d.provider === "other" ? d.port.trim() : "993"),
        tls: true,
        username: d.address.trim(),
        password: d.appPassword,
        ...(d.folder.trim() ? { folder: d.folder.trim() } : {}),
      };
    }
    case "github":
      return { token: draft.value.token.trim(), repos: splitList(draft.value.repos) };
    default:
      return { auth: "login-window", profile: draft.value.profile, account: draft.value.account.trim() };
  }
}

/* ── What the engine reports ───────────────────────────────────────────── */

/** A connector's own health: whether its sign-in still works. */
export type ConnectorStatus = "ok" | "error" | "expired";

export interface Connector {
  id: string;
  kind: ConnectorKind;
  label: string;
  status: ConnectorStatus;
  error: string;
  /** X / LinkedIn: the login window's browser profile; empty for other kinds. */
  profile: string;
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
const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const rowsOf = (body: unknown, field: string): Record<string, unknown>[] => {
  const rows = body && typeof body === "object" ? (body as Record<string, unknown>)[field] : null;
  return Array.isArray(rows) ? rows.filter((r): r is Record<string, unknown> => !!r && typeof r === "object") : [];
};

/** Reads `{ connectors: [...] }`; a row the engine sends malformed is left out, never the whole list. */
export function parseConnectors(body: unknown): Connector[] {
  return rowsOf(body, "connectors").flatMap((r): Connector[] => {
    const id = str(r.id);
    const kind = str(r.kind) as ConnectorKind;
    if (!id || !KINDS.has(kind)) return [];
    const status = r.status === "expired" || r.status === "error" ? r.status : "ok";
    return [{ id, kind, label: str(r.label) || connectorKind(kind).label, status, error: str(r.error), profile: str(r.profile) }];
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
        // The engine speaks seconds.
        lastSyncAt: lastSync === null ? null : lastSync * 1000,
        itemsSynced: num(r.items_synced) ?? 0,
        error: str(r.error),
      },
    ];
  });
}

/* ── Engine calls ──────────────────────────────────────────────────────── */

export async function listConnectors(): Promise<Connector[]> {
  return parseConnectors(await teamCall(ENGINE_API.connectors.list));
}

export async function createConnector(draft: ConnectorDraft): Promise<string> {
  const body = await teamCall(ENGINE_API.connectors.create, { json: createRequest(draft) });
  return str(body.id);
}

/** Whether the engine can reach the source with what it was given, in its own words when not. */
export async function testConnector(id: string): Promise<{ ok: boolean; message: string }> {
  const body = await teamCall(ENGINE_API.connectors.test(id), { json: {} });
  return { ok: body.ok === true, message: str(body.message) };
}

export async function removeConnector(id: string): Promise<void> {
  await teamCall(ENGINE_API.connectors.remove(id), { method: "DELETE" });
}

export async function listUses(owner: Pick<ConnectorOwner, "kind" | "id">): Promise<ConnectorUse[]> {
  return parseUses(await teamCall(ENGINE_API.connectorUses.list(owner.kind, owner.id)));
}

export async function addUse(
  connectorId: string,
  owner: ConnectorOwner,
  use: ConnectorUseKind,
  mode: ConnectorMode,
): Promise<string> {
  const body = await teamCall(ENGINE_API.connectorUses.create, { json: useRequest(connectorId, owner, use, mode) });
  return str(body.id);
}

export async function syncUse(id: string): Promise<number | null> {
  const body = await teamCall(ENGINE_API.connectorUses.sync(id), { json: {} });
  return num(body.items_synced);
}

export async function removeUse(id: string): Promise<void> {
  await teamCall(ENGINE_API.connectorUses.remove(id), { method: "DELETE" });
}
