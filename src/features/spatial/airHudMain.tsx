// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import React from "react";
import ReactDOM from "react-dom/client";
import { listen } from "@tauri-apps/api/event";
import { installNativeContextMenuGuard } from "../../shared/lib/nativeContextMenu";
import { SpatialGestureHud } from "./ui/SpatialGestureHud";
import {
  openSpatialHud,
  syncSpatialHudClosedFromOverlay,
  tryHandleSpatialHudVoice,
} from "./model/spatialHudCatalog";
import { startSpatialHudVoiceMic } from "./model/spatialHudVoiceMic";
import { startSpatialVoiceTour, tryHandleSpatialTourVoice } from "./model/spatialVoiceTour";
import "../../styles/index.css";

// Keep the entire overlay window 100% transparent so the real Mac/Windows desktop shines through.
const root = document.getElementById("root");
for (const el of [document.documentElement, document.body, root]) {
  el?.style.setProperty("background", "transparent", "important");
  el?.style.setProperty("background-color", "transparent", "important");
}

installNativeContextMenuGuard();

// Start open immediately inside the dedicated transparent overlay window.
openSpatialHud(null);
// Run a direct microphone voice listener inside this visible overlay window so voice
// commands work 100% reliably on macOS even while the main Watchman window is hidden on the bar!
const stopHudVoiceMic = startSpatialHudVoiceMic();
window.addEventListener("beforeunload", () => {
  stopHudVoiceMic();
  // Do NOT call `invoke("spatial_hud_close")` here: destroying the overlay for an external app
  // launch (`spatial_hud_watch_external_app`) triggers `beforeunload`, and calling `spatial_hud_close`
  // would cancel the Rust external-app watcher so Air Menu would never reopen when the app closes!
  syncSpatialHudClosedFromOverlay();
});

// Receive voice commands & tour triggers forwarded from Watchman's main window.
void listen<{ text?: string; startTour?: boolean; submenuTileId?: string | null }>(
  "spatial-hud:voice",
  (event) => {
    const payload = event.payload;
    if (!payload) return;
    if (payload.startTour) {
      void startSpatialVoiceTour();
      return;
    }
    if (payload.submenuTileId) {
      openSpatialHud(payload.submenuTileId);
      return;
    }
    const text = payload.text?.trim();
    if (!text) return;
    void (async () => {
      const tourRes = await tryHandleSpatialTourVoice(text);
      if (tourRes.handled) return;
      await tryHandleSpatialHudVoice(text);
    })();
  },
);

ReactDOM.createRoot(root as HTMLElement).render(
  <React.StrictMode>
    <SpatialGestureHud standalone />
  </React.StrictMode>,
);
