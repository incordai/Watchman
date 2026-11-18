// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { noticeGroup, useNoticeLayer } from "../../../app/shell/noticeLayer";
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
 * Every error the app's pages hit, as notification cards in the app's one
 * stack of notices, above the approvals and decision cards
 * (`app/shell/noticeLayer.ts`); the first of them lowest. A card goes by
 * itself once the failing thing works.
 */
export function ErrorToasts() {
  const notices = useSyncExternalStore(subscribeErrorNotices, loadErrorNotices, loadErrorNotices);
  const layer = useNoticeLayer();
  if (notices.length === 0 || !layer) return null;

  return createPortal(
    <div {...noticeGroup("error")}>
      {notices.slice(0, MAX_SHOWN).reverse().map((notice) => (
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
              className="btn btn-xs mt-2"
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
