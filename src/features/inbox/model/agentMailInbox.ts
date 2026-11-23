// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import type { InboxItem } from "./githubTasks";

/*
 * EMAIL IN THE INBOX (the owner, 2026-11-22): every agent test inbox (`agent_email_inboxes`) and every address the owner listed
 * in Settings › Connectors › Email for agents (`agent_mail_inbox`), shown beside GitHub's items: sender, subject, time, read or
 * unread (the Inbox's own read status, `inboxSeen.ts`). A message opens as plain text (`openEmailItem`).
 *
 * Mail is written by anyone: its words are shown as text (React escapes them), never as HTML or Markdown, and no link in it is
 * opened by the app. Both commands are the window's own, not agent tools: what an agent may read is decided natively
 * (src-tauri/src/agent_email/provider.rs).
 */

type Listed = { id: string; from: string; subject: string; atMs: number };
type AgentInbox = { id: string; address: string; service: string; session: string; messages: Listed[]; error?: string };
type OwnerAddress = { connector: string; service: string; address: string; name: string; messages: Listed[]; error?: string };

/** Where a message is: an agent's test inbox, or an owner address on a saved service. */
export type EmailWhere = { kind: "inbox"; inbox: string; message: string } | { kind: "address"; connector: string; message: string };

const SEP = "|";

/** The item id that says where its message is (`inbox|<inbox id>|<message id>` or `address|<connector id>|<message id>`). */
export function emailItemId(where: EmailWhere): string {
  return where.kind === "inbox" ? ["inbox", where.inbox, where.message].join(SEP) : ["address", where.connector, where.message].join(SEP);
}

export function emailWhere(id: string | undefined): EmailWhere | null {
  const [kind, holder, message, ...rest] = (id ?? "").split(SEP);
  if (!holder || !message || rest.length) return null;
  if (kind === "inbox") return { kind, inbox: holder, message };
  if (kind === "address") return { kind, connector: holder, message };
  return null;
}

const iso = (ms: number) => new Date(ms > 0 ? ms : 0).toISOString();

function item(message: Listed, where: EmailWhere, address: string, label: string, service: string): InboxItem {
  return {
    provider: "email",
    kind: "email",
    id: emailItemId(where),
    identifier: address,
    number: 0,
    title: message.subject.trim() || "(no subject)",
    url: "",
    state: "open",
    updatedAt: iso(message.atMs),
    labels: [{ name: label, color: "6b7280" }],
    assignees: [{ login: message.from }],
    draft: false,
    repo: address,
    teamName: service,
    projectPath: "",
  };
}

/** Agent inboxes' and owner addresses' messages as Inbox items, plus the errors to show per address. */
export async function listEmailItems(): Promise<InboxItem[]> {
  const [inboxes, addresses] = await Promise.all([invoke<AgentInbox[]>("agent_email_inboxes"), invoke<OwnerAddress[]>("agent_mail_inbox")]);
  const items: InboxItem[] = [];
  for (const inbox of Array.isArray(inboxes) ? inboxes : []) {
    for (const m of inbox.messages ?? []) items.push(item(m, { kind: "inbox", inbox: inbox.id, message: m.id }, inbox.address, inbox.address, `Agent test inbox · ${inbox.service}`));
  }
  for (const owner of Array.isArray(addresses) ? addresses : []) {
    const label = owner.name ? `${owner.name} · ${owner.address}` : owner.address;
    for (const m of owner.messages ?? []) items.push(item(m, { kind: "address", connector: owner.connector, message: m.id }, owner.address, label, owner.service));
  }
  return items;
}

/** What an opened message shows: plain text only. */
export type OpenedEmail = { from: string; subject: string; text: string };

export async function openEmailItem(item: Pick<InboxItem, "id">): Promise<OpenedEmail> {
  const where = emailWhere(item.id);
  if (!where) throw new Error("This email can no longer be opened.");
  return where.kind === "inbox"
    ? invoke<OpenedEmail>("agent_email_open", { id: where.inbox, message: where.message })
    : invoke<OpenedEmail>("agent_mail_open", { connector: where.connector, id: where.message });
}

/** How many unread messages each address has, for the Email list's labels. */
export function unreadByAddress(items: readonly InboxItem[], unread: (item: InboxItem) => boolean): Map<string, number> {
  const counts = new Map<string, number>();
  for (const it of items) {
    if (it.provider !== "email") continue;
    const address = it.identifier ?? "";
    counts.set(address, (counts.get(address) ?? 0) + (unread(it) ? 1 : 0));
  }
  return counts;
}
