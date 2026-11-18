// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import {
  loadAccentColor,
  loadThemeHue,
  loadThemeSaturation,
  THEME_HUE_MAX,
  THEME_HUE_MIN,
  THEME_SATURATION_MAX,
  THEME_SATURATION_MIN,
} from "../../settings/model/appearance";
import { loadProjectTheme, saveProjectTheme, type ProjectTheme } from "../model/projectTheme";

const FALLBACK_ACCENT = "#3b82f6";

/**
 * The project menu's Theme colours dialog: an accent and a background tint
 * for one project, shown live while it is open (`useProjectTheme.ts`). The
 * first change gives the project its own colours, starting from the app's;
 * "Use app colours" clears them. Called by `useProjectMenu.tsx`; calls
 * `loadProjectTheme` and `saveProjectTheme`.
 */
export function ProjectThemeDialog({
  project,
  name,
  onClose,
}: {
  project: string;
  name: string;
  onClose: () => void;
}) {
  const [theme, setTheme] = useState<ProjectTheme | null>(() => loadProjectTheme(project));
  const shown: ProjectTheme = theme ?? {
    accent: loadAccentColor(),
    hue: loadThemeHue(),
    saturation: loadThemeSaturation(),
  };
  const change = (patch: Partial<ProjectTheme>) => {
    const next = { ...shown, ...patch };
    setTheme(next);
    saveProjectTheme(project, next);
  };
  const backToAppColours = () => {
    setTheme(null);
    saveProjectTheme(project, null);
  };

  return (
    <Modal
      title="Theme colours"
      description={`Colours for ${name} while it is open`}
      size="sm"
      fitViewport
      onClose={onClose}
    >
      <div className="flex flex-col gap-4 p-4 text-sm" data-project-theme-dialog>
        <label className="flex items-center justify-between gap-3">
          <span>Accent</span>
          <input
            type="color"
            aria-label="Accent colour"
            value={shown.accent ?? FALLBACK_ACCENT}
            onChange={(event) => change({ accent: event.currentTarget.value })}
            className="h-7 w-12 cursor-pointer rounded border border-content/15 bg-transparent"
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="flex justify-between">
            <span>Hue</span>
            <span className="text-content/50">{shown.hue}°</span>
          </span>
          <input
            type="range"
            aria-label="Hue"
            min={THEME_HUE_MIN}
            max={THEME_HUE_MAX}
            value={shown.hue}
            onChange={(event) => change({ hue: Number(event.currentTarget.value) })}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="flex justify-between">
            <span>Saturation</span>
            <span className="text-content/50">{shown.saturation}%</span>
          </span>
          <input
            type="range"
            aria-label="Saturation"
            min={THEME_SATURATION_MIN}
            max={THEME_SATURATION_MAX}
            value={shown.saturation}
            onChange={(event) => change({ saturation: Number(event.currentTarget.value) })}
          />
        </label>
        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            disabled={!theme}
            onClick={backToAppColours}
            className="rounded-md border border-content/15 px-3 py-1.5 hover:bg-content/5 disabled:cursor-default disabled:opacity-40"
          >
            Use app colours
          </button>
          <button
            type="button"
            onClick={onClose}
            className="primary-action rounded-md px-3 py-1.5 font-medium"
          >
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
