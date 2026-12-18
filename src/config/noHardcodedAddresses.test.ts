// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * NO ADDRESS OF OURS IS WRITTEN INTO THE CODE (the owner, 2026-11-05: "stop
 * hardcoding anything, all should be in settings").
 *
 * Every address Incord ships (its cloud, site and pairing page, where models and
 * tools are downloaded, the TrendKia source, Inbrowse, install links, its own
 * social pages) is in `src-tauri/memory-engine.json`. This reads every non-test
 * source file of the window (`src`) and the app (`src-tauri/src`) and fails when
 * one spells an http(s) address anywhere else, so the next fix cannot put one back.
 *
 * What it does not count, the whole list of exceptions and why:
 *   - this machine (`127.*`, `localhost`, `[::1]`, `0.0.0.0`) and addresses built
 *     at run time (`https://${host}`, `http://{base}`);
 *   - reserved example names (`*.example`, `*.test`, `*.invalid`, `example.com`);
 *   - XML names that are written into a file and never fetched (GLOBAL_HOSTS);
 *   - the third-party services the owner connects to or the app reads, by FILE
 *     (THIRD_PARTY): a file may spell only the hosts listed for it, so a new host
 *     in one of them, or any address in another file, fails here;
 *   - comments, `#[cfg(test)]` items and test files.
 */

/** Spelled anywhere: not services we reach. */
const GLOBAL_HOSTS: Record<string, string> = {
  "www.w3.org": "an XML/SVG namespace, written into a document and never fetched",
  "schemas.microsoft.com": "the Windows Task Scheduler XML namespace in the task file",
  "www.apple.com": "the property-list DOCTYPE in a launch agent file",
};

interface Group {
  why: string;
  files: string[];
  hosts: string[];
}

/** Third-party services, by the files that talk to them. `*.x` is any subdomain of x. */
const THIRD_PARTY: Group[] = [
  {
    why: "the code hosts and trackers the owner connects (GitHub, GitLab, Azure DevOps, Linear, Jira): their APIs and the pages and images they serve",
    files: [
      "src-tauri/src/projects/fs.rs",
      "src-tauri/src/integrations/social_calls.rs",
      "src-tauri/src/integrations/gitlab.rs",
      "src-tauri/src/integrations/azure_devops.rs",
      "src-tauri/src/integrations/linear.rs",
      "src-tauri/src/runtime/web.rs",
      "src/features/inbox/model/githubTasks.ts",
      "src/features/inbox/model/inboxMedia.ts",
      "src/features/inbox/model/ciRepair.ts",
      "src/features/inbox/model/githubPrChecks.ts",
      "src/features/inbox/ui/CheckEvidence.tsx",
      "src/features/sessions/data/sessionStore.ts",
      "src/features/sessions/model/sessionWorkItem.ts",
      "src/features/sessions/ui/LinkSessionWorkItemDialog.tsx",
      "src/features/settings/ui/InboxSettings.tsx",
      "src/features/settings/ui/JiraSettings.tsx",
    ],
    hosts: [
      "api.github.com",
      "github.com",
      "www.github.com",
      "cli.github.com",
      "*.githubusercontent.com",
      "gitlab.com",
      "dev.azure.com",
      "api.linear.app",
      "uploads.linear.app",
      "id.atlassian.com",
      "lh3.googleusercontent.com",
      "www.reddit.com",
    ],
  },
  {
    why: "the AI vendors' own usage and identity endpoints, read for the owner's account",
    files: [
      "src-tauri/src/integrations/rate_limits.rs",
      "src-tauri/src/integrations/pi_usage.rs",
      "src-tauri/src/integrations/account_identity.rs",
    ],
    hosts: ["api.anthropic.com", "chatgpt.com", "opencode.ai", "api.openai.com"],
  },
  {
    why: "the web search and page-reading providers the owner chooses between, and their sign-up pages",
    files: ["src-tauri/src/agents/web_reader.rs", "src/features/chat/model/research/webProviders.ts"],
    hosts: [
      "api.exa.ai",
      "docs.exa.ai",
      "api.perplexity.ai",
      "docs.perplexity.ai",
      "api.search.brave.com",
      "api-dashboard.search.brave.com",
      "api.tavily.com",
      "docs.tavily.com",
      "customsearch.googleapis.com",
      "developers.google.com",
      "s.jina.ai",
      "jina.ai",
      "serpapi.com",
      "html.duckduckgo.com",
      "www.bing.com",
    ],
  },
  {
    why: "the social sites' own sign-in pages, opened in the app's browser so the owner can sign in",
    files: ["src-tauri/src/integrations/social_login.rs"],
    hosts: [
      "accounts.google.com",
      "mail.google.com",
      "web.telegram.org",
      "web.whatsapp.com",
      "www.facebook.com",
      "www.instagram.com",
      "www.linkedin.com",
      "www.reddit.com",
      "www.tiktok.com",
      "www.youtube.com",
      "x.com",
    ],
  },
  {
    why: "the shape of an address in a usage message (`http://HOST:PORT`), not an address",
    files: ["src-tauri/src/runtime/serve.rs"],
    hosts: ["host"],
  },
  {
    // SPEC CHANGED: the memory engine reads these sources now; Watchman keeps only the addresses each source's
    // identity recognises (research/sources/engine.ts), so one story under two spellings is one candidate.
    why: "the public sources a chat's research recognises by address (Hacker News, Reddit, YouTube), read by the memory engine",
    files: ["src/features/chat/model/research/sources/"],
    hosts: ["news.ycombinator.com", "www.reddit.com", "www.youtube.com"],
  },
  {
    why: "where the free keys of the research sources the memory engine reads are made (Settings › Research)",
    files: ["src/features/chat/model/research/savedKeys.ts"],
    hosts: ["www.semanticscholar.org", "openalex.org"],
  },
  {
    why: "a sample link in the chat prompt's instructions, showing the model how to write a link; the app never opens it",
    files: ["src/features/chat/model/chatPrompt.ts"],
    hosts: ["www.imdb.com"],
  },
  {
    why: "public EVM block explorers and mobile wallet WalletConnect deep-link hosts (BNB, ETH, Polygon, Base)",
    files: ["src/features/profile/model/cryptoPayments.ts"],
    hosts: [
      "bscscan.com",
      "etherscan.io",
      "polygonscan.com",
      "basescan.org",
      "link.trustwallet.com",
      "metamask.app.link",
    ],
  },
  {
    why: "placeholder example in Settings › Profile › Personal Vault for a payment link",
    files: ["src/features/profile/model/privacyVault.ts"],
    hosts: ["buy.stripe.com"],
  },
  {
    why: "Discord Bot REST API used to verify a saved Discord connector token and guild",
    files: ["src-tauri/src/integrations/connectors.rs"],
    hosts: ["discord.com"],
  },
  {
    why: "official third-party IdP placeholder templates in Settings › Agents › Identity (WAG)",
    files: ["src/features/settings/model/wagClient.ts"],
    hosts: [
      "*.okta.com",
      "*.auth0.com",
      "login.microsoftonline.com",
      "graph.microsoft.com",
      "*.cloudflareaccess.com",
    ],
  },
  {
    why: "GitHub git-remote SSH-to-HTTPS normalizer and placeholder example in Settings › Secrets › Project Connections",
    files: [
      "src/features/settings/ui/ProjectConnectionsPanel.tsx",
      "src-tauri/src/projects/project_secrets.rs",
    ],
    hosts: ["github.com"],
  },
  {
    why: "fallback favicon services for news sites (TechCrunch, The Next Web, etc.) whose /favicon.ico returns 404 or Cloudflare challenge",
    files: ["src/features/chat/ui/NewsBox.tsx"],
    hosts: ["www.google.com", "icons.duckduckgo.com"],
  },
  {
    why: "Watchman Operator default browser home URL when opening a blank browser tab",
    files: ["src/features/agent-app/model/watchmanOperatorBridge.ts"],
    hosts: ["google.com"],
  },
  {
    why: "official Google MediaPipe hand GestureRecognizer and FaceLandmarker .task model bundles cached locally on first enable",
    files: [
      "src/features/spatial/model/mediapipeHandGesture.ts",
      "src/features/spatial/model/mediapipeHeadGesture.ts",
    ],
    hosts: ["storage.googleapis.com"],
  },
  {
    why: "third-party web app launchers in the Spatial Air Menu when a native desktop app is not installed",
    files: ["src/features/spatial/model/spatialHudCatalog.ts"],
    hosts: [
      "x.com",
      "www.youtube.com",
      "music.youtube.com",
      "open.spotify.com",
      "github.com",
      "mail.google.com",
      "tv.apple.com",
      "drive.google.com",
      "docs.new",
      "www.instagram.com",
      "www.tiktok.com",
      "chatgpt.com",
      "claude.ai",
      "search.brave.com",
      "app.slack.com",
    ],
  },
  {
    why: "live public BTC/ETH price ticker in the Spatial Air Menu brief & widget",
    files: [
      "src/features/spatial/model/spatialVoiceTour.ts",
      "src/features/spatial/ui/SpatialGestureHud.tsx",
    ],
    hosts: ["api.coingecko.com"],
  },
];

const isReserved = (host: string): boolean =>
  /(^|\.)(example|test|invalid|localhost)$/.test(host) || /(^|\.)example\.(com|org|net)$/.test(host);

const isLocal = (host: string): boolean =>
  host.startsWith("127.") || host === "localhost" || host.startsWith("[::1]") || host === "0.0.0.0";

const hostMatches = (pattern: string, host: string): boolean =>
  pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) : pattern === host;

/** The end of a comment starting at `i`, or -1. */
function commentEnd(b: string, i: number): number {
  if (b.startsWith("//", i)) {
    const nl = b.indexOf("\n", i);
    return nl < 0 ? b.length : nl;
  }
  if (b.startsWith("/*", i)) {
    let depth = 1;
    let j = i + 2;
    while (j < b.length && depth > 0) {
      if (b.startsWith("/*", j)) {
        depth += 1;
        j += 2;
      } else if (b.startsWith("*/", j)) {
        depth -= 1;
        j += 2;
      } else j += 1;
    }
    return j;
  }
  return -1;
}

/** The end of a string or character literal starting at `i`, or -1. `rust` also reads raw strings and tells a lifetime from a character. */
function literalEnd(b: string, i: number, rust: boolean): number {
  const c = b[i]!;
  if (rust) {
    const prevWord = i > 0 && /[A-Za-z0-9_]/.test(b[i - 1]!);
    const rawAt = c === "r" && !prevWord ? i + 1 : c === "b" && !prevWord && b[i + 1] === "r" ? i + 2 : -1;
    if (rawAt >= 0) {
      let j = rawAt;
      let hashes = 0;
      while (b[j] === "#") {
        hashes += 1;
        j += 1;
      }
      if (b[j] === '"') {
        const close = `"${"#".repeat(hashes)}`;
        const end = b.indexOf(close, j + 1);
        return end < 0 ? b.length : end + close.length;
      }
    }
    if (c === "'") {
      if (b[i + 1] === "\\") {
        const end = b.indexOf("'", i + 3);
        return end < 0 ? b.length : end + 1;
      }
      return b[i + 2] === "'" ? i + 3 : -1;
    }
  }
  if (c === '"' || (!rust && (c === "'" || c === "`"))) {
    let j = i + 1;
    while (j < b.length) {
      if (b[j] === "\\") j += 2;
      else if (b[j] === c) return j + 1;
      else if (b[j] === "\n" && c !== "`" && !rust) return -1;
      else j += 1;
    }
    return rust || c === "`" ? b.length : -1;
  }
  return -1;
}

/** The end of the item a Rust `#[cfg(test)]` stands before. */
function skipItem(b: string, start: number): number {
  let braces = 0;
  let nest = 0;
  let entered = false;
  let i = start;
  while (i < b.length) {
    const skip = commentEnd(b, i);
    const lit = skip < 0 ? literalEnd(b, i, true) : -1;
    if (skip >= 0 || lit >= 0) {
      i = Math.max(skip, lit);
      continue;
    }
    const c = b[i]!;
    if (c === "(" || c === "[") nest += 1;
    else if (c === ")" || c === "]") nest = Math.max(0, nest - 1);
    else if (c === "{") {
      braces += 1;
      entered = true;
    } else if (c === "}") {
      braces = Math.max(0, braces - 1);
      if (entered && braces === 0) return i + 1;
    } else if (c === ";" && !entered && nest === 0) return i + 1;
    i += 1;
  }
  return i;
}

/** End of a Rust test-only `#[cfg(...)]` attribute starting at `i` (`cfg(test)` or `cfg(all(..., test, ...))`), or -1. */
function testCfgEnd(src: string, i: number): number {
  if (!src.startsWith("#[cfg(", i)) return -1;
  let depth = 0;
  let j = i + "#[cfg".length;
  while (j < src.length) {
    if (src[j] === "(") depth += 1;
    else if (src[j] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
    j += 1;
  }
  if (depth !== 0 || src[j] !== ")") return -1;
  let close = j + 1;
  while (close < src.length && /\s/.test(src[close]!)) close += 1;
  if (src[close] !== "]") return -1;
  const inner = src.slice(i + "#[cfg(".length, j).trim();
  if (inner === "test") return close + 1;
  const allMatch = /^all\(([\s\S]+)\)$/.exec(inner);
  if (!allMatch) return -1;
  // Split `all(...)` arguments at top level so nested `not(test)` is never mistaken for `test`.
  const args: string[] = [];
  let argDepth = 0;
  let start = 0;
  const body = allMatch[1]!;
  for (let k = 0; k < body.length; k += 1) {
    if (body[k] === "(") argDepth += 1;
    else if (body[k] === ")") argDepth -= 1;
    else if (body[k] === "," && argDepth === 0) {
      args.push(body.slice(start, k).trim());
      start = k + 1;
    }
  }
  args.push(body.slice(start).trim());
  return args.includes("test") ? close + 1 : -1;
}

/** The source as code only: comments (and, in Rust, `#[cfg(test)]` items) blanked, strings kept, newlines kept. */
export function codeOnly(src: string, rust: boolean): string {
  let out = "";
  let i = 0;
  const newlines = (from: number, to: number) => src.slice(from, to).replace(/[^\n]/g, "");
  while (i < src.length) {
    const comment = commentEnd(src, i);
    const cfgEnd = comment < 0 && rust ? testCfgEnd(src, i) : -1;
    if (comment >= 0) {
      out += newlines(i, comment);
      i = comment;
    } else if (cfgEnd >= 0) {
      const end = skipItem(src, cfgEnd);
      out += newlines(i, end);
      i = end;
    } else {
      const lit = literalEnd(src, i, rust);
      if (lit >= 0) {
        out += src.slice(i, lit);
        i = lit;
      } else {
        out += src[i];
        i += 1;
      }
    }
  }
  return out;
}

/** Every `[line, host]` of an http(s) address in `code`. */
export function addressesIn(code: string): Array<[number, string]> {
  const found: Array<[number, string]> = [];
  code.split("\n").forEach((line, n) => {
    for (const m of line.matchAll(/https?:\/\/([A-Za-z0-9\-._[\]{}$:]*)/g)) {
      const raw = m[1]!;
      if (!raw || raw.startsWith("{") || raw.startsWith("$")) continue;
      const host = (raw.startsWith("[") ? raw : raw.split(":")[0]!).toLowerCase();
      if (host) found.push([n + 1, host]);
    }
  });
  return found;
}

/** Why `host` may be spelled in `file`, or null when it may not. */
export function allowedBecause(file: string, host: string): string | null {
  if (isLocal(host)) return "this machine";
  if (isReserved(host)) return "a reserved example name";
  if (GLOBAL_HOSTS[host]) return GLOBAL_HOSTS[host]!;
  for (const g of THIRD_PARTY) {
    if (g.files.some((f) => file === f || (f.endsWith("/") && file.startsWith(f))) && g.hosts.some((h) => hostMatches(h, host))) {
      return g.why;
    }
  }
  return null;
}

/** Every `[line, host]` written in `text`, the source of `file`, that is not allowed there: what the scan reports. */
export function spelledIn(file: string, text: string): Array<[number, string]> {
  return addressesIn(codeOnly(text, file.endsWith(".rs"))).filter(([, host]) => !allowedBecause(file, host));
}

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function isTestFile(path: string): boolean {
  const parts = path.split("/");
  const name = parts[parts.length - 1]!;
  return (
    /\.(test|spec)\.tsx?$/.test(name) ||
    name.endsWith(".d.ts") ||
    name.endsWith("_tests.rs") ||
    name === "tests.rs" ||
    parts.some((p) => ["__tests__", "tests", "node_modules", ".backups", "target"].includes(p))
  );
}

function sources(dir: string, into: string[] = []): string[] {
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) sources(rel, into);
    else if (/\.(tsx?|rs)$/.test(entry.name) && !isTestFile(rel)) into.push(rel);
  }
  return into;
}

describe("no address of ours is written into the code", () => {
  it("every non-test source spells only what the exceptions list allows", () => {
    const files = [...sources("src"), ...sources("src-tauri/src")];
    expect(files.length, "the scan found the sources").toBeGreaterThan(300);
    const spelled: string[] = [];
    for (const file of files) {
      for (const [line, host] of spelledIn(file, readFileSync(join(ROOT, file.split("/").join(sep)), "utf8"))) {
        spelled.push(`${file}:${line}  ${host}`);
      }
    }
    expect(
      spelled,
      "an address is written into the code: put it in src-tauri/memory-engine.json and read it from there, or, if it is a third-party service the app talks to, add it to THIRD_PARTY with its reason",
    ).toEqual([]);
    // It reads every source file: about a second alone, longer than vitest's 5 s default when the machine is busy
    // (it timed out inside the full suite while a build ran, 2026-11-17), so it gets a minute.
  }, 60_000);

  it("reads the settings file's addresses from the file and nowhere else", () => {
    // The addresses that moved are still in the one file, so the scan has something to protect.
    const settings = readFileSync(join(ROOT, "src-tauri", "memory-engine.json"), "utf8");
    for (const host of ["api.incord.ai", "watchman.incord.ai", "mcp.trendkia.com", "api.github.com/repos/incordai/Inbrowse"]) {
      expect(settings, host).toContain(host);
    }
  });

  it("finds a planted address and ignores comments, tests and what is not a service", () => {
    const rust = [
      'const A: &str = "https://api.cloud.real.net/v1";', // line 1: found
      '// const B: &str = "https://commented.net";',
      'fn me() -> &\'static str { "http://127.0.0.1:9180/v1" }',
      'fn only_a_scheme(u: &str) -> bool { u.starts_with("https://") }',
      "#[cfg(test)]",
      "mod tests {",
      '    fn braces() -> (char, &\'static str) { (\'{\', "}{ https://still-a-test.net") }',
      "}",
      "#[cfg(all(unix, test))]",
      "mod unix_tests {",
      '    const U: &str = "https://unix-test-only.net";',
      "}",
      "#[cfg(not(test))]",
      'const E: &str = "https://prod-only.net/x";', // line 14: found, not a test item
      'const D: &str = r#"{ "url": "https://raw.net/x" }"#;', // line 15: found, after the test modules
    ].join("\n");
    // What the scan SEES: loopback included (it only reads), but not the comment, the
    // test modules or the bare scheme.
    expect(addressesIn(codeOnly(rust, true))).toEqual([
      [1, "api.cloud.real.net"],
      [3, "127.0.0.1"],
      [14, "prod-only.net"],
      [15, "raw.net"],
    ]);
    // What it REPORTS: only the written production ones, loopback being allowed.
    expect(spelledIn("src-tauri/src/x.rs", rust)).toEqual([
      [1, "api.cloud.real.net"],
      [14, "prod-only.net"],
      [15, "raw.net"],
    ]);
    const ts = ['const a = "https://real.net/x"; // https://in-a-comment.net', "const b = `https://${host}/v1`;", "/* https://block.net */"].join("\n");
    expect(addressesIn(codeOnly(ts, false))).toEqual([[1, "real.net"]]);
    // The exceptions are by file and by host: the same host elsewhere is refused.
    expect(allowedBecause("src-tauri/src/integrations/linear.rs", "api.linear.app")).not.toBeNull();
    expect(allowedBecause("src-tauri/src/other.rs", "api.linear.app")).toBeNull();
    expect(allowedBecause("src-tauri/src/integrations/linear.rs", "api.incord.ai")).toBeNull();
    expect(allowedBecause("src/features/inbox/model/inboxMedia.ts", "raw.githubusercontent.com")).not.toBeNull();
  });
});
