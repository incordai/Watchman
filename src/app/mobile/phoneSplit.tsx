import { useState } from "react";
import { ChevronLeft } from "../../shared/ui/icons";
import { isPhoneMode } from "./phoneLayout";

/**
 * A desktop page with a list beside its detail (Inbox, Notes, Automations,
 * Memory) shows one of the two on a phone: the list full width, then the
 * opened item full width with a way back. Desktop layouts are untouched:
 * both classes are empty there. The page's own selection is left alone;
 * this only tracks which half a phone shows. `startOnDetail` opens on the
 * detail instead (Chat opens on the conversation, its history one tap back).
 */
export function usePhoneSplit(startOnDetail = false) {
  const phone = isPhoneMode();
  const [detail, setDetail] = useState(startOnDetail);
  const showingDetail = phone && detail;
  return {
    phone,
    showingDetail,
    showDetail: () => setDetail(true),
    showList: () => setDetail(false),
    /** For the list pane: full width on a phone, hidden behind the detail. */
    listClass: phone ? (detail ? "hidden" : "phone-list") : "",
    /** For the detail pane: hidden on a phone until an item is opened. */
    detailClass: phone && !detail ? "hidden" : "",
  };
}

/** The way back to the list, above a phone's detail pane. */
export function PhoneBackBar({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className="flex h-10 shrink-0 items-center gap-1 border-b border-stroke px-2 text-[13px] text-content/70 active:bg-content/10"
    >
      <ChevronLeft className="size-4" />
      {label}
    </button>
  );
}
