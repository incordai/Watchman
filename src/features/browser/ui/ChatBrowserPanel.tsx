import type { FilePaneTab } from "../../workspace/model/layout";
import type { TerminalMetaPatch } from "../../terminal/model/terminalTab";
import { SurfaceTabs } from "../../workspace/ui/SurfaceTabs";
import { BrowserTabView } from "./BrowserTabView";

// A browser tab has no unsaved state and no file errors to show on the shared tab bar.
const NO_DIRTY_TABS = new Set<string>();
const NO_TAB_ERRORS = new Map<string, number>();

/**
 * The Chat page's Watchman Browser, beside the chat: its own tabs (not a
 * session's), each shown by the same `BrowserTabView` the workspace uses. A link
 * clicked in a chat, or the Open Browser icon on the Chat page, opens a tab here
 * (`App.tsx` openBrowserTab), where the owner is looking, not in a project's
 * workspace under the Chat page. Every tab stays mounted, hidden while another is
 * shown or the Chat page is not, so its page is kept; closing one closes its page.
 */
export function ChatBrowserPanel({
  tabs,
  active,
  visible,
  onSelect,
  onClose,
  onReorder,
  onMetaChange,
}: {
  tabs: FilePaneTab[];
  active: string | null;
  /** The Chat page is the page shown: otherwise the native pages are hidden. */
  visible: boolean;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onReorder: (ids: string[]) => void;
  onMetaChange: (id: string, patch: TerminalMetaPatch) => void;
}) {
  if (tabs.length === 0) return null;
  return (
    <aside
      aria-label="Browser"
      data-chat-browser
      className="flex min-h-0 w-[46%] min-w-[340px] max-w-[70%] shrink-0 flex-col border-l border-stroke"
    >
      {/* The one tab bar sessions use, not a second one of its own (the owner, 2026-11-06). */}
      <SurfaceTabs
        files={tabs}
        activeFileId={active ?? ""}
        dirtyFileIds={NO_DIRTY_TABS}
        fileErrorCounts={NO_TAB_ERRORS}
        onSelectFile={onSelect}
        onCloseFile={onClose}
        onCloseOtherFiles={(kept) => tabs.filter((tab) => tab.id !== kept).forEach((tab) => onClose(tab.id))}
        onReorder={onReorder}
        label="Browser tabs"
      />
      <div className="relative min-h-0 flex-1">
        {tabs.map((tab) => (
          <div key={tab.id} hidden={tab.id !== active} data-chat-browser-page={tab.id} className="absolute inset-0">
            <BrowserTabView
              id={tab.id}
              url={tab.browser?.url ?? ""}
              visible={visible && tab.id === active}
              onMetaChange={(patch) => onMetaChange(tab.id, patch)}
            />
          </div>
        ))}
      </div>
    </aside>
  );
}
