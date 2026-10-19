import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../../../shared/lib/layers";
import { useNoticeLayer } from "../../../app/mobile/noticeLayer";
import { AlertCircle, Info, X } from "../../../shared/ui/icons";
import {
  dismissError,
  loadErrorNotices,
  subscribeErrorNotices,
  type ErrorNotice,
} from "../model/errorNotices";

/** More than this is noise; the rest wait until one is closed or clears. */
const MAX_SHOWN = 4;

/**
 * Every error the app's pages hit, as notification cards in the bottom-left
 * corner — the approvals and reminders hold the top-right, Incord's decision
 * cards the bottom-right. A card goes by itself once the failing thing works.
 * On a phone they sit in the footer's notifications tray (`noticeLayer.ts`).
 */
export function ErrorToasts() {
  const notices = useSyncExternalStore(subscribeErrorNotices, loadErrorNotices, loadErrorNotices);
  const layer = useNoticeLayer();
  if (notices.length === 0 || !layer) return null;

  return createPortal(
    <div
      aria-live="polite"
      style={{ zIndex: LAYER.toast }}
      className="pointer-events-none fixed bottom-3 left-3 flex w-[min(360px,calc(100vw-24px))] flex-col-reverse gap-2"
    >
      {notices.slice(0, MAX_SHOWN).map((notice) => (
        <ErrorToast key={notice.key} notice={notice} />
      ))}
    </div>,
    layer,
  );
}

function ErrorToast({ notice }: { notice: ErrorNotice }) {
  const info = notice.tone === "info";
  return (
    <article
      data-notice
      data-notice-tone={info ? "info" : "error"}
      role={info ? "status" : "alert"}
      className={`approval-toast pointer-events-auto overflow-hidden rounded-xl border bg-background-base/95 shadow-xl backdrop-blur-xl ${
        info ? "border-content/15" : "border-red-400/25"
      }`}
    >
      <div className="flex items-start gap-2.5 px-3.5 py-3">
        {info ? (
          <Info className="mt-0.5 size-4 shrink-0 text-content/55" strokeWidth={1.75} />
        ) : (
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-red-400" strokeWidth={1.75} />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold leading-snug text-content">
            {notice.title}
            {notice.count > 1 ? (
              <span className="ml-1.5 text-[11px] font-normal tabular-nums text-content/40">×{notice.count}</span>
            ) : null}
          </p>
          {notice.detail ? (
            <p className="mt-1 line-clamp-3 break-words text-[12px] leading-relaxed text-content/60 select-text">
              {notice.detail}
            </p>
          ) : null}
          {notice.action ? (
            <button
              type="button"
              onClick={notice.action.run}
              className="mt-2 h-6 rounded-md border border-content/15 px-2 text-[12px] text-content/70 hover:bg-content/10 hover:text-content"
            >
              {notice.action.label}
            </button>
          ) : null}
        </div>
        <button
          type="button"
          aria-label="Close"
          title="Close"
          onClick={() => dismissError(notice.key)}
          className="grid size-5 shrink-0 place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </article>
  );
}
