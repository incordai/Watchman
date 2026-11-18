// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

export type UserLink = {
  url: string;
  host: string;
  displayUrl: string;
  githubWorkItem?: GithubWorkItemLink;
};

export type GithubWorkItemLink = {
  kind: "pr" | "issue";
  repo: string;
  number: number;
};

export type UserMessageLink = {
  link: UserLink;
  beforeText: string;
  afterText: string;
};

export type LinkPreviewMetadata = {
  title: string | null;
  faviconDataUrl: string | null;
};

const metadataCache = new Map<string, Promise<LinkPreviewMetadata>>();

/** Find the first web URL and preserve the rest of the user's message. */
export function parseUserMessageLink(text: string): UserMessageLink | null {
  const match = /https?:\/\/[^\s<>"']+/i.exec(text);
  if (!match) return null;

  const value = trimUrlPunctuation(match[0]);
  const link = parseHttpUrl(value);
  if (!link) return null;

  return {
    link,
    beforeText: text.slice(0, match.index),
    afterText: text.slice(match.index + value.length),
  };
}

/** Kept as a small utility for callers that need the stricter exact-URL rule. */
export function parseStandaloneHttpUrl(text: string): UserLink | null {
  const value = text.trim();
  if (!value || /\s/.test(value)) return null;
  return parseHttpUrl(value);
}

function parseHttpUrl(value: string): UserLink | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.username ||
    parsed.password ||
    !parsed.hostname
  ) {
    return null;
  }

  const host = parsed.hostname.replace(/\.$/, "").toLowerCase();
  const displayHost = host.startsWith("www.") ? host.slice(4) : host;
  const suffix = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}${parsed.hash}`;
  const workItem = githubWorkItem(parsed, displayHost);

  return {
    url: parsed.href,
    host: displayHost,
    displayUrl: `${displayHost}${suffix}`,
    ...(workItem ? { githubWorkItem: workItem } : {}),
  };
}

function githubWorkItem(
  url: URL,
  displayHost: string,
): GithubWorkItemLink | null {
  if (displayHost !== "github.com") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 4) return null;
  const resource = parts[2]?.toLowerCase();
  if (resource !== "pull" && resource !== "issues") return null;
  const numberText = parts[3] ?? "";
  if (!/^[1-9]\d*$/.test(numberText)) return null;
  const number = Number(numberText);
  if (!Number.isSafeInteger(number)) return null;

  const owner = decodePathPart(parts[0] ?? "");
  const name = decodePathPart(parts[1] ?? "");
  if (!owner || !name || /[\s/]/.test(owner) || /[\s/]/.test(name)) return null;

  return {
    kind: resource === "pull" ? "pr" : "issue",
    repo: `${owner}/${name}`,
    number,
  };
}

function decodePathPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return "";
  }
}

function trimUrlPunctuation(value: string): string {
  let end = value.length;
  while (end > 0 && /[.,!;:]/.test(value[end - 1])) end -= 1;

  for (const [opening, closing] of [
    ["(", ")"],
    ["[", "]"],
    ["{", "}"],
  ]) {
    while (
      value.slice(0, end).endsWith(closing) &&
      count(value.slice(0, end), closing) > count(value.slice(0, end), opening)
    ) {
      end -= 1;
    }
  }
  return value.slice(0, end);
}

function count(value: string, character: string): number {
  return value.split(character).length - 1;
}

/** A web address's site (`https://host`), or null for anything that is not a plain http(s) address. */
export function siteOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Icons by site: one read per site, however many of its links a reply has. */
const siteIcons = new Map<string, Promise<string | null>>();

/**
 * A site's icon as a data URL, read from its home page by `fetch_link_preview`
 * (src-tauri/src/link_preview.rs: the page's own icon, else /favicon.ico; private
 * addresses refused). Null when the site has none, or off the desktop app. A site
 * without an icon is remembered; one that could not be reached is asked again
 * next time, as `fetchLinkPreviewMetadata` does. Shown beside every web link in
 * a reply by AgentMarkdown.tsx `MarkdownLink`.
 */
export function siteIcon(site: string): Promise<string | null> {
  const known = siteIcons.get(site);
  if (known) return known;
  const pending = fetchLinkPreviewMetadata(`${site}/`).then(
    // A command that answers nothing (the phone/web client's bridge, a backend with no
    // preview) is a site with no icon: reading it must not throw, which no handler below
    // catches and which surfaced as an unhandled rejection for every link in a reply.
    (metadata) => metadata?.faviconDataUrl ?? null,
    () => {
      siteIcons.delete(site);
      return null;
    },
  );
  siteIcons.set(site, pending);
  return pending;
}

export function fetchLinkPreviewMetadata(
  url: string,
): Promise<LinkPreviewMetadata> {
  const cached = metadataCache.get(url);
  if (cached) return cached;

  const pending = invoke<LinkPreviewMetadata>("fetch_link_preview", { url });
  metadataCache.set(url, pending);
  pending.catch(() => metadataCache.delete(url));
  return pending;
}
