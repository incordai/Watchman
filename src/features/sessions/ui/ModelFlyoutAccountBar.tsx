// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
import { Check } from "../../../shared/ui/icons";
import {
  providerAccounts,
  subscribeProviderAccounts,
  type ProviderAccount,
  type ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import {
  clampUsedPercent,
  formatUsagePercent,
  rateLimitsForModel,
  type ProviderRateLimits,
  type RateLimitWindow,
} from "../../providers/model/rateLimits";
import {
  getAllRateLimits,
  getCachedRateLimits,
  loadRateLimits,
  subscribeRateLimits,
} from "../../providers/model/rateLimitsCache";
import { accountHeadroom } from "../../providers/model/accountUsage";
import { meterWindows } from "../../providers/ui/ProviderAccountUsage";
import { useShowRemainingUsage } from "../../settings/model/displayPrefs";
import { HARNESS_TITLE } from "../model/session";

export type ModelFlyoutAccountBarProps = {
  provider: ProviderAccountProvider;
  activeAccountId: string;
  activeModel?: string;
  onSelectAccount: (accountId: string) => void;
};

type MiniBarEntry = {
  key: "5h" | "7d" | "30d";
  label: string;
  window: RateLimitWindow;
};

function compactWindows(limits: ProviderRateLimits): MiniBarEntry[] {
  return meterWindows(limits).map((entry) => {
    const key =
      entry.title === "5h" ? "5h" : entry.title === "Weekly" ? "7d" : "30d";
    return { key, label: key, window: entry.window };
  });
}

function miniBarTone(remaining: number): { bar: string; text: string } {
  if (remaining <= 0) return { bar: "bg-red-400", text: "text-red-400" };
  if (remaining <= 20) return { bar: "bg-amber-400", text: "text-amber-400" };
  return { bar: "bg-emerald-400", text: "text-content/60" };
}

function accountDotTone(limits: ProviderRateLimits, now: number): string {
  if (limits.billing === "apiKey") return "bg-emerald-400";
  const headroom = accountHeadroom(limits, now);
  if (headroom == null) {
    return limits.status === "idle" || limits.status === "fetching"
      ? "animate-pulse bg-content/25"
      : "bg-content/25";
  }
  if (headroom <= 0) return "bg-red-400";
  if (headroom <= 20) return "bg-amber-400";
  return "bg-emerald-400";
}

function MiniUsageBar({
  entry,
  now,
  showRemaining,
}: {
  entry: MiniBarEntry;
  now: number;
  showRemaining: boolean;
}) {
  const expired = entry.window.resetsAt != null && entry.window.resetsAt <= now;
  const used = expired ? 0 : clampUsedPercent(entry.window.usedPercent);
  const remaining = 100 - used;
  const shown = showRemaining ? remaining : used;
  const tone = miniBarTone(remaining);
  return (
    <span
      data-usage-window={entry.key}
      className="inline-flex shrink-0 items-center gap-1 text-[10px] leading-none"
      title={`${entry.label}: ${formatUsagePercent(used)} used (${formatUsagePercent(remaining)} remaining)`}
    >
      <span className="text-content/40">{entry.label}</span>
      <span
        role="progressbar"
        aria-label={`${entry.label} limit ${showRemaining ? "remaining" : "used"}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(shown)}
        className="h-1 w-7 overflow-hidden rounded-full bg-content/10"
      >
        <span
          className={`block h-full rounded-full ${tone.bar}`}
          style={{ width: `${shown}%` }}
        />
      </span>
      <span className={`w-6 text-right tabular-nums ${tone.text}`}>
        {formatUsagePercent(shown)}
      </span>
    </span>
  );
}

function AccountUsageSummary({
  limits,
  now,
  showRemaining,
}: {
  limits: ProviderRateLimits;
  now: number;
  showRemaining: boolean;
}) {
  if (limits.billing === "apiKey") {
    return (
      <span
        data-account-api-key
        className="shrink-0 rounded bg-emerald-400/15 px-1.5 py-0.5 text-[9px] font-medium text-emerald-400"
      >
        API key
      </span>
    );
  }
  const windows = compactWindows(limits);
  if (windows.length > 0) {
    return (
      <span className="flex shrink-0 items-center gap-2">
        {windows.map((entry) => (
          <MiniUsageBar
            key={entry.key}
            entry={entry}
            now={now}
            showRemaining={showRemaining}
          />
        ))}
      </span>
    );
  }
  if (limits.status === "idle" || limits.status === "fetching") {
    return (
      <span
        data-account-loading
        className="shrink-0 text-[10px] text-content/35"
      >
        …
      </span>
    );
  }
  if (limits.status === "unavailable") {
    return (
      <span
        data-account-unavailable
        className="shrink-0 text-[10px] text-content/35"
      >
        Sign in
      </span>
    );
  }
  return (
    <span className="shrink-0 text-[10px] text-content/35">Unavailable</span>
  );
}

function AccountBarRow({
  account,
  selected,
  limits,
  now,
  showRemaining,
  onSelect,
}: {
  account: ProviderAccount;
  selected: boolean;
  limits: ProviderRateLimits;
  now: number;
  showRemaining: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-account-id={account.id}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onSelect}
      className={`flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-[11px] transition-colors ${
        selected
          ? "bg-selection-strong text-content"
          : "text-content/70 hover:bg-content/8 hover:text-content"
      }`}
    >
      {selected ? (
        <Check
          className="size-3 shrink-0 text-accent"
          strokeWidth={2}
          aria-hidden
        />
      ) : (
        <span
          className={`mx-0.5 size-1.5 shrink-0 rounded-full ${accountDotTone(limits, now)}`}
          aria-hidden
        />
      )}
      <span className="min-w-0 flex-1 truncate font-medium">
        {account.label}
      </span>
      <AccountUsageSummary
        limits={limits}
        now={now}
        showRemaining={showRemaining}
      />
    </button>
  );
}

/**
 * Compact per-provider account switcher rendered inside `ModelFlyout` for
 * multi-account providers (`claude`, `codex`, `antigravity`). Shows live 5h
 * and/or 7d usage bars (rendering only the windows that exist) and lets the
 * user switch accounts for the current task without leaving the picker.
 */
export function ModelFlyoutAccountBar({
  provider,
  activeAccountId,
  activeModel,
  onSelectAccount,
}: ModelFlyoutAccountBarProps) {
  const [accountsVersion, setAccountsVersion] = useState(0);
  useEffect(
    () => subscribeProviderAccounts(() => setAccountsVersion((v) => v + 1)),
    [],
  );
  const usage = useSyncExternalStore(
    subscribeRateLimits,
    getAllRateLimits,
    getAllRateLimits,
  );
  const showRemaining = useShowRemainingUsage();

  void accountsVersion;
  const accounts = providerAccounts(provider);
  const accountIdsKey = accounts.map((a) => a.id).join("\0");

  useEffect(() => {
    const ids = accountIdsKey ? accountIdsKey.split("\0") : [];
    for (const id of ids) {
      const cached = getCachedRateLimits(provider, id);
      if (cached.status === "idle") {
        void loadRateLimits(provider, id);
      }
    }
  }, [provider, accountIdsKey]);

  const now = Date.now();
  return (
    <div
      role="radiogroup"
      aria-label={`${HARNESS_TITLE[provider]} accounts`}
      data-model-account-bar={provider}
      className="flex max-h-28 shrink-0 flex-col gap-0.5 overflow-y-auto overscroll-none border-b border-stroke px-1.5 py-1.5"
    >
      {accounts.map((account) => {
        const raw =
          usage[`${provider}:${account.id}`] ??
          getCachedRateLimits(provider, account.id);
        const limits =
          provider === "antigravity"
            ? rateLimitsForModel(raw, activeModel)
            : raw;
        return (
          <AccountBarRow
            key={account.id}
            account={account}
            selected={account.id === activeAccountId}
            limits={limits}
            now={now}
            showRemaining={showRemaining}
            onSelect={() => onSelectAccount(account.id)}
          />
        );
      })}
    </div>
  );
}
