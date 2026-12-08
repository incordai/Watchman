// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import {
  AUTO_MODEL,
  DEPTHS,
  loadResearchSettings,
  RESEARCH_SETTINGS_CHANGE_EVENT,
  saveResearchSettings,
  type ResearchSettings,
} from "../../chat/model/research/researchSettings";
import type { Depth } from "../../chat/model/research/topic";
import {
  NEWS_CATEGORY_CHOICES,
  NEWS_CATEGORY_LABELS,
  SOURCE_IDS,
  SOURCE_NAMES,
  type NewsCategoryChoice,
  type SourceId,
} from "../../chat/model/research/types";
import { WINDOW_CHOICES, windowShortLabel } from "../../chat/model/research/window";
import { researchDefaultLabel } from "../../chat/model/research";
import { modelsFor } from "../../sessions/model/models";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  CliTabsRow,
  LOCAL_TAB,
  MANTHAN_PENDING,
  MANTHAN_TAB,
  MODEL_CLIS,
  NOT_AVAILABLE_OPTIONS,
  notAvailable,
  tabAvailable,
  useInstalledClis,
  useShownCli,
} from "./CliTabs";
import { isApiSource } from "../model/apiSources";
import { BackgroundEffortSelect } from "./JobModelRow";
import { ResearchConnectors } from "./ResearchConnectors";
import { ResearchKeys } from "./ResearchKeys";
import { ResearchWebSearch, syncResearch, webWindowNote } from "./ResearchWebSearch";
import { Group, Row, Segmented, Select, SettingsTabs, Toggle } from "./settingsControls";

/*
 * Settings › Research: what Chat's Research mode (chat/model/research.ts)
 * plans and reads with, which last-30-days sources it searches
 * (chat/model/research/stage.ts), how deep, and how many days back. Saved by
 * chat/model/research/researchSettings.ts; read per research run by
 * chat/ui/ChatPage.tsx. Rendered by SettingsView.tsx for the "research" section.
 */

/**
 * Every agent can research (research.ts `canResearch`; the owner, 2026-11-20): a tab per installed CLI and the local
 * model's tab, as every model setting has (`CliTabs.tsx`), each keeping its own research model and effort.
 */
const PROVIDERS: readonly HarnessId[] = MODEL_CLIS;

const SOURCE_HELP: Record<SourceId, string> = {
  web: "Search results from the web search chosen below, dated where the result says when.",
  news: "Live curated RSS news strictly isolated by category (never mixes tech, finance, crypto, sports, etc.) within your chosen timing window.",
  markets: "Live stock, ETF, index, forex, and commodity quotes with technical indicators (in-process HTTP, 0 MCP).",
  crypto: "Live crypto spot quotes, technical indicators, perpetual funding rates, open interest, and on-chain stats.",
  edgar: "Live SEC EDGAR filings (10-K, 10-Q, 8-K, Form 4) and company submissions.",
  docs: "Live official library and API documentation (docs.rs, PyPI, npm, MDN, Go).",
  reddit: "Threads and their top comments, from Reddit's own pages.",
  hackernews: "Stories and their points and comments, from Hacker News search.",
  youtube: "Videos, their views, and their captions where YouTube lets them be read.",
  polymarket: "Open prediction markets on the subject and their current odds.",
  github: "Issues and pull requests opened about the subject, most reacted first.",
  x: "Posts and replies, only through an X connector picked under Accounts.",
};

const DEPTH_LABELS: Record<Depth, string> = { quick: "Quick", default: "Standard", deep: "Deep" };

function useResearchSettings(): [ResearchSettings, (next: ResearchSettings) => void] {
  const [settings, setSettings] = useState(loadResearchSettings);
  useEffect(() => {
    const changed = () => setSettings(loadResearchSettings());
    window.addEventListener(RESEARCH_SETTINGS_CHANGE_EVENT, changed);
    return () => window.removeEventListener(RESEARCH_SETTINGS_CHANGE_EVENT, changed);
  }, []);
  return [settings, saveAndSync];
}

/** Saves Settings › Research and brings the memory engine, which runs research, up to date with it. */
function saveAndSync(next: ResearchSettings): void {
  saveResearchSettings(next);
  syncResearch(loadResearchSettings());
}

export function ResearchSettingsPage() {
  const [settings, save] = useResearchSettings();
  const tabs = useInstalledClis(PROVIDERS);
  const [tab, showTab] = useShownCli("research", tabs);
  // Manthan's tab has no models until its API is added; every other tab here is an agent (this page asks for no API
  // source tabs, `useInstalledClis`).
  const provider = tab && tab !== MANTHAN_TAB && !isApiSource(tab) ? tab : null;
  // A provider whose models aren't listed yet offers its default only; the local tab is empty with no local model.
  const models = provider ? modelsFor(provider) : [];
  // The model picked, or none when research runs on its default (`AUTO_MODEL`), for the levels the effort picker offers.
  const pickedModel = provider && settings.models[provider] !== AUTO_MODEL ? (settings.models[provider] ?? "") : "";
  return (
    <SettingsTabs
      label="Research sections"
      tabs={[
        {
          id: "model",
          label: "Model",
          description: "The model that splits a question into web tasks and, for an agent that searches the web itself, reads the web for them; otherwise this machine's web reader does. The model you chat with still writes the answer.",
          settingIds: ["research-model-cli", "research-model-manthan", "research-model"],
          content: (
            <Group
              title="Research model"
              description="The model that splits a question into web tasks and, for an agent that searches the web itself, reads the web for them; otherwise this machine's web reader does. The model you chat with still writes the answer."
            >
              <CliTabsRow
                id="research-model-cli"
                label="Provider"
                description="Each provider keeps its own research model; research runs on the agent you chat with."
                clis={tabs}
                shown={tab}
                onShow={showTab}
              />
              {tab === MANTHAN_TAB ? (
                <Row id="research-model-manthan" label="Manthan" description={MANTHAN_PENDING}>
                  {null}
                </Row>
              ) : null}
              {provider && !tabAvailable(provider) ? (
                // A CLI that is not installed keeps its tab and says its models are not available (the owner, 2026-11-20).
                <Row id="research-model" label={HARNESS_TITLE[provider]} description={notAvailable(provider)}>
                  <Select label={`${HARNESS_TITLE[provider]} research model`} value="default" options={NOT_AVAILABLE_OPTIONS} onChange={() => undefined} />
                </Row>
              ) : null}
              {provider && tabAvailable(provider) ? (
                <Row
                  id="research-model"
                  label={HARNESS_TITLE[provider]}
                  description={`Research runs on ${researchDefaultLabel(provider)} unless another model is picked.${provider === LOCAL_TAB && models.length === 0 ? " No local model is installed on this machine yet." : ""}`}
                >
                  <Select
                    label={`${HARNESS_TITLE[provider]} research model`}
                    value={settings.models[provider] ?? AUTO_MODEL}
                    options={[
                      // The model research runs on when none is picked, by name, never the word "default".
                      { value: AUTO_MODEL, label: researchDefaultLabel(provider) },
                      ...models.map((model) => ({ value: model.id, label: model.name })),
                    ]}
                    onChange={(value) => save({ ...settings, models: { ...settings.models, [provider]: value } })}
                  />
                  <BackgroundEffortSelect
                    label={`${HARNESS_TITLE[provider]} research effort`}
                    harness={provider}
                    modelId={pickedModel}
                    saved={settings.efforts[provider] ?? ""}
                    onChange={(effort) => {
                      const next = { ...settings.efforts };
                      if (!effort) delete next[provider];
                      else next[provider] = effort;
                      save({ ...settings, efforts: next });
                    }}
                  />
                </Row>
              ) : null}
            </Group>
          ),
        },
        {
          id: "sources",
          label: "Sources",
          description: "Searched beside the planned tasks, on this machine's web reader, with no accounts or keys. A source that fails or is slow is skipped and named in the answer.",
          settingIds: [
            ...SOURCE_IDS.map((source) => `research-source-${source}`),
            "research-news-category",
            "research-connectors",
            "research-web-search",
          ],
          content: (
            <>
              <Group
                title="Live data & community sources"
                description="Served directly by the local engine over HTTP (0 MCP). A source that fails or is slow is skipped and named in the answer."
              >
                {SOURCE_IDS.map((source) => (
                  <Row key={source} id={`research-source-${source}`} label={SOURCE_NAMES[source]} description={SOURCE_HELP[source]}>
                    <Toggle
                      label={SOURCE_NAMES[source]}
                      on={settings.sources[source]}
                      onChange={(on) => save({ ...settings, sources: { ...settings.sources, [source]: on } })}
                    />
                  </Row>
                ))}
                <Row
                  id="research-news-category"
                  label="News article category"
                  description="Locks News fetches to one vertical so articles never mix across categories. Auto isolates the single best category per question."
                >
                  <Select
                    label="News article category"
                    value={settings.newsCategory}
                    options={NEWS_CATEGORY_CHOICES.map((cat) => ({ value: cat, label: NEWS_CATEGORY_LABELS[cat] }))}
                    onChange={(value) => save({ ...settings, newsCategory: value as NewsCategoryChoice })}
                  />
                </Row>
              </Group>
              <ResearchConnectors settings={settings} save={save} />
              <ResearchWebSearch settings={settings} save={save} />
            </>
          ),
        },
        {
          id: "reach",
          label: "Reach & keys",
          description: "How far back evidence may be, how deep research searches, and search API keys.",
          settingIds: ["research-window", "research-depth", "research-keys"],
          content: (
            <>
              <ResearchKeys />
              <Group title="Reach" description="How far back evidence may be, and how much is searched for it.">
                <Row
                  id="research-window"
                  label="Time window"
                  description={[
                    "Only articles, posts, videos, issues and markets inside this timing window count as evidence (24h by default).",
                    webWindowNote(settings) ?? "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <Segmented
                    label="Time window"
                    value={String(settings.windowDays)}
                    options={WINDOW_CHOICES.map((days) => ({ value: String(days), label: windowShortLabel(days) }))}
                    onChange={(value) => save({ ...settings, windowDays: Number(value) })}
                  />
                </Row>
                <Row
                  id="research-depth"
                  label="Depth"
                  description="Quick asks each source once and reads fewer threads; Deep adds follow-up searches and reads more comments and captions. Deeper takes longer."
                >
                  <Segmented
                    label="Depth"
                    value={settings.depth}
                    options={DEPTHS.map((depth) => ({ value: depth, label: DEPTH_LABELS[depth] }))}
                    onChange={(depth) => save({ ...settings, depth })}
                  />
                </Row>
              </Group>
            </>
          ),
        },
      ]}
    />
  );
}
