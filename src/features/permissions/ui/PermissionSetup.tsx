// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LAYER } from "../../../shared/lib/layers";
import { X } from "../../../shared/ui/icons";
import { isWebClient } from "../../../platform/web/mode";
import { enableAllPlan, needsAttention, permissionsStatus } from "../model/permissions";
import { PermissionRows, RelaunchNotice } from "./PermissionRows";
import { usePermissions } from "./usePermissions";

/*
 * "Set up Watchman": the first-run sheet for the system permissions
 * (Settings › Permissions has the same rows for later, `PermissionsPage.tsx`).
 * It opens once, at the first launch that finds something still to decide, and
 * never again after it is closed. Nothing is forced: Skip and the close button
 * leave every permission as it was, and the app works without any of them.
 * Desktop only: a phone has no system permissions of the computer's to set.
 * Rendered by `App.tsx`, beside the phone's own sheet (`app/web/PhoneSetup.tsx`).
 */

const CLOSED_KEY = "watchman.permissionSetup.closed";

function closedBefore(): boolean {
  try {
    return localStorage.getItem(CLOSED_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberClosed() {
  try {
    localStorage.setItem(CLOSED_KEY, "1");
  } catch {
    // Storage that keeps nothing asks again next launch; nothing breaks.
  }
}

/**
 * The main window only: a second window opened later would otherwise raise the
 * same sheet over the first. A window that cannot say which it is gets none.
 */
function inMainWindow(): boolean {
  try {
    return getCurrentWindow().label === "main";
  } catch {
    return false;
  }
}

export function PermissionSetup() {
  const [open, setOpen] = useState(false);
  const desktop = !isWebClient() && inMainWindow();

  useEffect(() => {
    if (!desktop || closedBefore()) return;
    let alive = true;
    permissionsStatus().then(
      (entries) => {
        if (alive) setOpen(needsAttention(entries));
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [desktop]);

  if (!desktop || !open) return null;
  const close = () => {
    rememberClosed();
    setOpen(false);
  };
  return createPortal(<SetupSheet onClose={close} />, document.body);
}

function SetupSheet({ onClose }: { onClose: () => void }) {
  const { entries, error, busy, relaunchOffered, allow, enableAll, restart } = usePermissions(true);
  const canEnableAll = entries !== null && enableAllPlan(entries).length > 0;
  return (
    <div style={{ zIndex: LAYER.dialog }} className="fixed inset-0 flex items-center justify-center bg-black/40 p-3">
      <section
        role="dialog"
        aria-label="Set up Watchman"
        className="w-full max-w-md rounded-2xl border border-content/10 bg-background-base p-4 shadow-2xl"
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold text-content">Set up Watchman</h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-content/55">
              One place to allow voice, screen, app control, calendar, contacts, gallery, documents, location, and
              weather. None is required, and you can change them anytime in Settings › Permissions.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid size-8 place-items-center rounded-md text-content/60 hover:bg-content/10"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-2">
          {entries === null ? (
            <p className="py-3 text-[12.5px] text-content/55">Checking…</p>
          ) : (
            <PermissionRows entries={entries} busy={busy} onAllow={(kind) => void allow(kind)} />
          )}
        </div>
        {relaunchOffered ? (
          <div className="mt-2">
            <RelaunchNotice onRelaunch={restart} />
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mt-2 text-[12px] text-amber-300">
            {error}
          </p>
        ) : null}
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-xl border border-content/15 py-2.5 text-[13px] text-content/80 hover:bg-content/10"
          >
            {entries !== null && !needsAttention(entries) ? "Done" : "Skip for now"}
          </button>
          {canEnableAll ? (
            <button
              type="button"
              disabled={busy.size > 0}
              onClick={() => void enableAll()}
              className="primary-action flex-1 rounded-xl py-2.5 text-[13px] font-medium disabled:opacity-50"
            >
              Enable all
            </button>
          ) : null}
        </div>
      </section>
    </div>
  );
}
