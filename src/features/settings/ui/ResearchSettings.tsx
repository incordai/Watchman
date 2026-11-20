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
import { SOURCE_IDS, SOURCE_NAMES, type SourceId } from "../../chat/model/research/types";
import { WINDOW_CHOICES } from "../../chat/model/research/window";
import { researchDefaultLabel } from "../../chat/model/research";
import { modelsFor } from "../../sessions/model/models";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { jobEffortOptions } from "./JobModelRow";
import { ResearchConnectors } from "./ResearchConnectors";
import { ResearchKeys } from "./ResearchKeys";
import { ResearchWebSearch, syncResearch, webWindowNote } from "./ResearchWebSearch";
import { Group, Row, Segmented, Select, Toggle } from "./settingsControls";

/*
 * Settings › Research: what Chat's Research mode (chat/model/research.ts)
 * plans and reads with, which last-30-days sources it searches
 * (chat/model/research/stage.ts), how deep, and how many days back. Saved by
 * chat/model/research/researchSettings.ts; read per research run by
 * chat/ui/ChatPage.tsx. Rendered by SettingsView.tsx for the "research" section.
 */

/** Providers whose text runner can research (research.ts `canResearch`), as the model rows name them. */
const PROVIDERS: { id: HarnessId; name: string }[] = [
  { id: "claude", name: "Claude" },
  { id: "codex", name: "Codex" },
  { id: "antigravity", name: "agy" },
];

const SOURCE_HELP: Record<SourceId, string> = {
  web: "Search results from the web search chosen below, dated where the result says when.",
  reddit: "Threads and their top comments, from Reddit's own pages.",
  hackernews: "Stories and their points and comments, from Hacker News search.",
  youtube: "Videos, their views, and their captions where YouTube lets them be read.",
  polymarket: "Open prediction markets on the subject and their current odds.",
  github: "Issues and pull requests opened about the subject, most reacted first.",
  x: "Posts and replies, only through an X connector picked under Accounts.",
};

const DEPTH_LABELS: Record<Depth, string> = { quick: "Quick", default: "Default", deep: "Deep" };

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
  // A provider whose models aren't listed yet offers Automatic only.
  const providers = PROVIDERS.map((p) => ({ ...p, models: modelsFor(p.id) }));
  return (
    <>
      <Group
        title="Research model"
        description="The model that splits a question into web tasks and, without this machine's web reader, reads the web for them. The model you chat with still writes the answer."
      >
        {providers.map((provider) => (
          <Row
            key={provider.id}
            id={`research-model-${provider.id}`}
            label={provider.name}
            description={`Default runs on ${researchDefaultLabel(provider.id)}.`}
          >
            {/* The agent, its model and its effort side by side, as every model choice is (the owner, 2026-11-19). */}
            <span className="inline-flex items-center gap-1.5 text-[12px] text-content/70">
              <HarnessIcon harness={provider.id} className="size-3.5 shrink-0" />
              {HARNESS_TITLE[provider.id]}
            </span>
            <Select
              label={`${provider.name} research model`}
              value={settings.models[provider.id] ?? AUTO_MODEL}
              options={[
                { value: AUTO_MODEL, label: `Default (${researchDefaultLabel(provider.id)})` },
                ...provider.models.map((model) => ({ value: model.id, label: model.name })),
              ]}
              onChange={(value) => save({ ...settings, models: { ...settings.models, [provider.id]: value } })}
            />
            <Select
              label={`${provider.name} research effort`}
              value={settings.efforts[provider.id] || "default"}
              options={jobEffortOptions(provider.id, settings.models[provider.id] ?? "", settings.efforts[provider.id] ?? "")}
              onChange={(value) => {
                const efforts = { ...settings.efforts };
                if (value === "default") delete efforts[provider.id];
                else efforts[provider.id] = value;
                save({ ...settings, efforts });
              }}
            />
          </Row>
        ))}
      </Group>
      <Group
        title="Recent community sources"
        description="Searched beside the planned tasks, on this machine's web reader, with no accounts or keys. A source that fails or is slow is skipped and named in the answer."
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
      </Group>
      <ResearchConnectors settings={settings} save={save} />
      <ResearchWebSearch settings={settings} save={save} />
      <ResearchKeys />
      <Group title="Reach" description="How far back evidence may be, and how much is searched for it.">
        <Row
          id="research-window"
          label="Time window"
          description={[
            "Only posts, videos, issues and markets from this many days back count as evidence.",
            webWindowNote(settings) ?? "",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <Segmented
            label="Time window"
            value={String(settings.windowDays)}
            options={WINDOW_CHOICES.map((days) => ({ value: String(days), label: `${days} days` }))}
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
  );
}
