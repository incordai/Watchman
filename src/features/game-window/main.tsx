// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { IS_MAC } from "../../platform/tauri/platform";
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
import { GameWindow } from "./ui/GameWindow";
import { applyFontSize, watchFontSize } from "../settings/model/fontScale";
import "../../styles/index.css";

/**
 * The game window's page (`game.html`, opened by `src-tauri/src/game_window.rs`).
 * Only the theme, as the quick composer takes it: no glass, backgrounds or
 * scale, on an opaque window.
 */
function applyAppearance() {
  document.documentElement.classList.toggle("is-mac", IS_MAC);
  applyAccentColor(loadAccentColor());
  applyThemeTint(loadThemeHue(), loadThemeSaturation());
  applyThemeDarkLightness(loadThemeDarkLightness());
  const scheme = applyThemePreference(loadThemePreference());
  // The macOS title bar follows the window's appearance, not the page's.
  void getCurrentWindow()
    .setTheme(scheme)
    .catch(() => undefined);
}

/** The keys `settings/model/appearance.ts` keeps the theme under. */
const THEME_KEYS = /^watchman\.(accentColor|colorScheme|theme(Hue|Saturation|DarkLightness))$/;

applyAppearance();
// Start window labels at the saved size and follow workspace changes.
applyFontSize();
watchFontSize();
watchSystemColorScheme();
installNativeContextMenuGuard();
// A theme changed in a workspace window reaches this one through storage.
window.addEventListener("storage", (event) => {
  if (event.key && THEME_KEYS.test(event.key)) applyAppearance();
});

const game = new URLSearchParams(window.location.search).get("game") ?? "";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <GameWindow initialGame={game} />
  </React.StrictMode>,
);
