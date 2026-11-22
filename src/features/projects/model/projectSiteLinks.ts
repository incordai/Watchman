// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { pathKey, projectName } from "../../../shared/lib/paths";

/*
 * THE LINKS OF A PROJECT'S SITE (the owner, 2026-11-22, project links phase 1): a stable local name taken from the project's
 * folder ("recipe-box" for D:\Projects\Recipe Box), which the owner may change, and the two addresses a site has while it
 * runs: `http://recipe-box.localhost:5173/` for this computer (a browser sends any `*.localhost` name to this computer, so
 * the name needs no setup) and `http://192.168.1.20:5173/` for a phone on the same Wi-Fi. The pure part, with the owner's
 * names kept in this browser's storage; `projectSite.ts` says what runs and on which port.
 */

/** A link name is lowercase letters, digits and hyphens, 1 to 40 characters, not starting or ending with a hyphen. */
export const LINK_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/**
 * Names that stand for something else on a computer or a network, or for Watchman, and so belong to no project: a link
 * called `localhost` or `api` would be taken for the real one.
 */
export const RESERVED_LINK_NAMES: ReadonlySet<string> = new Set([
  "localhost",
  "local",
  "www",
  "api",
  "admin",
  "app",
  "mail",
  "ftp",
  "ssh",
  "dns",
  "proxy",
  "root",
  "test",
  "watchman",
  "incord",
  "inmem",
  "inbrowse",
  "insi",
  "memory",
  "engine",
  "docs",
  "status",
  "static",
  "assets",
  "cdn",
]);

/** The name a folder gets unless the owner chooses another: its name made link-safe, never empty or reserved. */
export function linkNameFor(folder: string): string {
  const base = projectName(folder)
    .normalize("NFKD")
    // Accents drop to their letter; anything else that is not a letter or digit becomes a hyphen.
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  if (!base || RESERVED_LINK_NAMES.has(base)) return base ? `${base}-site` : "project";
  return base;
}

export type LinkNameCheck = { ok: true; name: string } | { ok: false; error: string };

/**
 * Whether `wanted` may be the link name of `folder`. `taken` maps each name in use to the folder that has it. The answer
 * names the problem in plain words: a name that is not link-safe, a reserved one, one another project already has.
 */
export function checkLinkName(wanted: string, folder: string, taken: Readonly<Record<string, string>>): LinkNameCheck {
  const name = wanted.trim().toLowerCase();
  if (!name) return { ok: false, error: "Type a name for the link." };
  if (!LINK_NAME_PATTERN.test(name)) {
    return {
      ok: false,
      error: "Use only lowercase letters, numbers and hyphens (up to 40), not starting or ending with a hyphen.",
    };
  }
  if (RESERVED_LINK_NAMES.has(name)) return { ok: false, error: `"${name}" is kept for something else. Choose another name.` };
  const owner = taken[name];
  if (owner !== undefined && pathKey(owner) !== pathKey(folder)) {
    return { ok: false, error: `"${name}" is already the link of ${projectName(owner)}. Choose another name.` };
  }
  return { ok: true, name };
}

/** The default name, kept unique among `taken`: a second "app" folder gets "app-2". */
export function uniqueLinkName(folder: string, taken: Readonly<Record<string, string>>): string {
  const base = linkNameFor(folder);
  let name = base;
  for (let n = 2; ; n += 1) {
    const owner = taken[name];
    if (owner === undefined || pathKey(owner) === pathKey(folder)) return name;
    name = `${base.slice(0, 40 - String(n).length - 1)}-${n}`;
  }
}

/** What the owner chose and what was last seen for one project. */
export type SiteLinkEntry = { name: string; port?: number };

const KEY = "watchman.project-sites";

function load(): Record<string, SiteLinkEntry & { folder: string }> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const entries: Record<string, SiteLinkEntry & { folder: string }> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = value as Partial<SiteLinkEntry & { folder: string }> | null;
      if (!entry || typeof entry.name !== "string" || typeof entry.folder !== "string") continue;
      entries[key] = { folder: entry.folder, name: entry.name, ...(typeof entry.port === "number" ? { port: entry.port } : {}) };
    }
    return entries;
  } catch {
    return {};
  }
}

/** Every name in use, each with the folder that has it. */
export function takenLinkNames(): Record<string, string> {
  return Object.fromEntries(Object.values(load()).map((entry) => [entry.name, entry.folder]));
}

/** The name and last port of `folder`: the owner's choice, or the default made unique among the others. */
export function siteLinkOf(folder: string): SiteLinkEntry {
  const saved = load()[pathKey(folder)];
  if (saved) return { name: saved.name, ...(saved.port === undefined ? {} : { port: saved.port }) };
  return { name: uniqueLinkName(folder, takenLinkNames()) };
}

/** Keeps the owner's choice of name, or the port last seen, for `folder`. */
export function saveSiteLink(folder: string, entry: SiteLinkEntry): void {
  const all = load();
  all[pathKey(folder)] = { folder, name: entry.name, ...(entry.port === undefined ? {} : { port: entry.port }) };
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage refused: the name is the default again next time.
  }
}

/** The link for this computer: a name a browser sends to this computer by itself. */
export function localLink(name: string, port: number): string {
  return `http://${name}.localhost:${port}/`;
}

/** The link for a phone on the same Wi-Fi. */
export function lanLink(address: string, port: number): string {
  return `http://${address}:${port}/`;
}

export type SiteLinks = {
  local: string;
  /** The phone's link, or null when this computer's Wi-Fi address is not known. */
  phone: string | null;
  /** What to tell the owner about the phone's link, in plain words. */
  phoneNote: string;
  /** Whether the phone can open the link now. */
  phoneReady: boolean;
};

/**
 * The links of a running site, and the plain note for the phone: a site that listens only on this computer cannot be
 * opened from a phone, and the owner is told how it is told to listen on the network (`networkCommand`).
 */
export function siteLinks({
  name,
  port,
  lanAddress,
  network,
  networkCommand,
}: {
  name: string;
  port: number;
  /** This computer's address on the Wi-Fi, or null when it has none. */
  lanAddress: string | null;
  /** The site listens on the network (`readServedPort`). */
  network: boolean;
  networkCommand: string | null;
}): SiteLinks {
  const local = localLink(name, port);
  if (!lanAddress) {
    return {
      local,
      phone: null,
      phoneReady: false,
      phoneNote: "Watchman could not find this computer's address on your Wi-Fi. Connect to your Wi-Fi, then open this panel again.",
    };
  }
  const phone = lanLink(lanAddress, port);
  if (network) {
    return {
      local,
      phone,
      phoneReady: true,
      phoneNote: "Your phone must be on the same Wi-Fi as this computer. Scan the code, or type the link.",
    };
  }
  return {
    local,
    phone,
    phoneReady: false,
    phoneNote: networkCommand
      ? `This site answers only on this computer right now, so a phone cannot open it. Restart it so it listens on the network: ${networkCommand}`
      : "This site answers only on this computer right now, so a phone cannot open it. Start it so it listens on the network (usually with a host option such as --host 0.0.0.0).",
  };
}
