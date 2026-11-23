// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { orchEngine, type EngineModelRow, type EngineModelTable } from "../../orchestration/engine/orchEngine";
import { correctionOf, draftOf, readingLine, rowView, sortedRows, type CorrectionDraft } from "../model/modelTable";
import { INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../team/ui/parts";
import { Row } from "./settingsControls";

/*
 * Settings › Agents › Orchestrator › Model table (the owner, 2026-11-23): the engine's live table the orchestrator prices
 * every task from: each model's tier, benchmark index at each effort measured, price, the deprecated mark, and where each
 * value came from and when it was last confirmed; the bars each difficulty needs; how the free public sources were last
 * read; and a correction per row (the owner's values hold until cleared). The words are `model/modelTable.ts`'s; the table
 * is the engine's (`orchEngine.ts` modelTable). Rendered by `AgentsSettings.tsx`.
 */

/** One row, with its correction form when open. */
function ModelRow({ row, onSaved }: { row: EngineModelRow; onSaved(): void }) {
  const view = rowView(row);
  const [draft, setDraft] = useState<CorrectionDraft | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (body: Parameters<typeof orchEngine.correctModel>[0]) => {
    setBusy(true);
    setError("");
    try {
      await orchEngine.correctModel(body);
      setDraft(null);
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Row
      label={`${view.agent} · ${view.model}${view.deprecated ? " · deprecated" : ""}`}
      description={`${view.tier} · index ${view.index}${view.efforts ? ` (measured: ${view.efforts})` : ""} · ${view.price} per 1M tokens in / out · ${view.origin}${
        view.deprecated ? " · the benchmark marks it deprecated; it stays while its agent lists it" : ""
      }. ${view.source}.${error ? ` ${error}` : ""}`}
    >
      {draft ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const body = correctionOf(row, draft);
            if (typeof body === "string") setError(body);
            else void send(body);
          }}
        >
          {(
            [
              ["index", "Index"],
              ["priceIn", "$ in"],
              ["priceOut", "$ out"],
            ] as const
          ).map(([key, label]) => (
            <input
              key={key}
              aria-label={`${label} for ${view.model}`}
              placeholder={label}
              inputMode="decimal"
              value={draft[key]}
              onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
              className={`${INPUT} w-20`}
            />
          ))}
          <button type="submit" className={PRIMARY_BUTTON} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => setDraft(null)}>
            Cancel
          </button>
        </form>
      ) : (
        <>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => setDraft(draftOf(row))}>
            Correct
          </button>
          {row.owner ? (
            <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={() => void send({ agent: row.agent, model: row.model, clear: true })}>
              Use the sources'
            </button>
          ) : null}
        </>
      )}
    </Row>
  );
}

/** The model table rows of Settings › Agents › Orchestrator. */
export function ModelTableSettings() {
  const [table, setTable] = useState<EngineModelTable | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () =>
    orchEngine
      .modelTable()
      .then((next) => {
        setTable(next);
        setError("");
      })
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
  useEffect(() => {
    void load();
  }, []);
  if (!table)
    return <Row label="Model table" description={error || "Reading the engine's model table…"} />;
  const bars = table.bars;
  return (
    <>
      <Row
        label="Model table"
        description={`The orchestrator gives every task the cheapest model whose ${table.benchmark || "benchmark"} index meets its bar${
          bars ? ` (simple ${bars.simple}, standard ${bars.standard}, hard ${bars.hard})` : ""
        }, from any company, at the lowest effort that meets it. Scores and prices come from free public sources (${[table.benchmark, table.price_list]
          .filter(Boolean)
          .join(", ")}), no key. ${readingLine(table)}${error ? ` ${error}` : ""}`}
      >
        <button
          type="button"
          className={SECONDARY_BUTTON}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            orchEngine
              .refreshModels()
              .then(({ outcome, table: next }) => {
                setTable(next);
                setError(outcome.refreshed ? "" : `Not read: ${outcome.why ?? "unknown"}.`);
              })
              .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? "Reading…" : "Read now"}
        </button>
      </Row>
      {sortedRows(table.rows).map((row) => (
        <ModelRow key={`${row.agent}/${row.model}`} row={row} onSaved={() => void load()} />
      ))}
      {table.changes.length ? (
        <Row
          label="Recent changes"
          description={table.changes
            .slice(-8)
            .map((change) => change.line)
            .join(" · ")}
        />
      ) : null}
      {table.problems.length ? <Row label="Problems" description={table.problems.join(" · ")} /> : null}
    </>
  );
}
