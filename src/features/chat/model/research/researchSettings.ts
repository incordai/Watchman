import type { Depth } from "./topic";
import { SOURCE_IDS, type SourceId } from "./types";
import { isWebSearchChoice, WEB_PROVIDER_IDS, type WebProviderId, type WebSearchChoice } from "./webProviders";
import { DEFAULT_WINDOW_DAYS, windowDays } from "./window";

/*
 * Settings › Research (settings/ui/ResearchSettings.tsx): which model plans
 * and reads for Research, per provider ("auto" = research.ts `workerModel`'s
 * own pick, the provider's small model); which last-30-days sources run; how
 * deep; and how many days back. Read per research run by research.ts.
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
  sources: Record<SourceId, boolean>;
  depth: Depth;
  windowDays: number;
  /** Who runs the web source's searches: this machine's web reader, or a paid API with the user's key (webProviders.ts). */
  webSearch: WebSearchChoice;
  /** Providers the user lets go past their free quota (webLimits.ts quotaRefusal); none by default. */
  allowPaid: Partial<Record<WebProviderId, boolean>>;
};

export const DEFAULT_RESEARCH_SETTINGS: ResearchSettings = {
  models: {},
  sources: { web: true, reddit: true, hackernews: true, youtube: true, polymarket: true, github: true },
  depth: "default",
  windowDays: DEFAULT_WINDOW_DAYS,
  webSearch: "builtin",
  allowPaid: {},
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
  const storedAllowPaid =
    value.allowPaid && typeof value.allowPaid === "object" ? (value.allowPaid as Record<string, unknown>) : {};
  return {
    models,
    sources,
    depth: DEPTHS.includes(value.depth as Depth) ? (value.depth as Depth) : DEFAULT_RESEARCH_SETTINGS.depth,
    windowDays: windowDays(value.windowDays),
    webSearch: isWebSearchChoice(value.webSearch) ? value.webSearch : DEFAULT_RESEARCH_SETTINGS.webSearch,
    allowPaid: Object.fromEntries(
      WEB_PROVIDER_IDS.filter((id) => storedAllowPaid[id] === true).map((id) => [id, true]),
    ) as Partial<Record<WebProviderId, boolean>>,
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
