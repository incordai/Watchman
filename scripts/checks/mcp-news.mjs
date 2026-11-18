#!/usr/bin/env node
// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Check (GLOBAL RULE 22) for the hourly MCP news refresh (src-tauri/src/mcp_sources.rs,
// src/features/plugins/model/mcpSources.ts): the default source still answers the way
// Watchman reads it. It opens an MCP session, searches one interest in English, reads the
// first article as JSON, and fails when any step breaks or the article has no summary —
// the shape `parse_articles` and `article_brief` depend on. Read-only: nothing is written.
// Registered in .incord/watch.toml. Run: node scripts/checks/mcp-news.mjs [url]

const URL_ = process.argv[2] ?? "https://mcp.trendkia.com";
const HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };

function message(body) {
  try {
    return JSON.parse(body);
  } catch {
    const data = body
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    return JSON.parse(data);
  }
}

async function post(body, session) {
  const res = await fetch(URL_, {
    method: "POST",
    headers: session ? { ...HEADERS, "mcp-session-id": session } : HEADERS,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`${body.method} answered ${res.status}`);
  return { session: res.headers.get("mcp-session-id"), text: await res.text() };
}

async function call(session, id, name, args) {
  const { text } = await post({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }, session);
  const answer = message(text);
  if (answer.error || answer.result?.isError) throw new Error(`${name} failed: ${JSON.stringify(answer.error ?? answer.result)}`);
  return String(answer.result?.content?.[0]?.text ?? "");
}

try {
  const hello = await post({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "watchman-check", version: "1" } },
  });
  if (!hello.session) throw new Error("no mcp-session-id on initialize");
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, hello.session);
  // The latest articles, whose addresses carry the categories the interests are
  // matched to and which stand in when nothing matches (mcp_sources.rs category_of, recent_articles).
  const recent = await call(hello.session, 4, "list_recent_articles", { limit: 30, lang: "en" });
  const categories = new Set([...recent.matchAll(/^- URL:\s*https:\/\/[^/]+\/en\/([^/\s]+)\/\S+/gm)].map((m) => m[1].toLowerCase()));
  if (!categories.size) throw new Error("list_recent_articles gave no '- URL:' of the form https://<site>/en/<category>/<slug>");
  const found = await call(hello.session, 2, "search_articles", { query: "technology", limit: 2, lang: "en" });
  const url = /^- URL:\s*(https:\/\/\S+)/m.exec(found)?.[1];
  if (!/^## /m.test(found) || !url) throw new Error("search_articles gave no '## title' with a '- URL:' line");
  const article = JSON.parse(await call(hello.session, 3, "get_article", { url, fmt: "json" }));
  if (typeof article.summary !== "string" || !article.summary.trim()) throw new Error("get_article JSON has no summary");
  // The headline Watchman shows is this title (mcp_sources.rs english_title).
  if (typeof article.title !== "string" || !article.title.trim()) throw new Error("get_article JSON has no title");
  const sections = ["What this means for you", "Why this happened", "Questions & Answers"].filter((h) =>
    String(article.content ?? "").split("\n").some((l) => l.trim().toLowerCase() === h.toLowerCase()),
  );
  console.log(
    `ok: ${URL_} answered; ${categories.size} categories in its latest articles; ` +
      `first article "${article.title}" has a summary and ${sections.length}/3 brief sections`,
  );
} catch (error) {
  console.error(`FAIL: ${URL_}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
