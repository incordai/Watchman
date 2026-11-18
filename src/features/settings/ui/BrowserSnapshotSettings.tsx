// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { pathKey, projectName } from "../../../shared/lib/paths";
import {
  DEFAULT_UI_KINDS,
  loadProjectBrowserSettings,
  parseKinds,
  subscribeProjectBrowserSettings,
  uiFileKinds,
  updateProjectBrowserSettings,
  type ProjectBrowserSettings,
} from "../../browser/model/projectBrowserSettings";
import { looksLikeProject, type RecentProject } from "../../projects/model/recents";
import { Row, Select, Toggle } from "./settingsControls";

/** The projects to choose from: the current one, then the recent ones, once each. */
function projectOptions(cwd: string | undefined, recents: RecentProject[] | undefined) {
  const seen = new Set<string>();
  const options: { value: string; label: string }[] = [];
  for (const path of [cwd, ...(recents ?? []).map((entry) => entry.path)]) {
    if (!path || !looksLikeProject(path) || seen.has(pathKey(path))) continue;
    seen.add(pathKey(path));
    options.push({ value: path, label: projectName(path) });
  }
  return options;
}

/**
 * Settings › Browser: "Auto snapshot after UI changes" for a project. When an agent's turn
 * ends having changed UI files and a Watchman Browser tab shows the project's dev server,
 * Watchman looks at the page and hands the agent a short note with the pictures' paths at
 * the start of its next turn (`browser/model/autoSnapshot.ts`). On unless turned off, and
 * only ever when such a tab is open.
 */
/** The card that frames the settings; `SettingsView.tsx` gives it the page's search id. */
export type BrowserCardProps = { title: ReactNode; description?: string; action?: ReactNode; children: ReactNode };

export function BrowserSnapshotSettings({
  cwd,
  recents,
  card: Card,
}: {
  cwd?: string;
  recents?: RecentProject[];
  card: ComponentType<BrowserCardProps>;
}) {
  const options = useMemo(() => projectOptions(cwd, recents), [cwd, recents]);
  const [project, setProject] = useState<string | undefined>(options[0]?.value);
  const chosen = options.some((option) => option.value === project) ? project : options[0]?.value;
  const [settings, setSettings] = useState<ProjectBrowserSettings>(() => loadProjectBrowserSettings(chosen));
  const [kindsText, setKindsText] = useState("");
  const [devUrl, setDevUrl] = useState("");

  // Read again when the project changes, or another window changes its settings.
  useEffect(() => {
    const read = () => {
      const next = loadProjectBrowserSettings(chosen);
      setSettings(next);
      setKindsText((next.uiKinds ?? []).join(", "));
      setDevUrl(next.devUrl ?? "");
    };
    read();
    return subscribeProjectBrowserSettings(read);
  }, [chosen]);

  const change = (next: (current: ProjectBrowserSettings) => ProjectBrowserSettings) => {
    if (chosen) updateProjectBrowserSettings(chosen, next);
  };

  if (!chosen) {
    return (
      <Card title="Browser" description="Open a project first: this is a setting of each project.">
        <Row label="Auto snapshot after UI changes" description="Needs a project." />
      </Card>
    );
  }

  return (
    <Card
      title="Browser"
      description={`For ${projectName(chosen)}. Agents run here can be handed a picture of your dev server after they change the UI, without spending tool calls on it.`}
      action={
        options.length > 1 ? (
          <Select label="Project" value={chosen} options={options} onChange={setProject} />
        ) : undefined
      }
    >
      <Row
        label="Auto snapshot after UI changes"
        description="When an agent's turn ends having changed UI files and a Watchman Browser tab is showing this project's dev server (localhost or the address below), Watchman waits for the page to take the change (or reloads it), draws it in the views you used last and a phone's, and gives the agent a short note at the start of its next turn: the address, the pictures' paths, and the console's errors. No pictures are sent in the prompt. On unless you turn it off here, and it does nothing without such a tab open."
      >
        <Toggle
          label="Auto snapshot after UI changes"
          on={settings.autoSnapshot !== false}
          onChange={(on) => change((current) => ({ ...current, autoSnapshot: on }))}
        />
      </Row>
      <Row
        label="UI file kinds"
        description={`The kinds of file whose change counts as a UI change, by extension. Left empty it is ${DEFAULT_UI_KINDS.join(", ")}.`}
      >
        <input
          value={kindsText}
          spellCheck={false}
          aria-label="UI file kinds"
          placeholder={uiFileKinds({}).join(", ")}
          onChange={(event) => setKindsText(event.target.value)}
          onBlur={() => change((current) => ({ ...current, uiKinds: parseKinds(kindsText) }))}
          className="h-7 w-72 max-w-full rounded-md border border-content/10 bg-content/5 px-2 text-[12px] text-content outline-none focus:border-accent/60"
        />
      </Row>
      <Row
        label="Dev server address"
        description="Only if this project's dev server is not on localhost (for example a Docker or LAN address). Also the one address where agents may run browser.eval scripts besides localhost."
      >
        <input
          value={devUrl}
          spellCheck={false}
          aria-label="Dev server address"
          placeholder="http://dev-box.example:5173"
          onChange={(event) => setDevUrl(event.target.value)}
          onBlur={() => change((current) => ({ ...current, devUrl: devUrl.trim() }))}
          className="h-7 w-72 max-w-full rounded-md border border-content/10 bg-content/5 px-2 text-[12px] text-content outline-none focus:border-accent/60"
        />
      </Row>
    </Card>
  );
}
