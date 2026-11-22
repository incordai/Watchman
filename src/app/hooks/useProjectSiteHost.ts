// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { askForBrowserTab } from "../../features/browser/model/browserTabs";
import {
  addTerminalToDock,
  createProjectTerminal,
  findProjectTerminal,
  mapProjectTerminal,
  type DockSide,
  type ProjectTerminalDock as ProjectTerminal,
} from "../../features/projects/model/projectTerminal";
import { setProjectSiteHost } from "../../features/projects/model/projectSiteRun";
import { readTerminalOutput } from "../../features/terminal/model/terminalHistory";
import { newTerminalFile } from "../../features/workspace/model/layout";
import { listDir, readTextFile } from "../../platform/tauri/fs";
import { IS_WIN } from "../../platform/tauri/platform";
import { getPtyStatus, writePty } from "../../platform/tauri/pty";

/**
 * Gives the project sites panel (`features/projects/ui/ProjectSitePanel.tsx`) what it runs a site with: a terminal tab in
 * the project (the same dock an agent's terminal opens in), the terminal's output, this computer's folder listing and
 * package.json, its address on the Wi-Fi, and the Watchman Browser. Mounted once by App.tsx.
 */
export function useProjectSiteHost({
  setProjectTerminals,
  lastDockSideRef,
}: {
  setProjectTerminals: Dispatch<SetStateAction<ProjectTerminal[]>>;
  lastDockSideRef: MutableRefObject<DockSide | null>;
}) {
  useEffect(() => {
    setProjectSiteHost({
      windows: IS_WIN,
      openTerminal: (projectPath, cwd, title) => {
        // The owner's own tab: no `openedBy`, so no agent may type into it.
        const file = newTerminalFile(cwd, title, projectPath);
        setProjectTerminals((previous) =>
          findProjectTerminal(previous, projectPath)
            ? mapProjectTerminal(previous, projectPath, (dock) => addTerminalToDock(dock, file))
            : [...previous, createProjectTerminal(projectPath, file, lastDockSideRef.current ?? "bottom")],
        );
        return file.id;
      },
      running: (id) =>
        getPtyStatus(id).then(
          () => true,
          () => false,
        ),
      write: (id, data) => writePty(id, data),
      read: (id) => readTerminalOutput(id),
      wait: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
      lanAddress: () => invoke<string | null>("lan_address").catch(() => null),
      readFiles: async (folder) => {
        const entries = await listDir(folder).catch(() => []);
        const names = entries.map((entry) => entry.name);
        const packageJson = names.includes("package.json")
          ? await readTextFile(`${folder.replace(/[\\/]+$/, "")}/package.json`).catch(() => null)
          : null;
        return { names, packageJson };
      },
      openLink: async (url, folder) => {
        const opening = await askForBrowserTab(url, "link", folder);
        return opening.how === "tab" ? opening.id : null;
      },
    });
    return () => setProjectSiteHost(null);
  }, [setProjectTerminals, lastDockSideRef]);
}
