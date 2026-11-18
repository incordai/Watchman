// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ProxyConfig } from "../../memory/model/proxy";

/**
 * Who the Chat window is talking to. `null` is the plain assistant; a proxy
 * target is the owner's conversation with the proxy for one project, the same
 * conversation the Proxy automation's chat shows; the team target is the
 * teammates' chat, peer to peer (`teamChat.ts`).
 */
export type ChatTarget = { kind: "proxy"; project: string } | { kind: "team" } | null;

/*
 * The proxy and the team each open in a tab of their own in the chat page's
 * top bar, titled for who is talked to (the owner, 2026-10-28: they showed as
 * "New chat"). A tab is a chat id (`chatTabs.ts`); these keys hold a colon,
 * which no chat id does (`chatMemory.ts` CHAT_ID_PREFIX, `chatStore.ts` newChatId).
 */
const TEAM_TAB = "talk:team";
const PROXY_TAB = "talk:proxy:";

/** The top-bar tab for talking to `target`. */
export function targetTab(target: NonNullable<ChatTarget>): string {
  return target.kind === "team" ? TEAM_TAB : `${PROXY_TAB}${target.project}`;
}

/** Who `tab` talks to, or null when it is a chat (or the new chat). */
export function tabTarget(tab: string | null): ChatTarget {
  if (tab === TEAM_TAB) return { kind: "team" };
  if (tab?.startsWith(PROXY_TAB) && tab.length > PROXY_TAB.length) return { kind: "proxy", project: tab.slice(PROXY_TAB.length) };
  return null;
}

/**
 * The projects the proxy can be talked to about: every one it has a brief
 * for, once each, in the engine's order. A brief without a folder is not a
 * project.
 */
export function proxyProjects(config: Pick<ProxyConfig, "briefs">): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const { project } of config.briefs) {
    const folder = project.trim();
    if (!folder || seen.has(folder)) continue;
    seen.add(folder);
    out.push(folder);
  }
  return out;
}
