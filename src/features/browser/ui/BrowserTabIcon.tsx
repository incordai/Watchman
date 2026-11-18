// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { Globe } from "../../../shared/ui/icons";
import { siteIcon } from "../../sessions/model/linkPreview";

/** The site a page belongs to, as `siteIcon` asks for it. Null for anything but a web page. */
export function siteOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

/**
 * A browser tab's icon on the shared tab bar (`SurfaceTabs`): the site's own, as a browser shows
 * it (the owner, 2026-11-06), read by the same `siteIcon` as links in a reply, so a site's icon is
 * fetched once and a private address is refused. A globe until it arrives, or if there is none.
 */
export function BrowserTabIcon({ url }: { url: string }) {
  const site = siteOf(url);
  const [icon, setIcon] = useState<{ site: string; src: string } | null>(null);
  useEffect(() => {
    if (!site) return;
    let current = true;
    void siteIcon(site).then((src) => {
      if (current && src) setIcon({ site, src });
    });
    return () => {
      current = false;
    };
  }, [site]);
  // An icon stays only for its own site: a tab that moved on shows the globe until the next arrives.
  if (icon && icon.site === site) {
    return <img src={icon.src} alt="" className="size-3.5 shrink-0 rounded-sm" />;
  }
  return <Globe className="size-3.5 shrink-0" strokeWidth={1.75} />;
}
