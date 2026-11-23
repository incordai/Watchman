// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/*
 * EMAIL FOR AGENTS (Settings › Connectors; the owner, 2026-11-22).
 *
 * Which service agents' internet inboxes (`email.new {"via":"internet"}`) are made on: mail.tm (built in, no setup), the
 * owner's own mail server (SMTP to send, IMAP to read) or Resend. The last two ARE connectors, of kind "agent_mail"
 * (`connectors.ts`): made in the connector dialog, listed, tested (`connector_test`) and removed like every other one, their
 * passwords and API key sent once to the OS credential store and never read back here. This file holds only their forms, the
 * choice of one, their addresses and who may use them (src-tauri/src/agent_email/provider.rs, which also enforces them).
 *
 * Each saved service lists the owner's own addresses on its domain (info@, support@), each with a display name and, per kind
 * of Watchman agent, a "can read" and a "can reply" switch, all off by default. An agent never sends: it writes a draft, and
 * the owner sends it from a card (AgentMailDraftCards).
 */

/** The kinds of Watchman agent an address can be opened to (provider.rs ROLES). */
export const AGENT_ROLES = ["orchestrator", "session", "proxy", "auditor", "insi"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export const AGENT_ROLE_LABELS: Record<AgentRole, string> = {
  orchestrator: "Orchestrator (lead and workers)",
  session: "Session agents",
  proxy: "Proxy",
  auditor: "Auditor",
  insi: "Insi",
};

export type MailServiceKind = "server" | "resend";

export interface RoleAccess {
  read: boolean;
  reply: boolean;
}

export interface OwnerAddress {
  address: string;
  name: string;
  access: Partial<Record<AgentRole, RoleAccess>>;
}

/** What of an "agent_mail" connector these pages need: its way in and its public settings. */
export interface MailService {
  id: string;
  auth: string;
  label: string;
  /** Public settings only: never a password or key. */
  config: Record<string, unknown>;
}

const str = (value: unknown) => (typeof value === "string" ? value : "");

/** A service's addresses, read from its public settings; a malformed row is left out, a role not named has both switches off. */
export function addressesOf(service: Pick<MailService, "config">): OwnerAddress[] {
  return parseAddresses(service.config.addresses);
}

function parseAddresses(value: unknown): OwnerAddress[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row): OwnerAddress[] => {
    if (!row || typeof row !== "object") return [];
    const r = row as Record<string, unknown>;
    const address = str(r.address);
    if (!address) return [];
    const access: Partial<Record<AgentRole, RoleAccess>> = {};
    const raw = r.access && typeof r.access === "object" ? (r.access as Record<string, unknown>) : {};
    for (const role of AGENT_ROLES) {
      const a = raw[role];
      if (a && typeof a === "object") {
        const v = a as Record<string, unknown>;
        access[role] = { read: v.read === true, reply: v.reply === true };
      }
    }
    return [{ address, name: str(r.name), access }];
  });
}

/** The domain a service's addresses must be on. */
export function serviceDomain(service: Pick<MailService, "auth" | "config">): string {
  if (service.auth === "resend") return str(service.config.domain).trim().toLowerCase();
  return str(service.config.address).split("@")[1]?.trim().toLowerCase() ?? "";
}

/* ── Forms ─────────────────────────────────────────────────────────────── */

export type Security = "tls" | "starttls";

export interface ServerDraft {
  address: string;
  smtpHost: string;
  smtpPort: string;
  smtpSecurity: Security;
  smtpUser: string;
  smtpPassword: string;
  imapHost: string;
  imapPort: string;
  imapSecurity: Security;
  imapUser: string;
  imapPassword: string;
  folder: string;
}

export const blankServer = (): ServerDraft => ({
  address: "",
  smtpHost: "",
  smtpPort: "465",
  smtpSecurity: "tls",
  smtpUser: "",
  smtpPassword: "",
  imapHost: "",
  imapPort: "993",
  imapSecurity: "tls",
  imapUser: "",
  imapPassword: "",
  folder: "",
});

/** The usual port for each security, filled in when the owner switches. */
export const DEFAULT_PORT: Record<"smtp" | "imap", Record<Security, string>> = {
  smtp: { tls: "465", starttls: "587" },
  imap: { tls: "993", starttls: "143" },
};

export interface ResendDraft {
  apiKey: string;
  domain: string;
  accountEmail: string;
}

export const blankResend = (): ResendDraft => ({ apiKey: "", domain: "", accountEmail: "" });

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const HOST = /^(?=.{1,253}$)([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const PORT = (text: string) => /^\d{1,5}$/.test(text.trim()) && Number(text) >= 1 && Number(text) <= 65535;
const LINE = (text: string) => !/[\r\n]/.test(text);

export const isEmail = (text: string) => EMAIL.test(text.trim());
export const isHost = (text: string) => HOST.test(text.trim());

/** What is still missing in a mail server form, in words; null when it can be saved. */
export function serverProblem(d: ServerDraft): string | null {
  if (!isEmail(d.address)) return "Enter the mailbox's email address.";
  for (const [side, host, port, user, password] of [
    ["SMTP", d.smtpHost, d.smtpPort, d.smtpUser, d.smtpPassword],
    ["IMAP", d.imapHost, d.imapPort, d.imapUser, d.imapPassword],
  ] as const) {
    if (!isHost(host)) return `Enter the ${side} server, like mail.example.com.`;
    if (!PORT(port)) return `The ${side} port is a number from 1 to 65535.`;
    if (!user.trim() || !LINE(user)) return `Enter the ${side} user.`;
    if (!password || !LINE(password)) return `Enter the ${side} password.`;
  }
  if (!LINE(d.folder) || /["\\]/.test(d.folder)) return "The folder name is one line, without quotes.";
  return null;
}

/** What is still missing in a Resend form, in words; null when it can be saved. */
export function resendProblem(d: ResendDraft): string | null {
  if (!d.apiKey.trim() || !LINE(d.apiKey)) return "Paste the Resend API key.";
  if (!isHost(d.domain)) return "Enter the receiving domain, like abc123.resend.app.";
  if (d.accountEmail.trim() && !isEmail(d.accountEmail)) return "The account's email is not a valid address.";
  return null;
}

/** `connector_create`'s request for a mail server: public settings apart from the two passwords. */
export function serverRequest(d: ServerDraft) {
  const address = d.address.trim().toLowerCase();
  return {
    kind: "agent_mail" as const,
    auth: "server" as const,
    label: `Mail server · ${address}`,
    config: {
      address,
      smtp_host: d.smtpHost.trim().toLowerCase(),
      smtp_port: Number(d.smtpPort.trim()),
      smtp_security: d.smtpSecurity,
      smtp_user: d.smtpUser.trim(),
      imap_host: d.imapHost.trim().toLowerCase(),
      imap_port: Number(d.imapPort.trim()),
      imap_security: d.imapSecurity,
      imap_user: d.imapUser.trim(),
      ...(d.folder.trim() ? { folder: d.folder.trim() } : {}),
      addresses: [],
    },
    secrets: { SMTP_PASSWORD: d.smtpPassword, IMAP_PASSWORD: d.imapPassword },
    profile: "",
  };
}

/** `connector_create`'s request for Resend: the key apart from the public settings. */
export function resendRequest(d: ResendDraft) {
  const domain = d.domain.trim().toLowerCase();
  return {
    kind: "agent_mail" as const,
    auth: "resend" as const,
    label: `Resend · ${domain}`,
    config: { domain, ...(d.accountEmail.trim() ? { account_email: d.accountEmail.trim() } : {}), addresses: [] },
    secrets: { RESEND_API_KEY: d.apiKey.trim() },
    profile: "",
  };
}

/** The connector dialog's draft for an "agent_mail" connector: a mail server or Resend (`connectors.ts` ConnectorDraft). */
export interface AgentMailDraft {
  way: MailServiceKind;
  server: ServerDraft;
  resend: ResendDraft;
}

export const blankAgentMail = (): AgentMailDraft => ({ way: "server", server: blankServer(), resend: blankResend() });

export const agentMailProblem = (d: AgentMailDraft): string | null => (d.way === "server" ? serverProblem(d.server) : resendProblem(d.resend));

export const agentMailRequest = (d: AgentMailDraft) => (d.way === "server" ? serverRequest(d.server) : resendRequest(d.resend));

/** A label for the connector list, never a secret. */
export const agentMailLabel = (d: AgentMailDraft): string => agentMailRequest(d).label;

/** What is wrong with an address list, in words; null when it can be saved. */
export function addressesProblem(addresses: readonly OwnerAddress[], domain: string): string | null {
  const seen = new Set<string>();
  for (const a of addresses) {
    const address = a.address.trim().toLowerCase();
    if (!isEmail(address)) return `"${a.address}" is not an email address.`;
    if (address.split("@")[1] !== domain) return `${address} is not on ${domain}.`;
    if (seen.has(address)) return `${address} is listed twice.`;
    seen.add(address);
    if (a.name.length > 100 || !LINE(a.name) || /[<>"]/.test(a.name)) return `The name for ${address} is one short line.`;
  }
  return addresses.length > 20 ? "A connection lists at most 20 addresses." : null;
}

/* ── Watchman's side (src-tauri/src/agent_email/provider.rs) ───────────── */

/** The saved "agent_mail" connector agents' internet inboxes are made on, or "" for mail.tm. */
export async function chosenMailService(): Promise<string> {
  return str(await invoke<unknown>("agent_mail_chosen"));
}

export async function chooseMailService(id: string): Promise<void> {
  await invoke<void>("agent_mail_choose", { id });
}

export async function saveAddresses(id: string, addresses: OwnerAddress[]): Promise<void> {
  const clean = addresses.map((a) => ({ address: a.address.trim().toLowerCase(), name: a.name.trim(), access: a.access }));
  await invoke<void>("agent_mail_update", { id, addresses: clean });
}

/** The test of a built-in service, which has no connector: one real call, in plain words. Saved ones use `testConnector`. */
export async function testBuiltIn(id: "mailtm" | "local"): Promise<{ ok: boolean; message: string }> {
  const body = await invoke<{ ok?: unknown; message?: unknown }>("agent_mail_test", { id });
  return { ok: body.ok === true, message: str(body.message) };
}

/* ── Drafts an agent wrote, for the owner to send ──────────────────────── */

/** The event a new draft arrives by (provider.rs DRAFT_EVENT). */
export const DRAFT_EVENT = "agent-mail-draft";

export interface MailDraft {
  id: string;
  session: string;
  role: string;
  from: string;
  fromName: string;
  to: string;
  subject: string;
  body: string;
  createdMs: number;
}

export function parseDraft(row: unknown): MailDraft | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const id = str(r.id);
  if (!id) return null;
  return {
    id,
    session: str(r.session),
    role: str(r.role),
    from: str(r.from),
    fromName: str(r.fromName),
    to: str(r.to),
    subject: str(r.subject),
    body: str(r.body),
    createdMs: typeof r.createdMs === "number" ? r.createdMs : 0,
  };
}

export async function waitingDrafts(): Promise<MailDraft[]> {
  const rows = await invoke<unknown[]>("agent_mail_drafts");
  return (Array.isArray(rows) ? rows : []).map(parseDraft).filter((d): d is MailDraft => d !== null);
}

/** The owner's Send (with any edit) or Discard. */
export async function decideDraft(id: string, decision: "send" | "discard", edit?: { to?: string; subject?: string; body?: string }): Promise<void> {
  await invoke<void>("agent_mail_decide", { id, decision, edit: edit ?? null });
}
