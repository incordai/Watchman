import type { FilePaneTab } from "../../workspace/model/layout";
import type { TerminalMetaPatch } from "../../terminal/model/terminalTab";
import { BrowserTabView } from "./BrowserTabView";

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
  onMetaChange,
}: {
  tabs: FilePaneTab[];
  active: string | null;
  /** The Chat page is the page shown: otherwise the native pages are hidden. */
  visible: boolean;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onMetaChange: (id: string, patch: TerminalMetaPatch) => void;
}) {
  if (tabs.length === 0) return null;
  return (
    <aside
      aria-label="Browser"
      data-chat-browser
      className="flex min-h-0 w-[46%] min-w-[340px] max-w-[70%] shrink-0 flex-col border-l border-stroke"
    >
      <div role="tablist" className="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-stroke px-1.5">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            role="tab"
            aria-selected={tab.id === active}
            data-chat-browser-tab={tab.id}
            className={`flex h-7 min-w-24 max-w-48 shrink-0 items-center rounded-md text-[12px] ${
              tab.id === active ? "bg-selection text-content" : "text-content/55 hover:bg-content/10 hover:text-content"
            }`}
          >
            <button type="button" className="min-w-0 flex-1 truncate px-2 text-left" onClick={() => onSelect(tab.id)}>
              {tab.path}
            </button>
            <button
              type="button"
              aria-label={`Close ${tab.path}`}
              className="mr-1 grid size-5 shrink-0 place-items-center rounded text-content/50 hover:bg-content/10 hover:text-content"
              onClick={() => onClose(tab.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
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
