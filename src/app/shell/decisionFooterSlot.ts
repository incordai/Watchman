// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";

/*
 * Topic: minimized notice footer chips
 * Where minimized cards, popups, and dialogs go: a slot in the window's footer
 * (`app/shell/UsageFooter.tsx` on desktop; `app/mobile/PhoneFooter.tsx` on phone)
 * so every minimized popup waits as its own restorable chip without covering the page.
 */
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

/**
 * Topic: minimized notice footer chips
 * Registers the active footer DOM element as it mounts and clears it on unmount.
 */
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

/**
 * Topic: minimized notice footer chips
 * Subscribes to the active footer slot element, or null while no footer is mounted.
 */
export const useDecisionFooterSlot = (): HTMLElement | null =>
  useSyncExternalStore(subscribe, currentSlot, currentSlot);
