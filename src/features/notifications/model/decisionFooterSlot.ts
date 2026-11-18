// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";

/*
 * Where minimized decision cards go: a slot in the window's footer
 * (`app/shell/UsageFooter.tsx` mounts it and registers it here; on a phone,
 * `app/mobile/PhoneFooter.tsx` mounts one over its footer while the
 * notifications tray is closed), so the cards
 * wait there as one chip while the proxy works instead of covering the page.
 * Read by `notifications/ui/IncordCardToasts.tsx`, which portals its chip into
 * the slot, and floats the chip in the corner on a page that shows no footer.
 * The same pattern as the app's notice stack (`app/shell/noticeLayer.ts`).
 */
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** Called by the footer's slot as it mounts (with its element) and unmounts (null). */
export function setDecisionFooterSlot(element: HTMLElement | null) {
  if (slot === element) return;
  slot = element;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const currentSlot = () => slot;

/** The footer's slot, or null while no footer is on screen. */
export const useDecisionFooterSlot = (): HTMLElement | null =>
  useSyncExternalStore(subscribe, currentSlot, currentSlot);
