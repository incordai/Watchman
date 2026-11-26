// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { openUrl } from "@tauri-apps/plugin-opener";
import type { MouseEvent } from "react";
import { isWebClient } from "../../platform/web/mode";
import { SOCIAL_LINKS, type SocialLinkId } from "../lib/socialLinks";
import { Github, Linkedin, Www, XLogo, Youtube, type IconComponent } from "./icons";

const ICONS: Record<SocialLinkId, IconComponent> = {
  website: Www,
  github: Github,
  x: XLogo,
  linkedin: Linkedin,
  youtube: Youtube,
};

const LOOK = {
  regular: {
    row: "flex items-center gap-1",
    link: "grid size-7 place-items-center rounded-md text-content/45 transition-transform duration-150 hover:bg-content/10 hover:text-content active:scale-[0.96]",
    icon: "size-4",
  },
  // The footer's report button, link for link.
  compact: {
    row: "flex shrink-0 items-center gap-0.5",
    link: "grid size-5 shrink-0 place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content",
    icon: "size-3.5",
  },
};

/**
 * Incord's accounts as a row of icon links (`lib/socialLinks.ts`). The desktop
 * window hands each to the system browser through the opener plugin, as every
 * other outside link in the app does; the phone, a browser tab whose bridge
 * does not carry the opener, lets the link open in a new tab.
 *
 * `compact` is the window footer's size, beside its report button
 * (`app/shell/UsageFooter.tsx`, `features/feedback/ui/FeedbackButton.tsx`).
 */
export function SocialLinks({ compact = false }: { compact?: boolean }) {
  const web = isWebClient();
  const look = compact ? LOOK.compact : LOOK.regular;
  return (
    <div className={look.row} data-social-links="">
      {SOCIAL_LINKS.map(({ id, label, url }) => {
        const Icon = ICONS[id];
        const onClick = web
          ? undefined
          : (event: MouseEvent<HTMLAnchorElement>) => {
              event.preventDefault();
              void openUrl(url).catch(() => undefined);
            };
        return (
          <a
            key={id}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={label}
            title={label}
            onClick={onClick}
            className={look.link}
          >
            <Icon className={look.icon} aria-hidden />
          </a>
        );
      })}
    </div>
  );
}
