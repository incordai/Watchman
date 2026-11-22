// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readServedPort, detectSite, type ServedPort, type SiteFiles, type SiteStart } from "./projectSite";

/*
 * RUNNING A PROJECT'S SITE (project links, phase 1): the command goes into a Watchman terminal the owner can watch, like
 * any other, and the port is read from what that terminal prints. The terminal and the file reads come from the window
 * (`hooks/useProjectSiteHost.ts` registers them), so this part is plain and tested with a fake.
 */

/** What running a site needs from the window. */
export type SiteHost = {
  /** Opens a terminal tab in the project, titled `title`, starting in `cwd`; returns its id. */
  openTerminal(projectPath: string, cwd: string, title: string): string;
  /** Whether the terminal's shell has started. */
  running(id: string): Promise<boolean>;
  write(id: string, data: string): Promise<void>;
  /** The terminal's recent output, escape sequences included, or null. */
  read(id: string): Promise<string | null>;
  wait(ms: number): Promise<void>;
  /** This computer's address on the local network, or null. */
  lanAddress(): Promise<string | null>;
  /** The names of a folder's top-level entries, and the text of its package.json (null when it has none). */
  readFiles(folder: string): Promise<SiteFiles>;
  /** Opens `url` in a Watchman Browser tab, beside the project's own pages. */
  openLink(url: string, folder: string): Promise<string | null>;
  /** The window runs on Windows (a plain page is served with `python`, not `python3`). */
  windows: boolean;
};

let registered: SiteHost | null = null;

/** The window gives its terminals and files here, once it has them; null when it goes. */
export function setProjectSiteHost(host: SiteHost | null): void {
  registered = host;
}

export function projectSiteHost(): SiteHost | null {
  return registered;
}

/** What a folder runs to serve its site, or null when nothing in it says. */
export async function detectProjectSite(host: SiteHost, folder: string): Promise<SiteStart | null> {
  return detectSite(await host.readFiles(folder), { windows: host.windows });
}

/** How long a new terminal's shell has to start before the command is dropped. */
const START_WAIT_MS = 10_000;
const POLL_MS = 250;

export type SiteRun = { terminalId: string; command: string };

/**
 * Types the site's command into a new terminal in the project's folder. With `network` the command is the one that listens
 * on the network (`SiteStart.networkCommand`), for the phone's link. The terminal is the owner's tab: it stays open to read,
 * and Ctrl-C in it stops the site.
 */
export async function runSite(
  host: SiteHost,
  folder: string,
  start: SiteStart,
  { name, network = false }: { name: string; network?: boolean },
): Promise<SiteRun> {
  const command = network && start.networkCommand ? start.networkCommand : start.command;
  const terminalId = host.openTerminal(folder, folder, `${name} site`);
  for (let waited = 0; waited < START_WAIT_MS; waited += POLL_MS) {
    if (await host.running(terminalId)) {
      await host.write(terminalId, `${command}\r`);
      return { terminalId, command };
    }
    await host.wait(POLL_MS);
  }
  throw new Error("The terminal opened but its shell did not start, so the site was not started.");
}

/**
 * Starts the site again in the terminal it already runs in, told to listen on the network (the phone's link needs it): the
 * running program is stopped with Ctrl-C, and the network command typed in once its shell is back. The terminal and its
 * history stay; the port is read again from what the new command prints.
 */
export async function restartOnNetwork(host: SiteHost, terminalId: string, start: SiteStart): Promise<SiteRun> {
  const command = start.networkCommand ?? start.command;
  await host.write(terminalId, "\x03");
  await host.wait(800);
  await host.write(terminalId, `${command}\r`);
  return { terminalId, command };
}

/**
 * The port the site printed, once it has: read from the terminal until a server address shows, or until `timeoutMs`.
 * Null when it never printed one (it failed, or it prints no address): the terminal shows why.
 */
export async function waitForPort(
  host: SiteHost,
  terminalId: string,
  timeoutMs = 60_000,
  /** Only what the terminal printed after this many characters: a restart is not read from the run before it. */
  since = 0,
): Promise<ServedPort | null> {
  for (let waited = 0; waited < timeoutMs; waited += 500) {
    const found = readServedPort(((await host.read(terminalId)) ?? "").slice(since));
    if (found) return found;
    await host.wait(500);
  }
  return null;
}
