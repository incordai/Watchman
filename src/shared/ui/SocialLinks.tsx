import { openUrl } from "@tauri-apps/plugin-opener";
import type { MouseEvent } from "react";
import { isWebClient } from "../../platform/web/mode";
import { SOCIAL_LINKS, type SocialLinkId } from "../lib/socialLinks";
import { Github, Linkedin, XLogo, Youtube, type IconComponent } from "./icons";

const ICONS: Record<SocialLinkId, IconComponent> = {
  github: Github,
  x: XLogo,
  linkedin: Linkedin,
  youtube: Youtube,
};

/**
 * Incord's accounts as a row of icon links (`lib/socialLinks.ts`). The desktop
 * window hands each to the system browser through the opener plugin, as every
 * other outside link in the app does; the phone, a browser tab whose bridge
 * does not carry the opener, lets the link open in a new tab.
 */
export function SocialLinks() {
  const web = isWebClient();
  return (
    <div className="flex items-center gap-1" data-social-links="">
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
            className="grid size-7 place-items-center rounded-md text-content/45 transition-transform duration-150 hover:bg-content/10 hover:text-content active:scale-[0.96]"
          >
            <Icon className="size-4" aria-hidden />
          </a>
        );
      })}
    </div>
  );
}
