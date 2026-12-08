// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Depth } from "./topic";
import { NEWS_CATEGORY_CHOICES, SOURCE_IDS, type NewsCategoryChoice, type SourceId } from "./types";
import { isWebSearchChoice, WEB_PROVIDER_IDS, type WebProviderId, type WebSearchChoice } from "./webProviders";
import { DEFAULT_WINDOW_DAYS, windowDays, windowHours } from "./window";

/*
 * Settings › Research (settings/ui/ResearchSettings.tsx): which model plans
 * and reads for Research, per provider ("auto" = research.ts `workerModel`'s
 * own pick, the provider's small model); which last-30-days sources run; how
 * deep; how many days back; who runs web searches; and which connectors
 * (Settings › Connectors) Reddit, X and GitHub are read through. Read per
 * research run by research.ts and research/stage.ts.
 * Kept in this browser's storage like the other chat settings
 * (settings/model/settings.ts).
 */

export const RESEARCH_SETTINGS_KEY = "watchman.research";
/** Fired on `window` when the settings change, so an open Settings page and Chat agree. */
export const RESEARCH_SETTINGS_CHANGE_EVENT = "watchman:research-settings-change";
export const AUTO_MODEL = "auto";
export const DEPTHS: readonly Depth[] = ["quick", "default", "deep"];

export type ResearchSettings = {
  /** Per provider (harness id): a catalog model id, or AUTO_MODEL. */
  models: Record<string, string>;
  /**
   * Per provider (harness id): the effort research plans and reads at, one the model offers; none = the research tier's
   * own (the owner, 2026-11-19: every model choice with its effort beside it).
   */
  efforts: Record<string, string>;
  sources: Record<SourceId, boolean>;
  /** Strict news category filter (`auto` infers the single best vertical without cross-mixing). */
  newsCategory: NewsCategoryChoice;
  depth: Depth;
  /** How far back evidence may be, in days (`4/24` = 4h, `12/24` = 12h, `1` = 24h default, `7`, `14`, `30`, `90`). */
  windowDays: number;
  /** Who runs the web source's searches: this machine's web reader, or a paid API with the user's key (webProviders.ts). */
  webSearch: WebSearchChoice;
  /** Providers the user lets go past their free quota (webLimits.ts quotaRefusal); none by default. */
  allowPaid: Partial<Record<WebProviderId, boolean>>;
  /**
   * The connector research reads each site through (Settings › Connectors,
   * by id); none = the public route. Only ids: the connector's secrets stay
   * with connectors.rs.
   */
  connectors: Partial<Record<ConnectorSource, string>>;
};

/** The sites research may read through a connector (LinkedIn, Facebook, Instagram and TikTok are not among them yet). */
export const CONNECTOR_SOURCES = ["reddit", "x", "github"] as const;
export type ConnectorSource = (typeof CONNECTOR_SOURCES)[number];

export const DEFAULT_RESEARCH_SETTINGS: ResearchSettings = {
  models: {},
  efforts: {},
  // X is read only through a connector, so it starts off; live vertical sources (markets/crypto/edgar/docs)
  // are opt-in per-source toggles alongside always-on isolated News (24h default).
  sources: {
    web: true,
    news: true,
    markets: false,
    crypto: false,
    edgar: false,
    docs: false,
    reddit: true,
    hackernews: true,
    youtube: true,
    polymarket: true,
    github: true,
    x: false,
  },
  newsCategory: "auto",
  depth: "default",
  windowDays: DEFAULT_WINDOW_DAYS,
  webSearch: "builtin",
  allowPaid: {},
  connectors: {},
};

/** Stored settings with every unknown or missing field put back to its default. */
export function parseResearchSettings(raw: unknown): ResearchSettings {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const storedSources = value.sources && typeof value.sources === "object" ? (value.sources as Record<string, unknown>) : {};
  const sources = Object.fromEntries(
    SOURCE_IDS.map((id) => [id, typeof storedSources[id] === "boolean" ? storedSources[id] : DEFAULT_RESEARCH_SETTINGS.sources[id]]),
  ) as Record<SourceId, boolean>;
  const storedModels = value.models && typeof value.models === "object" ? (value.models as Record<string, unknown>) : {};
  const models = Object.fromEntries(
    Object.entries(storedModels).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0 && entry[1].length <= 200,
    ),
  );
  const storedEfforts = value.efforts && typeof value.efforts === "object" ? (value.efforts as Record<string, unknown>) : {};
  // An effort is one plain word, as the CLIs name them (`subagentPrefs.ts` cleanEffort).
  const efforts = Object.fromEntries(
    Object.entries(storedEfforts).filter((entry): entry is [string, string] => typeof entry[1] === "string" && /^[a-z]{2,16}$/.test(entry[1])),
  );
  const storedAllowPaid =
    value.allowPaid && typeof value.allowPaid === "object" ? (value.allowPaid as Record<string, unknown>) : {};
  const storedConnectors =
    value.connectors && typeof value.connectors === "object" ? (value.connectors as Record<string, unknown>) : {};
  const parsedWindowDays =
    typeof value.windowHours === "number" ? windowHours(value.windowHours) / 24 : windowDays(value.windowDays);
  const parsedNewsCategory =
    typeof value.newsCategory === "string" &&
    (NEWS_CATEGORY_CHOICES as readonly string[]).includes(value.newsCategory)
      ? (value.newsCategory as NewsCategoryChoice)
      : DEFAULT_RESEARCH_SETTINGS.newsCategory;
  return {
    models,
    efforts,
    sources,
    newsCategory: parsedNewsCategory,
    depth: DEPTHS.includes(value.depth as Depth) ? (value.depth as Depth) : DEFAULT_RESEARCH_SETTINGS.depth,
    windowDays: parsedWindowDays,
    webSearch: isWebSearchChoice(value.webSearch) ? value.webSearch : DEFAULT_RESEARCH_SETTINGS.webSearch,
    allowPaid: Object.fromEntries(
      WEB_PROVIDER_IDS.filter((id) => storedAllowPaid[id] === true).map((id) => [id, true]),
    ) as Partial<Record<WebProviderId, boolean>>,
    connectors: Object.fromEntries(
      CONNECTOR_SOURCES.flatMap((site) => {
        const id = storedConnectors[site];
        return typeof id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(id) ? [[site, id]] : [];
      }),
    ) as Partial<Record<ConnectorSource, string>>,
  };
}

export function loadResearchSettings(): ResearchSettings {
  try {
    const stored = typeof localStorage === "undefined" ? null : localStorage.getItem(RESEARCH_SETTINGS_KEY);
    return parseResearchSettings(stored ? JSON.parse(stored) : null);
  } catch {
    return parseResearchSettings(null);
  }
}

export function saveResearchSettings(settings: ResearchSettings): void {
  const clean = parseResearchSettings(settings);
  try {
    localStorage.setItem(RESEARCH_SETTINGS_KEY, JSON.stringify(clean));
  } catch {
    // Storage refused (private mode, full): the setting lasts this session only.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<ResearchSettings>(RESEARCH_SETTINGS_CHANGE_EVENT, { detail: clean }));
  }
}

/** The model research uses for `harness`: the one picked in Settings, or null for automatic. */
export function pickedResearchModel(settings: ResearchSettings, harness: string): string | null {
  const model = settings.models[harness];
  return model && model !== AUTO_MODEL ? model : null;
}

/** The effort research uses for `harness`: the one picked in Settings, or null for the research tier's own. */
export function pickedResearchEffort(settings: ResearchSettings, harness: string): string | null {
  return settings.efforts[harness] || null;
}
