// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useSyncExternalStore } from "react";
import { Group, Row, Toggle } from "./settingsControls";
import {
  ensureHandLandmarker,
  getHandTrackerState,
  HAND_LANDMARKER_APPROX_MB,
  refreshCachedHandModel,
  SPATIAL_GESTURE_GUIDE,
  subscribeHandTrackerState,
} from "../../spatial/model/mediapipeHandGesture";
import {
  loadSpatialHudPrefs,
  openSpatialHud,
  saveSpatialHudPrefs,
  subscribeSpatialHudPrefs,
} from "../../spatial/model/spatialHudCatalog";

const VOICE_COMPANION_COMMANDS = [
  { phrase: "“Open items” / “Show menu”", action: "Summon the transparent Air Menu over your screen (auto-minimizes Watchman onto the bar)" },
  { phrase: "“Stop” / “Quiet”", action: "Instantly interrupt Uma mid-speech so you never have to wait for a full explanation" },
  { phrase: "“Go back” / “Back” / “Pass”", action: "Step back to the previous app or return to the main Air Menu" },
  { phrase: "“Close” / “Close app” / “Close <app>”", action: "Close the active or named app (or blink windows when 2+ are open so Yes/No picks which to close)" },
  { phrase: "“Close gesture” / “Voice only” / “Turn on gestures”", action: "Turn hand gestures OFF (voice-only mode, camera completely off) or back ON by voice anytime" },
  { phrase: "“Yes” / “No” / “Next”", action: "Confirm the blinking window or sub-menu item (“Yes”), or move blinking focus to the next one (“No” / “Next”)" },
  { phrase: "“Minimize” / “Minimize app”", action: "Tuck the last opened corner app into the dock (or hide Watchman onto the floating bar)" },
  { phrase: "“Option A” / “Option B” / “Option C”", action: "Pick a sub-menu item directly hands-free" },
  { phrase: "“Brief me” / “Pass” / “Read” / “Draft”", action: "Guided Voice Briefing across Projects, Emails, and live Bitcoin/X pulse" },
  { phrase: "“Four corners” / “Clear corners”", action: "Open or clear all 4 corner dashboard windows by voice (no extra buttons)" },
] as const;

export function SettingsGesturesPage() {
  const prefs = JSON.parse(
    useSyncExternalStore(
      subscribeSpatialHudPrefs,
      () => JSON.stringify(loadSpatialHudPrefs()),
      () => JSON.stringify(loadSpatialHudPrefs()),
    ),
  ) as ReturnType<typeof loadSpatialHudPrefs>;
  const tracker = useSyncExternalStore(
    subscribeHandTrackerState,
    getHandTrackerState,
    getHandTrackerState,
  );

  useEffect(() => {
    void refreshCachedHandModel();
  }, []);

  const isBusy = tracker.status === "downloading" || tracker.status === "loading";
  const statusText =
    tracker.status === "downloading"
      ? `Downloading ${tracker.progressPct}% (~${HAND_LANDMARKER_APPROX_MB} MB)`
      : tracker.status === "loading"
        ? `Loading ${tracker.delegate ?? "Vision"}…`
        : tracker.status === "ready"
          ? `Ready · ${tracker.delegate ?? "CPU"}`
          : tracker.status === "error"
            ? `Error: ${tracker.error.slice(0, 90)}`
            : tracker.cached
              ? "Cached offline (~7.5 MB)"
              : `Not downloaded (~${HAND_LANDMARKER_APPROX_MB} MB)`;

  return (
    <div className="space-y-6">
      <Group
        title="Hand Gestures & Spatial Air-Menu"
        description="Control Watchman and your desktop apps hands-free with on-device MediaPipe hand tracking and voice commands. Everything runs 100% locally with zero video leaving your computer."
      >
        <Row
          id="gestures-enabled"
          label="Hand gestures"
          description="Watches quietly in standby (~6.5 FPS) so raising an Open Palm summons the transparent Air Menu and holding a Closed Fist minimizes Watchman onto the bar. Turn off to keep the camera completely off — voice commands still open the Air Menu anytime."
        >
          <Toggle
            label="Hand gestures"
            on={prefs.gestureWakeEnabled}
            onChange={(next) => saveSpatialHudPrefs({ gestureWakeEnabled: next })}
          />
        </Row>

        <Row
          id="gestures-dwell"
          label="Point hold-to-open speed"
          description="How long to aim your index finger at an icon before it opens automatically without pinching or speaking."
        >
          <span className="flex items-center gap-1.5">
            {[450, 650, 900].map((ms) => (
              <button
                key={ms}
                type="button"
                onClick={() => saveSpatialHudPrefs({ dwellMs: ms })}
                className={`h-7 rounded-md border px-2.5 text-[12px] ${
                  prefs.dwellMs === ms
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-content/15 text-content/75 hover:bg-content/10"
                }`}
              >
                {ms} ms
              </button>
            ))}
          </span>
        </Row>

        <Row
          id="gestures-model"
          label="On-device hand model"
          description="Single 7.5 MB MediaPipe HandLandmarker model (3D joint-angle stability, 5-frame majority filter, and pinch-lock cursor stabilization)."
        >
          <span className="flex flex-wrap items-center gap-2">
            <span
              title={tracker.error || undefined}
              className={`rounded-sm px-2 py-0.5 text-[11px] font-medium ${
                tracker.status === "ready"
                  ? "bg-emerald-500/15 text-emerald-400"
                  : tracker.status === "error"
                    ? "bg-red-500/15 text-red-400"
                    : "bg-content/10 text-content/70"
              }`}
            >
              {statusText}
            </span>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void ensureHandLandmarker().catch(() => undefined)}
              className="h-7 rounded-md border border-content/15 px-2.5 text-[12px] text-content/85 hover:border-content/30 hover:bg-content/10 disabled:opacity-40"
            >
              {tracker.status === "ready" ? "Reload" : tracker.cached ? "Load Model" : "Download Model"}
            </button>
            <button
              type="button"
              onClick={() => openSpatialHud(null)}
              className="h-7 rounded-md bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90"
            >
              Test Air Menu
            </button>
          </span>
        </Row>
      </Group>

      <Group
        title="How It Works"
        description="Normal desktop flow between the full Watchman workspace, the floating bar, and the transparent Air Menu."
      >
        <div className="grid gap-3 px-4 py-3 sm:grid-cols-3">
          <div className="rounded-xl border border-content/10 bg-content/[0.03] p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-accent">1 · Summon Items</div>
            <p className="mt-1 text-[12px] leading-relaxed text-content/75">
              Raise an <strong>Open Palm 🖐️</strong> for ~0.35 s (or say <strong>“Open items”</strong>). Watchman automatically minimizes onto the floating bar and Uma’s single 3D Blob glides up into the center of the app circle.
            </p>
          </div>
          <div className="rounded-xl border border-content/10 bg-content/[0.03] p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-accent">2 · Point, Pinch or Speak</div>
            <p className="mt-1 text-[12px] leading-relaxed text-content/75">
              Aim with your <strong>Index Finger ☝️</strong> and <strong>Pinch 🤏</strong> (or hold steady) to dock any app cleanly into a screen corner without covering the center — or say <strong>“Brief me”</strong> to go around by voice.
            </p>
          </div>
          <div className="rounded-xl border border-content/10 bg-content/[0.03] p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-accent">3 · Return or Minimize</div>
            <p className="mt-1 text-[12px] leading-relaxed text-content/75">
              Opening the full Watchman app automatically hides the floating items. Make a <strong>Closed Fist ✊</strong> (or say <strong>“Minimize app”</strong>) anytime to tuck Watchman back onto the bar.
            </p>
          </div>
        </div>
      </Group>

      <Group
        title="Gesture Reference (What Each Gesture Does)"
        description="Every hand pose recognized locally by Watchman in both Standby / Full App mode and inside the Air Menu."
      >
        <div className="grid gap-2.5 px-4 py-3 sm:grid-cols-2">
          {SPATIAL_GESTURE_GUIDE.map((item) => (
            <div
              key={item.id}
              className="flex items-start gap-3 rounded-xl border border-content/10 bg-content/[0.03] p-3"
            >
              <span
                aria-hidden
                className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-content/10 text-[22px]"
              >
                {item.emoji}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-content">{item.label}</span>
                  <span className="truncate rounded bg-content/8 px-1.5 py-0.5 text-[10.5px] text-content/60">
                    {item.voiceEquivalent}
                  </span>
                </div>
                {item.standbyAction !== "—" ? (
                  <div className="mt-1 text-[11.5px] text-content/75">
                    <span className="font-medium text-content/90">Full app / standby:</span> {item.standbyAction}
                  </div>
                ) : null}
                <div className="mt-0.5 text-[11.5px] text-content/70">
                  <span className="font-medium text-content/85">In Air Menu:</span> {item.menuAction}
                </div>
              </div>
            </div>
          ))}
        </div>
      </Group>

      <Group
        title="Companion Voice Commands"
        description="Works even when Hand Gestures are turned OFF (with the camera completely disabled)."
      >
        <div className="divide-y divide-content/8 px-4 py-1">
          {VOICE_COMPANION_COMMANDS.map((cmd) => (
            <div key={cmd.phrase} className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-[12.5px] font-semibold text-content">{cmd.phrase}</span>
              <span className="text-[12px] text-content/65 sm:text-right">{cmd.action}</span>
            </div>
          ))}
        </div>
      </Group>
    </div>
  );
}
