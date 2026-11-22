// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import type { DeviceView } from "./browserTabs";

/**
 * THE PAGE IS NEVER BLANK UNDER AN OVERLAY (the owner, 2026-11-20: "whenever any notification appears, the browser goes
 * blank"). A Watchman Browser page is a native view above every HTML overlay, so when a dialog, a menu or a notice cannot
 * share its box with it, it is hidden (`shared/lib/nativeOverlay.ts` pageRoom is null) and the box showed nothing. Now the
 * page is drawn once (`browser_tab_picture`, `snapshot.rs` frozen_picture) BEFORE it is hidden, and the box shows that
 * picture, which an HTML overlay can draw over, until the overlay is gone and the page is shown again.
 *
 * `hidden`: the page has to go under an overlay now. Returns the picture to show in its place (a data URL), and `pending`:
 * the picture is being made, so the page stays shown a moment longer rather than blank. A picture that cannot be made
 * (Linux has no tabs; a page that does not answer) leaves `picture` null and the page hides as it always did.
 */
export function useFrozenPicture(
  hidden: boolean,
  take: () => Promise<string>,
): { picture: string | null; pending: boolean } {
  // Undefined is an outstanding capture, null is a capture that failed.
  // Derive pending during render so the first overlay frame keeps the page up.
  const [picture, setPicture] = useState<string | null | undefined>(undefined);
  const taking = useRef(take);
  taking.current = take;
  useEffect(() => {
    if (!hidden) {
      setPicture(undefined);
      return;
    }
    let live = true;
    taking.current().then(
      (base64) => live && setPicture(base64 ? `data:image/png;base64,${base64}` : null),
      () => live && setPicture(null),
    );
    return () => {
      live = false;
    };
  }, [hidden]);
  return { picture: hidden ? picture ?? null : null, pending: hidden && picture === undefined };
}

/** Where, and how big, the frozen picture is drawn in the tab's box. */
export type FrozenLayout = { width: number; height: number; centred: boolean };

/**
 * The picture's size in the app's own pixels (the page was drawn at the screen's scale, so a picture 1.25 times the box
 * across is the box's size on a 125 % screen), and whether it is centred: a phone or iPad page is centred in the box
 * (`tabs.rs` place), the desktop view fills it from the top left.
 */
export function frozenLayout(view: DeviceView, natural: { width: number; height: number }, scale: number): FrozenLayout {
  const s = scale > 0 ? scale : 1;
  return { width: natural.width / s, height: natural.height / s, centred: view !== "desktop" };
}
