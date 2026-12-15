// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import { relaunch } from "@tauri-apps/plugin-process";
import { Check, Shield, X } from "../../../shared/ui/icons";
import {
  allowLabel,
  mergeKnown,
  openPermissionSettings,
  PERMISSION_COPY,
  permissionsStatus,
  relaunchWorthOffering,
  requestPermission,
  stateLabel,
  type PermissionEntry,
  type PermissionKind,
} from "../../permissions/model/permissions";
import {
  canStartLiveSession,
  isLivePermissionSatisfied,
  REQUIRED_LIVE_PERMISSIONS,
  selectLiveGateEntries,
} from "../model/livePermissions";

const POLL_MS = 1000;

export interface LivePermissionsGateProps {
  title?: string;
  initialEntries?: readonly PermissionEntry[];
  onAllowed: () => void;
  onClose: () => void;
}

/**
 * Mandatory pre-Live permission gate.
 *
 * Watchman Live requires both **Accessibility** and **Screen Recording** before
 * starting on macOS/Desktop. Live stays blocked until both are granted.
 */
export function LivePermissionsGate({
  title = "Allow permissions to start Live",
  initialEntries = [],
  onAllowed,
  onClose,
}: LivePermissionsGateProps) {
  const [entries, setEntries] = useState<PermissionEntry[]>([...initialEntries]);
  const [busy, setBusy] = useState<ReadonlySet<PermissionKind>>(new Set());
  const firstEntries = useRef<PermissionEntry[] | null>(initialEntries.length ? [...initialEntries] : null);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const fresh = await permissionsStatus();
        if (!alive) return;
        if (!firstEntries.current) firstEntries.current = fresh;
        setEntries((prev) => mergeKnown(prev.length ? prev : null, fresh));
      } catch {
        // Keep last known rows while polling.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const gateRows = selectLiveGateEntries(entries);
  const readyToStart = canStartLiveSession(entries);
  const needsRelaunch = relaunchWorthOffering(firstEntries.current, entries);

  const handleAllow = async (entry: PermissionEntry) => {
    setBusy((prev) => new Set(prev).add(entry.kind));
    try {
      if (entry.next === "prompt") {
        const out = await requestPermission(entry.kind);
        setEntries((prev) => prev.map((e) => (e.kind === entry.kind ? out.entry : e)));
      } else if (entry.next === "open_settings") {
        await openPermissionSettings(entry.kind);
      }
    } catch {
      // System settings or prompt declined; poll keeps state accurate.
    } finally {
      setBusy((prev) => {
        const next = new Set(prev);
        next.delete(entry.kind);
        return next;
      });
    }
  };

  return (
    <div
      data-live-permissions-gate="true"
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="w-full max-w-md rounded-xl border border-stroke/70 bg-surface p-4 text-content shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <Shield className="size-4 shrink-0 text-accent" />
            <h2 className="text-[14px] font-semibold text-content">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close live permissions dialog"
            className="grid size-7 place-items-center rounded-md text-content/60 transition hover:bg-content/10 hover:text-content"
          >
            <X className="size-4" />
          </button>
        </div>

        <p className="mt-1.5 text-[12px] leading-relaxed text-content/65">
          Live mode needs <strong className="text-content">Accessibility</strong> and{" "}
          <strong className="text-content">Screen Recording</strong> enabled first before it can start.
        </p>

        <div className="mt-3 divide-y divide-stroke/40 rounded-lg border border-stroke/50">
          {gateRows.map((entry) => {
            const copy = PERMISSION_COPY[entry.kind];
            const required = REQUIRED_LIVE_PERMISSIONS.includes(entry.kind);
            const ok = isLivePermissionSatisfied(entry);
            const actionText = allowLabel(entry);
            const isBusy = busy.has(entry.kind);
            return (
              <div
                key={entry.kind}
                data-live-permission-row={entry.kind}
                className="flex items-center justify-between gap-3 px-3 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-content">
                    <span>{copy.title}</span>
                    {required ? (
                      <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                        Required
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-[11px] text-content/55">{stateLabel(entry.state)}</p>
                </div>
                {ok ? (
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium text-emerald-400">
                    <Check className="size-3.5" />
                    Allowed
                  </span>
                ) : actionText ? (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleAllow(entry)}
                    className="shrink-0 rounded-md border border-stroke/70 bg-content/[0.06] px-2.5 py-1 text-[11.5px] font-medium text-content transition hover:bg-content/[0.12] disabled:opacity-50"
                  >
                    {isBusy ? "Opening…" : actionText}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>

        {needsRelaunch ? (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-200">
            <span>Screen Recording was just granted — relaunch Watchman to apply it.</span>
            <button
              type="button"
              onClick={() => void relaunch()}
              className="shrink-0 rounded-md bg-amber-500/25 px-2 py-1 font-medium text-amber-100 hover:bg-amber-500/35"
            >
              Relaunch
            </button>
          </div>
        ) : null}

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-[12px] font-medium text-content/70 transition hover:bg-content/10 hover:text-content"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!readyToStart}
            data-live-permissions-continue="true"
            onClick={onAllowed}
            className="rounded-lg bg-accent px-3.5 py-1.5 text-[12px] font-medium text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Start Live
          </button>
        </div>
      </div>
    </div>
  );
}
