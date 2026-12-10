// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Selective Watchman memory export & paced backfill tool.
 *
 * Exports ONLY high-signal knowledge from an existing engine (Owner Profile,
 * Global Rules, Project Facts, open Beliefs/Mistakes/Lessons, and recent
 * active topics within `--days`, newest first) while skipping retired projects,
 * ephemeral benchmark temp workspaces, and old chat bloat.
 *
 * Usage:
 *   node scripts/selective-backfill.mjs export --out D:\Backups\incord-selective-export.json --days 7
 *   node scripts/selective-backfill.mjs import --in D:\Backups\incord-selective-export.json --delay-ms 350
 *   node scripts/selective-backfill.mjs import --in D:\Backups\incord-selective-export.json --project watchman --dry-run
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_BASE_URL = process.env.INCORD_MEMORY_URL || "http://127.0.0.1:9180";

const EPHEMERAL_ROOT_PATTERNS = [
  /[\\/]\.tmp-bench[\\/]/i,
  /[\\/]harbor-jobs[\\/]/i,
  /[\\/]agy_p[123](?:$|[\\/])/i,
  /[\\/]agy_host_cwd(?:$|[\\/])/i,
  /[\\/]agy-ping(?:$|[\\/])/i,
  /[\\/]route-test-project(?:$|[\\/])/i,
  /[\\/]brain-probe(?:$|[\\/])/i,
  /[\\/]claude-probe(?:$|[\\/])/i,
  /[\\/]live-proj(?:$|[\\/])/i,
  /[\\/]topic-live-/i,
  /[\\/]mod-probe(?:$|[\\/])/i,
  /[\\/]incord-backup-/i,
  /[\\/]incord-test-shop(?:$|[\\/])/i,
  /[\\/]incord-e2e-shop(?:$|[\\/])/i,
  /[\\/]hook-shadow-repo(?:$|[\\/])/i,
];

const ALWAYS_KEEP_KINDS = new Set([
  "fact",
  "mistake",
  "lesson",
  "belief",
  "rule",
  "decision",
  "issue",
  "brief",
  "preference",
]);

// Extracts a readable canonical text string from any Watchman item record schema (fact, mistake, decision, issue, etc.).
// Topic: selective memory backfill
export function formatItemText(kind, record) {
  if (!record || typeof record !== "object") return "";
  if (typeof record.text === "string" && record.text.trim()) return record.text.trim();
  const k = String(kind || "").toLowerCase();
  if (k === "mistake") {
    const parts = [];
    if (record.topic) parts.push(`[${record.topic}]`);
    if (record.claim) parts.push(String(record.claim).trim());
    if (record.outcome) parts.push(`Outcome: ${String(record.outcome).trim()}`);
    if (record.evidence) parts.push(`Evidence: ${String(record.evidence).trim()}`);
    return parts.join(" — ").trim();
  }
  if (k === "decision") {
    const parts = [];
    if (record.decision) parts.push(String(record.decision).trim());
    if (record.why) parts.push(`Why: ${String(record.why).trim()}`);
    return parts.join(" — ").trim();
  }
  if (k === "issue") {
    const parts = [];
    if (record.issue) parts.push(String(record.issue).trim());
    if (record.root_cause) parts.push(`Cause: ${String(record.root_cause).trim()}`);
    if (record.fix) parts.push(`Fix: ${String(record.fix).trim()}`);
    return parts.join(" — ").trim();
  }
  return Object.values(record)
    .filter((v) => typeof v === "string" && v.trim())
    .join(" — ")
    .trim();
}

// Parses CLI flags into a plain options object.
// Topic: selective memory backfill
export function parseArgs(argv) {
  const cmd = argv[2] || "";
  const opts = {
    baseUrl: DEFAULT_BASE_URL,
    outPath: "",
    inPath: "",
    days: 7,
    delayMs: 350,
    projectFilter: "",
    dryRun: false,
  };
  for (let i = 3; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--url" && argv[i + 1]) opts.baseUrl = argv[++i];
    else if (arg === "--out" && argv[i + 1]) opts.outPath = argv[++i];
    else if (arg === "--in" && argv[i + 1]) opts.inPath = argv[++i];
    else if (arg === "--days" && argv[i + 1]) opts.days = Number(argv[++i]) || 7;
    else if (arg === "--delay-ms" && argv[i + 1]) opts.delayMs = Math.max(0, Number(argv[++i]) || 0);
    else if (arg === "--project" && argv[i + 1]) opts.projectFilter = argv[++i].toLowerCase();
    else if (arg === "--dry-run") opts.dryRun = true;
  }
  return { cmd, opts };
}

// Performs an HTTP JSON request against the local Watchman memory engine.
// Topic: selective memory backfill
async function apiJson(baseUrl, route, init = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`${init.method || "GET"} ${route} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return body;
}

// Returns true when a registry project is an ephemeral benchmark or test folder that should be skipped.
// Topic: selective memory backfill
export function isEphemeralProject(project) {
  if (project.retired) return true;
  const roots = Array.isArray(project.roots) ? project.roots : [];
  if (roots.length === 0) return true;
  const primary = String(roots[0] || "");
  if (EPHEMERAL_ROOT_PATTERNS.some((re) => re.test(primary))) return true;
  if (/^(agy[-_]|brain-probe|claude-probe|live-proj|route-test-project|topic-live)/i.test(project.name || "")) {
    return true;
  }
  return false;
}

// Picks the primary local workspace directory for a project, preferring roots that exist on disk.
// Topic: selective memory backfill
function primaryWorkspace(project) {
  const roots = Array.isArray(project.roots) ? project.roots : [];
  const existing = roots.find((r) => {
    try {
      return fs.existsSync(r);
    } catch {
      return false;
    }
  });
  return existing || roots[0] || "";
}

// Pauses between write requests so fresh embedding jobs stay smooth and bounded.
// Topic: selective memory backfill
function sleep(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

// Exports Owner Profile, Global Rules, Project Facts, open Lessons/Beliefs, and recent topics to JSON.
// Topic: selective memory backfill
async function runExport(opts) {
  if (!opts.outPath) throw new Error("--out <file.json> is required for export");
  const cutoffMs = Date.now() - opts.days * 24 * 60 * 60 * 1000;

  const [profile, rules, registry] = await Promise.all([
    apiJson(opts.baseUrl, "/v1/memory/user/profile").catch(() => null),
    apiJson(opts.baseUrl, "/v1/memory/rules").catch(() => ({ rules: [], items: [] })),
    apiJson(opts.baseUrl, "/v1/memory/registry/projects"),
  ]);

  const rawProjects = Array.isArray(registry?.projects) ? registry.projects : [];
  const keptProjects = rawProjects
    .filter((p) => !isEphemeralProject(p))
    .sort((a, b) => (b.last_activity_ms || 0) - (a.last_activity_ms || 0));

  const projectsOut = [];
  let totalFacts = 0;
  let totalItems = 0;
  let totalRecentTopics = 0;

  for (const proj of keptProjects) {
    const cwd = primaryWorkspace(proj);
    if (!cwd) continue;
    const encCwd = encodeURIComponent(cwd);
    const encId = encodeURIComponent(proj.id);

    const [factsRes, itemsRes, topicsRes] = await Promise.all([
      apiJson(opts.baseUrl, `/v1/memory/project/facts?cwd=${encCwd}`).catch(() => ({ facts: [] })),
      apiJson(opts.baseUrl, `/v1/memory/items?project=${encId}`).catch(() => ({ items: [] })),
      apiJson(opts.baseUrl, `/v1/memory/topics?cwd=${encCwd}`).catch(() => ({ topics: [] })),
    ]);

    const facts = Array.isArray(factsRes?.facts) ? factsRes.facts : [];
    const rawItems = Array.isArray(itemsRes?.items) ? itemsRes.items : [];
    const items = rawItems.filter((it) => {
      if (it.open === false) return false;
      const kind = String(it.kind || "").toLowerCase();
      const ageDays = typeof it.age_days === "number" ? it.age_days : 999;
      return ALWAYS_KEEP_KINDS.has(kind) || ageDays <= opts.days;
    });

    const rawTopics = Array.isArray(topicsRes?.topics) ? topicsRes.topics : [];
    const recentTopics = rawTopics
      .filter((t) => {
        if (t.dormant) return false;
        const ts = t.updated_at_ms || t.last_activity_ms || t.created_at_ms || 0;
        return ts >= cutoffMs;
      })
      .sort((a, b) => (b.updated_at_ms || b.created_at_ms || 0) - (a.updated_at_ms || a.created_at_ms || 0));

    if (facts.length === 0 && items.length === 0 && recentTopics.length === 0) continue;

    totalFacts += facts.length;
    totalItems += items.length;
    totalRecentTopics += recentTopics.length;

    projectsOut.push({
      id: proj.id,
      name: proj.name,
      cwd,
      last_activity_ms: proj.last_activity_ms || 0,
      old_size_bytes: proj.size_bytes || 0,
      facts: facts.map((f) => ({
        kind: f.kind || "fact",
        line: f.line || "",
        cites: f.cites || "",
      })),
      items: items.map((it) => ({
        kind: it.kind || "fact",
        age_days: it.age_days ?? null,
        tags: it.record?.tags || it.record?.topic || "",
        text: formatItemText(it.kind, it.record),
        record: it.record || null,
      })),
      recent_topics: recentTopics.map((t) => ({
        id: t.id,
        name: t.name || t.title || t.slug || t.id,
        summary: t.summary || t.description || "",
        updated_at_ms: t.updated_at_ms || t.last_activity_ms || t.created_at_ms || 0,
      })),
    });
  }

  const bundle = {
    schema_version: 1,
    exported_at: new Date().toISOString(),
    source_url: opts.baseUrl,
    recent_days_window: opts.days,
    stats: {
      registry_total: rawProjects.length,
      exported_projects: projectsOut.length,
      skipped_ephemeral_or_empty: rawProjects.length - projectsOut.length,
      total_facts: totalFacts,
      total_items: totalItems,
      total_recent_topics: totalRecentTopics,
    },
    profile: profile?.profile || null,
    rules: Array.isArray(rules?.rules) ? rules.rules : Array.isArray(rules?.items) ? rules.items : [],
    projects: projectsOut,
  };

  fs.mkdirSync(path.dirname(path.resolve(opts.outPath)), { recursive: true });
  fs.writeFileSync(opts.outPath, JSON.stringify(bundle, null, 2), "utf8");
  console.log(JSON.stringify({ ok: true, out: opts.outPath, ...bundle.stats }, null, 2));
}

// Replays an exported selective bundle into a fresh Watchman engine, newest project first, one at a time.
// Topic: selective memory backfill
async function runImport(opts) {
  if (!opts.inPath) throw new Error("--in <file.json> is required for import");
  const bundle = JSON.parse(fs.readFileSync(opts.inPath, "utf8"));
  const projects = (Array.isArray(bundle.projects) ? bundle.projects : [])
    .filter((p) => !opts.projectFilter || String(p.name || "").toLowerCase().includes(opts.projectFilter) || String(p.id || "").toLowerCase().includes(opts.projectFilter))
    .sort((a, b) => (b.last_activity_ms || 0) - (a.last_activity_ms || 0));

  const summary = {
    dry_run: opts.dryRun,
    rules_imported: 0,
    projects_processed: 0,
    facts_imported: 0,
    lessons_imported: 0,
    errors: [],
  };

  if (!opts.projectFilter && Array.isArray(bundle.rules)) {
    for (const rule of bundle.rules) {
      const text = typeof rule === "string" ? rule : rule?.text || rule?.line || rule?.rule || "";
      if (!text.trim()) continue;
      if (opts.dryRun) {
        summary.rules_imported++;
        continue;
      }
      try {
        await apiJson(opts.baseUrl, "/v1/memory/rules", {
          method: "POST",
          body: JSON.stringify({ text, scope: rule?.scope || "global" }),
        });
        summary.rules_imported++;
        await sleep(opts.delayMs);
      } catch (err) {
        summary.errors.push(`rule: ${err.message}`);
      }
    }
  }

  for (const proj of projects) {
    console.log(`[backfill] Project ${proj.name} (${proj.cwd}) — ${proj.facts.length} facts, ${proj.items.length} lessons/beliefs`);
    summary.projects_processed++;

    for (const fact of proj.facts || []) {
      if (!fact.line?.trim()) continue;
      if (opts.dryRun) {
        summary.facts_imported++;
        continue;
      }
      try {
        await apiJson(opts.baseUrl, "/v1/memory/project/facts", {
          method: "POST",
          body: JSON.stringify({
            cwd: proj.cwd,
            kind: fact.kind || "fact",
            line: fact.line,
            cites: fact.cites || "",
          }),
        });
        summary.facts_imported++;
        await sleep(opts.delayMs);
      } catch (err) {
        summary.errors.push(`fact(${proj.name}): ${err.message}`);
      }
    }

    // Newest items first so fresh activity lands before older proven facts/mistakes.
    const sortedItems = [...(proj.items || [])].sort((a, b) => (a.age_days ?? 9999) - (b.age_days ?? 9999));
    for (const item of sortedItems) {
      if (!item.text?.trim()) continue;
      if (opts.dryRun) {
        summary.lessons_imported++;
        continue;
      }
      try {
        await apiJson(opts.baseUrl, "/v1/memory/lesson_write", {
          method: "POST",
          body: JSON.stringify({
            cwd: proj.cwd,
            kind: item.kind || "fact",
            text: item.text,
            tags: item.tags || "",
          }),
        });
        summary.lessons_imported++;
        await sleep(opts.delayMs);
      } catch (err) {
        summary.errors.push(`item(${proj.name}): ${err.message}`);
      }
    }
  }

  console.log(JSON.stringify({ ok: summary.errors.length === 0, ...summary }, null, 2));
}

// Entrypoint dispatching export or import subcommands.
// Topic: selective memory backfill
async function main() {
  const { cmd, opts } = parseArgs(process.argv);
  if (cmd === "export") {
    await runExport(opts);
  } else if (cmd === "import") {
    await runImport(opts);
  } else {
    console.error("Usage: node scripts/selective-backfill.mjs <export|import> [--out FILE | --in FILE] [--days 7] [--delay-ms 350] [--project NAME] [--dry-run]");
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err?.stack || String(err));
    process.exit(1);
  });
}
