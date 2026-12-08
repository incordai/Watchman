// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  ACCOUNT_RISK_NOTE,
  blankDatabase,
  blankDraft,
  blankEmail,
  connectorKind,
  createRequest,
  isSocialSite,
  SOCIAL_SITES,
  databaseConnString,
  draftLabel,
  draftProblem,
  parseConnectors,
  parseUses,
  useRequest,
  type ConnectorDraft,
} from "./connectors";

describe("database sources", () => {
  it("builds the connection string the engine opens, escaping credentials", () => {
    const d = { ...blankDatabase(), dbType: "postgres" as const, host: "db.local", database: "crm", username: "ana@x", password: "p:w/d" };
    expect(databaseConnString(d)).toBe("postgres://ana%40x:p%3Aw%2Fd@db.local:5432/crm");
    expect(databaseConnString({ ...d, dbType: "mysql", username: "", password: "" })).toBe("mysql://db.local:3306/crm");
    expect(databaseConnString({ ...blankDatabase(), path: "  C:\\data\\shop.db " })).toBe("C:\\data\\shop.db");
  });

  it("asks for what is missing before anything is sent", () => {
    expect(draftProblem(blankDraft("database"))).toBe("Enter the path to the database file.");
    const pg: ConnectorDraft = { kind: "database", value: { ...blankDatabase(), dbType: "postgres", host: "h" } };
    expect(draftProblem(pg)).toBe("Enter the database name.");
    expect(draftProblem({ kind: "database", value: { ...pg.value, database: "d", port: "54x" } })).toBe("The port is a number.");
    expect(draftProblem({ kind: "database", value: { ...pg.value, database: "d" } })).toBeNull();
  });

  it("sends a query in place of a table, and only the columns given", () => {
    const draft: ConnectorDraft = {
      kind: "database",
      value: { ...blankDatabase(), path: "a.db", table: "orders", query: "select * from orders where paid", cursorColumn: "updated_at" },
    };
    const body = createRequest(draft);
    expect(body.kind).toBe("database");
    expect(body.config).toEqual({
      db_type: "sqlite",
      query: "select * from orders where paid",
      cursor_column: "updated_at",
    });
    // The connection string can hold the password: it goes with the secrets.
    expect(body.secrets).toEqual({ DATABASE_URL: "a.db" });
  });
});

describe("email sources", () => {
  it("uses the provider's IMAP server over TLS", () => {
    const draft: ConnectorDraft = { kind: "email", value: { ...blankEmail(), address: "me@gmail.com", appPassword: "abcd efgh" } };
    expect(draftProblem(draft)).toBeNull();
    const body = createRequest(draft);
    expect(body.config).toMatchObject({ protocol: "imap", host: "imap.gmail.com", port: 993, tls: true, username: "me@gmail.com" });
    expect(body.secrets).toEqual({ EMAIL_APP_PASSWORD: "abcd efgh" });
    expect(JSON.stringify(body.config)).not.toContain("abcd efgh");
  });

  it("needs a server and port for any other mailbox", () => {
    const other: ConnectorDraft = { kind: "email", value: { ...blankEmail(), provider: "other", address: "a@b.co", appPassword: "x" } };
    expect(draftProblem(other)).toBe("Enter the IMAP server.");
    expect(draftProblem({ kind: "email", value: { ...other.value, host: "mail.b.co" } })).toBeNull();
  });
});

describe("labels", () => {
  it("never carry a secret", () => {
    const pg: ConnectorDraft = {
      kind: "database",
      value: { ...blankDatabase(), dbType: "postgres", host: "h", database: "d", username: "u", password: "hunter2" },
    };
    const mail: ConnectorDraft = { kind: "email", value: { ...blankEmail(), address: "me@x.co", appPassword: "hunter2" } };
    const gh: ConnectorDraft = { kind: "github", value: { token: "ghp_hunter2", repos: "acme/api, acme/web" } };
    for (const draft of [pg, mail, gh]) expect(draftLabel(draft)).not.toContain("hunter2");
    expect(draftLabel(gh)).toBe("GitHub · acme/api, acme/web");
  });

  it("rejects a repository that is not owner/name", () => {
    expect(draftProblem({ kind: "github", value: { token: "t", repos: "acme/api, nope" } })).toBe('"nope" is not owner/name.');
  });

  it("validates Discord bot token, numeric server ID, repos, and voice guide URL without leaking the secret", () => {
    const empty = blankDraft("discord");
    expect(draftProblem(empty)).toBe("Paste your Discord bot token.");
    const badGuild: ConnectorDraft = {
      kind: "discord",
      value: { ...(empty as Extract<ConnectorDraft, { kind: "discord" }>).value, token: "bot_secret_123", guildId: "abc" },
    };
    expect(draftProblem(badGuild)).toBe("Enter a valid numeric Discord Server (Guild) ID.");
    const valid: ConnectorDraft = {
      kind: "discord",
      value: {
        ...(empty as Extract<ConnectorDraft, { kind: "discord" }>).value,
        token: "bot_secret_123",
        guildId: "946447046339068004",
        serverName: "Incord AI",
        watchChannels: "watchman-general, community-help",
        releasesChannelId: "1579273419000000001",
        githubRepos: "incordai/Watchman, incordai/Insi",
        voiceGuideUrl: "https://incord.ai/voice-guide/index.json",
        voiceReplies: true,
      },
    };
    expect(draftProblem(valid)).toBeNull();
    const req = createRequest(valid);
    expect(req.kind).toBe("discord");
    expect(req.auth).toBe("token");
    expect(req.label).toBe("Discord · Incord AI");
    expect(req.secrets).toEqual({ DISCORD_BOT_TOKEN: "bot_secret_123" });
    expect(JSON.stringify(req.config) + req.label).not.toContain("bot_secret_123");
    expect(req.config).toMatchObject({
      guild_id: "946447046339068004",
      watch_channels: ["watchman-general", "community-help"],
      github_repos: ["incordai/Watchman", "incordai/Insi"],
      voice_guide_url: "https://incord.ai/voice-guide/index.json",
      voice_replies: true,
    });
  });
});

describe("social sites", () => {
  it("every one is a connector kind signed in through the log-in window, and needs a log-in first", () => {
    for (const site of SOCIAL_SITES) {
      expect(connectorKind(site).id).toBe(site);
      expect(connectorKind(site).auth).toBe("login-window");
      expect(isSocialSite(site)).toBe(true);
      const draft = blankDraft(site);
      expect(draftProblem(draft)).toBe("Log in first.");
      const request = createRequest({
        kind: site,
        value: { way: "account", profile: "p-1", signedIn: true, apiFields: {}, account: " me " },
      } as ConnectorDraft);
      expect(request).toMatchObject({ auth: "login-window", profile: "p-1", config: { account: "me" }, secrets: {} });
    }
    expect(isSocialSite("email")).toBe(false);
  });

  it("offers the official API as a second way only where Watchman can use one (Reddit, X)", () => {
    expect(SOCIAL_SITES.filter((site) => connectorKind(site).api)).toEqual(["x", "reddit"]);
    const reddit: ConnectorDraft = {
      kind: "reddit",
      value: { way: "api", profile: "p-9", signedIn: false, apiFields: { REDDIT_CLIENT_ID: " id-1 " }, account: "" },
    };
    expect(draftProblem(reddit)).toBe("Enter the client secret.");
    const full: ConnectorDraft = { ...reddit, value: { ...reddit.value, apiFields: { REDDIT_CLIENT_ID: " id-1 ", REDDIT_CLIENT_SECRET: "s3cret" } } };
    expect(draftProblem(full)).toBeNull();
    const request = createRequest(full);
    // An API connector keeps no log-in profile; its keys go only with the secrets.
    expect(request).toMatchObject({ kind: "reddit", auth: "api", profile: "", secrets: { REDDIT_CLIENT_ID: "id-1", REDDIT_CLIENT_SECRET: "s3cret" } });
    expect(JSON.stringify(request.config) + request.label).not.toContain("s3cret");
    expect(request.label).toBe("Reddit API");
  });

  it("warns that signing in lets research read the site as you", () => {
    expect(ACCOUNT_RISK_NOTE).toMatch(/^\* Signing in lets research read this site as you\. The site may limit or lock accounts that look automated\.$/);
  });

  it("includes WhatsApp Web, Telegram Web, and Gmail Web as login-window connectors", () => {
    for (const site of ["whatsapp", "telegram", "gmail_web"] as const) {
      expect(SOCIAL_SITES).toContain(site);
      expect(connectorKind(site).auth).toBe("login-window");
      expect(connectorKind(site).api).toBeUndefined();
    }
  });
});

describe("uses", () => {
  it("names the connector, its owner by id, and what it is used for", () => {
    expect(useRequest("con-1", { kind: "company", id: "co-1", departmentId: "dep-2" }, "memory", "live")).toEqual({
      connectorId: "con-1",
      ownerKind: "company",
      ownerId: "co-1",
      departmentId: "dep-2",
      useKind: "memory",
      mode: "live",
    });
    expect(useRequest("con-1", { kind: "agent", id: "agent-7" }, "access", "once")).toMatchObject({
      ownerKind: "agent",
      ownerId: "agent-7",
      departmentId: null,
    });
  });
});

describe("the store's lists", () => {
  it("keeps good connectors, drops malformed ones", () => {
    const list = parseConnectors({
      connectors: [
        { id: "c1", kind: "x", label: "@me", status: "expired", profile: "p-1" },
        { id: "c2", kind: "fax" },
        { kind: "database" },
        null,
        { id: "c3", kind: "database", status: "weird" },
      ],
    });
    expect(list.map((c) => c.id)).toEqual(["c1", "c3"]);
    expect(list[0]).toMatchObject({ status: "expired", profile: "p-1", auth: "login-window" });
    expect(list[1]).toMatchObject({ status: "ok", label: "Database", profile: "", auth: "credentials" });
    expect(parseConnectors({})).toEqual([]);
  });

  it("reads uses, with seconds as ms", () => {
    const uses = parseUses({
      uses: [
        { id: "u1", connector_id: "c1", use: "memory", mode: "once", status: "ok", last_sync_at: 10, items_synced: 4, owner: { department_id: "dep-1" } },
        { id: "u2" },
        { id: "u3", connector_id: "c2", use: "access", status: "weird" },
      ],
    });
    expect(uses.map((u) => u.id)).toEqual(["u1", "u3"]);
    expect(uses[0]).toMatchObject({ mode: "once", lastSyncAt: 10_000, itemsSynced: 4, departmentId: "dep-1" });
    expect(uses[1]).toMatchObject({ use: "access", status: "never", mode: "live", lastSyncAt: null });
  });
});
