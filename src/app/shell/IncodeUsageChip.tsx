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
import { ApiCompanyIcon, apiRouteOf, HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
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

/** A balance line: "$7.50 left", "no limit", "API active", "$3.20 this month", or "?" when it could not be read. Pure. */
export function apiCreditText(credit: ApiCredit): string {
  if (credit.error) return "?";
  if (credit.spent !== undefined) return credit.spent === null ? "?" : `${creditsText(credit.spent)} this month`;
  if (credit.connected && credit.left === null && !credit.limited) return "API key active";
  if (!credit.limited) return "no limit";
  return credit.left === null ? "?" : `${creditsText(credit.left)} left`;
}

/**
 * AN INCODE SESSION'S USAGE IN ONE PLACE (the owner, 2026-11-27: "in one line, one chip in the footer, and the popup
 * shows everything together: Claude and the others, not each service separately"). The footer shows Incode once,
 * with the active API provider's balance or the fullest CLI limit; its popup lists every connected API provider's
 * balance/spend box and every CLI's limits in one block.
 */
export function IncodeUsageChip({
  clis,
  credits,
  apiCredits,
  activeModel,
  now,
}: {
  clis: readonly IncodeCliUsage[];
  credits: IncordCredits;
  apiCredits: readonly ApiCredit[];
  activeModel?: string;
  now: number;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const tightest = tightestUsage(clis);
  const activeRoute = apiRouteOf(activeModel);
  const activeApi = activeRoute
    ? apiCredits.find((c) => c.route?.toLowerCase() === activeRoute || c.title.toLowerCase().startsWith(activeRoute))
    : undefined;
  const firstPricedApi =
    activeApi ??
    apiCredits.find((c) => c.left !== null || (c.spent !== undefined && c.spent !== null)) ??
    apiCredits[0];
  const dismiss = (reason: PopoverDismissReason) => {
    setOpen(false);
    if (reason === "escape") requestAnimationFrame(() => trigger.current?.focus());
  };
  const balances: { name: string; route?: string; text: string; low: boolean; title?: string }[] = [
    ...(credits.status === "ok"
      ? [{ name: "Incord", route: "incord", text: creditsText(credits.usd), low: credits.usd <= 0 }]
      : credits.status === "no-key"
        ? [{ name: "Incord", route: "incord", text: "no key", low: false }]
        : []),
    ...apiCredits.map((credit) => ({
      name: credit.title.replace(/\s+API$/i, ""),
      route: credit.route,
      text: apiCreditText(credit),
      low: credit.spent === undefined && credit.limited && credit.left !== null && credit.left <= 0,
      title: credit.error,
    })),
  ];
  const chipApiSummary = firstPricedApi
    ? firstPricedApi.spent !== undefined && firstPricedApi.spent !== null
      ? creditsText(firstPricedApi.spent)
      : firstPricedApi.left !== null
        ? creditsText(firstPricedApi.left)
        : firstPricedApi.title.replace(/\s+API$/i, "")
    : null;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="-mx-1 inline-flex h-5 min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-1 text-content/55 transition-[background-color,color,transform] duration-150 ease-out hover:bg-content/10 hover:text-content focus-visible:outline-2 focus-visible:outline-accent active:scale-[0.97]"
        aria-label="Incode usage details"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Every API provider balance and CLI limit this Incode session can use"
        onClick={() => setOpen((value) => !value)}
        data-incode-usage
      >
        {activeRoute ? (
          <ApiCompanyIcon route={activeRoute} className="size-3 shrink-0" />
        ) : (
          <HarnessIcon harness="incode" className="size-3 shrink-0" />
        )}
        {activeRoute && chipApiSummary ? (
          <span className="tabular-nums">{chipApiSummary}</span>
        ) : tightest ? (
          <>
            <MiniBar usedPct={tightest.usedPercent} />
            <span className="tabular-nums">{formatUsagePercent(tightest.usedPercent)}</span>
          </>
        ) : chipApiSummary ? (
          <span className="tabular-nums">{chipApiSummary}</span>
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
          aria-label="Incode usage details"
          tabIndex={-1}
          className="overflow-y-auto p-2.5 text-content"
        >
          <div className="flex items-center gap-2.5 px-1 pb-2.5 pt-0.5">
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-content/[0.06] ring-1 ring-inset ring-content/[0.07]">
              <HarnessIcon harness="incode" className="size-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[13px] font-medium leading-4">Incode usage</h2>
              <p className="mt-0.5 text-[10px] leading-4 text-content/40">
                Every API provider and CLI this session can use
              </p>
            </div>
          </div>
          <div className="flex flex-col gap-3">
            {balances.length > 0 ? (
              <section aria-label="API balances" data-incode-balances>
                <h3 className="mb-1.5 px-1 text-[11px] font-medium text-content/65">API providers</h3>
                <div className="flex flex-col gap-1.5">
                  {balances.map((balance) => (
                    <div
                      key={balance.name}
                      className="flex items-center justify-between gap-3 rounded-lg bg-content/[0.045] px-2.5 py-1.5 text-[11px] ring-1 ring-inset ring-content/[0.06]"
                      title={balance.title}
                    >
                      <span className="flex min-w-0 items-center gap-1.5 text-content/75">
                        {balance.route ? (
                          <ApiCompanyIcon route={balance.route} className="size-3.5 shrink-0" />
                        ) : null}
                        <span className="truncate">{balance.name}</span>
                      </span>
                      <span className={`shrink-0 tabular-nums ${balance.low ? "text-red-400" : "text-content/80"}`}>
                        {balance.text}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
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
          </div>
        </Popover>
      ) : null}
    </>
  );
}
