// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * PROJECT LINKS, PHASE 1 (the owner, 2026-11-22; local and offline, no tunnel and no server yet). Watchman knows how to run
 * a project's site, finds the port it serves on from what it prints, and gives the owner two links: a stable one named
 * after the project folder, for this computer, and one for a phone on the same Wi-Fi. This file is the pure part: what a
 * folder runs, what a terminal's output says, and the links. `projectSiteLinks.ts` names the project, `projectSiteRun.ts`
 * runs it in a Watchman terminal, and `ui/ProjectSitePanel.tsx` shows it.
 */

/** What Watchman knows about a folder, from its top-level file names and its package.json (if any). */
export type SiteFiles = {
  /** The text of package.json, or null when there is none. */
  packageJson: string | null;
  /** The names (not paths) of the folder's top-level entries. */
  names: readonly string[];
};

export type SiteKind =
  | "vite"
  | "next"
  | "astro"
  | "nuxt"
  | "react-scripts"
  | "angular"
  | "parcel"
  | "webpack"
  | "node-script"
  | "static";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

/** How a project's site starts, and how to start it so a phone on the Wi-Fi can reach it. */
export type SiteStart = {
  kind: SiteKind;
  /** A name the owner reads: "Vite", "Next.js", "A plain page". */
  label: string;
  /** The command that runs it, as typed into a terminal. */
  command: string;
  /** The port the tool serves on unless told otherwise; the real one is read from its output. */
  defaultPort: number;
  /** The same command, told to listen on the network. Null when it already does. */
  networkCommand: string | null;
  /** Whether `command` already listens on the network, so a phone can reach it. */
  listensOnNetwork: boolean;
};

/** The names a package.json script may have, first match wins. */
const SCRIPT_ORDER = ["dev", "start", "preview", "serve"] as const;

type Framework = {
  kind: Exclude<SiteKind, "node-script" | "static">;
  label: string;
  /** A dependency whose presence says it. */
  dependency: string;
  port: number;
  /** What to add to the script so it listens on the network (`HOST=0.0.0.0` is an environment variable, the rest are flags). */
  network: { flag: string } | { env: string };
};

/** In the order they are told apart: a meta-framework before the bundler it is built on. */
const FRAMEWORKS: readonly Framework[] = [
  { kind: "next", label: "Next.js", dependency: "next", port: 3000, network: { flag: "-H 0.0.0.0" } },
  { kind: "nuxt", label: "Nuxt", dependency: "nuxt", port: 3000, network: { flag: "--host" } },
  { kind: "astro", label: "Astro", dependency: "astro", port: 4321, network: { flag: "--host" } },
  { kind: "angular", label: "Angular", dependency: "@angular/cli", port: 4200, network: { flag: "--host 0.0.0.0" } },
  { kind: "react-scripts", label: "Create React App", dependency: "react-scripts", port: 3000, network: { env: "HOST=0.0.0.0" } },
  { kind: "vite", label: "Vite", dependency: "vite", port: 5173, network: { flag: "--host" } },
  { kind: "parcel", label: "Parcel", dependency: "parcel", port: 1234, network: { flag: "--host 0.0.0.0" } },
  { kind: "webpack", label: "webpack", dependency: "webpack-dev-server", port: 8080, network: { flag: "--host 0.0.0.0" } },
];

/** The package manager a folder uses, from its lock file (npm when none says otherwise). */
export function packageManagerOf(names: readonly string[]): PackageManager {
  if (names.includes("pnpm-lock.yaml")) return "pnpm";
  if (names.includes("yarn.lock")) return "yarn";
  if (names.includes("bun.lockb") || names.includes("bun.lock")) return "bun";
  return "npm";
}

/** `npm run dev`, `pnpm dev`, `yarn dev`, `bun run dev`; `npm start` for start (npm has a shorthand for it). */
export function scriptCommand(manager: PackageManager, script: string): string {
  if (manager === "npm") return script === "start" ? "npm start" : `npm run ${script}`;
  if (manager === "bun") return `bun run ${script}`;
  return `${manager} ${script}`;
}

/** The same command with arguments for the script itself: npm needs `--` before them, the others do not. */
function withArguments(manager: PackageManager, command: string, extra: string): string {
  return manager === "npm" ? `${command} -- ${extra}` : `${command} ${extra}`;
}

type PackageJson = {
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
};

function parsePackage(text: string | null): PackageJson | null {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as PackageJson) : null;
  } catch {
    return null;
  }
}

/** How a plain page is served: Python is on a Mac and most Linux; Windows calls it `python`. It listens on every interface. */
function staticStart(windows: boolean): SiteStart {
  return {
    kind: "static",
    label: "A plain web page",
    command: `${windows ? "python" : "python3"} -m http.server 8000`,
    defaultPort: 8000,
    networkCommand: null,
    listensOnNetwork: true,
  };
}

/**
 * What a folder runs to serve its site, or null when nothing in it says. A package.json script (dev, then start, preview,
 * serve) wins, named after the framework whose package it depends on; a folder with only an index.html is a plain page.
 * The tool's own default port is a guess: the real one is read from the terminal's output (`readServedPort`).
 */
export function detectSite(files: SiteFiles, { windows = false }: { windows?: boolean } = {}): SiteStart | null {
  const pkg = parsePackage(files.packageJson);
  if (pkg) {
    const scripts = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
    const script = SCRIPT_ORDER.find((name) => typeof scripts[name] === "string" && String(scripts[name]).trim() !== "");
    if (script) {
      const manager = packageManagerOf(files.names);
      const command = scriptCommand(manager, script);
      const body = String(scripts[script]);
      const dependencies = { ...pkg.devDependencies, ...pkg.dependencies };
      // The script's own text names its tool too (`"dev": "vite"`), for a project that installs it another way.
      const framework = FRAMEWORKS.find((entry) => entry.dependency in dependencies || new RegExp(`\\b${entry.dependency.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\b`).test(body));
      if (!framework) {
        // A script we know nothing about: it is run as written, and its output says the port.
        return { kind: "node-script", label: `The "${script}" script`, command, defaultPort: 3000, networkCommand: null, listensOnNetwork: false };
      }
      const listensAlready = /(--host(?![\w-])|-H\s+0\.0\.0\.0|HOST=0\.0\.0\.0)/.test(body);
      const network = framework.network;
      const networkCommand =
        listensAlready
          ? null
          : "env" in network
            ? `${network.env} ${command}`
            : withArguments(manager, command, network.flag);
      return {
        kind: framework.kind,
        label: framework.label,
        command,
        defaultPort: framework.port,
        networkCommand,
        listensOnNetwork: listensAlready,
      };
    }
  }
  if (files.names.includes("index.html")) return staticStart(windows);
  return null;
}

/** What a site's terminal said about where it serves. */
export type ServedPort = {
  port: number;
  /** The tool printed an address a phone could use: it listens on the network, not only on this computer. */
  network: boolean;
  /** The first address printed, as printed. */
  url: string | null;
};

/** Escape sequences (colors, cursor moves) a terminal's raw text carries. */
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i;

/**
 * The port a dev server printed and whether it listens on the network, from the terminal's text: the address lines every
 * tool prints ("Local: http://localhost:5173/", "Network: http://192.168.1.4:5173/", "Listening on http://0.0.0.0:3000",
 * "ready - started server on 0.0.0.0:3000, url: http://localhost:3000"), and Python's "Serving HTTP on 0.0.0.0 port 8000".
 * Null until one of them has been printed.
 */
export function readServedPort(output: string): ServedPort | null {
  const text = output.replace(ESCAPES, "");
  let port: number | null = null;
  let url: string | null = null;
  let network = false;
  const seen = (host: string, found: number, address: string | null) => {
    if (found < 1 || found > 65535) return;
    port ??= found;
    if (address && url === null) url = address;
    // 0.0.0.0 and :: are every interface; any other address that is not loopback is the network's.
    if (host === "0.0.0.0" || host === "::" || host === "[::]" || !LOOPBACK.test(host)) network = true;
  };
  for (const match of text.matchAll(/\bhttps?:\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+):(\d{2,5})(?:\/[^\s)]*)?/gi)) {
    seen(match[1]!, Number(match[2]), match[0]);
  }
  // "started server on 0.0.0.0:3000" and "listening on :::8000" carry no scheme.
  for (const match of text.matchAll(/\b(?:on|at)\s+(0\.0\.0\.0|\[?::\]?|[0-9]{1,3}(?:\.[0-9]{1,3}){3}):(\d{2,5})\b/gi)) {
    seen(match[1]!, Number(match[2]), null);
  }
  for (const match of text.matchAll(/\bServing HTTP on (\S+) port (\d{2,5})\b/gi)) {
    seen(match[1]!, Number(match[2]), `http://localhost:${match[2]}/`);
  }
  for (const match of text.matchAll(/\b(?:listening|running|started|serving)\b[^\n]*?\bport\s+(\d{2,5})\b/gi)) {
    seen("localhost", Number(match[1]), `http://localhost:${match[1]}/`);
  }
  return port === null ? null : { port, network, url };
}
