import { useMemo, useRef, useState } from "react";
import { Popover } from "../../../shared/ui/Popover";
import {
  Check,
  ChevronDown,
  MessageSquarePlus,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "../../../shared/ui/icons";
import { groupByDay } from "../model/chatDays";
import type { Workspace } from "../model/chatStore";

export type SidebarChat = { id: string; title: string; updatedAt: number; inMemoryOnly?: boolean };

// A row's Rename and Delete show on hover; a phone has no hover, so there they
// always show, finger-sized (the owner, 2026-10-28: the phone had no remove).
const ROW_ACTION =
  "grid size-6 shrink-0 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content [@media(hover:none)]:size-8 [@media(hover:none)]:opacity-100";

/** An inline text field that commits on Enter or blur and cancels on Escape. */
function InlineName({ value, onDone }: { value: string; onDone: (next: string | null) => void }) {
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
 * The chat window's sub-menu: the workspace switcher, New chat, a filter, and
 * the workspace's chats grouped by day, newest first.
 */
export function ChatSidebar({
  className = "",
  showWorkspaces = true,
  workspaces,
  activeWorkspaceId,
  chats,
  activeChatId,
  onSelectWorkspace,
  onAddWorkspace,
  onRenameWorkspace,
  onRemoveWorkspace,
  onNewChat,
  onOpenChat,
  onRenameChat,
  onDeleteChat,
}: {
  /** Added to the panel's own classes: a phone's full-width list (`ChatPage.tsx`, `app/mobile/phoneSplit.tsx`). */
  className?: string;
  /** The workspace switcher is the Chat window's; an agent or company has no workspaces of its own. */
  showWorkspaces?: boolean;
  workspaces: Workspace[];
  activeWorkspaceId: string;
  chats: SidebarChat[];
  activeChatId: string | null;
  onSelectWorkspace: (id: string) => void;
  onAddWorkspace: (name: string) => void;
  onRenameWorkspace: (id: string, name: string) => void;
  onRemoveWorkspace: (id: string) => void;
  onNewChat: () => void;
  onOpenChat: (id: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onDeleteChat: (id: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [renamingWorkspace, setRenamingWorkspace] = useState<string | null>(null);
  const [renamingChat, setRenamingChat] = useState<string | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const active = workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaces[0];

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const shown = q ? chats.filter((c) => c.title.toLowerCase().includes(q)) : chats;
    return groupByDay(shown, (c) => c.updatedAt);
  }, [chats, filter]);

  return (
    <aside className={`flex w-64 shrink-0 flex-col border-r border-stroke ${className}`}>
      <div className="space-y-2 p-2">
        {showWorkspaces ? (
          <button
            ref={anchor}
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] font-medium text-content hover:bg-content/5"
          >
            <span className="min-w-0 flex-1 truncate">{active?.name ?? "Workspace"}</span>
            <ChevronDown className="size-3.5 text-content/50" />
          </button>
        ) : null}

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
                            title={chat.inMemoryOnly ? `${chat.title} — kept in memory` : chat.title}
                            className="min-w-0 flex-1 truncate px-2 text-left text-[12.5px]"
                          >
                            {chat.title || "New chat"}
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

      {menuOpen ? (
        <Popover
          anchor={anchor}
          side="bottom"
          align="start"
          gap={4}
          width={240}
          role="menu"
          aria-label="Workspaces"
          onDismiss={() => {
            setMenuOpen(false);
            setAdding(false);
            setRenamingWorkspace(null);
          }}
          className="p-1"
        >
          {workspaces.map((w) => (
            <div key={w.id} className="group/ws flex items-center gap-1">
              {renamingWorkspace === w.id ? (
                <div className="flex flex-1 p-0.5">
                  <InlineName
                    value={w.name}
                    onDone={(next) => {
                      setRenamingWorkspace(null);
                      if (next !== null && next.trim()) onRenameWorkspace(w.id, next.trim());
                    }}
                  />
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={w.id === activeWorkspaceId}
                    onClick={() => {
                      onSelectWorkspace(w.id);
                      setMenuOpen(false);
                    }}
                    className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-[12.5px] text-content/80 hover:bg-content/5 hover:text-content"
                  >
                    <span className="grid size-4 place-items-center">
                      {w.id === activeWorkspaceId ? <Check className="size-3.5" /> : null}
                    </span>
                    <span className="truncate">{w.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Rename workspace ${w.name}`}
                    onClick={() => setRenamingWorkspace(w.id)}
                    className={`${ROW_ACTION} opacity-0 group-hover/ws:opacity-100 focus-visible:opacity-100`}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                  {workspaces.length > 1 ? (
                    <button
                      type="button"
                      aria-label={`Remove workspace ${w.name}`}
                      onClick={() => onRemoveWorkspace(w.id)}
                      className={`${ROW_ACTION} opacity-0 group-hover/ws:opacity-100 focus-visible:opacity-100`}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ))}
          <div className="my-1 border-t border-stroke" />
          {adding ? (
            <div className="flex p-0.5">
              <InlineName
                value=""
                onDone={(next) => {
                  setAdding(false);
                  if (next !== null && next.trim()) {
                    onAddWorkspace(next.trim());
                    setMenuOpen(false);
                  }
                }}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[12.5px] text-content/70 hover:bg-content/5 hover:text-content"
            >
              <Plus className="size-3.5" />
              New workspace
            </button>
          )}
        </Popover>
      ) : null}
    </aside>
  );
}
