// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Incord's public accounts, all @incordai (confirmed by the owner, 2026-10-30).
 * The one list every surface reads: `shared/ui/SocialLinks.tsx` (Settings ›
 * About, on the desktop and the phone). README.md carries the same links as
 * badges, since a README cannot import this.
 */
import { watchman } from "../../../src-tauri/memory-engine.json";

export type SocialLinkId = "website" | "github" | "x" | "linkedin" | "youtube";

export type SocialLink = {
  id: SocialLinkId;
  /** The aria-label and the tooltip. */
  label: string;
  url: string;
};

export const SOCIAL_LINKS: readonly SocialLink[] = [
  // Incord's own website first (the owner, 2026-11-27: "add a www icon for the website incord.ai").
  { id: "website", label: "Incord's website", url: watchman.links.website },
  { id: "github", label: "Incord on GitHub", url: watchman.links.github },
  { id: "x", label: "Incord on X", url: watchman.links.x },
  { id: "linkedin", label: "Incord on LinkedIn", url: watchman.links.linkedin },
  { id: "youtube", label: "Incord on YouTube", url: watchman.links.youtube },
];
