// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode } from "react";
import {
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
  PERMISSION_COPY,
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
  onAllow,
}: {
  entries: readonly PermissionEntry[];
  busy: ReadonlySet<PermissionKind>;
  onAllow: (kind: PermissionKind) => void;
}) {
  if (entries.length === 0) {
    return (
      <p className="px-4 py-3.5 text-[12.5px] text-content/55">
        Nothing on this system needs your permission.
      </p>
    );
  }
  return (
    <div className="divide-y divide-content/5 px-4">
      {entries.map((entry) => (
        <PermissionRow key={entry.kind} entry={entry} busy={busy.has(entry.kind)} onAllow={() => onAllow(entry.kind)} />
      ))}
    </div>
  );
}

function PermissionRow({
  entry,
  busy,
  onAllow,
}: {
  entry: PermissionEntry;
  busy: boolean;
  onAllow: () => void;
}) {
  const copy = PERMISSION_COPY[entry.kind];
  const label = allowLabel(entry);
  return (
    <div className="flex items-start gap-3 py-3" data-permission={entry.kind} data-state={entry.state}>
      <span className="mt-0.5 text-content/70">{ICONS[entry.kind]}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium text-content">{copy.title}</div>
        <p className="mt-0.5 text-[12px] leading-relaxed text-content/55">{copy.why}</p>
        {entry.note ? <p className="mt-1 text-[12px] leading-relaxed text-content/45">{entry.note}</p> : null}
      </div>
      {entry.state === "granted" ? (
        <span className="flex shrink-0 items-center gap-1 pt-0.5 text-[12px] text-emerald-400">
          <Check className="size-3.5" /> {stateLabel(entry.state)}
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
