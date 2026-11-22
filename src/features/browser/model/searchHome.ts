// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../src-tauri/memory-engine.json";

/*
 * THE INCORD X SEARCH PAGE (the owner, 2026-11-22): every new browser tab opens on a search page, and what is typed there
 * (or in the tab's address box) is either an address, opened as it is, or words, searched in the chosen category. The search
 * service and each category's words come from `memory-engine.json` `watchman.browser_search`, never from code, so the owner
 * changes them there. Read by `ui/IncordSearchHome.tsx` and `ui/BrowserTabView.tsx` (its address box).
 */

/**
 * `color`: the glass reflection the search box takes while this category is hovered or chosen. `topics`: what the chip's
 * words turn through while the pointer is on it (General: People, Politics, Internet, Weather; the owner, 2026-11-22).
 */
export type SearchCategory = { id: string; label: string; query: string; color: string; topics: string[] };

const SEARCH = watchman.browser_search;

/** The reflection colour of a category whose config names none: the owner's glass button's own (docs/glass-butun.md). */
const GLASS_REFLECTION = "#B4F0E6";

/**
 * The categories under the search box, in order: General first. A category written without `color` or `topics` (an older
 * config) gets the glass button's colour and no topics, so the page still draws instead of failing.
 */
export const SEARCH_CATEGORIES: readonly SearchCategory[] = (SEARCH.categories as Partial<SearchCategory>[]).map((c) => ({
  id: c.id ?? "",
  label: c.label ?? c.id ?? "",
  query: c.query ?? "{query}",
  color: c.color ?? GLASS_REFLECTION,
  topics: Array.isArray(c.topics) ? c.topics : [],
}));

/** The category a search uses when none is chosen. */
export const DEFAULT_CATEGORY = SEARCH_CATEGORIES[0]?.id ?? "general";

/** The reflection colour of category `id` (General's for an unknown one). */
export function categoryColor(id: string): string {
  return (SEARCH_CATEGORIES.find((c) => c.id === id) ?? SEARCH_CATEGORIES[0])?.color ?? GLASS_REFLECTION;
}

/**
 * Whether `text` is an address to open rather than words to search: a scheme (https://, file:), localhost or an IP with
 * an optional port, or one word with a dot and no spaces (example.com, docs.rs/serde). Words with a space are never an
 * address, so "how to use rust" is searched.
 */
export function looksLikeAddress(text: string): boolean {
  const t = text.trim();
  if (!t || /\s/.test(t)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/?\/?\S/i.test(t) && !/^[a-z]+:\d/i.test(t)) return true;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/|$)/i.test(t)) return true;
  return /^[^./][^/]*\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(t);
}

/** The search address for `words` in `category` (an unknown category searches as General). */
export function searchAddress(words: string, category: string = DEFAULT_CATEGORY): string {
  const chosen = SEARCH_CATEGORIES.find((c) => c.id === category) ?? SEARCH_CATEGORIES[0];
  const query = (chosen?.query ?? "{query}").replace("{query}", words.trim()).trim();
  return SEARCH.url.replace("{query}", encodeURIComponent(query));
}

/** What a tab opens for `text`: the address itself, or the search for it. Nothing for empty text. */
export function targetFor(text: string, category: string = DEFAULT_CATEGORY): string | null {
  const t = text.trim();
  if (!t) return null;
  return looksLikeAddress(t) ? t : searchAddress(t, category);
}
