import { Plus, Search, X } from "../../../shared/ui/icons";
import type { ChatTab } from "../model/chatTabs";

/**
 * The chat page's open conversations as tabs in its top bar, like the session
 * window's (the owner, 2026-10-28): each shows its chat's title, or "New chat",
 * with × to close it, and + opens a new chat. Clicking a tab only switches the
 * conversation; it never opens the side menu. State lives in `ChatPage.tsx`
 * (`model/chatTabs.ts`).
 */
export function ChatTabs({
  tabs,
  shown,
  titleOf,
  onShow,
  onClose,
  onNew,
  onSearch,
}: {
  tabs: readonly ChatTab[];
  shown: ChatTab;
  titleOf: (id: string) => string;
  onShow: (tab: ChatTab) => void;
  onClose: (tab: ChatTab) => void;
  onNew: () => void;
  /** Search the chats (the owner, 2026-10-28: + and search on the bar, like the session window's). */
  onSearch?: () => void;
}) {
  return (
    <div role="tablist" aria-label="Open chats" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1 [scrollbar-width:none]" data-tauri-drag-region="false">
      {tabs.map((tab) => {
        const title = tab === null ? "New chat" : titleOf(tab) || "Chat";
        const on = tab === shown;
        return (
          <div
            key={tab ?? "new"}
            className={`group/tab flex h-7 max-w-48 shrink-0 items-center rounded-md border text-[12px] ${
              on ? "border-content/20 bg-content/10 text-content" : "border-transparent text-content/60 hover:bg-content/5 hover:text-content"
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => onShow(tab)}
              className="min-w-0 flex-1 cursor-pointer truncate px-2.5 text-left"
            >
              {title}
            </button>
            <button
              type="button"
              aria-label={`Close ${title}`}
              title="Close tab"
              onClick={() => onClose(tab)}
              className="mr-1 grid size-5 shrink-0 cursor-pointer place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content"
            >
              <X className="size-3" strokeWidth={2} />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        aria-label="New chat tab"
        title="New chat"
        onClick={onNew}
        className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-content/55 hover:bg-content/10 hover:text-content"
      >
        <Plus className="size-3.5" strokeWidth={1.75} />
      </button>
      {onSearch ? (
        <button
          type="button"
          aria-label="Search chats"
          title="Search chats"
          onClick={onSearch}
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-content/55 hover:bg-content/10 hover:text-content"
        >
          <Search className="size-3.5" strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}
