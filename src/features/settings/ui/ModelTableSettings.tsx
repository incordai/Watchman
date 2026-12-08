// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { orchEngine, type EngineModelRow, type EngineModelTable } from "../../orchestration/engine/orchEngine";
import { correctionOf, draftOf, readingLine, rowView, sortedRows, type CorrectionDraft } from "../model/modelTable";
import { companiesOf, formatIndex, formatPrice, rowsOf } from "../model/modelCharts";
import { INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../team/ui/parts";
import { Group, InfoTooltip, Row, Segmented } from "./settingsControls";
import { ChartHeader, IndexChart, PriceChart } from "./ModelCharts";
import { ModelUserBenchmark } from "./ModelUserBenchmark";

/*
 * Settings › Agents › Models (the owner, 2026-11-23, redrawn 2026-11-27: "show all those figures as graphs instead of text
 * and number blobs"): the engine's live table the orchestrator prices every task from. A card with how and when the free
 * public sources were read and Read now, and the company filter that scopes everything under it; a price chart and a
 * benchmark index chart (`ModelCharts.tsx`); and the same figures as a table, where the owner corrects a row (the owner's
 * values hold until cleared). Explanations live in tooltips. The words are `model/modelTable.ts`'s, the charts' order
 * `model/modelCharts.ts`'s; the table is the engine's (`orchEngine.ts` modelTable). Rendered by `AgentsSettings.tsx`.
 */

const ABOUT =
  "Every task goes to the cheapest model that can do it, from any company. The engine keeps this table current from the benchmark and the agents' own model lists.";

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** How each source was last read, as a dot and a word per source: a status is never said by colour alone. */
function SourcesStatus({ table, note }: { table: EngineModelTable; note: string }) {
  if (table.refreshed_ms === null)
    return <span>Not read yet: the table holds the values Watchman ships.{note ? ` ${note}` : ""}</span>;
  const days = Math.floor((Date.now() - table.refreshed_ms) / 86_400_000);
  const when = days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>Read {when}</span>
      {table.sources.map((source) => (
        <span key={source.name} className="inline-flex items-center gap-1.5" title={source.ok ? source.url : (source.error ?? "not read")}>
          <span aria-hidden className={`size-1.5 rounded-full ${source.ok ? "bg-[#0aac23]" : "bg-[#dc3c3d]"}`} />
          {source.name}: {source.ok ? `${source.read} models` : "not read"}
        </span>
      ))}
      {note ? <span>{note}</span> : null}
    </span>
  );
}

function ModelCorrectionRow({
  row,
  modelLabel,
  draft,
  error,
  busy,
  onChangeDraft,
  onCancel,
  onError,
  onSubmit,
}: {
  row: EngineModelRow;
  modelLabel: string;
  draft: CorrectionDraft | null;
  error: string;
  busy: boolean;
  onChangeDraft: (next: CorrectionDraft) => void;
  onCancel: () => void;
  onError: (message: string) => void;
  onSubmit: (body: Parameters<typeof orchEngine.correctModel>[0]) => void;
}) {
  return (
    <tr className="border-b border-content/5 last:border-b-0">
      <td colSpan={5} className="px-4 pb-3 pt-1">
        {draft ? (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const body = correctionOf(row, draft);
              if (typeof body === "string") onError(body);
              else onSubmit(body);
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
                aria-label={`${label} for ${modelLabel}`}
                placeholder={label}
                inputMode="decimal"
                value={draft[key]}
                onChange={(event) => onChangeDraft({ ...draft, [key]: event.target.value })}
                className={`${INPUT} w-20`}
              />
            ))}
            <button type="submit" className={PRIMARY_BUTTON} disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </button>
            <button type="button" className={SECONDARY_BUTTON} onClick={onCancel}>
              Cancel
            </button>
          </form>
        ) : null}
        {error ? <p className="mt-1.5 text-[11px] text-content/60">{error}</p> : null}
      </td>
    </tr>
  );
}

/** One row of the figures table, with its correction form under it when open. */
function ModelTableRow({ row, onSaved }: { row: EngineModelRow; onSaved(): void }) {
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
    } catch (cause) {
      setError(reason(cause));
    } finally {
      setBusy(false);
    }
  };
  const cell = "px-2 py-2 text-right tabular-nums text-content/75";
  return (
    <>
      <tr className="border-b border-content/5 last:border-b-0" data-model={row.model}>
        <td className="max-w-0 py-2 pl-4 pr-2">
          <div className="flex min-w-0 items-center gap-1">
            <span className="truncate text-[12px] text-content" title={view.model}>
              {row.model}
            </span>
            <InfoTooltip
              text={`${view.agent} · ${view.model} · ${view.tier}${view.efforts ? ` · measured: ${view.efforts}` : ""} · ${view.origin}. ${view.source}.${
                view.deprecated ? " The benchmark marks it deprecated; it stays while its agent lists it." : ""
              }`}
            />
          </div>
          <div className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-content/45">
            <span className="truncate">{[view.agent, row.tier].filter(Boolean).join(" · ")}</span>
            {row.deprecated ? <span className="shrink-0 rounded border border-content/15 px-1">deprecated</span> : null}
            {row.owner ? <span className="shrink-0 rounded border border-accent/40 px-1 text-content/70">your values</span> : null}
          </div>
        </td>
        <td className={cell}>{row.index === null ? "–" : formatIndex(row.index)}</td>
        <td className={cell}>{row.price_in === null ? "–" : formatPrice(row.price_in)}</td>
        <td className={cell}>{row.price_out === null ? "–" : formatPrice(row.price_out)}</td>
        <td className="py-2 pl-2 pr-4 text-right">
          {draft ? null : (
            <div className="flex flex-wrap justify-end gap-1.5">
              <button type="button" className={SECONDARY_BUTTON} onClick={() => setDraft(draftOf(row))}>
                Correct
              </button>
              {row.owner ? (
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  disabled={busy}
                  onClick={() => void send({ agent: row.agent, model: row.model, clear: true })}
                >
                  Use the sources'
                </button>
              ) : null}
            </div>
          )}
        </td>
      </tr>
      {draft || error ? (
        <ModelCorrectionRow
          row={row}
          modelLabel={view.model}
          draft={draft}
          error={error}
          busy={busy}
          onChangeDraft={setDraft}
          onCancel={() => setDraft(null)}
          onError={setError}
          onSubmit={(body) => void send(body)}
        />
      ) : null}
    </>
  );
}

/** The figures behind the charts, one row per model, with the owner's correction. */
function ModelFigures({ rows, onSaved }: { rows: readonly EngineModelRow[]; onSaved(): void }) {
  const [expanded, setExpanded] = useState(false);
  const ordered = sortedRows(rows);
  const capped = !expanded && ordered.length > 30 ? ordered.slice(0, 30) : ordered;
  const head = "px-2 pb-1.5 text-right font-normal";
  return (
    <div data-chart="table">
      <ChartHeader
        title="Every model"
        about="The figures the charts draw, strongest tier first. Correct a row and your values hold until you choose the sources' again; empty clears a value."
        legend={
          ordered.length > 30 ? (
            <button type="button" className={SECONDARY_BUTTON} onClick={() => setExpanded((v) => !v)}>
              {expanded ? "Show top 30" : `Show all ${ordered.length}`}
            </button>
          ) : undefined
        }
      />
      <table className="w-full table-fixed border-collapse text-[12px]">
        <colgroup>
          <col />
          <col className="w-14" />
          <col className="w-16" />
          <col className="w-16" />
          <col className="w-[7.5rem]" />
        </colgroup>
        <thead className="text-[11px] text-content/45">
          <tr className="border-b border-content/10">
            <th className="pb-1.5 pl-4 pr-2 text-left font-normal">Model</th>
            <th className={head}>Index</th>
            <th className={head} title="Input price per 1M tokens">
              In
            </th>
            <th className={head} title="Output price per 1M tokens">
              Out
            </th>
            <th className="pb-1.5 pl-2 pr-4">
              <span className="sr-only">Correction</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {capped.map((row) => (
            <ModelTableRow key={`${row.agent}/${row.model}`} row={row} onSaved={onSaved} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Settings › Agents › Models: the model table as charts, with Read now, a company filter and the owner's corrections. */
export function ModelTableSettings() {
  const [table, setTable] = useState<EngineModelTable | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [company, setCompany] = useState("all");
  const [view, setView] = useState<"catalog" | "benchmark">("catalog");
  const load = () =>
    orchEngine
      .modelTable()
      .then((next) => {
        setTable(next);
        setError("");
      })
      .catch((cause) => setError(reason(cause)));
  useEffect(() => {
    void load();
  }, []);
  const readNow = () => {
    setBusy(true);
    orchEngine
      .refreshModels()
      .then(({ outcome, table: next }) => {
        setTable(next);
        setError(outcome.refreshed ? "" : `Not read: ${outcome.why ?? "unknown"}.`);
      })
      .catch((cause) => setError(reason(cause)))
      .finally(() => setBusy(false));
  };
  if (!table)
    return (
      <Group title="Model prices and scores" description={ABOUT}>
        <Row
          label="Model table"
          status={error ? `The engine's model table could not be read: ${error}` : "Reading the engine's model table…"}
        >
          {error ? (
            <button type="button" className={SECONDARY_BUTTON} onClick={() => void load()}>
              Try again
            </button>
          ) : null}
        </Row>
      </Group>
    );
  const bars = table.bars;
  const companies = companiesOf(table.rows);
  const shown = companies.some((entry) => entry.value === company) ? company : "all";
  const rows = rowsOf(table.rows, shown);
  return (
    <>
      <Group title="Model prices and scores" description={ABOUT}>
        <Row
          label="Model table"
          description={`The orchestrator gives every task the cheapest model whose ${table.benchmark || "benchmark"} index meets its bar${
            bars ? ` (simple ${bars.simple}, standard ${bars.standard}, hard ${bars.hard})` : ""
          }, from any company, at the lowest effort that meets it. Scores and prices come from free public sources (${[table.benchmark, table.price_list]
            .filter(Boolean)
            .join(", ")}), no key. ${readingLine(table)}`}
          status={<SourcesStatus table={table} note={error} />}
        >
          <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={readNow}>
            {busy ? "Reading…" : "Read now"}
          </button>
        </Row>
        <Row
          label="View"
          description="Switch between public prices/scores and a live benchmark running on your own tasks and local engines."
        >
          <Segmented
            label="Models view"
            value={view}
            options={[
              { value: "catalog", label: "Prices & scores" },
              { value: "benchmark", label: "Your task benchmark" },
            ]}
            onChange={(next) => setView(next as "catalog" | "benchmark")}
          />
        </Row>
        {view === "catalog" && companies.length > 1 ? (
          <Row label="Company" description="Shows one company's models in the charts and the table below.">
            <Segmented
              label="Company"
              value={shown}
              options={[{ value: "all", label: "All" }, ...companies]}
              onChange={setCompany}
            />
          </Row>
        ) : null}
      </Group>
      {view === "benchmark" ? (
        <ModelUserBenchmark rows={table.rows} />
      ) : table.rows.length ? (
        <div className={`pt-6 transition-opacity ${busy ? "opacity-60" : ""}`} aria-busy={busy || undefined}>
          <Group title="Price per 1M tokens">
            <PriceChart rows={rows} />
          </Group>
          <Group title="Benchmark index">
            <IndexChart rows={rows} bars={bars} benchmark={table.benchmark} />
          </Group>
          <Group title="Every model">
            <ModelFigures rows={rows} onSaved={() => void load()} />
          </Group>
        </div>
      ) : (
        <Group title="Models">
          <Row label="No models yet" status="The engine's table lists no model yet. It adds each model an agent lists; Read now reads the sources." />
        </Group>
      )}
    </>
  );
}
