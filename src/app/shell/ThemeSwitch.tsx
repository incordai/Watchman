// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { applyThemePreference, saveThemePreference } from "../../features/settings/model/appearance";
import { Moon, Sun } from "../../shared/ui/icons";

/**
 * Light or dark in one click (the owner, 2026-10-26). The same preference
 * Settings › Appearance sets, applied the same way. A "system" preference
 * counts as the scheme it resolves to now, so the first click always switches
 * to the other one. Shared by the full rail's switch below and the folded
 * rail's, which draws it as one of its own buttons (Sidebar.tsx).
 */
export function useThemeSwitch() {
  const [light, setLight] = useState(() => document.documentElement.classList.contains("theme-light"));
  const toggle = () => {
    const next = light ? "dark" : "light";
    applyThemePreference(next);
    saveThemePreference(next);
    setLight(next === "light");
  };
  return {
    label: light ? "Switch to dark" : "Switch to light",
    icon: light ? Moon : Sun,
    toggle,
  };
}

/** The switch beside the full logo (ProjectRail.tsx). */
export function ThemeSwitch() {
  const { label, icon: Icon, toggle } = useThemeSwitch();
  return (
    <button
      type="button"
      data-theme-switch
      aria-label={label}
      title={label}
      onClick={toggle}
      className="grid size-7 shrink-0 place-items-center rounded-md text-content/55 transition-colors hover:bg-content/8 hover:text-content"
    >
      <Icon className="size-4" />
    </button>
  );
}
