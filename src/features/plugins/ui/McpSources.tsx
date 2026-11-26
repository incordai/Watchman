// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { InfoTooltip } from "../../settings/ui/settingsControls";
import { useEffect, useState } from "react";
import {
  loadInterestNews,
  loadMcpSources,
  MCP_SOURCES_CHANGE_EVENT,
  saveMcpSources,
  testMcpSource,
  type InterestNews,
  type McpSource,
} from "../model/mcpSources";

/** The plugin page's text field (`PluginLibrary.tsx` search): a bordered box around a bare input. */
const FIELD = "flex h-7 min-w-0 items-center rounded-md border border-content/10 px-2 focus-within:border-content/20";
const FIELD_INPUT = "min-w-0 flex-1 bg-transparent text-[12px] text-content outline-none placeholder:text-content/35";

/**
 * Settings › Plugins › MCP sources: the news servers Watchman asks every hour
 * for headlines about the owner's interests, for Incord Mini
 * (`model/mcpSources.ts`). Each can be switched off, tested and removed, and
 * more added. Shown under the official Claude Code plugins
 * (`settings/ui/SettingsView.tsx`).
 */
export function McpSources() {
  const [sources, setSources] = useState<McpSource[]>(loadMcpSources);
  const [news, setNews] = useState<InterestNews | null>(loadInterestNews);
  const [tested, setTested] = useState<Record<string, string>>({});
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");

  useEffect(() => {
    const refresh = () => {
      setSources(loadMcpSources());
      setNews(loadInterestNews());
    };
    window.addEventListener(MCP_SOURCES_CHANGE_EVENT, refresh);
    return () => window.removeEventListener(MCP_SOURCES_CHANGE_EVENT, refresh);
  }, []);

  const save = (next: McpSource[]) => {
    setSources(next);
    saveMcpSources(next);
  };

  const test = async (source: McpSource) => {
    setTested((t) => ({ ...t, [source.id]: "Testing…" }));
    try {
      const tools = await testMcpSource(source.url);
      setTested((t) => ({ ...t, [source.id]: tools.length ? `Works: ${tools.join(", ")}` : "Works, but offers no tools" }));
    } catch (reason) {
      setTested((t) => ({ ...t, [source.id]: String(reason) }));
    }
  };

  const add = () => {
    if (!url.trim()) return;
    const id = `mcp-${Date.now().toString(36)}`;
    save([...sources, { id, label: label.trim() || url.trim(), url: url.trim(), enabled: true }]);
    setLabel("");
    setUrl("");
  };

  return (
    <section aria-label="MCP sources" className="flex flex-col gap-3 text-[12px]">
      <div className="flex items-center gap-1.5">
        <span className="text-[12px] text-content/50">Headline feeds</span>
        <InfoTooltip text="News servers Watchman asks every hour for headlines about the interests in your profile. Incord Mini brings one up in Chat when it fits." />
      </div>
      {news ? (
        <p data-mcp-news-status className="text-content/45">
          Last fetched {new Date(news.at).toLocaleTimeString()}: {news.items.length} headlines
          {news.error ? ` · ${news.error}` : ""}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1.5">
        {sources.map((source) => (
          <li key={source.id} data-mcp-source={source.id} className="flex items-start gap-3 rounded-md border border-content/10 p-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate font-medium text-content">{source.label}</span>
                <span className="rounded-full bg-accent/10 px-1.5 text-[10px] text-accent">
                  {source.enabled ? "On" : "Off"}
                </span>
              </div>
              <div className="break-all text-content/60">{source.url}</div>
              {tested[source.id] ? <div className="mt-0.5 text-[11px] text-content/45">{tested[source.id]}</div> : null}
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-1">
              <button type="button" className="btn btn-sm" onClick={() => void test(source)}>
                Test
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => save(sources.map((s) => (s.id === source.id ? { ...s, enabled: !s.enabled } : s)))}
              >
                {source.enabled ? "Turn off" : "Turn on"}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => save(sources.filter((s) => s.id !== source.id))}
              >
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <label className={`${FIELD} w-40 flex-none`}>
          <input
            aria-label="New MCP source name"
            className={FIELD_INPUT}
            placeholder="Name"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <label className={`${FIELD} flex-1`}>
          <input
            aria-label="New MCP source address"
            className={FIELD_INPUT}
            placeholder="https://…/mcp"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <button type="button" className="btn btn-sm" disabled={!url.trim()} onClick={add}>
          Add
        </button>
      </div>
    </section>
  );
}
