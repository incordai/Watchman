// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useMemo, useState, type ComponentProps } from "react";
import {
  ChevronDown,
  ChevronRight,
  MessageSquarePlus,
  Pencil,
  Search,
  Sparkles,
  Trash2,
} from "../../../shared/ui/icons";
import { groupByDay } from "../../chat/model/chatDays";
import { InlineName, ROW_ACTION, type ChatSidebar, type SidebarChat } from "../../chat/ui/ChatSidebar";
import { DESIGN_CATEGORIES, getSubTypeDef } from "../model/designCatalog";
import type { DesignCategoryId, DesignSubTypeId, StudioAsset } from "../model/designTypes";

export type DesignSidebarProps = ComponentProps<typeof ChatSidebar> & {
  activeSubType: DesignSubTypeId;
  onSelectSubType: (subType: DesignSubTypeId) => void;
  assets: readonly StudioAsset[];
  activeAssetId: string | null;
  onSelectAsset: (asset: StudioAsset) => void;
  onDeleteAsset: (assetId: string) => void;
  threadSubTypes: Readonly<Record<string, DesignSubTypeId>>;
};

type HistoryEntry =
  | { kind: "asset"; id: string; title: string; updatedAt: number; asset: StudioAsset }
  | { kind: "chat"; id: string; title: string; updatedAt: number; chat: SidebarChat };

function countForSubType(
  subType: DesignSubTypeId,
  assets: readonly StudioAsset[],
  chats: readonly SidebarChat[],
  threadSubTypes: Readonly<Record<string, DesignSubTypeId>>,
): number {
  const assetIdsForChats = new Set<string>();
  let count = 0;
  for (const asset of assets) {
    if (asset.subType === subType) {
      count += 1;
      if (asset.chatId) assetIdsForChats.add(asset.chatId);
    }
  }
  for (const chat of chats) {
    if (threadSubTypes[chat.id] === subType && !assetIdsForChats.has(chat.id)) {
      count += 1;
    }
  }
  return count;
}

function CategoryTree({
  activeSubType,
  expanded,
  onToggleCategory,
  onSelectSubType,
  assets,
  chats,
  threadSubTypes,
}: {
  activeSubType: DesignSubTypeId;
  expanded: Readonly<Record<DesignCategoryId, boolean>>;
  onToggleCategory: (id: DesignCategoryId) => void;
  onSelectSubType: (id: DesignSubTypeId) => void;
  assets: readonly StudioAsset[];
  chats: readonly SidebarChat[];
  threadSubTypes: Readonly<Record<string, DesignSubTypeId>>;
}) {
  return (
    <div role="tree" aria-label="Studio categories" className="space-y-0.5 border-b border-stroke px-2 pb-2">
      {DESIGN_CATEGORIES.map((cat) => {
        const isOpen = expanded[cat.id];
        return (
          <div key={cat.id} role="treeitem" aria-expanded={isOpen}>
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => onToggleCategory(cat.id)}
              className="flex h-7.5 w-full items-center gap-1.5 rounded-md px-2 text-left text-[12px] font-semibold text-content/80 transition-[background-color,color,transform] duration-150 ease-out hover:bg-content/5 hover:text-content active:scale-[0.98] motion-reduce:transition-none"
            >
              {isOpen ? (
                <ChevronDown className="size-3.5 shrink-0 text-content/50" />
              ) : (
                <ChevronRight className="size-3.5 shrink-0 text-content/50" />
              )}
              <span className="flex-1 truncate">{cat.label}</span>
            </button>

            {isOpen ? (
              <ul role="group" className="mt-0.5 space-y-0.5 pl-4">
                {cat.subTypes.map((sub) => {
                  const selected = sub.id === activeSubType;
                  const count = countForSubType(sub.id, assets, chats, threadSubTypes);
                  return (
                    <li key={sub.id}>
                      <button
                        type="button"
                        aria-current={selected ? "page" : undefined}
                        onClick={() => onSelectSubType(sub.id)}
                        className={`flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2.5 text-left text-[12.5px] transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.98] motion-reduce:transition-none ${
                          selected
                            ? "bg-selection font-medium text-content"
                            : "text-content/70 hover:bg-content/5 hover:text-content"
                        }`}
                      >
                        <span className="truncate">{sub.label}</span>
                        {count > 0 ? (
                          <span className="rounded-full bg-content/8 px-1.5 py-0.5 text-[10px] font-medium text-content/55">
                            {count}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function AssetHistoryRow({
  entry,
  selected,
  onSelectAsset,
  onDeleteAsset,
}: {
  entry: Extract<HistoryEntry, { kind: "asset" }>;
  selected: boolean;
  onSelectAsset: (asset: StudioAsset) => void;
  onDeleteAsset: (id: string) => void;
}) {
  return (
    <li className="group/row">
      <div
        className={`flex h-8.5 items-center gap-1.5 rounded-md pr-1 transition-[background-color,color] duration-150 ease-out ${
          selected ? "bg-selection text-content" : "text-content/75 hover:bg-content/5 hover:text-content"
        }`}
      >
        <button
          type="button"
          onClick={() => onSelectAsset(entry.asset)}
          title={entry.title}
          className="flex min-w-0 flex-1 items-center gap-2 px-2 text-left text-[12.5px]"
        >
          <Sparkles className="size-3.5 shrink-0 text-accent/80" />
          <span className="min-w-0 flex-1 truncate">{entry.title}</span>
        </button>
        <button
          type="button"
          aria-label={`Delete ${entry.title}`}
          onClick={() => onDeleteAsset(entry.asset.id)}
          className={`${ROW_ACTION} opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100`}
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </li>
  );
}

function ChatHistoryRow({
  chat,
  selected,
  renaming,
  onStartRename,
  onStopRename,
  onOpenChat,
  onRenameChat,
  onDeleteChat,
}: {
  chat: SidebarChat;
  selected: boolean;
  renaming: boolean;
  onStartRename: () => void;
  onStopRename: () => void;
  onOpenChat: (id: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onDeleteChat: (id: string) => void;
}) {
  if (renaming) {
    return (
      <li className="group/row px-1 py-0.5">
        <InlineName
          value={chat.title}
          onDone={(next) => {
            onStopRename();
            if (next !== null && next.trim()) onRenameChat(chat.id, next.trim());
          }}
        />
      </li>
    );
  }
  return (
    <li className="group/row">
      <div
        className={`flex h-8 items-center gap-1 rounded-md pr-1 transition-[background-color,color] duration-150 ease-out ${
          selected ? "bg-selection text-content" : "text-content/75 hover:bg-content/5 hover:text-content"
        }`}
      >
        <button
          type="button"
          aria-current={selected ? "page" : undefined}
          onClick={() => onOpenChat(chat.id)}
          title={chat.title}
          className="min-w-0 flex-1 truncate px-2 text-left text-[12.5px]"
        >
          {chat.title || "New design session"}
        </button>
        {!chat.inMemoryOnly ? (
          <button
            type="button"
            aria-label={`Rename ${chat.title}`}
            onClick={onStartRename}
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
    </li>
  );
}

function useGroupedDesignHistory({
  assets,
  chats,
  activeSubType,
  label,
  shortLabel,
  filter,
  threadSubTypes,
}: {
  assets: readonly StudioAsset[];
  chats: readonly SidebarChat[];
  activeSubType: DesignSubTypeId;
  label: string;
  shortLabel: string;
  filter: string;
  threadSubTypes: Readonly<Record<string, DesignSubTypeId>>;
}) {
  return useMemo(() => {
    const q = filter.trim().toLowerCase();
    const subAssets = assets.filter((a) => a.subType === activeSubType);
    const chatsWithAsset = new Set(subAssets.map((a) => a.chatId).filter(Boolean));
    const subChats = chats.filter(
      (c) => (threadSubTypes[c.id] ?? "create-image") === activeSubType && !chatsWithAsset.has(c.id),
    );
    const combined: HistoryEntry[] = [
      ...subAssets.map((asset): HistoryEntry => ({
        kind: "asset",
        id: `asset:${asset.id}`,
        title: asset.prompt || `${label} (${asset.provider})`,
        updatedAt: asset.createdAt,
        asset,
      })),
      ...subChats.map((chat): HistoryEntry => ({
        kind: "chat",
        id: `chat:${chat.id}`,
        title: chat.title || `New ${shortLabel}`,
        updatedAt: chat.updatedAt,
        chat,
      })),
    ];
    const shown = q ? combined.filter((item) => item.title.toLowerCase().includes(q)) : combined;
    shown.sort((a, b) => b.updatedAt - a.updatedAt);
    return groupByDay(shown, (item) => item.updatedAt);
  }, [assets, chats, activeSubType, label, shortLabel, filter, threadSubTypes]);
}

function SidebarHistoryNav({
  label,
  filter,
  groups,
  activeAssetId,
  activeChatId,
  renamingChat,
  setRenamingChat,
  onSelectAsset,
  onDeleteAsset,
  onOpenChat,
  onRenameChat,
  onDeleteChat,
}: {
  label: string;
  filter: string;
  groups: ReturnType<typeof useGroupedDesignHistory>;
  activeAssetId: string | null;
  activeChatId: string | null;
  renamingChat: string | null;
  setRenamingChat: (id: string | null) => void;
  onSelectAsset: (asset: StudioAsset) => void;
  onDeleteAsset: (assetId: string) => void;
  onOpenChat: (id: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onDeleteChat: (id: string) => void;
}) {
  const emptyText = filter ? `No ${label.toLowerCase()} items match.` : `No ${label.toLowerCase()} creations yet.`;
  return (
    <nav aria-label={`${label} history`} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      {!groups.length ? (
        <p className="px-2 py-3 text-[12px] text-content/40">{emptyText}</p>
      ) : (
        groups.map((group) => (
          <section key={group.label} className="mt-3 first:mt-1">
            <h3 className="px-2 pb-1 text-[11px] font-medium text-content/40">{group.label}</h3>
            <ul className="space-y-0.5">
              {group.items.map((entry) =>
                entry.kind === "asset" ? (
                  <AssetHistoryRow
                    key={entry.id}
                    entry={entry}
                    selected={entry.asset.id === activeAssetId || (Boolean(entry.asset.chatId) && entry.asset.chatId === activeChatId)}
                    onSelectAsset={onSelectAsset}
                    onDeleteAsset={onDeleteAsset}
                  />
                ) : (
                  <ChatHistoryRow
                    key={entry.id}
                    chat={entry.chat}
                    selected={entry.chat.id === activeChatId}
                    renaming={renamingChat === entry.chat.id}
                    onStartRename={() => setRenamingChat(entry.chat.id)}
                    onStopRename={() => setRenamingChat(null)}
                    onOpenChat={onOpenChat}
                    onRenameChat={onRenameChat}
                    onDeleteChat={onDeleteChat}
                  />
                ),
              )}
            </ul>
          </section>
        ))
      )}
    </nav>
  );
}

export function DesignSidebar(props: DesignSidebarProps) {
  const {
    ref,
    className = "",
    top,
    chats,
    activeChatId,
    onNewChat,
    onOpenChat,
    onRenameChat,
    onDeleteChat,
    activeSubType,
    onSelectSubType,
    assets,
    activeAssetId,
    onSelectAsset,
    onDeleteAsset,
    threadSubTypes,
  } = props;
  const activeDef = getSubTypeDef(activeSubType);
  const [expanded, setExpanded] = useState<Record<DesignCategoryId, boolean>>(() => ({
    image: true,
    video: false,
    other: false,
    [activeDef.category]: true,
  }));
  const [filter, setFilter] = useState("");
  const [renamingChat, setRenamingChat] = useState<string | null>(null);
  const groups = useGroupedDesignHistory({
    assets,
    chats,
    activeSubType,
    label: activeDef.label,
    shortLabel: activeDef.shortLabel,
    filter,
    threadSubTypes,
  });

  return (
    <aside ref={ref} className={`flex w-64 shrink-0 flex-col border-r border-stroke ${className}`}>
      {top ? <div className="p-2 pb-0">{top}</div> : null}
      <div className="pt-2">
        <CategoryTree
          activeSubType={activeSubType}
          expanded={expanded}
          onToggleCategory={(id) => setExpanded((prev) => ({ ...prev, [id]: !prev[id] }))}
          onSelectSubType={(next) => {
            setExpanded((prev) => ({ ...prev, [getSubTypeDef(next).category]: true }));
            onSelectSubType(next);
          }}
          assets={assets}
          chats={chats}
          threadSubTypes={threadSubTypes}
        />
      </div>
      <div className="space-y-2 p-2">
        <button
          type="button"
          onClick={onNewChat}
          className="flex h-8 w-full items-center gap-2 rounded-md border border-content/10 px-2 text-[12.5px] text-content/85 transition-[background-color,color,transform] duration-150 ease-out hover:bg-content/5 hover:text-content active:scale-[0.97] motion-reduce:transition-none"
        >
          <MessageSquarePlus className="size-4" />
          <span>New {activeDef.label}</span>
        </button>
        <label className="flex h-8 items-center gap-2 rounded-md border border-content/10 px-2 focus-within:border-accent/60">
          <Search className="size-3.5 shrink-0 text-content/40" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={`Search ${activeDef.label.toLowerCase()}…`}
            aria-label="Search chats"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-content placeholder:text-content/35 focus:outline-none"
          />
        </label>
      </div>
      <SidebarHistoryNav
        label={activeDef.label}
        filter={filter}
        groups={groups}
        activeAssetId={activeAssetId}
        activeChatId={activeChatId}
        renamingChat={renamingChat}
        setRenamingChat={setRenamingChat}
        onSelectAsset={onSelectAsset}
        onDeleteAsset={onDeleteAsset}
        onOpenChat={onOpenChat}
        onRenameChat={onRenameChat}
        onDeleteChat={onDeleteChat}
      />
    </aside>
  );
}
