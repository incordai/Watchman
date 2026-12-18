// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState } from "react";
import {
  anythingUnderWay,
  localModelRows,
  restartText,
  type EngineLocalModels,
  type LocalChoices,
  type LocalModelRow,
  type RowPart,
  type SwitchModel,
  type RowState,
} from "../model/localModels";
import {
  chooseLocalModel,
  fetchLocalModels,
  localChoices,
  replanModels,
  restartEngine,
} from "../model/localModelsApi";
import { Group, Row, Segmented } from "./settingsControls";
import { OfflineBadge } from "../../../shared/ui/OfflineBadge";
import { isOfflineError, useReportInlineError } from "../../notifications/model/networkStatus";

/** How often the status is asked again while a model downloads or the engine restarts. */
const POLL_MS = 3000;
/** A restart that has not shown a started engine by now is no longer waited for. */
const RESTART_WAIT_MS = 60_000;

const problemText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/**
 * What the page holds and does: the engine's status (asked again every few
 * seconds while anything downloads), what the settings file chooses, and the
 * three actions. A choice is saved by Watchman (`localModelsApi.ts`
 * `chooseLocalModel`, which rewrites the settings file and the engine's setup
 * file) and then the engine is asked to read it (`replanModels`). Used by
 * `LocalModelsSettings`.
 */
function useLocalModels() {
  const [engine, setEngine] = useState<EngineLocalModels | null>(null);
  const [local, setLocal] = useState<LocalChoices | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const restartingRef = useRef(false);

  const finishRestart = useCallback(() => {
    restartingRef.current = false;
    setRestarting(false);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const status = await fetchLocalModels();
      setEngine(status);
      setProblem(null);
      if (restartingRef.current && !status.restartNeeded) finishRestart();
    } catch (reason) {
      // An engine that is starting again does not answer; that is not worth a message.
      if (!restartingRef.current) setProblem(`The engine did not answer: ${problemText(reason)}`);
    }
  }, [finishRestart]);

  useEffect(() => {
    let live = true;
    localChoices().then(
      (choices) => {
        if (live) setLocal(choices);
      },
      () => undefined,
    );
    void refresh();
    return () => {
      live = false;
    };
  }, [refresh]);

  const polling = anythingUnderWay(engine) || restarting;
  useEffect(() => {
    if (!polling) return;
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [polling, refresh]);

  useEffect(() => {
    if (!restarting) return;
    const timer = window.setTimeout(finishRestart, RESTART_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [restarting, finishRestart]);

  const choose = useCallback(async (model: SwitchModel, value: string) => {
    setBusy(true);
    setProblem(null);
    try {
      setLocal(await chooseLocalModel(model, value));
    } catch (reason) {
      setProblem(`The choice was not saved: ${problemText(reason)}`);
      setBusy(false);
      return;
    }
    try {
      const status = await replanModels();
      if (status) setEngine(status);
    } catch (reason) {
      setProblem(`Saved, but the engine could not be asked to use it now: ${problemText(reason)}`);
    }
    setBusy(false);
  }, []);

  const restart = useCallback(async () => {
    restartingRef.current = true;
    setRestarting(true);
    setProblem(null);
    try {
      await restartEngine();
    } catch (reason) {
      finishRestart();
      setProblem(`The engine was not restarted: ${problemText(reason)}`);
    }
  }, [finishRestart]);

  return { engine, local, problem, busy, restarting, choose, restart };
}

const STATE_TONE: Record<RowState["kind"], string> = {
  ready: "text-content/60",
  downloading: "text-content/60",
  installing: "text-content/60",
  queued: "text-content/60",
  waiting: "text-amber-400",
  failed: "text-red-400",
  absent: "text-content/45",
  unknown: "text-content/45",
};

/** One line of state, with a bar while a download has a size. */
function PartState({ part, name }: { part: RowPart; name: string }) {
  const { state } = part;
  return (
    <div className="flex w-56 max-w-full flex-col items-end gap-1.5 text-right">
      <span className={`text-[12px] ${STATE_TONE[state.kind]}`}>{state.text}</span>
      {state.percent !== null ? (
        <div
          className="h-1 w-full overflow-hidden rounded-full bg-content/10"
          role="progressbar"
          aria-label={`${name} download`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={state.percent}
        >
          <span
            className="block h-full rounded-full bg-content/60 transition-[width] duration-300"
            style={{ width: `${state.percent}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

function partDescription(part: RowPart): string {
  const offered =
    part.versions.length > 0 ? ` Offered: ${part.versions.map((version) => version.text).join("; ")}.` : "";
  return `Installed: ${part.installed}.${offered}`;
}

function ModelGroup({
  row,
  busy,
  onChoose,
}: {
  row: LocalModelRow;
  busy: boolean;
  onChoose: (model: SwitchModel, value: string) => void;
}) {
  const choice = row.choice;
  return (
    <Group id={`local-model-${row.id}`} title={row.name} description={row.purpose || undefined}>
      {choice ? (
        <Row label="Version" description={row.note ?? undefined}>
          <Segmented
            label={choice.label}
            value={choice.value}
            options={choice.options}
            disabled={busy}
            onChange={(value) => onChoose(choice.model, value)}
          />
        </Row>
      ) : null}
      {row.parts.map((part) => (
        <Row
          key={part.label ?? "model"}
          label={part.label ?? "Status"}
          description="Installed version and offered archive sizes."
          status={partDescription(part)}
        >
          <PartState part={part} name={part.label ? `${row.name} ${part.label}` : row.name} />
        </Row>
      ))}
    </Group>
  );
}

/**
 * Settings › Local models: every model the engine keeps on this computer, its
 * state and sizes, and the one switch there is (speech between Fast, Small and
 * both; the embedder and reranker and the Mini LLM ship at q4 only). Rows come
 * from `model/localModels.ts` `localModelRows`; rendered by
 * `SettingsView.tsx` for the "local-models" section.
 */
export function LocalModelsSettings() {
  const { engine, local, problem, busy, restarting, choose, restart } = useLocalModels();
  const rows = localModelRows(engine, local);
  const restartLine = restartText(rows);
  useReportInlineError("settings:local-models", "Local models issue", problem);

  return (
    <>
      {problem && isOfflineError(problem) ? (
        <div className="mb-3">
          <OfflineBadge compact />
        </div>
      ) : null}
      {restartLine ? (
        <Group title="Restart needed">
          <Row label={restartLine}>
            <button
              type="button"
              disabled={restarting}
              onClick={() => void restart()}
              className="rounded-md border border-content/10 px-2 py-1 text-[12px] text-content/70 hover:bg-content/10 hover:text-content disabled:cursor-not-allowed disabled:opacity-40"
            >
              {restarting ? "Restarting…" : "Restart the engine"}
            </button>
          </Row>
        </Group>
      ) : null}
      {rows.map((row) => (
        <ModelGroup key={row.id} row={row} busy={busy} onChoose={(model, value) => void choose(model, value)} />
      ))}
    </>
  );
}
