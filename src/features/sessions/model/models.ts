// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../src-tauri/memory-engine.json";
import type { HarnessId } from "./session";
import { CHAT_ONLY_HARNESSES, HARNESSES, HARNESS_TITLE } from "./session";
import { loadProjectProviderSettings } from "./projectProviders";
import {
  hasProbedHarnessAvailability,
  isHarnessAvailable,
} from "../../../integrations/harness/core/availabilityState";
import {
  aliasModelFor,
  comparableNativeId,
  hasExactVersions,
  keepsUnknownVersion,
  launchNativeId,
  unknownKeyNativeId,
} from "../../../integrations/harness/core/modelIds";
import { newestFamilyOf, resolveSpecModel } from "../../../integrations/harness/core/modelNewest";
import { parseAntigravityModelId } from "../../../integrations/harness/providers/antigravity/antigravityNewest";
import { SEED_MODELS } from "../../../integrations/harness/core/seedModels";
import { apiSourcesSnapshot } from "../../settings/model/apiSources";
import { INCODE_DRIVES } from "../../providers/model/incodeFollow";

export type ModelSettingChoice = {
  value: string;
  label: string;
};

export type ModelSetting = {
  id: string;
  label: string;
  kind: "select" | "toggle";
  value: string;
  options: ModelSettingChoice[];
  description?: string;
};

export type AgentModel = {
  id: string;
  harness: HarnessId;
  name: string;
  nativeId?: string;
  /** Concrete native id a moving alias (`opus`) currently launches. */
  aliasTarget?: string;
  /** Upstream provider inside a multi-provider harness such as OpenCode. */
  provider?: {
    id: string;
    name: string;
  };
  settings?: ModelSetting[];
  /** Context window, when the harness catalog reports one. */
  contextWindow?: number;
};

/**
 * The models Watchman lists before a provider's CLI has answered with its own list: each
 * provider's seed list, written in its own folder and gathered by
 * `integrations/harness/core/seedModels.ts`. No provider's model ids are written here.
 */
export const MODELS: AgentModel[] = SEED_MODELS;

/**
 * The catalog id a provider starts on before its live catalog says otherwise, from
 * `watchman.default_models` in `src-tauri/memory-engine.json` (the one settings file;
 * nothing about it is written in code). An entry `"newest:<family>"` is the newest model of
 * that family in `models` (the provider's live list, or its seed list before that), by the
 * provider's own version ordering (`core/modelNewest.ts`), so a newer release is picked up
 * without an edit; when `models` lists none of the family, the provider's
 * `watchman.default_model_fallbacks` entry (Copilot: its Auto, for an account that lists none of
 * Copilot's own named models; the owner, 2026-11-23); any other entry is a catalogue id the owner
 * pinned. "" for a provider the file names none for, or a family `models` lists none of with no
 * fallback: its live catalog's first model is the default then (`pickDefaultId`). Called by
 * `defaultModelId`, `pickDefaultId` and `automations/model/builtinSetups.ts` `engineChoice`.
 */
export function settingsDefaultModelId(
  harness: HarnessId,
  models: readonly AgentModel[] = modelsFor(harness),
): string {
  const named: Record<string, unknown> = watchman.default_models;
  const id = named[harness];
  if (typeof id !== "string") return "";
  if (newestFamilyOf(id) === null) return id.trim();
  const resolved = resolveSpecModel(harness, id, models)?.id;
  if (resolved) return resolved;
  const fallbacks: Record<string, unknown> = watchman.default_model_fallbacks;
  const fallback = fallbacks[harness];
  return typeof fallback === "string" ? fallback.trim() : "";
}

/**
 * The native model ids a provider prefers for its default, best first, from
 * `watchman.preferred_models` in memory-engine.json: the first one its live catalog
 * lists wins (`pickDefaultId`). Empty for a provider the file names none for.
 */
function preferredModelNatives(harness: HarnessId): string[] {
  const named: Record<string, unknown> = watchman.preferred_models;
  const ids = named[harness];
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && id.trim() !== "") : [];
}

const FAVORITES_KEY = "watchman.favoriteModels";
const MODEL_PICKER_TAB_KEY = "watchman.modelPickerTab";
const HIDDEN_PICKER_PROVIDERS_KEY = "watchman.hiddenPickerProviders";
const LAST_MODEL_KEY = "watchman.lastModel";
const LAST_MODEL_SETTINGS_KEY = "watchman.lastModelSettings";
const DEFAULT_MODELS_KEY = "watchman.defaultModels";
/** Each CLI's effort for a new conversation, beside its model (Settings › Providers › Agent CLIs). */
const DEFAULT_EFFORTS_KEY = "watchman.defaultEfforts";
const RECENT_MODELS_KEY = "watchman.recentModels";
const RECENT_MODEL_LIMIT = 6;

export type ModelPickerTab = "favorites" | HarnessId;

export type LastModelChoice = {
  harness: HarnessId;
  model: string;
};

const HARNESS_ORDER: HarnessId[] = [
  "claude",
  "codex",
  "copilot",
  "incode",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
  // Chat-only (session.ts CHAT_ONLY_HARNESSES), listed so `findModel` knows its model.
  "local",
];

const EMPTY_MODELS: AgentModel[] = [];

let overlays: Partial<Record<HarnessId, AgentModel[]>> = {};
let overlayDefaults: Partial<Record<HarnessId, string>> = {};
/** When each harness's live list was last read, for `hasLiveCatalog`. */
let overlayLoadedAt: Partial<Record<HarnessId, number>> = {};
/**
 * How old a live list may be when the model picker opens before it is read again.
 * Long enough that a picker opened all day does not keep starting a CLI.
 */
export const CATALOG_MAX_AGE_MS = 60 * 60 * 1000;
let catalogVersion = 0;
const listeners = new Set<() => void>();

function emit() {
  catalogVersion += 1;
  baseByHarness = null;
  indexById = null;
  allCache = null;
  for (const listener of listeners) listener();
}

export function subscribeModels(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange);
  return () => {
    listeners.delete(onStoreChange);
  };
}

export function getModelSnapshot(): number {
  return catalogVersion;
}

/**
 * A catalog entry a CLI names only "Default" ("Default (recommended)") is the model that CLI is set to, not a model's name,
 * and no picker shows the word (the owner, 2026-11-21, binding): it is named for its agent until the CLI names the model.
 */
function withRealName(harness: HarnessId, model: AgentModel): AgentModel {
  return /^default\b/i.test(model.name.trim()) ? { ...model, name: `${HARNESS_TITLE[harness]}'s current model` } : model;
}

export function setHarnessModels(harness: HarnessId, rows: AgentModel[]) {
  if (rows.length === 0) return;
  const models = rows.map((model) => withRealName(harness, model));
  overlays = { ...overlays, [harness]: models };
  overlayLoadedAt = { ...overlayLoadedAt, [harness]: Date.now() };
  overlayDefaults = {
    ...overlayDefaults,
    [harness]: pickDefaultId(harness, models),
  };
  emit();
}

/**
 * True after a live CLI catalog has replaced the built-in fallback list. With
 * `maxAgeMs`, only one loaded that recently: a CLI gains models while Watchman
 * stays open, and a list loaded once was never read again until a restart.
 */
export function hasLiveCatalog(harness: HarnessId, maxAgeMs?: number): boolean {
  if (overlays[harness] == null) return false;
  if (maxAgeMs == null) return true;
  return Date.now() - (overlayLoadedAt[harness] ?? 0) < maxAgeMs;
}

/** Test seam. */
export function resetHarnessModelOverlays() {
  overlays = {};
  overlayLoadedAt = {};
  overlayDefaults = {};
  emit();
}

export function defaultModelId(harness: HarnessId): string {
  return overlayDefaults[harness] ?? settingsDefaultModelId(harness);
}

// `modelsFor`/`findModel` sit in render bodies (every session card, every
// provider row, the picker itself), so they must not rebuild the catalog on
// each call. These caches are dropped in `emit()` whenever an overlay lands.
let baseByHarness: Partial<Record<HarnessId, AgentModel[]>> | null = null;
let allCache: AgentModel[] | null = null;
let indexById: Map<string, AgentModel> | null = null;

function baseModelsFor(harness: HarnessId): AgentModel[] {
  if (!baseByHarness) {
    const grouped: Partial<Record<HarnessId, AgentModel[]>> = {};
    for (const model of MODELS) {
      (grouped[model.harness] ??= []).push(model);
    }
    baseByHarness = grouped;
  }
  return baseByHarness[harness] ?? EMPTY_MODELS;
}

export function modelsFor(harness: HarnessId): AgentModel[] {
  return overlays[harness] ?? baseModelsFor(harness);
}

export function allModels(): AgentModel[] {
  return (allCache ??= HARNESS_ORDER.flatMap(modelsFor));
}

export function findModel(id: string): AgentModel | undefined {
  if (!indexById) {
    const index = new Map<string, AgentModel>();
    // First writer wins, matching the previous `allModels().find(...)` order.
    for (const model of allModels()) {
      if (!index.has(model.id)) index.set(model.id, model);
    }
    indexById = index;
  }
  return indexById.get(id);
}

/** The bundled list never changes, so index it once for `lookupModel`. */
const bundledById = new Map(MODELS.map((model) => [model.id, model]));

/**
 * Catalog entry for a saved model id, live list first and bundled list second.
 *
 * A live overlay replaces the bundled list rather than adding to it, so a
 * model the CLI stops advertising misses `findModel` entirely. Falling back to
 * the bundle keeps the full native id (a key `<provider>:<slug>` → the id the CLI takes)
 * instead of re-deriving one from the key, which strips the provider prefix
 * and hands the CLI an id it rejects.
 */
function lookupModel(id: string): AgentModel | undefined {
  return findModel(id) ?? bundledById.get(id);
}

/** `high` as `High`, `xhigh` as `XHigh`: a reasoning level as a name shows it. */
function levelLabel(level: string): string {
  return level === "xhigh" ? "XHigh" : level.charAt(0).toUpperCase() + level.slice(1);
}

/**
 * THE NAME OF A MODEL THE ENGINE SAYS IT RUNS (`id`, its own id), for a row that only shows it: that model and never
 * another (the owner's Mac, 2026-11-25: the proxy ran `gemini-4-hydrogen-high` and its row said Gemini 4 Neon, because
 * [`resolveModel`] falls back to the catalog's first model when an id with a level is not listed whole). The listed model
 * with that id; for agy, the listed model of the same family and version with the level after it; a family alias the
 * catalog resolves (Claude's `sonnet`); else the id itself, made readable. Called by `AutomationsView.tsx` builtinRows.
 */
export function engineModelName(harness: HarnessId, id: string): string {
  const wanted = id.trim();
  if (!wanted) {
    return harness === "incode" ? `${HARNESS_TITLE.incode}'s current model` : resolveModel(harness).name;
  }
  const raw = harness === "incode" && wanted.startsWith("incode:") ? wanted.slice("incode:".length) : wanted;
  if (harness === "incode") {
    const sep = raw.indexOf("::");
    if (sep > 0) {
      const incodeAgent = raw.slice(0, sep).trim();
      const subModel = raw.slice(sep + 2).trim();
      const driven = (Object.entries(INCODE_DRIVES) as [HarnessId, string][]).find(([, a]) => a === incodeAgent)?.[0];
      if (driven) {
        return subModel ? engineModelName(driven, subModel) : HARNESS_TITLE[driven];
      }
    }
  }
  const models = modelsFor(harness);
  const listed = models.find(
    (m) => m.id === wanted || m.id === `incode:${raw}` || (m.nativeId ?? nativeIdFrom(m.id)) === raw,
  );
  if (listed) return listed.name;
  if (harness === "incode") {
    for (const source of apiSourcesSnapshot()) {
      const apiHit = source.models.find((m) => m.value === raw);
      if (apiHit) return apiHit.label;
    }
    const sep = raw.indexOf("::");
    if (sep > 0) {
      const subModel = raw.slice(sep + 2).trim();
      if (subModel) return subModel;
    }
  }
  const agy = harness === "antigravity" ? parseAntigravityModelId(wanted) : null;
  if (agy) {
    const same = models.find((m) => {
      const p = parseAntigravityModelId(m.nativeId ?? nativeIdFrom(m.id));
      return p !== null && p.level === null && p.family === agy.family && p.version.join(".") === agy.version.join(".");
    });
    const name = same?.name ?? `Gemini ${agy.version.join(".")} ${levelLabel(agy.family)}`;
    return agy.level ? `${name} (${levelLabel(agy.level)})` : name;
  }
  const alias = aliasModelFor(harness, nativeIdFrom(wanted));
  if (alias) return alias.name;
  // An agent with no catalog yet (Codex before discovery): resolveModel keeps the requested id and names it readably.
  if (models.length === 0) return resolveModel(harness, wanted).name;
  return wanted;
}

export function resolveModel(harness: HarnessId, id?: string): AgentModel {
  const available = modelsFor(harness);
  if (id) {
    const exact = findModel(id);
    if (exact && exact.harness === harness) return exact;
    const slug = nativeIdFrom(id);
    const byNative = available.find(
      (model) => (model.nativeId ?? nativeIdFrom(model.id)) === slug,
    );
    if (byNative) return byNative;
    // Keep moving family aliases as aliases until the CLI advertises them.
    const alias = aliasModelFor(harness, slug);
    if (alias) return alias;
    // A versioned id may differ only by the provider's prefix. Where the
    // provider's id rules say so (`hasExactVersions`), do not resolve it to a
    // moving alias or another version via a prefix match.
    const comparableSlug = comparableNativeId(harness, slug);
    const hits = available.filter((model) => {
      const native = model.nativeId ?? nativeIdFrom(model.id);
      const comparableNative = comparableNativeId(harness, native);
      return (
        comparableNative.startsWith(comparableSlug) ||
        comparableSlug.startsWith(comparableNative)
      );
    });
    if (/\d/.test(comparableSlug)) {
      const same = hits.find(
        (model) =>
          comparableNativeId(
            harness,
            model.nativeId ?? nativeIdFrom(model.id),
          ) === comparableSlug,
      );
      if (same) return same;
      if (
        !hasExactVersions(harness) &&
        hits.length === 1 &&
        !/\d/.test(
          comparableNativeId(
            harness,
            hits[0].nativeId ?? nativeIdFrom(hits[0].id),
          ),
        )
      )
        return hits[0];
    } else if (hits.length === 1) {
      return hits[0];
    } else if (hits.length > 0) {
      return hits[0];
    }
    const bundled = bundledById.get(id);
    if (bundled && bundled.harness === harness) {
      return withAliasSettings(bundled, available);
    }

    // A saved concrete version may be absent from both catalogs (the
    // provider's id rules say which keys are one). Keep the requested id so a
    // new session does not silently switch models.
    const requested = id.trim();
    if (keepsUnknownVersion(harness, requested)) {
      const nativeId = nativeIdForUnknownKey(requested);
      return withAliasSettings(
        { id: requested, harness, name: nativeId, nativeId },
        available,
      );
    }
  }
  // Codex and OpenCode have no built-in catalog. During startup, retain the
  // saved model until discovery finishes instead of borrowing another
  // provider's model or a default the agent may not have.
  if (available.length === 0) {
    const requested = id?.trim() ?? "";
    const modelId =
      requested &&
      (!requested.includes(":") || requested.startsWith(`${harness}:`))
        ? requested
        : "";
    const nativeId = nativeIdFrom(modelId);
    return {
      id: modelId,
      harness,
      name: nativeId
        ? nativeId
            .replace(/^gpt/i, "GPT")
            .replace(
              /-([a-z])/g,
              (_, letter: string) => `-${letter.toUpperCase()}`,
            )
        : harness.charAt(0).toUpperCase() + harness.slice(1),
      nativeId,
    };
  }
  const fallbackId = defaultModelId(harness);
  return (fallbackId ? findModel(fallbackId) : undefined) ?? available[0];
}

/**
 * A concrete version missing from the live catalog borrows the settings of the
 * alias that launches it. A provider that lists its newest model only as a
 * family alias would otherwise leave a saved concrete version without its
 * effort and fast options.
 */
function withAliasSettings(
  model: AgentModel,
  available: AgentModel[],
): AgentModel {
  if (model.settings) return model;
  const native = comparableNativeId(
    model.harness,
    model.nativeId ?? nativeIdFrom(model.id),
  );
  const alias = available.find(
    (item) =>
      item.settings &&
      item.aliasTarget != null &&
      comparableNativeId(item.harness, item.aliasTarget) === native,
  );
  return alias ? { ...model, settings: alias.settings } : model;
}

/** Catalog-reported context window for a model id, when known. */
export function modelContextWindow(id: string): number | undefined {
  const window = findModel(id)?.contextWindow;
  return window && window > 0 ? window : undefined;
}

/**
 * The id a provider's CLI takes for a model: its native id, in the form the provider's own id
 * conventions want (`integrations/harness/core/modelIds.ts` `launchNativeId`, written in each
 * provider's folder).
 */
export function nativeModelId(model: AgentModel | string): string {
  if (typeof model !== "string") {
    return launchNativeId(
      model.harness,
      model.nativeId ?? nativeIdFrom(model.id),
    );
  }
  const found = lookupModel(model);
  if (found) {
    return launchNativeId(
      found.harness,
      found.nativeId ?? nativeIdFrom(found.id),
    );
  }
  return nativeIdForUnknownKey(model);
}

/**
 * Last-resort native id for a saved key no catalog knows: the slug after the
 * provider prefix, in the form that provider's id conventions want
 * (`modelIds.ts` `unknownKeyNativeId`).
 */
function nativeIdForUnknownKey(id: string): string {
  const trimmed = id.trim();
  const slug = nativeIdFrom(trimmed);
  const colon = trimmed.indexOf(":");
  const harness = colon >= 0 ? trimmed.slice(0, colon).toLowerCase() : "";
  return unknownKeyNativeId(harness, slug);
}

export function defaultModelSettings(
  model: AgentModel,
): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const setting of model.settings ?? []) {
    settings[setting.id] = setting.value;
  }
  return settings;
}

export function mergeModelSettings(
  model: AgentModel,
  current?: Record<string, string>,
): Record<string, string> {
  if (modelsFor(model.harness).length === 0) return { ...current };
  const next = defaultModelSettings(model);
  if (!current) return next;
  for (const setting of model.settings ?? []) {
    const value = compatibleSettingValue(setting, current[setting.id]);
    if (value != null) next[setting.id] = value;
  }
  return next;
}

const EFFORT_SETTING_IDS = new Set([
  "effort",
  "reasoning",
  "reasoningEffort",
  // Pi and OMP expose their reasoning level as a `thinking` select.
  "thinking",
  // OpenCode exposes reasoning levels as `variant`; treat it as effort so the
  // standalone effort control and dedup behave like Codex/Cursor/Grok.
  "variant",
]);

/** True for the select setting ids that control reasoning effort. */
export function isEffortSettingId(id: string): boolean {
  return EFFORT_SETTING_IDS.has(id);
}

/** The select setting that controls reasoning effort for this model, if any. */
export function modelEffortSetting(
  model: AgentModel,
): ModelSetting | undefined {
  return model.settings?.find(
    (setting) =>
      setting.kind === "select" && EFFORT_SETTING_IDS.has(setting.id),
  );
}

export function modelEffortLabel(
  model: AgentModel,
  values?: Record<string, string>,
): string | undefined {
  const setting = modelEffortSetting(model);
  if (!setting) return undefined;
  const value = values?.[setting.id] ?? setting.value;
  return (
    setting.options.find((option) => option.value === value)?.label ?? value
  );
}

/** Last chosen effort/fast/etc., applied to any model that supports those values. */
export function preferredModelSettings(
  model: AgentModel,
  current?: Record<string, string>,
): Record<string, string> {
  if (modelsFor(model.harness).length === 0) return { ...current };
  return mergeModelSettings(model, {
    ...current,
    ...loadLastModelSettings(),
  });
}

export function loadLastModelSettings(): Record<string, string> {
  try {
    const raw = localStorage.getItem(LAST_MODEL_SETTINGS_KEY);
    if (!raw) return {};
    return parseStringRecord(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveLastModelSettings(
  settings: Record<string, string>,
  mode: "overwrite" | "fill" = "overwrite",
) {
  const prev = loadLastModelSettings();
  const incoming = parseStringRecord(settings);
  const next =
    mode === "fill" ? { ...incoming, ...prev } : { ...prev, ...incoming };
  try {
    localStorage.setItem(LAST_MODEL_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // private mode / quota
  }
}

/** Compound launch id, e.g. `claude-opus-4-8[effort=high,fast=false]`. */
export function encodeModelLaunchId(
  modelId: string,
  settings?: Record<string, string>,
): string {
  const model = lookupModel(modelId);
  const native = nativeModelId(model ?? modelId);
  const defs = model?.settings ?? [];
  if (!native || defs.length === 0) return native;
  const parts = defs.map(
    (setting) => `${setting.id}=${settings?.[setting.id] ?? setting.value}`,
  );
  return `${native}[${parts.join(",")}]`;
}

export function loadFavoriteModels(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    return [];
  }
}

export function saveFavoriteModels(ids: string[]) {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(ids));
  } catch {
    // private mode / quota
  }
}

function isHarnessId(value: string): value is HarnessId {
  return HARNESS_ORDER.includes(value as HarnessId);
}

export function loadModelPickerTab(): ModelPickerTab {
  try {
    const raw = localStorage.getItem(MODEL_PICKER_TAB_KEY);
    if (!raw) return "favorites";
    if (raw === "favorites") return "favorites";
    if (isHarnessId(raw)) return raw;
    return "favorites";
  } catch {
    return "favorites";
  }
}

export function saveModelPickerTab(tab: ModelPickerTab) {
  try {
    localStorage.setItem(MODEL_PICKER_TAB_KEY, tab);
  } catch {
    // private mode / quota
  }
}

let pickerVisibilityVersion = 0;
const pickerVisibilityListeners = new Set<() => void>();

function emitPickerVisibility() {
  pickerVisibilityVersion += 1;
  for (const listener of pickerVisibilityListeners) listener();
}

export function subscribePickerVisibility(
  onStoreChange: () => void,
): () => void {
  pickerVisibilityListeners.add(onStoreChange);
  return () => {
    pickerVisibilityListeners.delete(onStoreChange);
  };
}

export function getPickerVisibilitySnapshot(): number {
  return pickerVisibilityVersion;
}

export function loadHiddenPickerProviders(): HarnessId[] {
  try {
    const raw = localStorage.getItem(HIDDEN_PICKER_PROVIDERS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (id): id is HarnessId => typeof id === "string" && isHarnessId(id),
    );
  } catch {
    return [];
  }
}

export function isPickerProviderVisible(id: HarnessId): boolean {
  return !loadHiddenPickerProviders().includes(id);
}

export function savePickerProviderVisible(id: HarnessId, visible: boolean) {
  const hidden = new Set(loadHiddenPickerProviders());
  if (visible) hidden.delete(id);
  else hidden.add(id);
  try {
    localStorage.setItem(
      HIDDEN_PICKER_PROVIDERS_KEY,
      JSON.stringify([...hidden]),
    );
  } catch {
    // private mode / quota
  }
  emitPickerVisibility();
}

/**
 * Installed providers the user has not hidden appear as picker tabs.
 * Before the first probe we keep them visible so the tab strip does not
 * collapse to Favorites and then jump once CLIs are found.
 */
export function showProviderInModelPicker(
  id: HarnessId,
  installed: boolean,
  probed: boolean,
): boolean {
  if (!isPickerProviderVisible(id)) return false;
  return !probed || installed;
}

export function modelPickerTabs(
  available: (id: HarnessId) => boolean,
): ModelPickerTab[] {
  // A chat-only provider is a tab only where `available` admits it (the Chat window's picker).
  return ["favorites", ...HARNESSES.filter(available), ...CHAT_ONLY_HARNESSES.filter(available)];
}

export function coerceModelPickerTab(
  tab: ModelPickerTab,
  available: (id: HarnessId) => boolean,
): ModelPickerTab {
  const tabs = modelPickerTabs(available);
  return tabs.includes(tab) ? tab : "favorites";
}

export function stepModelPickerTab(
  tab: ModelPickerTab,
  delta: -1 | 1,
  available: (id: HarnessId) => boolean,
): ModelPickerTab {
  const tabs = modelPickerTabs(available);
  if (tabs.length === 0) return tab;
  const index = tabs.indexOf(tab);
  const from = index < 0 ? 0 : index;
  return tabs[(from + delta + tabs.length) % tabs.length] ?? tab;
}

export function loadDefaultModels(): Partial<Record<HarnessId, string>> {
  try {
    const raw = localStorage.getItem(DEFAULT_MODELS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Partial<Record<HarnessId, string>> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (isHarnessId(key) && typeof value === "string" && value) {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveDefaultModel(harness: HarnessId, model: string) {
  const next = { ...loadDefaultModels(), [harness]: model };
  try {
    localStorage.setItem(DEFAULT_MODELS_KEY, JSON.stringify(next));
  } catch {
    // private mode / quota
  }
}

/** Each CLI's saved effort for a new conversation (none: the last one used, `preferredModelSettings`). */
export function loadDefaultEfforts(): Partial<Record<HarnessId, string>> {
  try {
    const raw = localStorage.getItem(DEFAULT_EFFORTS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Partial<Record<HarnessId, string>> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (isHarnessId(key) && typeof value === "string" && value) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/** Saves `harness`'s effort for a new conversation; null forgets it. */
export function saveDefaultEffort(harness: HarnessId, effort: string | null) {
  const next = { ...loadDefaultEfforts() };
  if (effort) next[harness] = effort;
  else delete next[harness];
  try {
    localStorage.setItem(DEFAULT_EFFORTS_KEY, JSON.stringify(next));
  } catch {
    // private mode / quota
  }
}

/**
 * A NEW CONVERSATION STARTS AT ITS CLI'S SAVED EFFORT (the owner, 2026-11-27: every place an agent is chosen has its
 * high/low, Settings › Providers too): `settings` with that level on `model`'s effort setting when the model offers it,
 * else unchanged. Called by `session.ts` newSession for a session started with no settings of its own.
 */
export function withDefaultEffort(model: AgentModel, settings: Record<string, string>): Record<string, string> {
  const level = loadDefaultEfforts()[model.harness];
  const setting = modelEffortSetting(model);
  if (!level || !setting || !setting.options.some((option) => option.value === level)) return settings;
  return { ...settings, [setting.id]: level };
}

/** User-picked model for a provider, else the catalog default. */
export function preferredModelId(harness: HarnessId): string {
  const saved = loadDefaultModels()[harness];
  if (saved) return saved;
  const last = loadLastModelChoice();
  if (last?.harness === harness) return last.model;
  return defaultModelId(harness);
}

/**
 * `preferred` unless the project hides it, in which case the first provider the
 * project still allows. Falls back to `preferred` when a project has hidden
 * everything, so a conversation always has a provider.
 */
export function firstEnabledHarness(
  cwd: string | undefined,
  preferred: HarnessId,
): HarnessId {
  const hidden = new Set(loadProjectProviderSettings(cwd).hidden ?? []);
  const enabled = (id: HarnessId) =>
    !hidden.has(id) &&
    showProviderInModelPicker(
      id,
      isHarnessAvailable(id),
      hasProbedHarnessAvailability(),
    );
  if (enabled(preferred)) return preferred;
  return HARNESSES.find(enabled) ?? preferred;
}

/** Provider + model new conversations should start with. */
export function defaultSessionChoice(cwd?: string): LastModelChoice {
  const project = loadProjectProviderSettings(cwd);
  const last = loadLastModelChoice();
  const harness = firstEnabledHarness(
    cwd,
    project.defaultHarness ?? last?.harness ?? "cursor",
  );
  const model =
    project.models?.[harness] ??
    (project.defaultHarness === harness ? project.defaultModel : undefined) ??
    preferredModelId(harness);
  return { harness, model };
}

export function loadLastModelChoice(): LastModelChoice | null {
  try {
    const raw = localStorage.getItem(LAST_MODEL_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed != null &&
      "harness" in parsed &&
      "model" in parsed &&
      typeof (parsed as LastModelChoice).harness === "string" &&
      typeof (parsed as LastModelChoice).model === "string" &&
      isHarnessId((parsed as LastModelChoice).harness)
    ) {
      return parsed as LastModelChoice;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveLastModelChoice(harness: HarnessId, model: string) {
  saveDefaultModel(harness, model);
  try {
    localStorage.setItem(LAST_MODEL_KEY, JSON.stringify({ harness, model }));
  } catch {
    // private mode / quota
  }
}

export function loadRecentModelChoices(): LastModelChoice[] {
  try {
    const raw = localStorage.getItem(RECENT_MODELS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const choices: LastModelChoice[] = [];
    for (const item of parsed) {
      if (
        typeof item !== "object" ||
        item == null ||
        !("harness" in item) ||
        !("model" in item) ||
        typeof (item as LastModelChoice).harness !== "string" ||
        typeof (item as LastModelChoice).model !== "string" ||
        !isHarnessId((item as LastModelChoice).harness)
      ) {
        continue;
      }
      const choice = item as LastModelChoice;
      const key = `${choice.harness}\0${choice.model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push(choice);
      if (choices.length === RECENT_MODEL_LIMIT) break;
    }
    return choices;
  } catch {
    return [];
  }
}

export function saveRecentModelChoice(
  harness: HarnessId,
  model: string,
): LastModelChoice[] {
  const next = [
    { harness, model },
    ...loadRecentModelChoices().filter(
      (choice) => choice.harness !== harness || choice.model !== model,
    ),
  ].slice(0, RECENT_MODEL_LIMIT);
  try {
    localStorage.setItem(RECENT_MODELS_KEY, JSON.stringify(next));
  } catch {
    // private mode / quota
  }
  return next;
}

function parseStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return out;
}

/** Cursor CLI uses `extra-high`; Claude uses `xhigh`. */
const SETTING_VALUE_ALIASES: Record<string, string> = {
  "extra-high": "xhigh",
  xhigh: "extra-high",
};

function compatibleSettingValue(
  setting: ModelSetting,
  value: string | undefined,
): string | undefined {
  if (value == null) return undefined;
  if (setting.options.some((option) => option.value === value)) return value;
  const alias = SETTING_VALUE_ALIASES[value];
  if (alias && setting.options.some((option) => option.value === alias)) {
    return alias;
  }
  return undefined;
}

function nativeIdFrom(id: string): string {
  const trimmed = id.trim();
  const colon = trimmed.indexOf(":");
  const slug = colon >= 0 ? trimmed.slice(colon + 1) : trimmed;
  const bracket = slug.indexOf("[");
  return bracket >= 0 ? slug.slice(0, bracket) : slug;
}

/**
 * The model a provider's live catalog `models` starts on: the first of the provider's
 * `watchman.preferred_models` (native ids, in order) the catalog lists; else the
 * provider's `watchman.default_models` entry when listed; else the catalog's first model.
 * Both lists are in memory-engine.json, the one settings file; a provider with no entry
 * in either takes the catalog's first model, or "" for an empty catalog. Called by
 * `setHarnessModels`; calls `preferredModelNatives` and `settingsDefaultModelId`.
 */
function pickDefaultId(harness: HarnessId, models: AgentModel[]): string {
  for (const nativeId of preferredModelNatives(harness)) {
    const hit = models.find((model) => model.nativeId === nativeId);
    if (hit) return hit.id;
  }
  const named = settingsDefaultModelId(harness, models);
  return models.find((model) => model.id === named)?.id ?? models[0]?.id ?? named;
}
