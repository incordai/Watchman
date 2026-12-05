// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isWebClient } from "../../../platform/web/mode";
import { enableAllPlan } from "../model/permissions";
import { Group } from "../../settings/ui/settingsControls";
import { PermissionRows, RelaunchNotice } from "./PermissionRows";
import { usePermissions } from "./usePermissions";

/**
 * Settings › Permissions (`SettingsView.tsx`, section "permissions"): every
 * permission the system makes a person allow, each with its state and an Allow
 * button, and Enable all over them. Read about once a second while the page is
 * open, so a switch flipped in System Settings shows at once, and a relaunch
 * is offered after Screen Recording is turned on. The same rows come up once
 * at the first launch (`PermissionSetup.tsx`), which can be skipped; this page
 * is where to come back to.
 *
 * What a button does is decided by the desktop (`src-tauri/src/permissions.rs`):
 * the system's own ask the first time, the exact Settings page after.
 */
export function PermissionsPage() {
  const remote = isWebClient();
  const { entries, error, busy, relaunchOffered, allow, enableAll, restart } = usePermissions(true);
  const canEnableAll = !remote && entries !== null && enableAllPlan(entries).length > 0;
  return (
    <div className="flex flex-col gap-6">
      {!remote && relaunchOffered ? <RelaunchNotice onRelaunch={restart} /> : null}
      <Group
        title="Allow Watchman to"
        description={
          remote
            ? "Live permission status of Watchman on your desktop computer. System permission dialogs can only be toggled directly on the desktop."
            : "Required permissions keep coding, Orchestrator, memory, and voice working without mid-session prompts. Optional permissions (such as Location and Screen Recording) can be changed anytime."
        }
        action={
          canEnableAll ? (
            <button
              type="button"
              disabled={busy.size > 0}
              onClick={() => void enableAll()}
              className="rounded-md border border-content/10 px-2.5 py-1 text-[12px] text-content/70 hover:bg-content/10 hover:text-content disabled:opacity-50"
            >
              Enable all
            </button>
          ) : null
        }
      >
        {entries === null ? (
          <p className="px-4 py-3.5 text-[12.5px] text-content/55">Checking…</p>
        ) : (
          <PermissionRows entries={entries} busy={busy} readOnly={remote} onAllow={(kind) => void allow(kind)} />
        )}
      </Group>
      {error ? (
        <p role="alert" className="text-[12px] text-amber-300">
          {error}
        </p>
      ) : null}
    </div>
  );
}
