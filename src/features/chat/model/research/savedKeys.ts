// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { services } from "../../../../../src-tauri/memory-engine.json";

/*
 * Keys Settings › Research saves for research: a paid web search's
 * (webProviders.ts, under `search-<id>`) and a research source's
 * (RESEARCH_KEY_SOURCES, under `research-<id>`). They go to the OS credential
 * store through src-tauri/src/provider_keys.rs, which takes only the names
 * each one reads, and are read back only by research_engine.rs, which copies
 * them into the memory engine that makes the requests (researchEngineSync.ts
 * asks it after each save): this side learns whether a key is set, never the
 * key.
 */

export type KeyField = { name: string; label: string };

/** Which of `store`'s values are saved. Never the values. */
export const savedKeysStatus = (store: string) =>
  invoke<{ name: string; set: boolean }[]>("provider_keys_status", { provider: store });

export const saveKey = (store: string, name: string, value: string) =>
  invoke<void>("provider_key_set", { provider: store, name, value });

export const removeKey = (store: string, name: string) => invoke<void>("provider_key_delete", { provider: store, name });

/** A research source (the engine's `research`, `watchman app research`) that reads a key of the owner's. */
export type KeyedResearchSource = {
  /**
   * The source's id, as agentResearch.ts and the engine name it. `artificial-analysis` is no research source: it is the
   * benchmark the orchestrator's model table is refreshed from (Inmem `orchestration/model_table_job.rs`), whose key is
   * kept exactly as these are (the owner, 2026-11-23).
   */
  id: "semantic-scholar" | "openalex" | "artificial-analysis";
  name: string;
  fields: KeyField[];
  /** Where the free key is made. */
  keysAt: string;
  /** Whether it is needed, in plain words. */
  note: string;
};

export const RESEARCH_KEY_SOURCES: readonly KeyedResearchSource[] = [
  {
    id: "semantic-scholar",
    name: "Semantic Scholar",
    fields: [{ name: "SEMANTIC_SCHOLAR_API_KEY", label: "API key" }],
    keysAt: "https://www.semanticscholar.org/product/api#api-key-form",
    note: "Free, and needed: Semantic Scholar refuses requests without a key.",
  },
  {
    id: "openalex",
    name: "OpenAlex",
    fields: [{ name: "OPENALEX_API_KEY", label: "API key" }],
    keysAt: "https://openalex.org/settings/api",
    note: "Free and optional: without one, OpenAlex shares a small daily budget with everyone on your network.",
  },
  {
    id: "artificial-analysis",
    name: "Artificial Analysis (model benchmark)",
    fields: [{ name: "ARTIFICIAL_ANALYSIS_API_KEY", label: "API key" }],
    // Its address is the settings file's (`services.artificial_analysis`), never written here.
    keysAt: `${services.artificial_analysis}/api-key-management-redirect`,
    note: "Free and optional: the orchestrator's model table reads each model's benchmark score and price from it once a week. Without a key the table keeps the values Watchman ships.",
  },
];

/** The `provider_keys.rs` provider a research source's key is saved under (research_engine.rs SAVED_KEYS). */
export const researchKeyStore = (id: KeyedResearchSource["id"]) => `research-${id}`;
