// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import {
  ACCENT_COLOR_DEFAULT,
  applyAccentColor,
  applyBodyGlass,
  applyChatBackground,
  applyChatBackgroundEmptyOpacity,
  applyChatBackgroundScope,
  applyChatBackgroundSessionOpacity,
  applySidebarBlur,
  applySidebarOpacity,
  applyThemeDarkLightness,
  applyThemePreference,
  applyThemeTint,
  BACKGROUND_DOTS_DEFAULT,
  BODY_GLASS_DEFAULT,
  CHAT_BACKGROUND_EMPTY_OPACITY_DEFAULT,
  CHAT_BACKGROUND_SCOPE_DEFAULT,
  CHAT_BACKGROUND_SESSION_OPACITY_DEFAULT,
  loadAccentColor,
  loadBodyGlass,
  loadChatBackgroundEmptyOpacity,
  loadChatBackgroundPath,
  loadChatBackgroundScope,
  loadChatBackgroundSessionOpacity,
  loadNewThreadBackgroundEffect,
  loadShowExcludedFiles,
  loadSidebarBlur,
  loadSidebarOpacity,
  loadThemeDarkLightness,
  loadThemeHue,
  loadThemePreference,
  loadThemeSaturation,
  NEW_THREAD_BACKGROUND_EFFECT_DEFAULT,
  saveAccentColor,
  saveBackgroundDots,
  saveBodyGlass,
  saveChatBackgroundEmptyOpacity,
  saveChatBackgroundPath,
  saveChatBackgroundScope,
  saveChatBackgroundSessionOpacity,
  saveShowExcludedFiles,
  saveSidebarBlur,
  saveSidebarOpacity,
  saveThemeDarkLightness,
  saveThemeHue,
  saveThemePreference,
  saveThemeSaturation,
  setNewThreadBackgroundEffect,
  SHOW_EXCLUDED_FILES_DEFAULT,
  SIDEBAR_BLUR_DEFAULT,
  SIDEBAR_OPACITY_DEFAULT,
  syncNativeGlass,
  THEME_DARK_LIGHTNESS_DEFAULT,
  THEME_HUE_DEFAULT,
  THEME_PREFERENCE_DEFAULT,
  THEME_SATURATION_DEFAULT,
  type ChatBackgroundScope,
  type NewThreadBackgroundEffect,
  type ThemePreference,
} from "../model/appearance";
import {
  pickAndSaveChatBackground,
  removeChatBackground,
} from "../../projects/model/chatBackground";
import {
  applyUiScale,
  defaultUiScale,
  loadUiScale,
  saveUiScale,
  subscribeUiScale,
} from "../model/uiScale";
import { IS_LINUX } from "../../../platform/tauri/platform";
import {
  COLLAPSED_PROJECT_RAIL_MODE_DEFAULT,
  loadCollapsedProjectRailMode,
  saveCollapsedProjectRailMode,
  type CollapsedProjectRailMode,
} from "../model/settings";

function useAppearanceThemeAndGlassState() {
  const [themePreference, setThemePreference] = useState<ThemePreference>(loadThemePreference);
  const [accentColor, setAccentColor] = useState(loadAccentColor);
  const [opacity, setOpacity] = useState(loadSidebarOpacity);
  const [blur, setBlur] = useState(loadSidebarBlur);
  const [themeHue, setThemeHue] = useState(loadThemeHue);
  const [themeSaturation, setThemeSaturation] = useState(loadThemeSaturation);
  const [themeDarkLightness, setThemeDarkLightness] = useState(loadThemeDarkLightness);
  const [bodyGlass, setBodyGlass] = useState(loadBodyGlass);
  const [showExcludedFiles, setShowExcludedFiles] = useState(loadShowExcludedFiles);

  const onThemePreference = useCallback((next: ThemePreference) => {
    applyThemePreference(next);
    saveThemePreference(next);
    setThemePreference(next);
  }, []);
  const onAccentColor = useCallback((value: string | null) => {
    const next = applyAccentColor(value);
    saveAccentColor(next);
    setAccentColor(next);
  }, []);
  const onOpacity = useCallback((percent: number) => {
    const next = applySidebarOpacity(percent / 100);
    saveSidebarOpacity(next);
    setOpacity(next);
  }, []);
  const onBlur = useCallback((radius: number) => {
    const next = applySidebarBlur(radius);
    saveSidebarBlur(next);
    setBlur(next);
  }, []);
  const onTint = useCallback((hue: number, saturation: number) => {
    const next = applyThemeTint(hue, saturation);
    saveThemeHue(next.hue);
    saveThemeSaturation(next.saturation);
    setThemeHue(next.hue);
    setThemeSaturation(next.saturation);
  }, []);
  const onDarkLightness = useCallback((value: number) => {
    const next = applyThemeDarkLightness(value);
    saveThemeDarkLightness(next);
    setThemeDarkLightness(next);
  }, []);
  const onBodyGlass = useCallback((next: boolean) => {
    applyBodyGlass(next);
    saveBodyGlass(next);
    setBodyGlass(next);
    if (IS_LINUX) syncNativeGlass();
  }, []);
  const onShowExcludedFiles = useCallback((next: boolean) => {
    saveShowExcludedFiles(next);
    setShowExcludedFiles(next);
  }, []);

  return {
    themePreference, accentColor, opacity, blur, themeHue, themeSaturation,
    themeDarkLightness, bodyGlass, showExcludedFiles,
    onThemePreference, onAccentColor, onOpacity, onBlur, onTint,
    onDarkLightness, onBodyGlass, onShowExcludedFiles,
  };
}

function useAppearanceChatBackgroundState() {
  const [chatBackgroundPath, setChatBackgroundPath] = useState(loadChatBackgroundPath);
  const [chatBackgroundEmptyOpacity, setChatBackgroundEmptyOpacity] = useState(loadChatBackgroundEmptyOpacity);
  const [chatBackgroundSessionOpacity, setChatBackgroundSessionOpacity] = useState(loadChatBackgroundSessionOpacity);
  const [chatBackgroundScope, setChatBackgroundScope] = useState<ChatBackgroundScope>(loadChatBackgroundScope);
  const [newThreadBackgroundEffect, setBackgroundEffect] = useState<NewThreadBackgroundEffect>(
    loadNewThreadBackgroundEffect,
  );
  const [chatBackgroundBusy, setChatBackgroundBusy] = useState(false);
  const [chatBackgroundError, setChatBackgroundError] = useState<string | null>(null);

  const onChooseChatBackground = useCallback(async () => {
    setChatBackgroundBusy(true);
    setChatBackgroundError(null);
    try {
      const path = await pickAndSaveChatBackground();
      if (!path) return;
      saveChatBackgroundPath(path);
      applyChatBackground(path);
      setChatBackgroundPath(path);
    } catch (error) {
      setChatBackgroundError(error instanceof Error ? error.message : String(error));
    } finally {
      setChatBackgroundBusy(false);
    }
  }, []);

  const onClearChatBackground = useCallback(async () => {
    setChatBackgroundBusy(true);
    setChatBackgroundError(null);
    try {
      await removeChatBackground();
      saveChatBackgroundPath(null);
      applyChatBackground(null);
      setChatBackgroundPath(null);
    } catch (error) {
      setChatBackgroundError(error instanceof Error ? error.message : String(error));
    } finally {
      setChatBackgroundBusy(false);
    }
  }, []);

  const onChatBackgroundEmptyOpacity = useCallback((percent: number) => {
    const next = applyChatBackgroundEmptyOpacity(percent / 100);
    saveChatBackgroundEmptyOpacity(next);
    setChatBackgroundEmptyOpacity(next);
  }, []);
  const onChatBackgroundSessionOpacity = useCallback((percent: number) => {
    const next = applyChatBackgroundSessionOpacity(percent / 100);
    saveChatBackgroundSessionOpacity(next);
    setChatBackgroundSessionOpacity(next);
  }, []);
  const onChatBackgroundScope = useCallback((next: ChatBackgroundScope) => {
    applyChatBackgroundScope(next);
    saveChatBackgroundScope(next);
    setChatBackgroundScope(next);
  }, []);
  const onNewThreadBackgroundEffect = useCallback((next: NewThreadBackgroundEffect) => {
    setNewThreadBackgroundEffect(next);
    setBackgroundEffect(next);
  }, []);

  return {
    chatBackgroundPath, chatBackgroundEmptyOpacity, chatBackgroundSessionOpacity,
    chatBackgroundScope, newThreadBackgroundEffect, chatBackgroundBusy, chatBackgroundError,
    onChooseChatBackground, onClearChatBackground, onChatBackgroundEmptyOpacity,
    onChatBackgroundSessionOpacity, onChatBackgroundScope, onNewThreadBackgroundEffect,
  };
}

export function useAppearanceSettings(
  controlledCollapsedProjectRailMode?: CollapsedProjectRailMode,
  onControlledCollapsedProjectRailModeChange?: (mode: CollapsedProjectRailMode) => void,
) {
  const theme = useAppearanceThemeAndGlassState();
  const bg = useAppearanceChatBackgroundState();
  const [uiScale, setUiScale] = useState(loadUiScale);
  const [storedCollapsedProjectRailMode, setStoredCollapsedProjectRailMode] =
    useState<CollapsedProjectRailMode>(loadCollapsedProjectRailMode);
  const collapsedProjectRailMode =
    controlledCollapsedProjectRailMode ?? storedCollapsedProjectRailMode;

  useEffect(() => subscribeUiScale(() => setUiScale(loadUiScale())), []);

  const onUiScale = useCallback((percent: number) => {
    const next = saveUiScale(percent / 100);
    setUiScale(next);
    void applyUiScale(next);
  }, []);

  const onCollapsedProjectRailMode = useCallback(
    (next: CollapsedProjectRailMode) => {
      saveCollapsedProjectRailMode(next);
      setStoredCollapsedProjectRailMode(next);
      onControlledCollapsedProjectRailModeChange?.(next);
    },
    [onControlledCollapsedProjectRailModeChange],
  );

  const restoreDefaults = useCallback(() => {
    theme.onThemePreference(THEME_PREFERENCE_DEFAULT);
    theme.onAccentColor(ACCENT_COLOR_DEFAULT);
    theme.onOpacity(Math.round(SIDEBAR_OPACITY_DEFAULT * 100));
    theme.onBlur(SIDEBAR_BLUR_DEFAULT);
    theme.onTint(THEME_HUE_DEFAULT, THEME_SATURATION_DEFAULT);
    theme.onDarkLightness(THEME_DARK_LIGHTNESS_DEFAULT);
    theme.onBodyGlass(BODY_GLASS_DEFAULT);
    theme.onShowExcludedFiles(SHOW_EXCLUDED_FILES_DEFAULT);
    bg.onChatBackgroundEmptyOpacity(Math.round(CHAT_BACKGROUND_EMPTY_OPACITY_DEFAULT * 100));
    bg.onChatBackgroundSessionOpacity(Math.round(CHAT_BACKGROUND_SESSION_OPACITY_DEFAULT * 100));
    bg.onChatBackgroundScope(CHAT_BACKGROUND_SCOPE_DEFAULT);
    bg.onNewThreadBackgroundEffect(NEW_THREAD_BACKGROUND_EFFECT_DEFAULT);
    if (bg.chatBackgroundPath) void bg.onClearChatBackground();
    onUiScale(Math.round(defaultUiScale() * 100));
    onCollapsedProjectRailMode(COLLAPSED_PROJECT_RAIL_MODE_DEFAULT);
    saveBackgroundDots(BACKGROUND_DOTS_DEFAULT);
  }, [bg, onCollapsedProjectRailMode, onUiScale, theme]);

  return {
    ...theme,
    ...bg,
    uiScale,
    collapsedProjectRailMode,
    onUiScale,
    onCollapsedProjectRailMode,
    restoreDefaults,
  };
}

export type AppearanceSettings = ReturnType<typeof useAppearanceSettings>;
