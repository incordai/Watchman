import { useState } from "react";
import { applyThemePreference, saveThemePreference } from "../../features/settings/model/appearance";
import { Moon, Sun } from "../../shared/ui/icons";

/**
 * Light or dark in one click, beside the full logo (the owner, 2026-10-26).
 * The same preference Settings › Appearance sets, applied the same way. A
 * "system" preference counts as the scheme it resolves to now, so the first
 * click always switches to the other one.
 */
export function ThemeSwitch() {
  const [light, setLight] = useState(() => document.documentElement.classList.contains("theme-light"));
  const toggle = () => {
    const next = light ? "dark" : "light";
    applyThemePreference(next);
    saveThemePreference(next);
    setLight(next === "light");
  };
  const label = light ? "Switch to dark" : "Switch to light";
  return (
    <button
      type="button"
      data-theme-switch
      aria-label={label}
      title={label}
      onClick={toggle}
      className="grid size-7 shrink-0 place-items-center rounded-md text-content/55 transition-colors hover:bg-content/8 hover:text-content"
    >
      {light ? <Moon className="size-4" /> : <Sun className="size-4" />}
    </button>
  );
}
