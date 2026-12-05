// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState } from "react";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  enableAllPlan,
  enableRequiredPlan,
  mergeKnown,
  permissionsStatus,
  relaunchWorthOffering,
  requestPermission,
  type PermissionEntry,
  type PermissionKind,
} from "../model/permissions";

/** How often the list is read while it is on screen (the owner: about once a second). */
export const POLL_MS = 1000;

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/**
 * The permission list for Settings › Permissions and the first-run sheet:
 * read at once and then every `POLL_MS` while `active`, so a switch flipped in
 * System Settings shows without a click. One read at a time: a slow one (the
 * desktop waits on another program for Automation) is not stacked behind new
 * ones. `relaunch` turns on when Screen Recording was off as the list opened
 * and is on now (`relaunchWorthOffering`), and stays on until Watchman restarts.
 *
 * `allow` is one row's button; `enableAll` is the button over the list.
 */
export function usePermissions(active: boolean) {
  const [entries, setEntries] = useState<PermissionEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<PermissionKind>>(new Set());
  const [relaunchOffered, setRelaunchOffered] = useState(false);
  const alive = useRef(true);
  const reading = useRef(false);
  const latest = useRef<PermissionEntry[] | null>(null);
  const first = useRef<PermissionEntry[] | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    try {
      const merged = mergeKnown(latest.current, await permissionsStatus());
      if (!alive.current) return;
      latest.current = merged;
      first.current ??= merged;
      setEntries(merged);
      setError(null);
      if (relaunchWorthOffering(first.current, merged)) setRelaunchOffered(true);
    } catch (reason) {
      if (alive.current) setError(errorText(reason));
    } finally {
      reading.current = false;
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  const allow = useCallback(
    async (kind: PermissionKind) => {
      setBusy((now) => new Set(now).add(kind));
      try {
        await requestPermission(kind);
      } catch (reason) {
        if (alive.current) setError(errorText(reason));
      } finally {
        if (alive.current) {
          setBusy((now) => {
            const next = new Set(now);
            next.delete(kind);
            return next;
          });
        }
        void refresh();
      }
    },
    [refresh],
  );

  const enableRequired = useCallback(async () => {
    for (const kind of enableRequiredPlan(latest.current ?? [])) await allow(kind);
  }, [allow]);

  const enableAll = useCallback(async () => {
    for (const kind of enableAllPlan(latest.current ?? [])) await allow(kind);
  }, [allow]);

  const restart = useCallback(() => {
    relaunch().catch((reason: unknown) => setError(errorText(reason)));
  }, []);

  return { entries, error, busy, relaunchOffered, allow, enableRequired, enableAll, restart };
}
