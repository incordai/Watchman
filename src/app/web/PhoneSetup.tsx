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
  askCameraAndMic,
  askDevice,
  enableNotifications,
  readPermissions,
  renewPush,
  unlockVoiceAudio,
  type Permission,
  type PhonePermissions,
} from "../../platform/web/phonePermissions";

/*
 * "Set up this phone": camera, microphone, voice audio playback, and notifications —
 * every mobile permission in one in-app checklist (never opens an external browser or
 * navigates away). Comes up when the mobile app opens if anything still needs approval,
 * can be reopened on demand via `openPhonePermissionsSheet()`, and is always available
 * in Settings › Permissions and Settings › Phones & devices.
 */

const CLOSED_KEY = "watchman.phoneSetup.closed";
const OPEN_EVENT = "watchman:open-phone-permissions";

/** Re-opens the in-app mobile permissions allow list from anywhere (Live, Voice, Settings). */
export function openPhonePermissionsSheet(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPEN_EVENT));
  }
}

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
  return [p.camera, p.microphone, p.audio, p.notifications].some(
    (state) => state === "default" || state === "install-first",
  );
}

function usePhonePermissions() {
  const [permissions, setPermissions] = useState<PhonePermissions | null>(null);
  const refresh = useCallback(() => {
    void readPermissions().then(setPermissions);
  }, []);
  useEffect(refresh, [refresh]);
  return { permissions, refresh };
}

/** All mobile permissions in one in-app checklist with a one-tap Allow All button. */
export function PhonePermissionRows({
  onChange,
  compact = false,
}: {
  onChange?: (next?: PhonePermissions) => void;
  compact?: boolean;
}) {
  const { permissions, refresh } = usePhonePermissions();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const finish = async () => {
    const latest = await readPermissions().catch(() => undefined);
    refresh();
    onChange?.(latest);
  };

  const run = async (name: string, ask: () => Promise<Permission>) => {
    setBusy(name);
    setProblem(null);
    try {
      const answer = await ask();
      if (answer === "denied") {
        setProblem(`${name} is blocked by this device. Enable ${name} for Watchman in site/device permissions, then tap Allow again.`);
      }
    } catch (reason) {
      setProblem(`${name}: ${reason instanceof Error ? reason.message : String(reason)}`);
    } finally {
      setBusy(null);
      await finish();
    }
  };

  const allowAll = async () => {
    setBusy("all");
    setProblem(null);
    try {
      await unlockVoiceAudio();
      const media = await askCameraAndMic();
      const blocked: string[] = [];
      if (media.camera === "denied") blocked.push("Camera");
      if (media.microphone === "denied") blocked.push("Microphone");
      if (permissions?.notifications === "default") {
        const notif = await enableNotifications().catch(() => "default" as Permission);
        if (notif === "denied") blocked.push("Notifications");
      }
      if (blocked.length > 0) {
        setProblem(`${blocked.join(" & ")} blocked by this device. Enable them in browser/site permissions, then tap Retry.`);
      }
    } catch (reason) {
      setProblem(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
      await finish();
    }
  };

  if (!permissions) return null;
  const audioState: Permission = permissions.audio ?? "granted";
  const hasPending =
    permissions.camera !== "granted" ||
    permissions.microphone !== "granted" ||
    audioState !== "granted" ||
    permissions.notifications === "default";

  return (
    <div data-phone-permission-list="true" className="divide-y divide-content/10">
      {hasPending ? (
        <div className={compact ? "pb-2.5" : "py-2.5"}>
          <button
            type="button"
            data-phone-allow-all="true"
            disabled={busy !== null}
            onClick={() => void allowAll()}
            className="primary-action w-full rounded-xl px-3.5 py-2 text-[12.5px] font-medium disabled:opacity-50"
          >
            {busy === "all" ? "Requesting permissions…" : "Allow all (Camera, Mic & Voice)"}
          </button>
        </div>
      ) : null}
      <Row
        icon={<Camera className="size-4" />}
        title="Camera"
        detail="For Live video calls, scanning pairing codes, and sharing camera."
        state={permissions.camera}
        busy={busy === "Camera" || busy === "all"}
        onAllow={() => void run("Camera", () => askDevice("camera"))}
      />
      <Row
        icon={<Mic className="size-4" />}
        title="Microphone"
        detail="For voice chat, dictation, and speaking in Live rooms."
        state={permissions.microphone}
        busy={busy === "Microphone" || busy === "all"}
        onAllow={() => void run("Microphone", () => askDevice("microphone"))}
      />
      <Row
        icon={
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="size-4"
            aria-hidden="true"
          >
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
          </svg>
        }
        title="Voice audio"
        detail="Lets Watchman speak replies and play Live call audio on this phone."
        state={audioState}
        busy={busy === "Voice audio" || busy === "all"}
        onAllow={() => void run("Voice audio", unlockVoiceAudio)}
      />
      <Row
        icon={<Bell className="size-4" />}
        title="Notifications"
        detail={
          permissions.notifications === "install-first"
            ? "On iPhone, add Watchman to your Home Screen first (Share › Add to Home Screen) to receive push alerts."
            : "Alerts when Watchman finishes a task or needs your decision."
        }
        state={permissions.notifications}
        busy={busy === "Notifications" || busy === "all"}
        onAllow={() => void run("Notifications", enableNotifications)}
      />
      {problem ? <p className="px-1 pt-2.5 text-[12px] text-amber-300">{problem}</p> : null}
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
        <button
          type="button"
          disabled={busy}
          onClick={onAllow}
          className="shrink-0 rounded-full border border-amber-400/40 bg-amber-500/15 px-3 py-1 text-[11.5px] font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
        >
          {busy ? "Asking…" : "Retry"}
        </button>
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

/** The in-app permissions sheet on the mobile app; nothing in the desktop window. */
export function PhoneSetup() {
  const [open, setOpen] = useState(false);
  const web = isWebClient();

  useEffect(() => {
    if (!web) return;
    // A phone that allowed notifications before keeps its subscription fresh.
    void renewPush().catch(() => undefined);
    const onRequestOpen = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, onRequestOpen);
    if (!closedBefore()) {
      void readPermissions().then((p) => setOpen(needsSetup(p)));
    }
    return () => window.removeEventListener(OPEN_EVENT, onRequestOpen);
  }, [web]);

  if (!web || !open) return null;
  const close = () => {
    rememberClosed();
    setOpen(false);
  };
  return createPortal(
    <div style={{ zIndex: LAYER.dialog }} className="fixed inset-0 flex items-end justify-center bg-black/55 p-3 backdrop-blur-xs sm:items-center">
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Set up this phone"
        data-phone-setup-dialog="true"
        className="w-full max-w-md rounded-2xl border border-content/10 bg-background-base p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl"
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold text-content">Set up this phone</h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-content/55">
              Allow camera, microphone, voice audio, and alerts right here inside Watchman. You can update these anytime in Settings › Permissions.
            </p>
          </div>
          <button type="button" onClick={close} aria-label="Close" className="grid size-8 place-items-center rounded-md text-content/60 hover:bg-content/10">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-2 max-h-[62vh] overflow-y-auto">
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
