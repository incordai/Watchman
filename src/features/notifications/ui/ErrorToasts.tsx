// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useDecisionFooterSlot } from "../../../app/shell/decisionFooterSlot";
import { noticeGroup, useNoticeLayer } from "../../../app/shell/noticeLayer";
import { AlertCircle, Info, WifiOff, X } from "../../../shared/ui/icons";
import { NoticeDetails } from "../../../shared/ui/NoticeDetails";
import {
  MinimizeButton,
  MinimizedChipRow,
  type MinimizedChipSpec,
} from "../../../shared/ui/NoticeMinimize";
import {
  clearError,
  dismissError,
  loadErrorNotices,
  OFFLINE_NOTICE_KEY,
  reportError,
  reportInfo,
  subscribeErrorNotices,
  type ErrorNotice,
} from "../model/errorNotices";
import { installNetworkStatusListeners } from "../model/networkStatus";

/** More than this is noise; the rest wait until one is closed or clears. */
const MAX_SHOWN = 4;
/** Give a visible toast five seconds to be read. */
const AUTO_DISMISS_MS = 5_000;

/**
 * Sends repeatable samples in the isolated Design build.
 * Topic: watchman notices
 */
function showDesignSamples() {
  for (const key of ["design:sample-ready", "design:sample-error", "design:sample-newest"]) clearError(key);
  reportInfo("design:sample-ready", "Preview ready", "This is the oldest sample notice.");
  reportError("design:sample-error", "Sample error", { say: "Expand the stack to see older notices.", details: "sample: code 42" });
  reportInfo("design:sample-newest", "Newest sample notice", "Close this card to reveal the next one.");
}

/**
 * Every error the app's pages hit, as notification cards in the app's one
 * shared stack. Cards enter in arrival order. A card goes by itself after
 * five seconds uncovered or as soon as the failing thing works.
 */
export function ErrorToasts() {
  const notices = useSyncExternalStore(subscribeErrorNotices, loadErrorNotices, loadErrorNotices);
  const layer = useNoticeLayer();
  const footerSlot = useDecisionFooterSlot();
  const [tucked, setTucked] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => installNetworkStatusListeners(), []);
  // Wait until the workspace stack mounts. Option-Shift-N can replay the sample.
  useEffect(() => {
    if (!import.meta.env.DEV || location.port !== "1423" || !layer) return;
    const timer = window.setTimeout(showDesignSamples, 800);
    const replay = (event: KeyboardEvent) => {
      if (event.altKey && event.shiftKey && event.code === "KeyN" && !event.repeat) {
        event.preventDefault();
        showDesignSamples();
      }
    };
    window.addEventListener("keydown", replay);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", replay);
    };
  }, [layer]);
  if (notices.length === 0 || !layer) return null;

  const tuckedNotices = notices.filter((notice) => tucked.has(notice.key));
  const visibleNotices = notices.filter((notice) => !tucked.has(notice.key)).slice(0, MAX_SHOWN).reverse();
  const chips: MinimizedChipSpec[] = tuckedNotices.map((notice) => ({
    key: notice.key,
    label: notice.tone === "info" ? "Notice" : "Error",
    title: notice.title,
    urgent: notice.tone !== "info",
    onRestore: () =>
      setTucked((prev) => {
        const next = new Set(prev);
        next.delete(notice.key);
        return next;
      }),
  }));

  return (
    <>
      {footerSlot && chips.length > 0 ? createPortal(<MinimizedChipRow items={chips} />, footerSlot) : null}
      {visibleNotices.length > 0 || (!footerSlot && chips.length > 0)
        ? createPortal(
            <div {...noticeGroup("error")}>
              {visibleNotices.map((notice) => (
                <ErrorToast
                  key={notice.key}
                  notice={notice}
                  onMinimize={() => setTucked((prev) => new Set(prev).add(notice.key))}
                />
              ))}
              {footerSlot ? null : <MinimizedChipRow items={chips} />}
            </div>,
            layer,
          )
        : null}
    </>
  );
}

/**
 * Displays a dismissible notice and pauses its timer while another card covers it.
 * Topic: browser overlay layering
 */
function ErrorToast({ notice, onMinimize }: { notice: ErrorNotice; onMinimize: () => void }) {
  const card = useRef<HTMLElement>(null);
  // A repeat updates the card without extending the timer. Auto-dismiss uses
  // the same suppression as Close, so a failing poll cannot bring it back.
  const key = notice.key;
  useEffect(() => {
    const element = card.current;
    if (!element) return;
    // Each span of uncovered time counts against the same deadline.
    let remaining = AUTO_DISMISS_MS;
    let started = 0;
    let timer: number | undefined;
    const update = () => {
      if (element.hidden && timer !== undefined) {
        window.clearTimeout(timer);
        remaining -= performance.now() - started;
        timer = undefined;
      } else if (!element.hidden && timer === undefined) {
        started = performance.now();
        timer = window.setTimeout(() => dismissError(key), remaining);
      }
    };
    const observer = new MutationObserver(update);
    observer.observe(element, { attributes: true, attributeFilter: ["hidden"] });
    update();
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [key]);
  const info = notice.tone === "info";
  const isOffline = notice.key === OFFLINE_NOTICE_KEY;
  return (
    <article
      ref={card}
      data-notice
      data-notice-tone={info ? "info" : "error"}
      role={info ? "status" : "alert"}
      className={`approval-toast liquid-glass pointer-events-auto overflow-hidden rounded-xl${
        info ? "" : isOffline ? " !border-amber-400/25" : " !border-red-400/25"
      }`}
    >
      <div className="flex items-start gap-2.5 px-3.5 py-3">
        {info ? (
          <Info className="mt-0.5 size-4 shrink-0 text-content/55" strokeWidth={1.75} />
        ) : isOffline ? (
          <WifiOff className="mt-0.5 size-4 shrink-0 text-amber-400" strokeWidth={1.75} />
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
          {notice.say ? (
            <p className="mt-1 break-words text-[12px] leading-relaxed text-content/60 select-text">{notice.say}</p>
          ) : null}
          <NoticeDetails text={notice.detail} />
          {notice.action ? (
            <button
              type="button"
              onClick={notice.action.run}
              className="btn btn-xs mt-2"
            >
              {notice.action.label}
            </button>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <MinimizeButton onMinimize={onMinimize} />
          <button
            type="button"
            aria-label="Close"
            title="Close"
            onClick={() => dismissError(notice.key)}
            className="grid size-6 shrink-0 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>
    </article>
  );
}
