import { useState, type ReactNode } from "react";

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
      {children}
    </div>
  );
}
