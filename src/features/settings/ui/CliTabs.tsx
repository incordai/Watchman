// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, useSyncExternalStore } from "react";
import {
  getHarnessAvailabilitySnapshot,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { ApiCompanyIcon, HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  apiSourcesSnapshot,
  apiSourceTitle,
  isApiSource,
  subscribeApiSources,
  type ApiSource,
  type ApiSourceTab,
} from "../model/apiSources";
import { Row } from "./settingsControls";

/*
 * A TAB PER MODEL SOURCE, AS THE ORCHESTRATOR'S SETTINGS HAVE (the owner, 2026-11-20, standing for EVERY model
 * setting: each source keeps its own model and effort; with only Codex installed only Codex's CLI tab shows):
 *   - the agent CLIs installed here: Claude Code, Codex, Antigravity, GitHub Copilot, and Incode, our own;
 *   - Local, this machine's own model (Incord Mini today, more later): always shown, empty with no local model;
 *   - Manthan, our own model API router (Settings › Services): always shown, empty until its API is added.
 * The rows under the tabs set the shown source's choice. Used by the job models (`AgentModelsSettings.tsx`) and
 * Research (`ResearchSettings.tsx`); the orchestrator's lead switcher is the same control (`OrchestratorRolesSettings.tsx`).
 * The engine keeps the same sources (Inmem `settings::AgentModels`).
 */

/** The agent CLIs a job can run on, in the order the tabs show them; each shows only when installed. */
export const MODEL_CLIS: readonly HarnessId[] = ["claude", "codex", "antigravity", "copilot", "incode"];

/** This machine's own model: always a tab, empty when no local model is installed. */
export const LOCAL_TAB: HarnessId = "local";

/** Manthan, our own model API router: always a tab, empty until its API is added (`services.ts` `manthan`). */
export const MANTHAN_TAB = "manthan" as const;

/** One tab: an agent (a CLI or the local model), Manthan, or an API source run through Incode (`model/apiSources.ts`). */
export type ModelTab = HarnessId | typeof MANTHAN_TAB | ApiSourceTab;

/** The tab's name: an API source by its heading (`Z.ai API`). */
export function tabTitle(tab: ModelTab): string {
  if (tab === MANTHAN_TAB) return "Manthan";
  if (isApiSource(tab)) return apiSourceTitle(tab);
  return HARNESS_TITLE[tab];
}

/** What Manthan's tab says until its API is added. */
export const MANTHAN_PENDING = "Manthan, our own model API router: its models show here once its API is added.";

/**
 * The local model's effort levels, by how much it thinks (the owner, 2026-11-20: high is more tokens, medium is a
 * little thinking, low is no thinking).
 */
export const LOCAL_EFFORTS: { value: string; label: string }[] = [
  { value: "high", label: "High (more thinking)" },
  { value: "medium", label: "Medium (a little thinking)" },
  { value: "low", label: "Low (no thinking)" },
];

/**
 * The tabs: EVERY CLI of `among`, installed or not (the owner, 2026-11-20: "if a CLI is not installed it shows not
 * available in every CLI's model dropdown"), then Local and Manthan. Re-renders when a CLI is installed or removed.
 */
export function useInstalledClis(among: readonly HarnessId[] = MODEL_CLIS, withApis = false): ModelTab[] {
  useSyncExternalStore(subscribeHarnessAvailability, getHarnessAvailabilitySnapshot, getHarnessAvailabilitySnapshot);
  const apis = useSyncExternalStore(withApis ? subscribeApiSources : noSubscribe, apiSourcesSnapshot, apiSourcesSnapshot);
  return withApiTabs([...among, LOCAL_TAB], withApis ? apis : []);
}

const noSubscribe = () => () => undefined;

/**
 * The tabs with the API sources after the agents (the owner, 2026-11-26: Z.ai, OpenRouter, the Anthropic API beside the
 * CLIs, run through Incode), then Manthan: the API source titled Manthan stands in its place once its key is saved, else
 * the waiting Manthan tab. Pure.
 */
export function withApiTabs(agents: ModelTab[], apis: readonly ApiSource[]): ModelTab[] {
  const manthan = apis.find((s) => s.title.trim().toLowerCase() === MANTHAN_TAB);
  const others = apis.filter((s) => s !== manthan).map((s) => s.key);
  return [...agents, ...others, manthan ? manthan.key : MANTHAN_TAB];
}

/**
 * Whether a tab's models can be chosen now: its CLI is installed; Local only when the engine says it runs a local
 * model on this machine (the owner's 8 GB Mac, 2026-11-20: the Local tab listed Incord Mini, which a machine under
 * 10 GB never gets; a model that is not there is never named); Manthan not until its API is added.
 */
export function tabAvailable(tab: ModelTab): boolean {
  if (tab === MANTHAN_TAB) return false;
  // An API source is listed only once its key is saved and Incode can run it.
  if (isApiSource(tab)) return true;
  return isHarnessAvailable(tab);
}

/** What a tab whose models cannot be chosen says in place of them. */
export function notAvailable(tab: ModelTab): string {
  if (tab === LOCAL_TAB) return "This machine runs no local model, so none is available here.";
  return `${tabTitle(tab)} is not installed on this machine, so its models are not available. Install it to choose them.`;
}

/** The only option a model or effort dropdown offers for a CLI that is not installed. */
export const NOT_AVAILABLE_OPTIONS: { value: string; label: string }[] = [{ value: "default", label: "Not available (not installed)" }];

/**
 * The tab shown on the page `key`, kept on this machine; with none kept or it gone, the first installed CLI, else the
 * first tab.
 */
export function useShownCli(
  key: string,
  tabs: readonly ModelTab[],
  /** The tab to open on when the owner has opened none yet: the CLI every background job follows (`activeCli.ts`). */
  preferred: ModelTab | null = null,
): [ModelTab | null, (tab: ModelTab) => void] {
  const storageKey = `watchman.cliTab.${key}`;
  const [kept, setKept] = useState<string | null>(() => {
    try {
      return localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  });
  const shown =
    tabs.find((tab) => tab === kept) ??
    tabs.find((tab) => tab === preferred && tabAvailable(tab)) ??
    tabs.find((tab) => tab !== LOCAL_TAB && tab !== MANTHAN_TAB && tabAvailable(tab)) ??
    tabs[0] ??
    null;
  const show = (tab: ModelTab) => {
    setKept(tab);
    try {
      localStorage.setItem(storageKey, tab);
    } catch {
      // private mode: the tab is kept until the page closes
    }
  };
  return [shown, show];
}

/** The tab bar: one tab per source. */
export function CliTabsRow({
  id,
  label,
  description,
  clis,
  shown,
  onShow,
}: {
  id: string;
  label: string;
  description: string;
  clis: readonly ModelTab[];
  shown: ModelTab | null;
  onShow: (tab: ModelTab) => void;
}) {
  const anyCli = clis.some((tab) => tab !== LOCAL_TAB && tab !== MANTHAN_TAB && tabAvailable(tab));
  return (
    <>
      <Row
        id={id}
        label={label}
        description={
          anyCli ? description : `${description} No agent CLI is installed: install Claude Code, Codex, Antigravity, GitHub Copilot or Incode.`
        }
      >
        {null}
      </Row>
      {/* The tabs on a line of their own, each name on one line, wrapping to a second line only when the window is
          narrow (the owner, 2026-11-20: "keep the company name on one line, more space for the tabs"). A tab whose
          models cannot be chosen is marked not available. */}
      {shown ? (
        <div role="tablist" aria-label={label} className="flex flex-nowrap gap-1 overflow-x-auto px-1 pb-2 [scrollbar-width:none]">
          {clis.map((tab) => {
            const available = tab === MANTHAN_TAB || tabAvailable(tab);
            const title = tabTitle(tab);
            return (
              <button
                key={tab}
                id={`${id}-${tab}`}
                type="button"
                role="tab"
                aria-selected={tab === shown}
                aria-label={available ? title : `${title} (not available)`}
                title={available ? title : `${title} — not available`}
                onClick={() => onShow(tab)}
                className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-[12px] max-sm:px-2 ${
                  tab === shown
                    ? "border-content/25 bg-selection text-content max-sm:text-accent"
                    : "border-content/10 text-content/65 hover:bg-content/5 hover:text-content"
                } ${available ? "" : "opacity-55"}`}
              >
                {tab === MANTHAN_TAB || isApiSource(tab) ? (
                  <ApiCompanyIcon route={tab} className="size-3.5 shrink-0" />
                ) : (
                  <HarnessIcon harness={tab} className="size-3.5 shrink-0" />
                )}
                <span data-icon-tab-label className="max-sm:hidden">{title}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </>
  );
}
