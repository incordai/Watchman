// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../../shared/lib/layers";
import { Bell, Camera, Check, Mic, X } from "../../shared/ui/icons";
import { isWebClient } from "../../platform/web/mode";
import {
  askDevice,
  enableNotifications,
  readPermissions,
  renewPush,
  type Permission,
  type PhonePermissions,
} from "../../platform/web/phonePermissions";

/*
 * "Set up this phone": notifications, the microphone and the camera, each
 * asked for from its own button, since a phone grants them only from a tap.
 * The sheet comes up on the phone app until each has been answered or the
 * owner closes it; the same rows are in Settings › Phones & devices
 * (`features/phones/ui/PhonesPage.tsx`) for later. Rendered by `App.tsx`;
 * the asking is `platform/web/phonePermissions.ts`.
 */

const CLOSED_KEY = "watchman.phoneSetup.closed";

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
    // A browser that keeps nothing asks again next time; nothing breaks.
  }
}

/** Something still to ask about: the sheet comes up for it. */
export function needsSetup(p: PhonePermissions): boolean {
  return [p.notifications, p.microphone, p.camera].some((state) => state === "default" || state === "install-first");
}

function usePhonePermissions() {
  const [permissions, setPermissions] = useState<PhonePermissions | null>(null);
  const refresh = useCallback(() => {
    void readPermissions().then(setPermissions);
  }, []);
  useEffect(refresh, [refresh]);
  return { permissions, refresh };
}

/** The three rows, each with its own button. */
export function PhonePermissionRows({ onChange }: { onChange?: () => void }) {
  const { permissions, refresh } = usePhonePermissions();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async (name: string, ask: () => Promise<Permission>) => {
    setBusy(name);
    setProblem(null);
    try {
      const answer = await ask();
      if (answer === "denied") setProblem(`${name} is blocked for this site. Allow it in your browser's or phone's settings.`);
    } catch (reason) {
      setProblem(`${name}: ${reason instanceof Error ? reason.message : String(reason)}`);
    } finally {
      setBusy(null);
      refresh();
      onChange?.();
    }
  };

  if (!permissions) return null;
  return (
    <div className="divide-y divide-content/10">
      <Row
        icon={<Bell className="size-4" />}
        title="Notifications"
        detail={
          permissions.notifications === "install-first"
            ? "On iPhone, add Watchman to your Home Screen first: tap Share, then Add to Home Screen, and open it from there."
            : "A buzz when Watchman needs your decision, even with the app closed."
        }
        state={permissions.notifications}
        busy={busy === "Notifications"}
        onAllow={() => void run("Notifications", enableNotifications)}
      />
      <Row
        icon={<Mic className="size-4" />}
        title="Microphone"
        detail="For voice chat and dictation."
        state={permissions.microphone}
        busy={busy === "Microphone"}
        onAllow={() => void run("Microphone", () => askDevice("microphone"))}
      />
      <Row
        icon={<Camera className="size-4" />}
        title="Camera"
        detail="For scanning a pairing code and taking photos to share."
        state={permissions.camera}
        busy={busy === "Camera"}
        onAllow={() => void run("Camera", () => askDevice("camera"))}
      />
      {problem ? <p className="px-1 pt-2 text-[12px] text-amber-300">{problem}</p> : null}
    </div>
  );
}

function Row({
  icon,
  title,
  detail,
  state,
  busy,
  onAllow,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  state: Permission;
  busy: boolean;
  onAllow: () => void;
}) {
  return (
    <div className="flex items-start gap-3 py-3">
      <span className="mt-0.5 shrink-0 text-content/70">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium text-content">{title}</div>
        <p className="mt-0.5 break-words text-[12px] leading-relaxed text-content/55">{detail}</p>
      </div>
      {state === "granted" ? (
        <span className="flex shrink-0 items-center gap-1 pt-0.5 text-[12px] text-emerald-400">
          <Check className="size-3.5" /> On
        </span>
      ) : state === "denied" ? (
        <span className="shrink-0 pt-0.5 text-[12px] text-amber-300">Blocked</span>
      ) : state === "unsupported" ? (
        <span
          title="Not supported on this browser"
          className="shrink-0 pt-0.5 text-[11.5px] text-content/40"
        >
          Unavailable
        </span>
      ) : state === "install-first" ? null : (
        <button
          type="button"
          disabled={busy}
          onClick={onAllow}
          className="primary-action shrink-0 rounded-full px-3 py-1.5 text-[12px] font-medium"
        >
          {busy ? "Asking…" : "Allow"}
        </button>
      )}
    </div>
  );
}

/** The sheet on the phone app; nothing in the desktop window. */
export function PhoneSetup() {
  const [open, setOpen] = useState(false);
  const web = isWebClient();

  useEffect(() => {
    if (!web) return;
    // A phone that allowed notifications before keeps its subscription fresh.
    void renewPush().catch(() => undefined);
    if (closedBefore()) return;
    void readPermissions().then((p) => setOpen(needsSetup(p)));
  }, [web]);

  if (!web || !open) return null;
  const close = () => {
    rememberClosed();
    setOpen(false);
  };
  return createPortal(
    <div style={{ zIndex: LAYER.dialog }} className="fixed inset-0 flex items-end justify-center bg-black/40 p-3 sm:items-center">
      <section
        role="dialog"
        aria-label="Set up this phone"
        className="w-full max-w-md rounded-2xl border border-content/10 bg-background-base p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl"
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold text-content">Set up this phone</h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-content/55">
              Watchman works best with these. You can change them later in Settings › Phones &amp; devices.
            </p>
          </div>
          <button type="button" onClick={close} aria-label="Close" className="grid size-8 place-items-center rounded-md text-content/60 hover:bg-content/10">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-2">
          <PhonePermissionRows />
        </div>
        <button type="button" onClick={close} className="mt-3 w-full rounded-xl border border-content/15 py-2.5 text-[13px] text-content/80 hover:bg-content/10">
          Done
        </button>
      </section>
    </div>,
    document.body,
  );
}
