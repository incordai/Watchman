/**
 * Incord's public accounts, all @incordai (confirmed by the owner, 2026-10-30).
 * The one list every surface reads: `shared/ui/SocialLinks.tsx` (Settings ›
 * About, on the desktop and the phone). README.md carries the same links as
 * badges, since a README cannot import this.
 */
export type SocialLinkId = "github" | "x" | "linkedin" | "youtube";

export type SocialLink = {
  id: SocialLinkId;
  /** The aria-label and the tooltip. */
  label: string;
  url: string;
};

export const SOCIAL_LINKS: readonly SocialLink[] = [
  { id: "github", label: "Incord on GitHub", url: "https://github.com/incordai" },
  { id: "x", label: "Incord on X", url: "https://x.com/incordai" },
  { id: "linkedin", label: "Incord on LinkedIn", url: "https://www.linkedin.com/company/incordai" },
  { id: "youtube", label: "Incord on YouTube", url: "https://www.youtube.com/@incordai" },
];
