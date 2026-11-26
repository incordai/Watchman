// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState } from "react";
import {
  formatUsagePercent,
  type ProviderRateLimits,
  type RateLimitProvider,
} from "../../features/providers/model/rateLimits";
import { creditsText, type ApiCredit, type IncordCredits } from "../../features/providers/model/incordCredits";
import { HARNESS_TITLE } from "../../features/sessions/model/session";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { Popover, type PopoverDismissReason } from "../../shared/ui/Popover";
import { MiniBar, UsageWindowCard, usageWindows } from "./UsageProviderChip";

/** One CLI an Incode session can run on, with the usage it spends. */
export type IncodeCliUsage = { provider: RateLimitProvider; limits: ProviderRateLimits };

/** The fullest window of every CLI shown: what the footer's one chip says. Pure. */
export function tightestUsage(clis: readonly IncodeCliUsage[]): { provider: RateLimitProvider; usedPercent: number } | null {
  let best: { provider: RateLimitProvider; usedPercent: number } | null = null;
  for (const { provider, limits } of clis) {
    for (const entry of usageWindows(limits)) {
      if (!best || entry.window.usedPercent > best.usedPercent) best = { provider, usedPercent: entry.window.usedPercent };
    }
  }
  return best;
}

/** A balance line: "$7.50", "no limit", "$3.20 this month", or "?" when it could not be read. Pure. */
export function apiCreditText(credit: ApiCredit): string {
  if (credit.error) return "?";
  if (credit.spent !== undefined) return credit.spent === null ? "?" : `${creditsText(credit.spent)} this month`;
  if (!credit.limited) return "no limit";
  return credit.left === null ? "?" : `${creditsText(credit.left)} left`;
}

/**
 * AN INCODE SESSION'S USAGE IN ONE PLACE (the owner, 2026-11-27: "in one line, one chip in the footer, and the popup
 * shows everything together: Claude and the others, not each service separately"). The footer shows Incode once,
 * with the fullest limit of the CLIs it can use; its popup lists every CLI's limits, then the Incord credits and each
 * API service's balance or spending, in one block.
 */
export function IncodeUsageChip({
  clis,
  credits,
  apiCredits,
  now,
}: {
  clis: readonly IncodeCliUsage[];
  credits: IncordCredits;
  apiCredits: readonly ApiCredit[];
  now: number;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const tightest = tightestUsage(clis);
  const dismiss = (reason: PopoverDismissReason) => {
    setOpen(false);
    if (reason === "escape") requestAnimationFrame(() => trigger.current?.focus());
  };
  const balances: { name: string; text: string; low: boolean; title?: string }[] = [
    ...(credits.status === "ok"
      ? [{ name: "Incord", text: creditsText(credits.usd), low: credits.usd <= 0 }]
      : credits.status === "no-key"
        ? [{ name: "Incord", text: "no key", low: false }]
        : []),
    ...apiCredits.map((credit) => ({
      name: credit.title.replace(/\s+API$/i, ""),
      text: apiCreditText(credit),
      low: credit.spent === undefined && credit.limited && credit.left !== null && credit.left <= 0,
      title: credit.error,
    })),
  ];
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="-mx-1 inline-flex h-5 min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-1 text-content/55 transition-[background-color,color,transform] duration-150 ease-out hover:bg-content/10 hover:text-content focus-visible:outline-2 focus-visible:outline-accent active:scale-[0.97]"
        aria-label="Incord Code usage details"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Every CLI's limits and the API balances this Incord Code session can use"
        onClick={() => setOpen((value) => !value)}
        data-incode-usage
      >
        <HarnessIcon harness="incode" className="size-3 shrink-0" />
        {tightest ? (
          <>
            <MiniBar usedPct={tightest.usedPercent} />
            <span className="tabular-nums">{formatUsagePercent(tightest.usedPercent)}</span>
          </>
        ) : (
          <span className="text-content/35">usage</span>
        )}
      </button>
      {open ? (
        <Popover
          anchor={trigger}
          side="top"
          align="start"
          gap={7}
          width={320}
          maxHeight={520}
          autoFocus
          onDismiss={dismiss}
          role="dialog"
          aria-label="Incord Code usage details"
          tabIndex={-1}
          className="overflow-y-auto p-2.5 text-content"
        >
          <div className="flex items-center gap-2.5 px-1 pb-2.5 pt-0.5">
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-content/[0.06] ring-1 ring-inset ring-content/[0.07]">
              <HarnessIcon harness="incode" className="size-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[13px] font-medium leading-4">Incord Code usage</h2>
              <p className="mt-0.5 text-[10px] leading-4 text-content/40">
                Every CLI and API this session can fall back to
              </p>
            </div>
          </div>
          <div className="flex flex-col gap-3">
            {clis.map(({ provider, limits }) => {
              const windows = usageWindows(limits);
              return (
                <section key={provider} aria-label={`${HARNESS_TITLE[provider]} usage`} data-incode-cli={provider}>
                  <h3 className="mb-1.5 flex items-center gap-1.5 px-1 text-[11px] font-medium text-content/65">
                    <HarnessIcon harness={provider} className="size-3" />
                    {HARNESS_TITLE[provider]}
                  </h3>
                  {windows.length > 0 ? (
                    <div className="flex flex-col gap-1.5">
                      {windows.map((entry) => (
                        <UsageWindowCard key={entry.key} kind={entry.key} window={entry.window} now={now} />
                      ))}
                    </div>
                  ) : (
                    <p className="px-1 text-[10px] text-content/40">
                      {limits.status === "unavailable" ? "Not connected" : limits.error || "No usage read yet"}
                    </p>
                  )}
                </section>
              );
            })}
            {balances.length > 0 ? (
              <section aria-label="API balances" data-incode-balances>
                <h3 className="mb-1.5 px-1 text-[11px] font-medium text-content/65">Balances</h3>
                <div className="flex flex-col gap-1 rounded-lg bg-content/[0.045] px-3 py-2 ring-1 ring-inset ring-content/[0.06]">
                  {balances.map((balance) => (
                    <div key={balance.name} className="flex items-baseline justify-between gap-3 text-[11px]" title={balance.title}>
                      <span className="text-content/55">{balance.name}</span>
                      <span className={`tabular-nums ${balance.low ? "text-red-400" : "text-content/80"}`}>{balance.text}</span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </Popover>
      ) : null}
    </>
  );
}
