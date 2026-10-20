import { useEffect, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { GripVertical } from "../../../shared/ui/icons";
import { IncordMark } from "../../../shared/ui/IncordLogo";
import {
  MINIBAR_HELLO_EVENT,
  MINIBAR_STATUS_EVENT,
  restoreFromBar,
  saveBarPosition,
  type MinibarStatus,
} from "../model/minibar";

/**
 * The floating bar Watchman minimizes to (`minibar.html`, opened by
 * src-tauri/src/minibar.rs): Incord's turbine (turning while agents work),
 * the name, how many sessions are working and a dot when one waits on the
 * owner. The grip drags it (its place is kept for next time); anywhere else
 * brings Watchman back. Its status comes from the hidden workspace window
 * (hooks/useMinimizeToBar.ts), which it asks for on load.
 */
export function MiniBar() {
  const [status, setStatus] = useState<MinibarStatus>({ working: 0, attention: false });

  useEffect(() => {
    let live = true;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void) => (live ? stops.push(stop) : stop());
    void listen<MinibarStatus>(MINIBAR_STATUS_EVENT, (event) => setStatus(event.payload))
      .then((stop) => {
        keep(stop);
        void emit(MINIBAR_HELLO_EVENT);
      }, () => undefined);
    void getCurrentWindow()
      .onMoved(({ payload }) => saveBarPosition(payload.x, payload.y))
      .then(keep, () => undefined);
    return () => {
      live = false;
      for (const stop of stops) stop();
    };
  }, []);

  const label = status.working > 0 ? `${status.working} working` : "idle";
  return (
    <div className="flex h-screen w-screen items-center p-1">
      <div className="flex h-full w-full items-center gap-1 rounded-full border border-stroke bg-background-base/80 pr-3 text-content shadow-lg">
        <div
          data-tauri-drag-region
          title="Drag to move"
          className="grid h-full w-7 shrink-0 cursor-grab place-items-center rounded-l-full text-content/35 hover:text-content/60"
        >
          <GripVertical aria-hidden className="pointer-events-none size-3.5" />
        </div>
        <button
          type="button"
          onClick={() => void restoreFromBar()}
          aria-label={`Open Watchman, ${label}${status.attention ? ", something needs you" : ""}`}
          className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
        >
          {/* Always turning: slowly at rest, faster while agents work. */}
          <IncordMark
            className={`size-5 shrink-0 animate-spin motion-reduce:animate-none ${
              status.working > 0 ? "[animation-duration:1.4s]" : "[animation-duration:6s]"
            }`}
          />
          <span className="text-[13px] font-semibold tracking-tight">Watchman</span>
          <span className="min-w-0 truncate text-[11px] text-content/55">{label}</span>
          {status.attention ? (
            <span aria-hidden className="ml-auto size-2 shrink-0 rounded-full bg-accent" />
          ) : null}
        </button>
      </div>
    </div>
  );
}
