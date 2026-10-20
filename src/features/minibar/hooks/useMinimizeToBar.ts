import { useEffect, useMemo, useRef } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isWebClient } from "../../../platform/web/mode";
import { pendingInputNotifications } from "../../notifications/model/notifications";
import type { Session } from "../../sessions/model/session";
import {
  MINIBAR_HELLO_EVENT,
  MINIBAR_STATUS_EVENT,
  goToBar,
  loadMinimizeToBar,
  type MinibarStatus,
} from "../model/minibar";

/** The bar's status from the sessions: how many are working, and whether one waits on the owner. */
export function minibarStatus(sessions: readonly Session[]): MinibarStatus {
  return {
    working: sessions.filter((session) => session.busy).length,
    attention: pendingInputNotifications([...sessions]).size > 0,
  };
}

/**
 * A workspace window (app/App.tsx) going to the floating bar when minimized,
 * when the setting is on (model/minibar.ts), and keeping the bar told how its
 * sessions stand while it is hidden.
 */
export function useMinimizeToBar(sessions: readonly Session[]) {
  const status = useMemo(() => minibarStatus(sessions), [sessions]);
  const statusRef = useRef(status);
  statusRef.current = status;

  useEffect(() => {
    if (isWebClient()) return;
    const win = getCurrentWindow();
    let live = true;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void) => (live ? stops.push(stop) : stop());
    // Windows reports a minimize as a resize to a minimized state.
    void win
      .onResized(async () => {
        if (!loadMinimizeToBar()) return;
        if (await win.isMinimized()) await goToBar().catch(() => undefined);
      })
      .then(keep, () => undefined);
    void listen(MINIBAR_HELLO_EVENT, () => {
      void emit(MINIBAR_STATUS_EVENT, statusRef.current);
    }).then(keep, () => undefined);
    return () => {
      live = false;
      for (const stop of stops) stop();
    };
  }, []);

  useEffect(() => {
    if (isWebClient()) return;
    void emit(MINIBAR_STATUS_EVENT, status).catch(() => undefined);
  }, [status.working, status.attention]);
}
