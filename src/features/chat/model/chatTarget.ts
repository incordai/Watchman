import type { ProxyConfig } from "../../memory/model/proxy";

/**
 * Who the Chat window is talking to. `null` is the plain assistant; a proxy
 * target is the owner's conversation with the proxy for one project, the same
 * conversation the Proxy automation's chat shows; the team target is the
 * teammates' chat, peer to peer (`teamChat.ts`).
 */
export type ChatTarget = { kind: "proxy"; project: string } | { kind: "team" } | null;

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
