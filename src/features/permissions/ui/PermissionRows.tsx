// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode } from "react";
import {
  Camera,
  Check,
  Clock,
  FolderOpen,
  Globe,
  ImagePlus,
  Keyboard,
  Mic,
  Monitor,
  Sun,
  Terminal,
  Users,
} from "../../../shared/ui/icons";
import {
  allowLabel,
  isRequiredPermission,
  PERMISSION_COPY,
  sortPermissions,
  stateLabel,
  type PermissionEntry,
  type PermissionKind,
} from "../model/permissions";

/*
 * The rows both the first-run sheet and Settings › Permissions show: one per
 * permission, with its state and a button. Presentational only: the list, the
 * polling and the buttons' actions come in (`usePermissions.ts`), so the rows
 * can be drawn from a plain list in a test. Sibling in look: the phone's rows
 * (`app/web/PhoneSetup.tsx`).
 */

const ICONS: Record<PermissionKind, ReactNode> = {
  microphone: <Mic className="size-4" />,
  camera: <Camera className="size-4" />,
  accessibility: <Keyboard className="size-4" />,
  screen_recording: <Monitor className="size-4" />,
  automation: <Terminal className="size-4" />,
  calendar: <Clock className="size-4" />,
  contacts: <Users className="size-4" />,
  photos: <ImagePlus className="size-4" />,
  documents: <FolderOpen className="size-4" />,
  location: <Globe className="size-4" />,
  weather: <Sun className="size-4" />,
};

export function PermissionRows({
  entries,
  busy,
  readOnly = false,
  onAllow,
}: {
  entries: readonly PermissionEntry[];
  busy: ReadonlySet<PermissionKind>;
  readOnly?: boolean;
  onAllow: (kind: PermissionKind) => void;
}) {
  if (entries.length === 0) {
    return (
      <p className="px-4 py-3.5 text-[12.5px] text-content/55">
        Nothing on this system needs your permission.
      </p>
    );
  }
  const ordered = sortPermissions(entries);
  const required = ordered.filter((e) => isRequiredPermission(e.kind));
  const optional = ordered.filter((e) => !isRequiredPermission(e.kind));
  const showGroups = required.length > 0 && optional.length > 0;
  return (
    <div className="px-4">
      {required.length > 0 ? (
        <div data-permission-group="required">
          {showGroups ? (
            <div className="pt-2 pb-1 text-[11px] font-semibold tracking-wide text-amber-300/90 uppercase">
              Required for coding, Orchestrator &amp; voice
            </div>
          ) : null}
          <div className="divide-y divide-content/5">
            {required.map((entry) => (
              <PermissionRow
                key={entry.kind}
                entry={entry}
                required
                busy={busy.has(entry.kind)}
                readOnly={readOnly}
                onAllow={() => onAllow(entry.kind)}
              />
            ))}
          </div>
        </div>
      ) : null}
      {optional.length > 0 ? (
        <div data-permission-group="optional" className={showGroups ? "mt-2 border-t border-content/10 pt-2" : undefined}>
          {showGroups ? (
            <div className="pt-1 pb-1 text-[11px] font-semibold tracking-wide text-content/45 uppercase">
              Optional — Geo, screen &amp; assistant extras
            </div>
          ) : null}
          <div className="divide-y divide-content/5">
            {optional.map((entry) => (
              <PermissionRow
                key={entry.kind}
                entry={entry}
                required={false}
                busy={busy.has(entry.kind)}
                readOnly={readOnly}
                onAllow={() => onAllow(entry.kind)}
              />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PermissionRow({
  entry,
  required,
  busy,
  readOnly,
  onAllow,
}: {
  entry: PermissionEntry;
  required: boolean;
  busy: boolean;
  readOnly: boolean;
  onAllow: () => void;
}) {
  const copy = PERMISSION_COPY[entry.kind];
  if (!copy) return null;
  const label = allowLabel(entry);
  return (
    <div
      className="flex items-start gap-3 py-3"
      data-permission={entry.kind}
      data-state={entry.state}
      data-required={required ? "true" : "false"}
    >
      <span className="mt-0.5 text-content/70">{ICONS[entry.kind]}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13.5px] font-medium text-content">{copy.title}</span>
          {required ? (
            <span className="rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-semibold tracking-wide text-amber-300">
              Required
            </span>
          ) : (
            <span className="rounded-full border border-content/10 bg-content/5 px-2 py-0.5 text-[10.5px] font-medium text-content/55">
              Optional
            </span>
          )}
        </div>
        <p className="mt-0.5 text-[12px] leading-relaxed text-content/55">{copy.why}</p>
        {entry.note ? <p className="mt-1 text-[12px] leading-relaxed text-content/45">{entry.note}</p> : null}
      </div>
      {entry.state === "granted" ? (
        <span className="flex shrink-0 items-center gap-1 pt-0.5 text-[12px] text-emerald-400">
          <Check className="size-3.5" /> {stateLabel(entry.state)}
        </span>
      ) : readOnly ? (
        <span
          className={`shrink-0 pt-0.5 text-[12px] ${
            entry.state === "denied" ? "text-amber-300" : "text-content/50"
          }`}
        >
          {stateLabel(entry.state)}
        </span>
      ) : label ? (
        <div className="flex shrink-0 flex-col items-end gap-1">
          {entry.state === "denied" ? <span className="text-[12px] text-amber-300">{stateLabel(entry.state)}</span> : null}
          <button
            type="button"
            disabled={busy}
            aria-label={`${label}: ${copy.title}`}
            onClick={onAllow}
            className="primary-action rounded-full px-3.5 py-1.5 text-[12.5px] font-medium"
          >
            {busy ? "Asking…" : label}
          </button>
        </div>
      ) : (
        <span className="shrink-0 pt-0.5 text-[12px] text-content/40">{stateLabel(entry.state)}</span>
      )}
    </div>
  );
}

/** The relaunch Screen Recording needs once it is granted, and the button for it. */
export function RelaunchNotice({ onRelaunch }: { onRelaunch: () => void }) {
  return (
    <div role="status" className="flex items-center gap-3 rounded-xl border border-content/10 bg-content/3 px-4 py-3">
      <p className="min-w-0 flex-1 text-[12.5px] leading-relaxed text-content/70">
        Screen Recording is on. It takes effect after Watchman relaunches.
      </p>
      <button
        type="button"
        onClick={onRelaunch}
        className="primary-action shrink-0 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium"
      >
        Relaunch Watchman
      </button>
    </div>
  );
}
