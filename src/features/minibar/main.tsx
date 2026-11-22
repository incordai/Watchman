// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import React from "react";
import ReactDOM from "react-dom/client";
import { installNativeContextMenuGuard } from "../../shared/lib/nativeContextMenu";
import {
  applyAccentColor,
  applyThemeDarkLightness,
  applyThemePreference,
  applyThemeTint,
  loadAccentColor,
  loadThemeDarkLightness,
  loadThemeHue,
  loadThemeSaturation,
  loadThemePreference,
  watchSystemColorScheme,
} from "../settings/model/appearance";
import { MiniBar } from "./ui/MiniBar";
import { applyFontSize, watchFontSize } from "../settings/model/fontScale";
import "../../styles/index.css";

/**
 * The floating bar's page (`minibar.html`, opened by src-tauri/src/minibar.rs).
 * Only the theme, as the game window takes it; the page itself stays
 * transparent so the window shows just the bar's pill.
 */
function applyAppearance() {
  applyAccentColor(loadAccentColor());
  applyThemeTint(loadThemeHue(), loadThemeSaturation());
  applyThemeDarkLightness(loadThemeDarkLightness());
  applyThemePreference(loadThemePreference());
  const root = document.getElementById("root");
  for (const el of [document.documentElement, document.body, root]) el?.style.setProperty("background", "transparent", "important");
}

/** The keys `settings/model/appearance.ts` keeps the theme under. */
const THEME_KEYS = /^watchman\.(accentColor|colorScheme|theme(Hue|Saturation|DarkLightness))$/;

applyAppearance();
// Start the bar at the saved size and keep it current while it stays open.
applyFontSize();
watchFontSize();
watchSystemColorScheme();
installNativeContextMenuGuard();
// A theme changed in a workspace window reaches the bar through storage.
window.addEventListener("storage", (event) => {
  if (event.key && THEME_KEYS.test(event.key)) applyAppearance();
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <MiniBar />
  </React.StrictMode>,
);
