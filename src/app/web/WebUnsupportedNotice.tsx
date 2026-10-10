import { useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../../shared/lib/layers";
import { CircleAlert, X } from "../../shared/ui/icons";
import { useNoticeLayer } from "../mobile/noticeLayer";
import {
  isWebClient,
  subscribeUnsupported,
  unsupportedCommands,
} from "../../platform/web/mode";

/**
 * What this page asked the desktop for that the web client can't carry yet,
 * as reported by the bridge (`platform/web/install.ts` → `mode.ts`
 * `reportUnsupported`). A notice like the app's others: in the corner in a
 * browser, in the footer's tray on a phone (`app/mobile/noticeLayer.ts`).
 * Closing it hides what is listed; a command first seen later shows it again.
 * Rendered by `App.tsx`; nothing in the desktop window.
 */
export function WebUnsupportedNotice() {
  const commands = useSyncExternalStore(subscribeUnsupported, unsupportedCommands, unsupportedCommands);
  const [closedAt, setClosedAt] = useState(0);
  const [open, setOpen] = useState(false);
  const layer = useNoticeLayer();
  if (!isWebClient() || commands.length <= closedAt || !layer) return null;

  return createPortal(
    <div
      style={{ zIndex: LAYER.toast }}
      className="pointer-events-none fixed right-3 bottom-3 flex w-[min(340px,calc(100vw-24px))] flex-col"
    >
      <article
        data-notice
        id="watchman-web-unsupported"
        role="status"
        className="pointer-events-auto overflow-hidden rounded-xl border border-amber-400/25 bg-background-base/95 shadow-xl backdrop-blur-xl"
      >
        <div className="flex items-start gap-2.5 px-3.5 py-3">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-400" strokeWidth={1.75} />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold leading-snug text-content">Not in the web client yet</p>
            <p className="mt-1 text-[12px] leading-relaxed text-content/60">
              {commands.length === 1 ? "1 desktop command" : `${commands.length} desktop commands`} this page
              used need the desktop app; nothing was done for them.
            </p>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((was) => !was)}
              className="mt-1.5 text-[12px] text-content/70 underline"
            >
              {open ? "Hide the list" : "Show the list"}
            </button>
            {open ? (
              <ul className="mt-1.5 max-h-[30vh] overflow-y-auto font-mono text-[11px] leading-relaxed text-content/60">
                {commands.map((command) => (
                  <li key={command}>{command}</li>
                ))}
              </ul>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Close"
            title="Close"
            onClick={() => setClosedAt(commands.length)}
            className="grid size-5 shrink-0 place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </article>
    </div>,
    layer,
  );
}
