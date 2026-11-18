// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createContext, useState, type ReactNode } from "react";

/**
 * Whether the page around this tree is the one showing. A page kept open
 * (`KeptOpen`) is hidden, not unmounted, so what it registers for "the page
 * showing" — the phone's list opener (`mobile/phoneSplit.tsx`) — must follow
 * this rather than mounting. Everything else is always showing.
 */
export const PageShownContext = createContext(true);

/**
 * A page that, once opened, stays mounted and is only hidden while another page
 * shows. The chat pages need it: a reply is aborted when its page unmounts
 * (`features/chat/ui/ChatPage.tsx`), so leaving the chat stopped the AI
 * mid-answer (the owner, 2026-10-28). Nothing is mounted before the first open.
 */
export function KeptOpen({ open, name, children }: { open: boolean; name: string; children: ReactNode }) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  if (!opened) return null;
  return (
    <div data-kept={name} className={open ? "contents" : "hidden"}>
      <PageShownContext.Provider value={open}>{children}</PageShownContext.Provider>
    </div>
  );
}
