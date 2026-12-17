// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ArrowDownCircle, Loader, RefreshCw } from "../../../shared/ui/icons";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { SocialLinks } from "../../../shared/ui/SocialLinks";
import {
  AutosaveToggle,
  FontSizeSetting,
  Group,
  NotificationsBlocked,
  Row,
  Segmented,
  SettingsTabs,
  Toggle,
} from "./settingsControls";
import { saveAutostartChoice } from "../../../app/systemSetup";
import { IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import {
  isSettingShown,
  loadCloseToTray,
  loadFileTabMode,
  loadLiveAgentsEnabled,
  loadNotesEnabled,
  loadQuickComposerEnabled,
  loadQuickComposerShortcut,
  loadTabAnimationsEnabled,
  saveCloseToTray,
  saveFileTabMode,
  saveLiveAgentsEnabled,
  saveNotesEnabled,
  saveQuickComposerEnabled,
  saveTabAnimationsEnabled,
  type FileTabMode,
} from "../model/settings";
import { loadSoundsEnabled, saveSoundsEnabled } from "../model/sounds";
import {
  NotificationVoiceSetting,
  useNotificationVoice,
} from "../../voice/ui/NotificationVoiceSetting";
import { loadMinimizeToBar, saveMinimizeToBar } from "../../minibar/model/minibar";
import {
  loadSpatialHudPrefs,
  saveSpatialHudPrefs,
  subscribeSpatialHudPrefs,
} from "../../spatial/model/spatialHudCatalog";
import { SPATIAL_GESTURE_GUIDE } from "../../spatial/model/mediapipeHandGesture";
import { saveNotifySpeak } from "../../voice/model/voicePreferences";
import { setQuickComposerShortcut } from "../../quick-composer/model/quickComposer";
import { quickComposerShortcutLabel } from "../../quick-composer/model/quickComposerShortcut";
import {
  cachedNotificationPermission,
  loadNotificationsEnabled,
  probeNotificationPermission,
  requestNotificationPermission,
  saveNotificationsEnabled,
  type NotificationPermission,
} from "../../notifications/model/notifications";
import {
  installPendingUpdate,
  readAppVersion,
  runUpdateFlow,
  type UpdaterSnapshot,
} from "../../../app/model/updater";

function useGeneralAlertsState() {
  const [soundsEnabled, setSoundsEnabled] = useState(loadSoundsEnabled);
  const [notificationsEnabled, setNotificationsEnabled] = useState(loadNotificationsEnabled);
  const [notificationPermission, setNotificationPermission] =
    useState<NotificationPermission>(cachedNotificationPermission);
  const notificationVoice = useNotificationVoice();

  useEffect(() => {
    if (!notificationsEnabled) return;
    const refresh = () => {
      void probeNotificationPermission().then(setNotificationPermission);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [notificationsEnabled]);

  const onSoundsEnabled = (next: boolean) => {
    saveSoundsEnabled(next);
    setSoundsEnabled(next);
  };
  const onNotificationsEnabled = (next: boolean) => {
    saveNotificationsEnabled(next);
    setNotificationsEnabled(next);
    if (!next) return;
    void requestNotificationPermission().then(setNotificationPermission);
  };

  return {
    soundsEnabled, notificationsEnabled, notificationPermission,
    notificationVoice, onSoundsEnabled, onNotificationsEnabled,
  };
}

function useGeneralWorkspaceState() {
  const [notesEnabled, setNotesEnabled] = useState(loadNotesEnabled);
  const [liveAgentsEnabled, setLiveAgentsEnabled] = useState(loadLiveAgentsEnabled);
  const [fileTabMode, setFileTabMode] = useState<FileTabMode>(loadFileTabMode);
  const [tabAnimationsEnabled, setTabAnimationsEnabled] = useState(loadTabAnimationsEnabled);
  const [closeToTray, setCloseToTray] = useState(loadCloseToTray);
  const [quickComposerEnabled, setQuickComposerEnabled] = useState(loadQuickComposerEnabled);
  const [quickComposerError, setQuickComposerError] = useState<string | null>(null);
  const [minimizeToBar, setMinimizeToBar] = useState(loadMinimizeToBar);
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartError, setAutostartError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    invoke<boolean>("autostart_enabled").then(
      (on) => live && setAutostart(on),
      (error: unknown) => live && setAutostartError(String(error)),
    );
    return () => {
      live = false;
    };
  }, []);

  const onAutostart = (next: boolean) => {
    setAutostartError(null);
    invoke("autostart_set", { on: next }).then(
      () => {
        setAutostart(next);
        saveAutostartChoice(next);
      },
      (error: unknown) => setAutostartError(String(error)),
    );
  };
  const onQuickComposerEnabled = (next: boolean) => {
    saveQuickComposerEnabled(next);
    setQuickComposerEnabled(next);
    setQuickComposerError(null);
    void setQuickComposerShortcut(next).catch((error: unknown) => {
      setQuickComposerError(String(error));
    });
  };

  return {
    notesEnabled,
    liveAgentsEnabled,
    fileTabMode,
    tabAnimationsEnabled,
    closeToTray,
    quickComposerEnabled,
    quickComposerError,
    minimizeToBar,
    autostart,
    autostartError,
    onAutostart,
    onQuickComposerEnabled,
    onMinimizeToBar: (next: boolean) => {
      saveMinimizeToBar(next);
      setMinimizeToBar(next);
    },
    onNotesEnabled: (next: boolean) => {
      saveNotesEnabled(next);
      setNotesEnabled(next);
    },
    onLiveAgentsEnabled: (next: boolean) => {
      saveLiveAgentsEnabled(next);
      setLiveAgentsEnabled(next);
    },
    onFileTabMode: (next: FileTabMode) => {
      saveFileTabMode(next);
      setFileTabMode(next);
    },
    onTabAnimationsEnabled: (next: boolean) => {
      saveTabAnimationsEnabled(next);
      setTabAnimationsEnabled(next);
    },
    onCloseToTray: (next: boolean) => {
      saveCloseToTray(next);
      setCloseToTray(next);
    },
  };
}

function GeneralAlertsGroup() {
  const s = useGeneralAlertsState();
  return (
    <Group
      title="Alerts"
      description="How Watchman reaches you while you are looking somewhere else."
    >
      <Row
        id="sounds"
        label="Sounds"
        description="Short cues for project activity, finished turns, and available updates. Choose project notification categories in Inbox settings. Switches and Copy on a finished turn also play."
      >
        <Toggle label="Sounds" on={s.soundsEnabled} onChange={s.onSoundsEnabled} />
      </Row>
      <Row
        id="notifications"
        label="Notifications"
        description="Notify when a reminder is due, or when an agent finishes or needs input in another session or while Watchman is in the background. Click the notification to open that session."
        status={
          s.notificationsEnabled && s.notificationPermission === "denied" ? (
            <NotificationsBlocked />
          ) : s.notificationsEnabled && s.notificationPermission === "unsupported" ? (
            "Not available on this platform"
          ) : undefined
        }
      >
        <Toggle
          label="Notifications"
          on={s.notificationsEnabled}
          onChange={s.onNotificationsEnabled}
        />
      </Row>
      <Row
        id="spoken-notifications"
        label="Spoken notifications"
        description="Say notifications out loud in their own voice: an agent finishing in another session, a question, an approval request, a decision, a proxy reply, inbox and PR activity, a reminder, an update. Only the main line is said. While a voice is in use (hands-free, or a reply being read), only the ping plays."
      >
        <Toggle
          label="Spoken notifications"
          on={s.notificationVoice.notifySpeak}
          onChange={saveNotifySpeak}
        />
      </Row>
      <Row
        id="notification-voice"
        label="Notification voice"
        description="Who says notifications: the Incord engine's own voice or this computer's, apart from the one that reads replies."
      >
        <NotificationVoiceSetting />
      </Row>
    </Group>
  );
}

function GeneralSystemBehaviorRows({ s }: { s: ReturnType<typeof useGeneralWorkspaceState> }) {
  return (
    <>
      <Row
        id="autostart"
        label="Start with your computer"
        description="Open Watchman quietly when you sign in to this computer, so agents, reminders and your phone's link are back after a restart."
        status={s.autostartError ?? undefined}
      >
        <Toggle
          label="Start with your computer"
          on={s.autostart === true}
          disabled={s.autostart === null}
          onChange={s.onAutostart}
        />
      </Row>
      {IS_WIN && (
        <Row
          id="close-to-tray"
          label="Close to tray"
          description="Closing a window hides it to the system tray instead of quitting, so running agents keep going. Reopen from the tray icon, and quit for real from its menu. Turn this off to have close end the window."
        >
          <Toggle label="Close to tray" on={s.closeToTray} onChange={s.onCloseToTray} />
        </Row>
      )}
      <Row
        id="minimize-to-bar"
        label="Minimize to a floating bar"
        description="Minimizing hides Watchman into a small bar that floats on your screen, showing how many agents are working and a dot when one needs you. Click it to come back; drag its grip to move it."
      >
        <Toggle
          label="Minimize to a floating bar"
          on={s.minimizeToBar}
          onChange={s.onMinimizeToBar}
        />
      </Row>
      <GeneralGestureRow />
    </>
  );
}

function GeneralGestureRow() {
  const gestureOn = useSyncExternalStore(
    subscribeSpatialHudPrefs,
    () => loadSpatialHudPrefs().gestureWakeEnabled,
    () => loadSpatialHudPrefs().gestureWakeEnabled,
  );
  return (
    <>
      <Row
        id="hand-gestures"
        label="Hand gestures"
        description="Raise your Open Palm to summon the transparent Air Menu over your screen without clicking a button. Turn this off to keep the camera completely off — voice commands like “open items”, “show menu”, “minimize app”, and “brief me” still work anytime. See Settings › Gestures for the full guide."
      >
        <Toggle
          label="Hand gestures"
          on={gestureOn}
          onChange={(next) => saveSpatialHudPrefs({ gestureWakeEnabled: next })}
        />
      </Row>
      <div className="grid grid-cols-2 gap-2 px-4 pb-3 pt-1 sm:grid-cols-4">
        {SPATIAL_GESTURE_GUIDE.map((g) => (
          <div
            key={g.id}
            title={`${g.label}: ${g.menuAction}`}
            className="flex items-center gap-2 rounded-lg border border-content/10 bg-content/[0.03] px-2.5 py-1.5"
          >
            <span aria-hidden className="text-[16px] leading-none">{g.emoji}</span>
            <div className="min-w-0">
              <div className="truncate text-[11.5px] font-medium text-content">{g.label}</div>
              <div className="truncate text-[10px] text-content/55">{g.voiceEquivalent}</div>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function GeneralWorkspaceGroup() {
  const s = useGeneralWorkspaceState();
  return (
    <Group title="Workspace" description="How project navigation and workspace tabs behave.">
      <Row
        id="file-tabs"
        label="File tabs"
        description="Open files beside the active chat, or give each file a normal tab in the top bar. Top-bar files can still be combined into split panes."
      >
        <Segmented
          label="File tabs"
          value={s.fileTabMode}
          options={[
            { value: "pane", label: "Beside chat" },
            { value: "workspace", label: "Top bar" },
          ]}
          onChange={s.onFileTabMode}
        />
      </Row>
      <Row
        id="tab-animations"
        label="Tab animations"
        description="Animate tabs as they open and close. Turn this off for instant tab changes."
      >
        <Toggle
          label="Tab animations"
          on={s.tabAnimationsEnabled}
          onChange={s.onTabAnimationsEnabled}
        />
      </Row>
      <Row
        id="notes"
        label="Notes"
        description="A global markdown notebook on the project rail. Save a finished turn from the transcript, then mention it later with @note or add it to chat."
      >
        <Toggle label="Notes" on={s.notesEnabled} onChange={s.onNotesEnabled} />
      </Row>
      <Row
        id="autosave"
        label="Autosave"
        description="Save edited files automatically. This used to be only in the Alt-key menu bar, which has been removed."
      >
        <AutosaveToggle />
      </Row>
      {IS_MAC && (
        <Row
          id="quick-composer"
          label="Quick composer"
          description={`Press ${quickComposerShortcutLabel(loadQuickComposerShortcut())} in any app to float a prompt over it and start a session without switching to Watchman. Change the shortcut in Keybindings. Return starts it in the background; ⌘Return starts it and brings the session forward.`}
          status={s.quickComposerError ?? undefined}
        >
          <Toggle
            label="Quick composer"
            on={s.quickComposerEnabled}
            onChange={s.onQuickComposerEnabled}
          />
        </Row>
      )}
      <Row
        id="working-agents"
        label="Working agents"
        description="When two or more chats are in flight, a card on the project rail lists them so you can jump across projects. Finished turns stay until you open that session."
      >
        <Toggle label="Working agents" on={s.liveAgentsEnabled} onChange={s.onLiveAgentsEnabled} />
      </Row>
      <GeneralSystemBehaviorRows s={s} />
    </Group>
  );
}

function updaterStatusText(snapshot: UpdaterSnapshot): string {
  switch (snapshot.phase) {
    case "available":
      return `Version ${snapshot.availableVersion} is available.`;
    case "downloading":
      return `Downloading${snapshot.progress != null ? ` ${snapshot.progress}%` : "…"}`;
    case "checking":
      return "Checking for updates…";
    case "current":
      return "You're on the latest version.";
    case "error":
      return snapshot.error ?? "Update check failed.";
    default:
      return "Watchman updates itself from the release feed.";
  }
}

function UpdateRow({ onOpenWhatsNew }: { onOpenWhatsNew: (version: string) => void }) {
  const [snapshot, setSnapshot] = useState<UpdaterSnapshot>({
    phase: "idle",
    currentVersion: "…",
  });

  useEffect(() => {
    let cancelled = false;
    void readAppVersion().then((currentVersion) => {
      if (!cancelled) setSnapshot((current) => ({ ...current, currentVersion }));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const busy = snapshot.phase === "checking" || snapshot.phase === "downloading";
  const hasUpdate = snapshot.phase === "available";
  const onClick = async () => {
    if (busy) return;
    if (hasUpdate) return installPendingUpdate(setSnapshot);
    await runUpdateFlow(true, setSnapshot);
  };

  return (
    <Row
      id="update"
      label={
        <span className="flex items-baseline gap-2">
          Version
          <span className="font-mono text-[12px] text-content/45">{snapshot.currentVersion}</span>
        </span>
      }
      description="Watchman updates itself from the release feed."
      status={snapshot.phase !== "idle" ? updaterStatusText(snapshot) : undefined}
    >
      <div className="flex items-center gap-2">
        <SecondaryButton
          onClick={() => onOpenWhatsNew(snapshot.currentVersion)}
          disabled={snapshot.currentVersion === "…"}
        >
          What's new
        </SecondaryButton>
        <SecondaryButton onClick={() => void onClick()} disabled={busy}>
          {busy ? (
            <Loader className="size-3.5 animate-spin" aria-hidden />
          ) : hasUpdate ? (
            <ArrowDownCircle className="size-3.5 text-accent" aria-hidden />
          ) : (
            <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden />
          )}
          {hasUpdate ? "Download" : "Check for updates"}
        </SecondaryButton>
      </div>
    </Row>
  );
}

type UninstallStep = {
  id: string;
  label: string;
  status: string;
  detail: string;
};

type UninstallReport = {
  ok: boolean;
  dryRun: boolean;
  restoreOriginals: boolean;
  removeData: boolean;
  steps: UninstallStep[];
  nextStep: string;
};

function DisconnectUninstallRow() {
  const [restoreOriginals, setRestoreOriginals] = useState(true);
  const [removeData, setRemoveData] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<UninstallReport | null>(null);

  const runUninstall = async (dryRun: boolean) => {
    if (busy) return;
    if (!dryRun) {
      const confirmed = await ask(
        removeData
          ? "Disconnect all coding agents, restore git hooks, stop background services, and permanently delete ~/.incord/data?"
          : "Disconnect all coding agents, restore git hooks, and stop background services? Your local memory data (~/.incord/data) will be kept.",
        {
          title: "Disconnect Agents & Uninstall Watchman",
          kind: "warning",
          okLabel: "Disconnect",
          cancelLabel: "Cancel",
        },
      );
      if (!confirmed) return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await invoke<UninstallReport>("watchman_disconnect_and_uninstall", {
        restoreOriginals,
        removeData,
        dryRun,
      });
      setReport(next);
    } catch (err: unknown) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Row
      id="uninstall"
      label="Disconnect & Uninstall"
      description={
        IS_MAC
          ? "Disconnect Codex, Claude, Antigravity, Cursor, and git hooks, stop background services, and restore pre-install configs before dragging Watchman.app to Trash."
          : "Disconnect coding agents and tracked git hooks, stop background services, and restore pre-install agent configs before uninstalling Watchman."
      }
      status={error ?? undefined}
    >
      <div className="flex flex-col items-end gap-2.5 max-w-[380px]">
        <div className="flex flex-col gap-1.5 text-left text-[12px] text-content/75">
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={restoreOriginals}
              disabled={busy}
              onChange={(event) => setRestoreOriginals(event.target.checked)}
              aria-label="Restore untouched pre-install agent config backups"
              className="accent-accent"
            />
            <span>Restore untouched pre-install agent backups</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={removeData}
              disabled={busy}
              onChange={(event) => setRemoveData(event.target.checked)}
              aria-label="Also delete local memory database (~/.incord/data)"
              className="accent-accent"
            />
            <span>Also delete local memory database (~/.incord/data)</span>
          </label>
        </div>
        <div className="flex items-center gap-2">
          <SecondaryButton onClick={() => void runUninstall(true)} disabled={busy}>
            Preview
          </SecondaryButton>
          <SecondaryButton onClick={() => void runUninstall(false)} disabled={busy}>
            {busy ? <Loader className="size-3.5 animate-spin" aria-hidden /> : null}
            Disconnect agents
          </SecondaryButton>
        </div>
        {report ? (
          <div
            data-uninstall-report
            className="w-full rounded-lg border border-content/10 bg-content/[0.03] p-2.5 text-left text-[11.5px] text-content/80 space-y-1.5"
          >
            <div className="font-medium text-content">
              {report.dryRun
                ? "Dry-run preview (nothing changed)"
                : report.ok
                  ? "Cleanup completed"
                  : "Cleanup finished with warnings"}
            </div>
            <ul className="space-y-1">
              {report.steps.map((item) => (
                <li key={item.id} className="flex items-start gap-1.5">
                  <span
                    className={`shrink-0 font-mono text-[10.5px] uppercase ${
                      item.status === "error"
                        ? "text-danger"
                        : item.status === "ok"
                          ? "text-accent"
                          : "text-content/45"
                    }`}
                  >
                    [{item.status}]
                  </span>
                  <span className="min-w-0">
                    <strong className="font-medium text-content/90">{item.label}:</strong>{" "}
                    {item.detail}
                  </span>
                </li>
              ))}
            </ul>
            {!report.dryRun ? (
              <p className="pt-1 border-t border-content/10 text-content/65">{report.nextStep}</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </Row>
  );
}

export function GeneralPage({ onOpenWhatsNew }: { onOpenWhatsNew: (version: string) => void }) {
  return (
    <SettingsTabs
      label="General sections"
      tabs={[
        {
          id: "text",
          label: "Text",
          settingIds: ["font-size"],
          content: <FontSizeSetting />,
        },
        {
          id: "alerts",
          label: "Alerts",
          description: "How Watchman reaches you while you are looking somewhere else.",
          settingIds: ["sounds", "notifications", "spoken-notifications", "notification-voice"],
          content: <GeneralAlertsGroup />,
        },
        {
          id: "workspace",
          label: "Workspace",
          description: "How project navigation and workspace tabs behave.",
          settingIds: [
            "file-tabs", "tab-animations", "notes", "autosave", "quick-composer",
            "working-agents", "autostart", "close-to-tray", "minimize-to-bar",
          ],
          content: <GeneralWorkspaceGroup />,
        },
        {
          id: "about",
          label: "About",
          settingIds: ["update", "social", "uninstall"],
          content: (
            <Group title="About">
              {isSettingShown("update") ? <UpdateRow onOpenWhatsNew={onOpenWhatsNew} /> : null}
              <Row
                id="social"
                label="Incord"
                description="News and releases from the team behind Watchman."
              >
                <SocialLinks />
              </Row>
              {isSettingShown("uninstall") ? <DisconnectUninstallRow /> : null}
            </Group>
          ),
        },
      ]}
    />
  );
}
