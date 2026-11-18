// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useLayoutEffect, useState } from "react";

/**
 * How far the chat list's right edge sits from the start of the top bar's tab
 * slot, in px, so the bar can carry the list's line up and start its tabs past
 * it (the owner, 2026-10-28: the tabs belong over the conversation, not over
 * the list). Measured, not a fixed width: a Mac's bar puts spacers before the
 * slot (`ChatView.tsx`). Null when the list isn't beside the conversation (a
 * phone's drawer, `app/mobile/phoneSplit.tsx`) or isn't laid out.
 *
 * Used by `ChatPage.tsx` for its top-bar portal; the list is `ChatSidebar.tsx`.
 */
export function useListEdge(slot: HTMLElement | null, list: HTMLElement | null, beside: boolean): number | null {
  const [edge, setEdge] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!slot || !list || !beside) {
      setEdge(null);
      return;
    }
    const measure = () => {
      const listBox = list.getBoundingClientRect();
      const width = Math.round(listBox.right - slot.getBoundingClientRect().left);
      setEdge(listBox.width > 0 && width > 0 ? width : null);
    };
    measure();
    // The slot resizes with the window; the list when it shows, hides or docks.
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    observer.observe(list);
    return () => observer.disconnect();
  }, [slot, list, beside]);
  return edge;
}
