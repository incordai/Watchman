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
import {
  enableAllPlan,
  enableRequiredPlan,
  hasMissingRequired,
  missingRequiredPermissions,
  permissionsStatus,
  shouldOpenPermissionSetup,
  type PermissionEntry,
  type PermissionKind,
} from "../model/permissions";
import { PermissionRows, RelaunchNotice } from "./PermissionRows";
import { usePermissions } from "./usePermissions";

/*
 * "Permissions Setup": ONE unified box collecting every OS permission up front
 * on startup (right after install finishes and whenever any Required permission
 * is missing) BEFORE the user chats or starts coding/Orchestrator — so OS
 * prompts never pop up one-by-one in intervals.
 *
 * Permissions tagged Required (Project Folders & Files, Microphone) MUST be
 * approved before dismissing this box. Optional permissions (Location/Geo,
 * Screen Recording, Calendar, Contacts, Gallery, Accessibility, Automation,
 * Weather) live in the same box so the user can approve everything once or
 * leave optional ones off and toggle them later in Settings › Permissions.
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
    if (!desktop) return;
    let alive = true;
    permissionsStatus().then(
      (entries) => {
        if (alive) setOpen(shouldOpenPermissionSetup(entries, closedBefore()));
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
  const { entries, error, busy, relaunchOffered, allow, enableRequired, enableAll, restart } = usePermissions(true);
  return (
    <PermissionSetupDialog
      entries={entries}
      error={error}
      busy={busy}
      relaunchOffered={relaunchOffered}
      onAllow={(kind) => void allow(kind)}
      onEnableRequired={() => void enableRequired()}
      onEnableAll={() => void enableAll()}
      onRelaunch={restart}
      onClose={onClose}
    />
  );
}

/** Pure presentational dialog (exported for unit tests). */
export function PermissionSetupDialog({
  entries,
  error,
  busy,
  relaunchOffered,
  onAllow,
  onEnableRequired,
  onEnableAll,
  onRelaunch,
  onClose,
}: {
  entries: readonly PermissionEntry[] | null;
  error: string | null;
  busy: ReadonlySet<PermissionKind>;
  relaunchOffered: boolean;
  onAllow: (kind: PermissionKind) => void;
  onEnableRequired: () => void;
  onEnableAll: () => void;
  onRelaunch: () => void;
  onClose: () => void;
}) {
  const missingReq = entries === null ? [] : missingRequiredPermissions(entries);
  const blocked = entries === null || hasMissingRequired(entries);
  const canEnableRequired = entries !== null && enableRequiredPlan(entries).length > 0;
  const canEnableAll = entries !== null && enableAllPlan(entries).length > 0;

  return (
    <div
      style={{ zIndex: LAYER.dialog }}
      className="fixed inset-0 flex items-center justify-center bg-black/65 p-3 backdrop-blur-xs"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Set up Watchman permissions"
        data-required-blocked={blocked ? "true" : "false"}
        className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-2xl border border-content/10 bg-background-base p-4 shadow-2xl"
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold text-content">Set up Watchman permissions</h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-content/60">
              Approve all permissions in one place before chatting or starting coding &amp; Orchestrator.{" "}
              <span className="font-medium text-amber-300">Required</span> permissions must be enabled to continue;{" "}
              <span className="font-medium text-content/75">Optional</span> permissions (Location, Screen Recording,
              etc.) can be enabled now or anytime in Settings › Permissions.
            </p>
          </div>
          {!blocked ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="grid size-8 shrink-0 place-items-center rounded-md text-content/60 hover:bg-content/10"
            >
              <X className="size-4" />
            </button>
          ) : null}
        </div>

        {entries !== null && missingReq.length > 0 ? (
          <div
            role="status"
            className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200"
          >
            {missingReq.length === 1
              ? "1 Required permission still needs approval before you can chat or run coding agents."
              : `${missingReq.length} Required permissions still need approval before you can chat or run coding agents.`}
          </div>
        ) : null}

        <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-xl border border-content/8 bg-content/2">
          {entries === null ? (
            <p className="px-4 py-4 text-[12.5px] text-content/55">Checking permissions…</p>
          ) : (
            <PermissionRows entries={entries} busy={busy} onAllow={onAllow} />
          )}
        </div>

        {relaunchOffered ? (
          <div className="mt-2">
            <RelaunchNotice onRelaunch={onRelaunch} />
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mt-2 text-[12px] text-amber-300">
            {error}
          </p>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {blocked ? (
            <>
              {canEnableRequired ? (
                <button
                  type="button"
                  disabled={busy.size > 0}
                  onClick={onEnableRequired}
                  className="primary-action flex-1 rounded-xl px-3 py-2.5 text-[13px] font-medium disabled:opacity-50"
                >
                  Approve required
                </button>
              ) : null}
              {canEnableAll ? (
                <button
                  type="button"
                  disabled={busy.size > 0}
                  onClick={onEnableAll}
                  className="flex-1 rounded-xl border border-content/15 px-3 py-2.5 text-[13px] text-content/85 hover:bg-content/10 disabled:opacity-50"
                >
                  Enable all
                </button>
              ) : null}
              <button
                type="button"
                disabled
                className="w-full rounded-xl border border-content/10 py-2 text-[12.5px] text-content/40"
              >
                Approve all Required permissions to continue
              </button>
            </>
          ) : (
            <>
              {canEnableAll ? (
                <button
                  type="button"
                  disabled={busy.size > 0}
                  onClick={onEnableAll}
                  className="flex-1 rounded-xl border border-content/15 px-3 py-2.5 text-[13px] text-content/80 hover:bg-content/10 disabled:opacity-50"
                >
                  Enable optional
                </button>
              ) : null}
              <button
                type="button"
                onClick={onClose}
                className="primary-action flex-1 rounded-xl px-3 py-2.5 text-[13px] font-medium"
              >
                Continue to Watchman
              </button>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
