// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useState, type ComponentProps } from "react";
import {
  Bot,
  Camera,
  DashboardSquare,
  ImagePlus,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  Pencil,
  Play,
  Search,
  Sparkles,
  Trash2,
  User,
  WandSparkles,
  Zap,
  type IconComponent,
} from "../../../shared/ui/icons";
import { groupByDay } from "../../chat/model/chatDays";
import { InlineName, ROW_ACTION, type ChatSidebar, type SidebarChat } from "../../chat/ui/ChatSidebar";
import { DESIGN_CATEGORIES, getCategoryDef, getSubTypeDef } from "../model/designCatalog";
import type { DesignCategoryId, DesignSubTypeId, StudioAsset } from "../model/designTypes";
import { resolveStudioUrl } from "../model/studioApi";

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
  | { kind: "chat"; id: string; title: string; updatedAt: number; subType: DesignSubTypeId; chat: SidebarChat };

function countForSubType(
  subType: DesignSubTypeId,
  assets: readonly StudioAsset[],
  chats: readonly SidebarChat[],
  threadSubTypes: Readonly<Record<string, DesignSubTypeId>>,
): number {
  const chatsWithAsset = new Set<string>();
  let count = 0;
  for (const asset of assets) {
    if (asset.subType === subType) {
      count += 1;
      if (asset.chatId) chatsWithAsset.add(asset.chatId);
    }
  }
  for (const chat of chats) {
    if ((threadSubTypes[chat.id] ?? "create-image") === subType && !chatsWithAsset.has(chat.id)) {
      count += 1;
    }
  }
  return count;
}

const CATEGORY_ICONS: Record<DesignCategoryId, IconComponent> = {
  image: ImagePlus,
  video: Play,
  other: Sparkles,
};

const SUBTYPE_ICONS: Record<DesignSubTypeId, IconComponent> = {
  mascot: Bot,
  "create-image": ImagePlus,
  character: User,
  influencer: Camera,
  "edit-image": WandSparkles,
  cinematic: Play,
  marketing: Zap,
  viral: Sparkles,
  "3d": DashboardSquare,
  audio: Mic,
};

function TopCategoryTabs({
  activeTab,
  onSelectTab,
}: {
  activeTab: DesignCategoryId;
  onSelectTab: (tab: DesignCategoryId) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Design studio tabs"
      className="grid grid-cols-3 gap-0.5 rounded-lg border border-content/10 bg-content/4 p-0.5"
    >
      {DESIGN_CATEGORIES.map((cat) => {
        const selected = cat.id === activeTab;
        const CatIcon = CATEGORY_ICONS[cat.id];
        return (
          <button
            key={cat.id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onSelectTab(cat.id)}
            className={`inline-flex h-7 items-center justify-center gap-1.5 rounded-md px-2 text-[12px] font-medium transition-[background-color,color] duration-150 ${
              selected ? "bg-selection text-content shadow-xs" : "text-content/55 hover:bg-content/5 hover:text-content"
            }`}
          >
            <CatIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
            <span className="truncate">{cat.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function SubMenuTopBox({
  categoryId,
  activeSubType,
  assets,
  chats,
  threadSubTypes,
  onSelectSubType,
}: {
  categoryId: DesignCategoryId;
  activeSubType: DesignSubTypeId;
  assets: readonly StudioAsset[];
  chats: readonly SidebarChat[];
  threadSubTypes: Readonly<Record<string, DesignSubTypeId>>;
  onSelectSubType: (id: DesignSubTypeId) => void;
}) {
  const category = getCategoryDef(categoryId);
  return (
    <div
      role="group"
      aria-label={`${category.label} modes`}
      className="mt-2 rounded-xl border border-content/10 bg-content/[0.03] p-1.5"
    >
      <ul className="space-y-0.5">
        {category.subTypes.map((sub) => {
          const selected = sub.id === activeSubType;
          const count = countForSubType(sub.id, assets, chats, threadSubTypes);
          const SubIcon = SUBTYPE_ICONS[sub.id];
          return (
            <li key={sub.id}>
              <button
                type="button"
                aria-current={selected ? "page" : undefined}
                title={sub.description}
                onClick={() => onSelectSubType(sub.id)}
                className={`flex h-7.5 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[12.5px] transition-[background-color,color] duration-150 ${
                  selected
                    ? "bg-selection font-medium text-content"
                    : "text-content/70 hover:bg-content/6 hover:text-content"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <SubIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
                  <span className="truncate">{sub.label}</span>
                </span>
                {count > 0 ? (
                  <span className="rounded-full bg-content/10 px-1.5 py-0.5 text-[10px] font-medium text-content/60">
                    {count}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function AssetMediaThumb({ asset }: { asset: StudioAsset }) {
  const resolved = asset.url ? resolveStudioUrl(asset.url) : "";
  if ((asset.kind === "image" || asset.kind === "mascot") && resolved) {
    return (
      <div className="size-14 shrink-0 overflow-hidden rounded-lg border border-content/10 bg-content/6">
        <img src={resolved} alt="" loading="lazy" className="size-full object-cover" />
      </div>
    );
  }
  if (asset.kind === "video" && resolved) {
    return (
      <div className="relative size-14 shrink-0 overflow-hidden rounded-lg border border-content/10 bg-content/8">
        <video src={resolved} muted preload="metadata" className="size-full object-cover" />
        <span className="absolute right-1 bottom-1 grid size-4.5 place-items-center rounded-full bg-black/65 text-white">
          <Play className="size-2.5" />
        </span>
      </div>
    );
  }
  return (
    <div className="grid size-14 shrink-0 place-items-center rounded-lg border border-content/10 bg-content/6 text-accent/85">
      {asset.kind === "audio" ? (
        <Mic className="size-5" />
      ) : (
        <div className="flex flex-col items-center gap-0.5">
          <Sparkles className="size-4" />
          <span className="text-[9.5px] font-semibold uppercase text-content/55">{asset.kind}</span>
        </div>
      )}
    </div>
  );
}

function AssetHistoryCard({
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
  const subLabel = getSubTypeDef(entry.asset.subType).shortLabel;
  return (
    <li className="group/row">
      <div
        className={`relative flex items-center gap-2.5 rounded-xl border p-2 transition-[background-color,border-color] duration-150 ${
          selected
            ? "border-accent/55 bg-selection text-content"
            : "border-content/10 bg-content/[0.03] text-content/85 hover:border-content/20 hover:bg-content/[0.06]"
        }`}
      >
        <button
          type="button"
          onClick={() => onSelectAsset(entry.asset)}
          title={entry.title}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          <AssetMediaThumb asset={entry.asset} />
          <div className="min-w-0 flex-1 pr-5">
            <p className="line-clamp-2 text-[12px] font-medium leading-snug text-content">{entry.title}</p>
            <p className="mt-1 truncate text-[10.5px] text-content/45">
              {subLabel} · {entry.asset.provider}
            </p>
          </div>
        </button>
        <button
          type="button"
          aria-label={`Delete ${entry.title}`}
          onClick={() => onDeleteAsset(entry.asset.id)}
          className={`${ROW_ACTION} absolute top-1.5 right-1.5 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100`}
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </li>
  );
}

function ChatHistoryCard({
  entry,
  selected,
  renaming,
  onStartRename,
  onStopRename,
  onOpenChat,
  onRenameChat,
  onDeleteChat,
}: {
  entry: Extract<HistoryEntry, { kind: "chat" }>;
  selected: boolean;
  renaming: boolean;
  onStartRename: () => void;
  onStopRename: () => void;
  onOpenChat: (id: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onDeleteChat: (id: string) => void;
}) {
  const { chat } = entry;
  if (renaming) {
    return (
      <li className="px-1 py-0.5">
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
  const subLabel = getSubTypeDef(entry.subType).shortLabel;
  return (
    <li className="group/row">
      <div
        className={`relative flex items-center gap-2.5 rounded-xl border p-2 transition-[background-color,border-color] duration-150 ${
          selected
            ? "border-accent/55 bg-selection text-content"
            : "border-content/10 bg-content/[0.03] text-content/85 hover:border-content/20 hover:bg-content/[0.06]"
        }`}
      >
        <button
          type="button"
          aria-current={selected ? "page" : undefined}
          onClick={() => onOpenChat(chat.id)}
          title={chat.title}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          <div className="grid size-12 shrink-0 place-items-center rounded-lg border border-content/10 bg-content/5 text-content/50">
            <MessageSquare className="size-4" />
          </div>
          <div className="min-w-0 flex-1 pr-10">
            <p className="line-clamp-2 text-[12px] font-medium leading-snug text-content">
              {chat.title || "New design session"}
            </p>
            <p className="mt-0.5 truncate text-[10.5px] text-content/45">{subLabel} · Draft</p>
          </div>
        </button>
        <div className="absolute top-1.5 right-1.5 flex items-center gap-0.5 opacity-0 group-hover/row:opacity-100 focus-within:opacity-100">
          {!chat.inMemoryOnly ? (
            <button
              type="button"
              aria-label={`Rename ${chat.title}`}
              onClick={onStartRename}
              className={ROW_ACTION}
            >
              <Pencil className="size-3.5" />
            </button>
          ) : null}
          <button
            type="button"
            aria-label={`Delete ${chat.title}`}
            onClick={() => onDeleteChat(chat.id)}
            className={ROW_ACTION}
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>
      </div>
    </li>
  );
}

function useTabDesignHistory({
  assets,
  chats,
  activeTab,
  filter,
  threadSubTypes,
}: {
  assets: readonly StudioAsset[];
  chats: readonly SidebarChat[];
  activeTab: DesignCategoryId;
  filter: string;
  threadSubTypes: Readonly<Record<string, DesignSubTypeId>>;
}) {
  return useMemo(() => {
    const q = filter.trim().toLowerCase();
    const tabAssets = assets.filter((a) => getSubTypeDef(a.subType).category === activeTab);
    const chatsWithAsset = new Set(tabAssets.map((a) => a.chatId).filter(Boolean));
    const tabChats = chats.filter((c) => {
      const sub = threadSubTypes[c.id] ?? "create-image";
      return getSubTypeDef(sub).category === activeTab && !chatsWithAsset.has(c.id);
    });
    const combined: HistoryEntry[] = [
      ...tabAssets.map((asset): HistoryEntry => ({
        kind: "asset",
        id: `asset:${asset.id}`,
        title: asset.prompt || `${getSubTypeDef(asset.subType).label} (${asset.provider})`,
        updatedAt: asset.createdAt,
        asset,
      })),
      ...tabChats.map((chat): HistoryEntry => {
        const sub = threadSubTypes[chat.id] ?? "create-image";
        return {
          kind: "chat",
          id: `chat:${chat.id}`,
          title: chat.title || `New ${getSubTypeDef(sub).shortLabel}`,
          updatedAt: chat.updatedAt,
          subType: sub,
          chat,
        };
      }),
    ];
    const shown = q ? combined.filter((item) => item.title.toLowerCase().includes(q)) : combined;
    shown.sort((a, b) => b.updatedAt - a.updatedAt);
    return groupByDay(shown, (item) => item.updatedAt);
  }, [assets, chats, activeTab, filter, threadSubTypes]);
}

export function DesignSidebar(props: DesignSidebarProps) {
  const {
    ref,
    className = "",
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
  const [activeTab, setActiveTab] = useState<DesignCategoryId>(activeDef.category);
  const [lastSubByTab, setLastSubByTab] = useState<Record<DesignCategoryId, DesignSubTypeId>>(() => ({
    image: "create-image",
    video: "cinematic",
    other: "3d",
    [activeDef.category]: activeSubType,
  }));
  const [filter, setFilter] = useState("");
  const [renamingChat, setRenamingChat] = useState<string | null>(null);

  useEffect(() => {
    const cat = getSubTypeDef(activeSubType).category;
    setActiveTab(cat);
    setLastSubByTab((prev) => (prev[cat] === activeSubType ? prev : { ...prev, [cat]: activeSubType }));
  }, [activeSubType]);

  const handleSelectTab = (tab: DesignCategoryId) => {
    setActiveTab(tab);
    const remembered = lastSubByTab[tab] ?? getCategoryDef(tab).subTypes[0]!.id;
    if (remembered !== activeSubType) onSelectSubType(remembered);
  };

  const tabDef = getCategoryDef(activeTab);
  const groups = useTabDesignHistory({ assets, chats, activeTab, filter, threadSubTypes });
  const emptyText = filter
    ? `No ${tabDef.label.toLowerCase()} creations match.`
    : `No ${tabDef.label.toLowerCase()} creations yet.`;

  // Design sidebar starts directly with Image / Video / Other tabs and Studio modes
  // (`Create Image`, etc.) rather than Chat's Personal workspace dropdown on mobile.
  return (
    <aside ref={ref} className={`flex w-68 shrink-0 flex-col border-r border-stroke ${className}`}>
      <div className="border-b border-stroke p-2">
        <TopCategoryTabs activeTab={activeTab} onSelectTab={handleSelectTab} />
        <SubMenuTopBox
          categoryId={activeTab}
          activeSubType={activeSubType}
          assets={assets}
          chats={chats}
          threadSubTypes={threadSubTypes}
          onSelectSubType={(sub) => {
            setLastSubByTab((prev) => ({ ...prev, [activeTab]: sub }));
            onSelectSubType(sub);
          }}
        />
      </div>

      <div className="flex items-center gap-1.5 px-2 pt-2 pb-1.5">
        <label className="flex h-7.5 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-content/10 bg-content/3 px-2 text-content/45 focus-within:border-content/20">
          <Search className="size-3.5 shrink-0" />
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={`Search ${tabDef.label.toLowerCase()} history`}
            aria-label="Search chats"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-content placeholder:text-content/35 focus:outline-none"
          />
        </label>
        <button
          type="button"
          onClick={onNewChat}
          title={`New ${activeDef.shortLabel}`}
          aria-label={`New ${activeDef.shortLabel}`}
          className="inline-flex h-7.5 shrink-0 items-center gap-1 rounded-lg border border-content/12 bg-content/4 px-2 text-[11.5px] font-medium text-content/85 transition-colors hover:bg-content/8 hover:text-content"
        >
          <MessageSquarePlus className="size-3.5" />
          <span>New</span>
        </button>
      </div>

      <nav aria-label={`${tabDef.label} history`} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {!groups.length ? (
          <p className="px-2 py-4 text-center text-[12px] text-content/40">{emptyText}</p>
        ) : (
          groups.map((group) => (
            <section key={group.label} className="mt-3 first:mt-1">
              <h3 className="px-1 pb-1.5 text-[11px] font-medium text-content/40">{group.label}</h3>
              <ul className="space-y-1.5">
                {group.items.map((entry) =>
                  entry.kind === "asset" ? (
                    <AssetHistoryCard
                      key={entry.id}
                      entry={entry}
                      selected={
                        entry.asset.id === activeAssetId ||
                        (Boolean(entry.asset.chatId) && entry.asset.chatId === activeChatId)
                      }
                      onSelectAsset={onSelectAsset}
                      onDeleteAsset={onDeleteAsset}
                    />
                  ) : (
                    <ChatHistoryCard
                      key={entry.id}
                      entry={entry}
                      selected={entry.chat.id === activeChatId}
                      renaming={renamingChat === entry.chat.id}
                      onStartRename={() => setRenamingChat(entry.chat.id)}
                      onStopRename={() => setRenamingChat(null)}
                      onOpenChat={(id) => {
                        if (entry.subType !== activeSubType) onSelectSubType(entry.subType);
                        onOpenChat(id);
                      }}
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
    </aside>
  );
}
