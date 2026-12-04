// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useMemo, useState, type ReactNode, type Ref } from "react";
import { MessageSquarePlus, Pencil, Search, Trash2 } from "../../../shared/ui/icons";
import { groupByDay } from "../model/chatDays";

export type SidebarChat = { id: string; title: string; updatedAt: number; inMemoryOnly?: boolean };

function formatHistoryTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

// A row's Rename and Delete show on hover; a phone has no hover, so there they
// always show, finger-sized (the owner, 2026-10-28: the phone had no remove).
export const ROW_ACTION =
  "grid size-6 shrink-0 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content [@media(hover:none)]:size-8 [@media(hover:none)]:opacity-100";

/** An inline text field that commits on Enter or blur and cancels on Escape. */
export function InlineName({ value, onDone }: { value: string; onDone: (next: string | null) => void }) {
  const [text, setText] = useState(value);
  return (
    <input
      autoFocus
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onDone(text)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onDone(text);
        if (e.key === "Escape") onDone(null);
      }}
      className="h-7 min-w-0 flex-1 rounded-md border border-accent/60 bg-transparent px-2 text-[12.5px] text-content focus:outline-none"
    />
  );
}

/**
 * The chat window's sub-menu: New chat, a filter, and the shown workspace's
 * chats grouped by day, newest first. The workspace picker is in the top bar
 * (`ChatWorkspaces.tsx`).
 */
export function ChatSidebar({
  ref,
  className = "",
  chats,
  activeChatId,
  onNewChat,
  onOpenChat,
  onRenameChat,
  onDeleteChat,
  top,
}: {
  /** The panel, whose right edge the top bar lines its tabs up past (`useListEdge.ts`). */
  ref?: Ref<HTMLElement>;
  /** Above New chat: the workspace picker on a phone, where the list slides in (`ChatPage.tsx`). */
  top?: ReactNode;
  /** Added to the panel's own classes: a phone's full-width list (`ChatPage.tsx`, `app/mobile/phoneSplit.tsx`). */
  className?: string;
  chats: SidebarChat[];
  activeChatId: string | null;
  onNewChat: () => void;
  onOpenChat: (id: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onDeleteChat: (id: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [renamingChat, setRenamingChat] = useState<string | null>(null);

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const shown = q ? chats.filter((c) => c.title.toLowerCase().includes(q)) : chats;
    return groupByDay(shown, (c) => c.updatedAt);
  }, [chats, filter]);

  return (
    <aside ref={ref} className={`flex w-64 shrink-0 flex-col border-r border-stroke ${className}`}>
      <div className="space-y-2 p-2">
        {top}
        <button
          type="button"
          onClick={onNewChat}
          className="flex h-8 w-full items-center gap-2 rounded-md border border-content/10 px-2 text-[12.5px] text-content/85 hover:bg-content/5 hover:text-content"
        >
          <MessageSquarePlus className="size-4" />
          New chat
        </button>

        <label className="flex h-8 items-center gap-2 rounded-md border border-content/10 px-2">
          <Search className="size-3.5 shrink-0 text-content/40" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Search chats"
            aria-label="Search chats"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-content placeholder:text-content/35 focus:outline-none"
          />
        </label>
      </div>

      <nav aria-label="Chat history" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {!groups.length ? (
          <p className="px-2 py-3 text-[12px] text-content/40">
            {filter ? "No chats match." : "No chats yet — start one with New chat."}
          </p>
        ) : (
          groups.map((group) => (
            <section key={group.label} className="mt-3 first:mt-1">
              <h3 className="px-2 pb-1 text-[11px] font-medium text-content/40">{group.label}</h3>
              <ul>
                {group.items.map((chat) => {
                  const selected = chat.id === activeChatId;
                  return (
                    <li key={chat.id} className="group/row">
                      {renamingChat === chat.id ? (
                        <div className="flex px-1 py-0.5">
                          <InlineName
                            value={chat.title}
                            onDone={(next) => {
                              setRenamingChat(null);
                              if (next !== null && next.trim()) onRenameChat(chat.id, next.trim());
                            }}
                          />
                        </div>
                      ) : (
                        <div
                          className={`flex h-8 items-center gap-1 rounded-md pr-1 ${
                            selected ? "bg-selection text-content" : "text-content/75 hover:bg-content/5 hover:text-content"
                          }`}
                        >
                          <button
                            type="button"
                            aria-current={selected ? "page" : undefined}
                            onClick={() => onOpenChat(chat.id)}
                            title={
                              chat.updatedAt > 0
                                ? `${chat.title} — ${new Date(chat.updatedAt).toLocaleString()}${chat.inMemoryOnly ? " (kept in memory)" : ""}`
                                : chat.inMemoryOnly
                                  ? `${chat.title} — kept in memory`
                                  : chat.title
                            }
                            className="flex min-w-0 flex-1 items-center gap-1.5 px-2 text-left text-[12.5px]"
                          >
                            <span className="min-w-0 flex-1 truncate">{chat.title || "New chat"}</span>
                            {chat.updatedAt > 0 ? (
                              <span
                                data-chat-history-time={chat.id}
                                className="shrink-0 text-[10px] text-content/40 tabular-nums group-hover/row:hidden"
                              >
                                {formatHistoryTimestamp(chat.updatedAt)}
                              </span>
                            ) : null}
                          </button>
                          {!chat.inMemoryOnly ? (
                            <button
                              type="button"
                              aria-label={`Rename ${chat.title}`}
                              onClick={() => setRenamingChat(chat.id)}
                              className={`${ROW_ACTION} opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100`}
                            >
                              <Pencil className="size-3.5" />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            aria-label={`Delete ${chat.title}`}
                            onClick={() => onDeleteChat(chat.id)}
                            className={`${ROW_ACTION} opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100`}
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </nav>
    </aside>
  );
}
