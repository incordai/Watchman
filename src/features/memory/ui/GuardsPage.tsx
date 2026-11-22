// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Eye, X } from "../../../shared/ui/icons";
import {
  armGuardOnce,
  fetchGuardState,
  setAllGuardChecks,
  setAutopilot,
  setGuardCheck,
  type GuardCheck,
  type GuardState,
} from "../model/guardRules";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { MEMORY_ENGINE_ORIGIN } from "../model/memoryEngine";
import {
  Badge,
  FilterBox,
  ICON_BUTTON,
  LIST_FRAME,
  LIST_ROW,
  ListPageFrame,
  RefreshButton,
  sidePanelClass,
  TOOLBAR_BUTTON,
} from "./settingsList";
import { Switch } from "./Switch";

const effectOf = (check: GuardCheck) =>
  check.always
    ? "The terminal won't ask. It still goes to the Owner Console: your proxy answers it for a project it watches, otherwise you do."
    : "The agent is blocked: it must stop and ask you before running it.";

/**
 * The pre-tool guard: every risky action an agent attempts is checked before
 * it runs. Each check is strict (the agent must stop and ask) or allow-always.
 * Hard blocks — a recursive delete of a critical path, secret files,
 * `curl | bash` — are never listed and never bypassable.
 */
export function GuardsPage({ header }: { header?: ReactNode }) {
  const [state, setState] = useState<GuardState | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  // Only confirmations are said here; a failed change is said in an error card.
  const [message, setMessage] = useState<string | null>(null);
  const [viewKey, setViewKey] = useState<string | null>(null);

  const load = useCallback(
    () =>
      fetchGuardState()
        .then((next) => {
          setState(next);
          setFailed(false);
          clearError("memory:guards");
        })
        .catch((reason: unknown) => {
          setFailed(true);
          reportError(
            "memory:guards",
            "Couldn't read the guard checks",
            {
              say: "The guard checks could not be loaded. Check that Incord is running, then try again.",
              details: `Watchman reads them from Incord at ${MEMORY_ENGINE_ORIGIN} — is Incord running? (${reasonText(reason)})`,
            },
          );
        }),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      clearError("memory:guards-change");
      await load();
      setMessage(done);
    } catch (reason) {
      reportError("memory:guards-change", "Couldn't change the guard checks", {
        say: "The guard checks were not changed. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const toggle = (check: GuardCheck, always: boolean) =>
    void run(
      () => setGuardCheck(check.key, always),
      `${check.title}: ${always ? "allow-always" : "strict"}.`,
    );

  const checks = state?.checks ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q
      ? checks.filter((c) => `${c.title} ${c.desc} ${c.key}`.toLowerCase().includes(q))
      : checks;
  }, [checks, query]);
  const viewed = checks.find((c) => c.key === viewKey) ?? null;
  const allAllowed = checks.length > 0 && checks.every((c) => c.always);
  const anyAllowed = checks.some((c) => c.always);

  useEffect(() => {
    if (!viewed) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setViewKey(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [viewed]);

  return (
    <ListPageFrame
      container="guards"
      panel={
        viewed ? (
          <aside aria-label="Guard check" className={sidePanelClass("guards")}>
            <header className="flex shrink-0 items-start gap-2 px-4 pt-4 pb-2">
              <h2 className="min-w-0 flex-1 break-words text-[16px] font-semibold text-content">
                {viewed.title}
              </h2>
              <button
                type="button"
                aria-label="Close check view"
                title="Close (Escape)"
                onClick={() => setViewKey(null)}
                className={ICON_BUTTON}
              >
                <X className="size-3.5" strokeWidth={1.75} />
              </button>
            </header>
            <div className="space-y-4 px-4 pt-1 pb-4 text-[12px]">
              <p className="select-text font-mono text-[11px] text-content/50">{viewed.key}</p>
              <div className="flex items-center gap-2">
                {viewed.always ? (
                  <Badge tone="warn">Allow always</Badge>
                ) : (
                  <Badge tone="ok">Strict</Badge>
                )}
                <span className="mr-auto text-content/50">
                  {viewed.always ? "Runs without a terminal prompt" : "Must be confirmed"}
                </span>
                <Switch
                  label={`${viewed.title}: allow always`}
                  on={viewed.always}
                  tone="warn"
                  disabled={busy}
                  onChange={(always) => toggle(viewed, always)}
                />
              </div>
              <section>
                <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-content/45">
                  Guards
                </h3>
                <p className="select-text leading-relaxed text-content/80">{viewed.desc}</p>
              </section>
              <section>
                <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-content/45">
                  What the agent does now
                </h3>
                <p className="select-text leading-relaxed text-content/80">{effectOf(viewed)}</p>
              </section>
            </div>
          </aside>
        ) : null
      }
    >
      {header}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="shrink-0 text-[12px] text-content/40 tabular-nums">
            {state ? `${filtered.length} ${filtered.length === 1 ? "check" : "checks"}` : "…"}
          </span>
          <FilterBox value={query} onChange={setQuery} label="Filter guard checks" />
          <RefreshButton label="Reload guard checks" onClick={() => void load()} />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            className={TOOLBAR_BUTTON}
            disabled={busy || !anyAllowed}
            onClick={() => void run(() => setAllGuardChecks(false), "All strict.")}
          >
            Strict all
          </button>
          <button
            type="button"
            className={TOOLBAR_BUTTON}
            disabled={busy || allAllowed || !state}
            onClick={() => void run(() => setAllGuardChecks(true), "All allow-always.")}
          >
            Allow all
          </button>
          <button
            type="button"
            className={TOOLBAR_BUTTON}
            disabled={busy || !state}
            title="The next confirmable action passes once"
            onClick={() =>
              void run(() => armGuardOnce(), "Armed: the next confirmable action passes once.")
            }
          >
            {state?.onceArmed ? "Armed once" : "Allow next once"}
          </button>
        </div>
      </div>

      {message ? (
        <p role="status" className="pb-3 text-[12px] text-emerald-400">
          {message}
        </p>
      ) : null}

      {failed && !state ? (
        <p className="text-[12px] text-content/45">Not available</p>
      ) : !state ? (
        <p className="text-[12px] text-content/45">Loading guard checks…</p>
      ) : (
        <>
          <div className={`mb-3 ${LIST_FRAME}`}>
            <div className={LIST_ROW}>
              <div className="flex items-center gap-2">
                <span className="mr-auto min-w-0 truncate text-[12px] text-content">Autopilot</span>
                {state.autopilot ? <Badge tone="accent">On</Badge> : <Badge>Off</Badge>}
                <Switch
                  label="Autopilot"
                  on={state.autopilot}
                  disabled={busy}
                  onChange={(on) =>
                    void run(() => setAutopilot(on), `Autopilot ${on ? "on" : "off"}.`)
                  }
                />
              </div>
              <p className="mt-0.5 text-[12px] text-content/55">
                {state.autopilot
                  ? "Routine, checked-safe calls run without asking you. Risky decisions still go to your phone; hard blocks still block."
                  : "You confirm routine calls in the terminal yourself. Turn on so only the important decisions reach you."}
              </p>
            </div>
          </div>

          <div className={LIST_FRAME}>
            {filtered.length === 0 ? (
              <p className="px-3 py-3 text-[12px] text-content/45">
                {checks.length === 0 ? "No guard checks reported." : "No matching checks"}
              </p>
            ) : (
              filtered.map((check) => (
                <div
                  key={check.key}
                  className={`${LIST_ROW} ${viewKey === check.key ? "bg-content/5" : ""}`}
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      title={`View ${check.title}`}
                      aria-expanded={viewKey === check.key}
                      onClick={() => setViewKey(check.key)}
                      className="mr-auto min-w-0 truncate rounded text-left text-[12px] text-content hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      {check.title}
                    </button>
                    {check.always ? (
                      <Badge tone="warn">Allow always</Badge>
                    ) : (
                      <Badge tone="ok">Strict</Badge>
                    )}
                    <Switch
                      label={`${check.title}: allow always`}
                      on={check.always}
                      tone="warn"
                      disabled={busy}
                      onChange={(always) => toggle(check, always)}
                    />
                  </div>
                  <p className="mt-0.5 truncate text-[12px] text-content/55" title={check.desc}>
                    {check.desc}
                  </p>
                  <div className="mt-0.5 flex items-center gap-1">
                    <p className="min-w-0 flex-1 truncate text-[11px] text-content/35" title={effectOf(check)}>
                      {effectOf(check)}
                    </p>
                    <button
                      type="button"
                      aria-label={`View ${check.title}`}
                      title="View check"
                      onClick={() => setViewKey(check.key)}
                      className="grid size-5 shrink-0 place-items-center rounded text-content/40 hover:bg-content/10 hover:text-content"
                    >
                      <Eye className="size-3" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <p className="pt-3 text-[12px] text-content/40">
            Hard blocks (recursive delete of a critical path, secret files,{" "}
            <span className="font-mono">curl | bash</span>) are never listed and never
            bypassable.
            {state.dir ? (
              <>
                {" "}Flags live in <span className="select-text font-mono">{state.dir}</span>; the CLI is{" "}
                <span className="font-mono">inmem guard allow|block|once|status</span>.
              </>
            ) : null}
          </p>
        </>
      )}
    </ListPageFrame>
  );
}
