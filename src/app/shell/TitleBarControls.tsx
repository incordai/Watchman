// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  AppWindow,
  ChevronLeft,
  ChevronRight,
  File as FileIcon,
  Menu,
  PanelLeft,
  Plus,
  Search,
  Terminal,
} from "../../shared/ui/icons";
import type { ReactNode } from "react";
import { isPhoneMode } from "../mobile/phoneLayout";
import { usePhoneListOpener } from "../mobile/phoneSplit";
import { MOD } from "../../platform/tauri/platform";

/*
 * The title bar's buttons, also used by the pages that draw their own header
 * (Sidebar, ProjectRail, Inbox, Notes, Settings and the other overlay views).
 * Re-exported by `TitleBar.tsx`, where they were first defined.
 */

export function TabStripChevron({
  side,
  onClick,
}: {
  side: "left" | "right";
  onClick: () => void;
}) {
  const label = side === "left" ? "Scroll tabs left" : "Scroll tabs right";
  const Icon = side === "left" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      data-tauri-drag-region="false"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onClick}
      className={`absolute top-1/2 z-40 grid size-6.5 -translate-y-1/2 place-items-center rounded-md bg-content/10 backdrop-blur-xl text-content/70 hover:bg-content/15 hover:text-content ${
        side === "left" ? "left-1" : "right-1"
      }`}
    >
      <Icon className="size-3.5" strokeWidth={1.75} />
    </button>
  );
}

export function IconButton({
  label,
  active,
  accent,
  disabled,
  onClick,
  onOpenContextMenu,
  children,
}: {
  label: string;
  active?: boolean;
  accent?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  onOpenContextMenu?: (x: number, y: number) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active || accent}
      aria-disabled={disabled}
      data-tauri-drag-region="false"
      onClick={() => {
        if (disabled) return;
        onClick?.();
      }}
      onContextMenu={
        onOpenContextMenu
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              if (disabled) return;
              event.currentTarget.focus();
              onOpenContextMenu(event.clientX, event.clientY);
            }
          : undefined
      }
      onKeyDown={
        onOpenContextMenu
          ? (event) => {
              if (
                event.key !== "ContextMenu" &&
                !(event.shiftKey && event.key === "F10")
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              if (disabled) return;
              event.currentTarget.focus();
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenContextMenu(rect.left, rect.bottom);
            }
          : undefined
      }
      className={`grid size-6.5 place-items-center rounded-md ${
        disabled
          ? "text-content/25"
          : accent
            ? "text-accent hover:bg-content/10"
            : active
              ? "text-content hover:bg-content/10"
              : "text-content/50 hover:bg-content/10 hover:text-content"
      }`}
    >
      {children}
    </button>
  );
}

/**
 * The workspace's buttons: Notes, Browser, Agent Terminal, Go to File and New
 * session, the same set wherever they show (the owner, 2026-10-24: "the menu
 * should be the same when I minimise the workspace, it only shows 2"). Used by
 * the Workspace header while the rail shows (`Sidebar.tsx`) and by the title
 * bar while it is collapsed (`TitleBar.tsx` TitleBarTrailing). A button whose
 * handler is missing is left out.
 */
export function WorkspaceTitleActions({
  onOpenNotes,
  notesActive = false,
  onOpenBrowser,
  onNewAgentTerminal,
  onSearch,
  onNew,
  searchLabel = `Go to File (${MOD}P)`,
  newLabel = `New session (${MOD}T)`,
}: {
  onOpenNotes?: () => void;
  notesActive?: boolean;
  onOpenBrowser?: () => void;
  onNewAgentTerminal?: () => void;
  onSearch?: () => void;
  onNew?: () => void;
  /** What Search and + are for where the row is used: the chat page searches chats and opens a new chat. */
  searchLabel?: string;
  newLabel?: string;
}) {
  if (!onOpenNotes && !onOpenBrowser && !onNewAgentTerminal && !onSearch && !onNew) return null;
  return (
    <div className="flex shrink-0 items-center gap-0.5" data-tauri-drag-region="false">
      {onOpenNotes ? (
        <IconButton label="Notes" active={notesActive} onClick={onOpenNotes}>
          <FileIcon className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
      {onOpenBrowser ? (
        <IconButton label="Open Browser" onClick={onOpenBrowser}>
          <AppWindow className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
      {onNewAgentTerminal ? (
        <IconButton label="New Agent Terminal" onClick={onNewAgentTerminal}>
          <Terminal className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
      {onSearch ? (
        <IconButton label={searchLabel} onClick={onSearch}>
          <Search className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
      {onNew ? (
        <IconButton label={newLabel} onClick={onNew}>
          <Plus className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
    </div>
  );
}

export function DevModeLabel() {
  if (!import.meta.env.DEV) return null;
  return (
    <span
      title="Development build"
      className="mr-1 min-w-0 truncate rounded-md bg-skill/15 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-skill"
    >
      Development
    </span>
  );
}

/** Flex spacer that keeps the Development badge next to the visit arrows. */
export function DevModeSlot() {
  return (
    <div className="flex min-w-0 flex-1 items-center justify-end">
      <DevModeLabel />
    </div>
  );
}

export function TabVisitNav({
  canGoBack = false,
  canGoForward = false,
  onGoBack,
  onGoForward,
  onTogglePanel,
  panelActive = false,
  panelLabel = "Toggle Projects",
}: {
  canGoBack?: boolean;
  canGoForward?: boolean;
  onGoBack?: () => void;
  onGoForward?: () => void;
  onTogglePanel?: () => void;
  panelActive?: boolean;
  panelLabel?: string;
}) {
  return (
    <div className="flex shrink-0 items-center">
      <IconButton
        label={`Back (${MOD}[)`}
        disabled={!canGoBack}
        onClick={onGoBack}
      >
        <ChevronLeft className="size-3.5" strokeWidth={1.75} />
      </IconButton>
      <IconButton
        label={`Forward (${MOD}])`}
        disabled={!canGoForward}
        onClick={onGoForward}
      >
        <ChevronRight className="size-3.5" strokeWidth={1.75} />
      </IconButton>
      {onTogglePanel ? (
        <IconButton
          label={panelLabel}
          active={panelActive}
          onClick={onTogglePanel}
        >
          <PanelLeft className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
    </div>
  );
}

/**
 * Back + rail toggle for overlay surfaces when the project rail is closed.
 * On a phone neither: the footer menu goes between pages, and the page's own
 * list slides in from the menu button here instead (`app/mobile/phoneSplit.tsx`).
 */
export function OverlayNav({
  onBack,
  onToggleSidebar,
}: {
  onBack?: () => void;
  onToggleSidebar?: () => void;
}) {
  const openPhoneList = usePhoneListOpener();
  if (isPhoneMode()) {
    return openPhoneList ? (
      <div className="flex shrink-0 items-center px-1.5">
        <IconButton label="Menu" onClick={openPhoneList}>
          <Menu className="size-4" strokeWidth={1.75} />
        </IconButton>
      </div>
    ) : null;
  }
  if (!onBack && !onToggleSidebar) return null;
  return (
    <div className="flex shrink-0 items-center px-1.5">
      {onBack ? (
        <IconButton label={`Back (${MOD}[)`} onClick={onBack}>
          <ChevronLeft className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
      {onToggleSidebar ? (
        <IconButton
          label={`Toggle Sidebar (${MOD}B)`}
          onClick={onToggleSidebar}
        >
          <PanelLeft className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      ) : null}
    </div>
  );
}
