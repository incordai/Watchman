// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  API_KEY_BILLING_NOTE,
  clampUsedPercent,
  formatRateLimitWindowChipLabel,
  formatResetCountdown,
  formatResetDuration,
  formatUsagePercent,
  formatWindowLabel,
  rateLimitWindowTooltip,
  type ProviderRateLimits,
  type RateLimitGroup,
  type RateLimitResetCredit,
  type RateLimitWindow,
} from "../../features/providers/model/rateLimits";
import type { CodexRateLimitResetOutcome } from "../../features/providers/model/rateLimitsFetch";
import { mascotPath, projectMascot } from "../../features/projects/model/projectMascots";
import { projectKey, projectName } from "../../shared/lib/paths";
import { HARNESS_TITLE, type HarnessId } from "../../features/sessions/model/session";
import {
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupMascots,
  resolveTabGroupColor,
  resolveTabGroupMascot,
} from "../../features/workspace/model/tabGroups";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { ArrowLeft, Check, ChevronRight, Plus, RefreshCw } from "../../shared/ui/icons";
import { Popover, type PopoverDismissReason } from "../../shared/ui/Popover";
import {
  ProviderSignInPanel,
  type ProviderSignInState,
} from "../../features/sessions/ui/ProviderSignInPanel";
import {
  supportsProviderAccounts,
  type ProviderAccount,
} from "../../features/providers/model/providerAccounts";
import {
  accountStatus,
  accountUsageKey,
  bestAlternativeAccount,
  useProviderAccountUsage,
} from "../../features/providers/model/accountUsage";
import {
  AccountStatusLabel,
  barClass,
  meterWindows,
  UsageMeter,
} from "../../features/providers/ui/ProviderAccountUsage";
import {
  identityKey,
  identityOrganizationTag,
  useProviderAccountIdentities,
  type ProviderAccountIdentity,
} from "../../features/providers/model/providerAccountIdentity";
import { ProviderAccountSubtitle } from "../../features/providers/ui/ProviderAccountSubtitle";
import { useMaskEmails, useShowRemainingUsage } from "../../features/settings/model/displayPrefs";
import { PrivateText } from "../../shared/ui/PrivateText";

type UsageWindowEntry = {
  key: "session" | "weekly" | "monthly";
  window: RateLimitWindow;
};

type ResetActionState =
  "idle" | "confirming" | "using" | CodexRateLimitResetOutcome | "error";

type UsageProviderChipProps = {
  limits: ProviderRateLimits;
  now: number;
  presentation?: { harness: HarnessId; label: string; sourceLabel?: string };
  project?: string;
  accounts?: ProviderAccount[];
  accountId?: string;
  onSelectAccount?: (accountId: string) => void;
  onAddAccount?: (label: string) => Promise<ProviderAccount>;
  onManageAccounts?: () => void;
  onConsumeReset?: (creditId?: string) => Promise<CodexRateLimitResetOutcome>;
  onReconnect?: () => Promise<void>;
};

function isLimitsLoading(limits: ProviderRateLimits): boolean {
  return (
    limits.status === "idle" ||
    (limits.status === "fetching" &&
      !limits.session &&
      !limits.weekly &&
      !limits.monthly)
  );
}

function tightestUsageWindow(
  windows: UsageWindowEntry[],
): RateLimitWindow | null {
  return windows.reduce<RateLimitWindow | null>((best, entry) => {
    if (!best || entry.window.usedPercent > best.usedPercent) return entry.window;
    return best;
  }, null);
}

function chipTriggerTitle(
  tooltip: string,
  limits: ProviderRateLimits,
  disconnected: boolean,
  loading: boolean,
): string {
  if (tooltip) return tooltip;
  if (limits.error) return limits.error;
  if (disconnected) return "Not connected";
  return loading ? "Loading usage…" : "Usage details";
}

function resolveMascotAppearance(
  project: string | undefined,
  providerLabel: string,
): { mascotProject: string; mascotName: string | null; mascotColor: string } {
  const mascotProject = project ? projectName(project) : providerLabel;
  const appearanceKey = project ? projectKey(project) : mascotProject;
  return {
    mascotProject,
    mascotName: resolveTabGroupMascot(appearanceKey, loadTabGroupMascots()),
    mascotColor: resolveTabGroupColor(
      appearanceKey,
      loadTabGroupColors(),
      loadTabGroupCustomColors(),
      mascotProject,
    ),
  };
}

function UsageChipTriggerContent({
  limits,
  now,
  loading,
  disconnected,
  windows,
  tightest,
  accounts,
  activeAccount,
}: {
  limits: ProviderRateLimits;
  now: number;
  loading: boolean;
  disconnected: boolean;
  windows: UsageWindowEntry[];
  tightest: RateLimitWindow | null;
  accounts: ProviderAccount[];
  activeAccount: ProviderAccount | undefined;
}) {
  const maskEmails = useMaskEmails();
  if (loading) return <span className="animate-pulse text-content/35">···</span>;
  if (disconnected) return <span className="text-content/35">not connected</span>;
  if (windows.length === 0) {
    return <span className="text-content/35">{emptyUsageLabel(limits)}</span>;
  }
  return (
    <>
      {accounts.length > 1 && activeAccount ? (
        <span
          className={`max-w-24 truncate text-content/45 ${maskEmails ? "select-none blur-[5px]" : ""}`}
        >
          {activeAccount.label}
        </span>
      ) : null}
      {tightest ? <MiniBar usedPct={tightest.usedPercent} /> : null}
      <span className="flex min-w-0 items-center gap-1 tabular-nums">
        {windows.map((entry, index) => (
          <span key={entry.key} className="inline-flex items-center gap-1">
            {index > 0 ? <span className="text-content/25">·</span> : null}
            <span>
              {formatUsagePercent(entry.window.usedPercent)}{" "}
              {formatRateLimitWindowChipLabel(entry.window, now)}
            </span>
          </span>
        ))}
      </span>
    </>
  );
}

function UsageDetailsHeader({
  limits,
  now,
  iconHarness,
  providerLabel,
  sourceLabel,
  canManageAccounts,
  activeAccount,
  activeAccountLabel,
  activeIdentity,
  onOpenAccounts,
}: {
  limits: ProviderRateLimits;
  now: number;
  iconHarness: HarnessId;
  providerLabel: string;
  sourceLabel?: string;
  canManageAccounts: boolean;
  activeAccount: ProviderAccount | undefined;
  activeAccountLabel: string;
  activeIdentity: ProviderAccountIdentity | null;
  onOpenAccounts: () => void;
}) {
  return (
    <div className="flex items-start gap-2.5 px-1 pb-2.5 pt-0.5">
      <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-content/[0.06] ring-1 ring-inset ring-content/[0.07]">
        <HarnessIcon harness={iconHarness} className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-[13px] font-medium leading-4">
          {providerLabel} usage
        </h2>
        <p className="mt-0.5 text-[10px] leading-4 text-content/40">
          {updatedLabel(limits, now)}
        </p>
        {sourceLabel ? (
          <p className="mt-0.5 text-[10px] leading-4 text-content/55">
            {sourceLabel}
          </p>
        ) : null}
        {canManageAccounts ? (
          <div className="pointer-events-none relative mt-1 -ml-1 inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-[10px] text-content/55">
            {/* Keep account switching separate from email revelation. */}
            <button
              type="button"
              className="pointer-events-auto absolute inset-0 rounded hover:bg-content/10 focus-visible:outline-2 focus-visible:outline-accent"
              aria-label={`Switch ${providerLabel} account`}
              onClick={onOpenAccounts}
            />
            <PrivateText
              value={activeAccountLabel}
              label="account name"
              className="max-w-[60%] shrink-0"
            />
            <ProviderAccountSubtitle
              key={activeAccount && identityKey(activeAccount)}
              identity={activeIdentity}
              className="text-content/35"
            />
            <ChevronRight
              className="size-2.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden
            />
          </div>
        ) : null}
      </div>
      {limits.status === "fetching" ? (
        <span className="mt-0.5 inline-flex items-center gap-1 text-[10px] text-content/40">
          <RefreshCw
            className="size-2.5 animate-spin"
            strokeWidth={1.75}
            aria-hidden
          />
          Updating
        </span>
      ) : null}
    </div>
  );
}

type UsageDetailsPanelProps = {
  limits: ProviderRateLimits;
  now: number;
  loading: boolean;
  windows: UsageWindowEntry[];
  iconHarness: HarnessId;
  providerLabel: string;
  sourceLabel?: string;
  canManageAccounts: boolean;
  accountData: ReturnType<typeof useChipAccountsData>;
  mascot: { mascotProject: string; mascotName: string | null; mascotColor: string };
  actions: ReturnType<typeof useUsageChipPopoverActions>;
  canUseReset: boolean;
  onSelectAccount?: (accountId: string) => void;
  onClose: () => void;
};

function UsageDetailsPanel(props: UsageDetailsPanelProps) {
  const { limits, now, loading, windows, accountData, actions } = props;
  const suggestion = accountData.suggestion;
  return (
    <>
      <UsageDetailsHeader
        limits={limits}
        now={now}
        iconHarness={props.iconHarness}
        providerLabel={props.providerLabel}
        sourceLabel={props.sourceLabel}
        canManageAccounts={props.canManageAccounts}
        activeAccount={accountData.activeAccount}
        activeAccountLabel={accountData.activeAccountLabel}
        activeIdentity={accountData.activeIdentity}
        onOpenAccounts={() => actions.setAccountView("accounts")}
      />
      {limits.status === "error" && windows.length > 0 ? (
        <p className="mb-2 rounded-lg bg-amber-400/10 px-2.5 py-2 text-[10px] leading-4 text-amber-700 dark:text-amber-300">
          Couldn’t refresh. Showing the last available snapshot.
        </p>
      ) : null}
      {windows.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {windows.map((entry) => (
            <UsageWindowCard key={entry.key} kind={entry.key} window={entry.window} now={now} />
          ))}
        </div>
      ) : (
        <EmptyUsageState limits={limits} loading={loading} />
      )}
      {limits.groups && limits.groups.length > 1 ? <UsageGroups groups={limits.groups} now={now} /> : null}
      {suggestion && props.onSelectAccount ? (
        <SwitchSuggestion
          account={suggestion}
          limits={accountData.usageFor(suggestion)}
          exhausted={accountData.activeStatus.tone === "exhausted"}
          now={now}
          onSwitch={() => {
            props.onSelectAccount?.(suggestion.id);
            props.onClose();
          }}
        />
      ) : null}
      {limits.provider === "codex" ? (
        <BankedResets
          limits={limits}
          now={now}
          action={actions.resetAction}
          activeResetKey={actions.activeResetKey}
          error={actions.resetError}
          mascotProject={props.mascot.mascotProject}
          mascotName={props.mascot.mascotName}
          mascotColor={props.mascot.mascotColor}
          onConfirm={(creditId) => {
            actions.setActiveResetKey(creditId);
            actions.setResetAction("confirming");
          }}
          onCancel={() => {
            actions.setActiveResetKey(null);
            actions.setResetAction("idle");
          }}
          onUse={actions.useReset}
          canUse={props.canUseReset}
        />
      ) : null}
    </>
  );
}

function useUsageChipPopoverActions({
  open,
  onConsumeReset,
  onReconnect,
}: {
  open: boolean;
  onConsumeReset?: (creditId?: string) => Promise<CodexRateLimitResetOutcome>;
  onReconnect?: () => Promise<void>;
}) {
  const [accountView, setAccountView] = useState<"usage" | "accounts" | "add">(
    "usage",
  );
  const [resetAction, setResetAction] = useState<ResetActionState>("idle");
  const [activeResetKey, setActiveResetKey] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);
  const [reconnectState, setReconnectState] =
    useState<ProviderSignInState>("idle");
  const [reconnectError, setReconnectError] = useState<string | null>(null);

  useEffect(() => {
    if (open) return;
    setResetAction("idle");
    setActiveResetKey(null);
    setResetError(null);
    setReconnectState("idle");
    setReconnectError(null);
    setAccountView("usage");
  }, [open]);

  const useReset = async (
    credit: RateLimitResetCredit | undefined,
    rowKey: string,
  ) => {
    if (!onConsumeReset) return;
    setActiveResetKey(rowKey);
    setResetAction("using");
    setResetError(null);
    try {
      setResetAction(await onConsumeReset(credit?.id));
    } catch (error) {
      setResetError(
        error instanceof Error ? error.message : "Could not use this reset",
      );
      setResetAction("error");
    }
  };

  const reconnect = async () => {
    if (!onReconnect) return;
    setReconnectState("running");
    setReconnectError(null);
    try {
      await onReconnect();
      setReconnectState("complete");
    } catch (error) {
      setReconnectError(
        error instanceof Error ? error.message : "Could not complete sign-in",
      );
      setReconnectState("error");
    }
  };

  return {
    accountView,
    setAccountView,
    resetAction,
    setResetAction,
    activeResetKey,
    setActiveResetKey,
    resetError,
    reconnectState,
    reconnectError,
    useReset,
    reconnect,
  };
}

function useChipAccountsData({
  limits,
  now,
  open,
  reconnectState,
  accounts,
  accountId,
}: {
  limits: ProviderRateLimits;
  now: number;
  open: boolean;
  reconnectState: ProviderSignInState;
  accounts: ProviderAccount[];
  accountId?: string;
}) {
  const activeAccount = accounts.find((account) => account.id === accountId);
  const identities = useProviderAccountIdentities(
    accounts,
    `${open}:${limits.updatedAt}:${reconnectState}`,
  );
  const activeIdentity = activeAccount
    ? identities[identityKey(activeAccount)]
    : null;
  const accountProvider = supportsProviderAccounts(limits.provider)
    ? limits.provider
    : undefined;
  const otherAccounts = accounts.filter((account) => account.id !== accountId);
  const accountUsage = useProviderAccountUsage(
    accounts.map((account) => account.id).join("|"),
    {
      provider: accountProvider,
      enabled: open && Boolean(accountProvider) && otherAccounts.length > 0,
    },
  );
  // The footer's own snapshot is fresher for the active account.
  const usageFor = (account: ProviderAccount) =>
    account.id === accountId
      ? limits
      : accountUsage.usage[accountUsageKey(account)];
  const activeStatus = accountStatus(limits, now);
  const suggestion =
    activeStatus.tone === "exhausted" || activeStatus.tone === "low"
      ? bestAlternativeAccount(otherAccounts, usageFor, now)
      : null;
  return {
    activeAccount,
    activeAccountLabel: activeAccount?.label ?? "Removed account",
    identities,
    activeIdentity,
    usageFor,
    activeStatus,
    suggestion,
  };
}

export function UsageProviderChip(props: UsageProviderChipProps) {
  const { limits, now, accounts = [], accountId, presentation } = props;
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const actions = useUsageChipPopoverActions({
    open,
    onConsumeReset: props.onConsumeReset,
    onReconnect: props.onReconnect,
  });
  const loading = isLimitsLoading(limits);
  const disconnected = limits.status === "unavailable";
  const windows = usageWindows(limits);
  const loginView = Boolean(
    props.onReconnect &&
    windows.length === 0 &&
    (needsProviderLogin(limits) || actions.reconnectState !== "idle"),
  );
  const tooltip = windows.map((entry) => rateLimitWindowTooltip(entry.window, now)).join(" · ");
  const providerLabel = presentation?.label ?? HARNESS_TITLE[limits.provider];
  const iconHarness = presentation?.harness ?? limits.provider;
  const accountData = useChipAccountsData({
    limits,
    now,
    open,
    reconnectState: actions.reconnectState,
    accounts,
    accountId,
  });
  const mascot = resolveMascotAppearance(props.project, providerLabel);
  const dismiss = (reason: PopoverDismissReason) => {
    setOpen(false);
    if (reason === "escape") requestAnimationFrame(() => trigger.current?.focus());
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="-mx-1 inline-flex h-5 min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-1 text-content/55 transition-[background-color,color,transform] duration-150 ease-out hover:bg-content/10 hover:text-content focus-visible:outline-2 focus-visible:outline-accent active:scale-[0.97]"
        aria-label={`${providerLabel} usage details`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={chipTriggerTitle(tooltip, limits, disconnected, loading)}
        onClick={() => setOpen((value) => !value)}
      >
        <HarnessIcon harness={iconHarness} className="size-3 shrink-0" />
        <UsageChipTriggerContent
          limits={limits}
          now={now}
          loading={loading}
          disconnected={disconnected}
          windows={windows}
          tightest={tightestUsageWindow(windows)}
          accounts={accounts}
          activeAccount={accountData.activeAccount}
        />
      </button>
      {open ? (
        <Popover
          anchor={trigger}
          side="top"
          align="start"
          gap={7}
          width={actions.accountView === "accounts" ? 340 : 300}
          maxHeight={460}
          autoFocus
          onDismiss={dismiss}
          role="dialog"
          aria-label={`${providerLabel} usage details`}
          tabIndex={-1}
          className={`overflow-y-auto text-content ${actions.accountView === "usage" && loginView ? "" : "p-2.5"}`}
        >
          <UsageChipPopoverBody
            chipProps={props}
            accounts={accounts}
            loading={loading}
            windows={windows}
            loginView={loginView}
            iconHarness={iconHarness}
            providerLabel={providerLabel}
            accountData={accountData}
            mascot={mascot}
            actions={actions}
            onClose={() => setOpen(false)}
          />
        </Popover>
      ) : null}
    </>
  );
}

type UsageChipPopoverBodyProps = {
  chipProps: UsageProviderChipProps;
  accounts: ProviderAccount[];
  loading: boolean;
  windows: UsageWindowEntry[];
  loginView: boolean;
  iconHarness: HarnessId;
  providerLabel: string;
  accountData: ReturnType<typeof useChipAccountsData>;
  mascot: { mascotProject: string; mascotName: string | null; mascotColor: string };
  actions: ReturnType<typeof useUsageChipPopoverActions>;
  onClose: () => void;
};

function UsageChipPopoverBody(props: UsageChipPopoverBodyProps) {
  const { chipProps, accountData, actions, onClose } = props;
  const canManageAccounts = Boolean(chipProps.onSelectAccount && chipProps.onAddAccount);
  if (actions.accountView === "accounts") {
    return (
      <ProviderAccountPicker
        providerLabel={props.providerLabel}
        accounts={props.accounts}
        identities={accountData.identities}
        accountId={chipProps.accountId ?? ""}
        usageFor={accountData.usageFor}
        now={chipProps.now}
        onBack={() => actions.setAccountView("usage")}
        onAdd={() => actions.setAccountView("add")}
        onManage={
          chipProps.onManageAccounts
            ? () => {
                onClose();
                chipProps.onManageAccounts?.();
              }
            : undefined
        }
        onSelect={(nextAccountId) => {
          chipProps.onSelectAccount?.(nextAccountId);
          onClose();
        }}
      />
    );
  }
  if (actions.accountView === "add") {
    return (
      <AddProviderAccount
        providerLabel={props.providerLabel}
        onBack={() => actions.setAccountView("accounts")}
        onAdd={chipProps.onAddAccount}
        onComplete={onClose}
      />
    );
  }
  if (props.loginView) {
    return (
      <>
        {canManageAccounts ? (
          <AccountSwitchRow
            accountLabel={accountData.activeAccountLabel}
            onClick={() => actions.setAccountView("accounts")}
          />
        ) : null}
        <ProviderSignInPanel
          harness={chipProps.limits.provider}
          state={actions.reconnectState}
          error={actions.reconnectError}
          onSignIn={() => void actions.reconnect()}
        />
      </>
    );
  }
  return (
    <UsageDetailsPanel
      limits={chipProps.limits}
      now={chipProps.now}
      loading={props.loading}
      windows={props.windows}
      iconHarness={props.iconHarness}
      providerLabel={props.providerLabel}
      sourceLabel={chipProps.presentation?.sourceLabel}
      canManageAccounts={canManageAccounts}
      accountData={accountData}
      mascot={props.mascot}
      actions={actions}
      canUseReset={Boolean(chipProps.onConsumeReset)}
      onSelectAccount={chipProps.onSelectAccount}
      onClose={onClose}
    />
  );
}

function AccountSwitchRow({
  accountLabel,
  onClick,
}: {
  accountLabel: string;
  onClick: () => void;
}) {
  return (
    <div className="px-2.5 pt-2.5">
      <div className="pointer-events-none relative flex h-8 w-full items-center gap-2 rounded-lg bg-content/[0.045] px-2.5 text-left text-[11px] ring-1 ring-inset ring-content/[0.06]">
        <button
          type="button"
          className="pointer-events-auto absolute inset-0 rounded-lg hover:bg-content/[0.08] focus-visible:outline-2 focus-visible:outline-accent"
          aria-label={`Switch account from ${accountLabel}`}
          onClick={onClick}
        />
        <PrivateText
          value={accountLabel}
          label="account name"
          className="min-w-0 flex-1"
        />
        <span className="text-[10px] text-content/40">Switch</span>
        <ChevronRight
          className="size-3 shrink-0 text-content/35"
          strokeWidth={1.75}
          aria-hidden
        />
      </div>
    </div>
  );
}

function ProviderAccountRow({
  account,
  selected,
  identity,
  usage,
  statusId,
  now,
  onSelect,
}: {
  account: ProviderAccount;
  selected: boolean;
  identity: ProviderAccountIdentity | null;
  usage: ProviderRateLimits | undefined;
  statusId: string;
  now: number;
  onSelect: (accountId: string) => void;
}) {
  const orgTag = identityOrganizationTag(identity);
  const meters = meterWindows(usage);
  return (
    <div
      className={`pointer-events-none relative flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-[11px] ring-1 ring-inset transition-colors ${
        selected
          ? "bg-accent/10 text-content ring-accent/20"
          : "bg-content/[0.035] text-content/70 ring-content/[0.06]"
      }`}
    >
      {/* A sibling target keeps the email button out of the selection button. */}
      <button
        type="button"
        aria-pressed={selected}
        aria-label={account.label}
        aria-describedby={`${statusId}-${account.id}`}
        className="pointer-events-auto absolute inset-0 rounded-lg hover:bg-content/[0.04] focus-visible:outline-2 focus-visible:outline-accent"
        onClick={() => onSelect(account.id)}
      />
      <span className="min-w-0 flex-1 py-0.5">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <PrivateText
            value={account.label}
            label="account name"
            className="shrink-0"
          />
          <ProviderAccountSubtitle
            identity={identity}
            className="text-[10px] text-content/35"
          />
          {orgTag ? (
            <PrivateText
              value={orgTag}
              label="organization"
              className="max-w-[6rem] shrink-0 rounded bg-content/[0.07] px-1 text-[9px] leading-4 text-content/50"
            />
          ) : null}
        </span>
        <span className="mt-1 flex min-w-0 items-center gap-3 text-[10px]">
          <span
            id={`${statusId}-${account.id}`}
            // Without meters, a long "unknown" reason truncates.
            className={meters.length > 0 ? "shrink-0" : "min-w-0"}
          >
            <AccountStatusLabel
              status={accountStatus(usage, now)}
              className="min-w-0"
            />
          </span>
          {meters.length > 0 ? (
            <span className="flex min-w-0 flex-1 gap-2.5">
              {meters.map((entry) => (
                // Short "5h" / "wk" titles, as on the footer chip.
                <UsageMeter
                  key={entry.title}
                  title={formatWindowLabel(entry.window.windowMinutes)}
                  window={entry.window}
                  now={now}
                  className="min-w-0 flex-1"
                />
              ))}
            </span>
          ) : null}
        </span>
      </span>
      {selected ? (
        <Check
          className="size-3.5 shrink-0 text-accent"
          strokeWidth={1.9}
          aria-hidden
        />
      ) : null}
    </div>
  );
}

function ProviderAccountPicker({
  providerLabel,
  accounts,
  identities,
  accountId,
  usageFor,
  now,
  onBack,
  onAdd,
  onManage,
  onSelect,
}: {
  providerLabel: string;
  accounts: ProviderAccount[];
  identities: Record<string, ProviderAccountIdentity | null>;
  accountId: string;
  usageFor: (account: ProviderAccount) => ProviderRateLimits | undefined;
  now: number;
  onBack: () => void;
  onAdd: () => void;
  onManage?: () => void;
  onSelect: (accountId: string) => void;
}) {
  const statusId = useId();
  return (
    <div>
      <div className="flex h-7 items-center gap-1">
        <button
          type="button"
          className="grid size-6 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content"
          aria-label="Back to usage"
          onClick={onBack}
        >
          <ArrowLeft className="size-3.5" strokeWidth={1.75} aria-hidden />
        </button>
        <h2 className="text-[13px] font-medium">{providerLabel} accounts</h2>
      </div>
      <p className="mt-1 px-1 text-[10px] leading-4 text-content/40">
        Each conversation stays pinned to the account that started it.
      </p>
      <div
        className="mt-2 flex flex-col gap-1"
        role="group"
        aria-label={`${providerLabel} accounts`}
      >
        {accounts.map((account) => (
          <ProviderAccountRow
            key={account.id}
            account={account}
            selected={account.id === accountId}
            identity={identities[identityKey(account)]}
            usage={usageFor(account)}
            statusId={statusId}
            now={now}
            onSelect={onSelect}
          />
        ))}
      </div>
      <button
        type="button"
        className="mt-2 flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[11px] text-content/55 hover:bg-content/[0.07] hover:text-content"
        onClick={onAdd}
      >
        <Plus className="size-3.5" strokeWidth={1.75} aria-hidden />
        Add account
      </button>
      {onManage ? (
        <button
          type="button"
          className="mt-0.5 flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[11px] text-content/45 hover:bg-content/[0.07] hover:text-content"
          onClick={() => onManage()}
        >
          Manage accounts…
        </button>
      ) : null}
    </div>
  );
}

function SwitchSuggestion({
  account,
  limits,
  exhausted,
  now,
  onSwitch,
}: {
  account: ProviderAccount;
  limits: ProviderRateLimits | undefined;
  exhausted: boolean;
  now: number;
  onSwitch: () => void;
}) {
  return (
    <section className="mt-2 flex items-center gap-2.5 rounded-lg bg-content/[0.045] px-3 py-2.5 ring-1 ring-inset ring-content/[0.06]">
      <div className="min-w-0 flex-1">
        <p className="text-[10px] leading-4 text-content/45">
          {exhausted ? "Out of usage" : "Running low"} · switch to
        </p>
        <p className="mt-0.5 flex min-w-0 items-center gap-2 text-[11px]">
          <PrivateText
            value={account.label}
            label="account name"
            className="min-w-0 font-medium"
          />
          <AccountStatusLabel
            status={accountStatus(limits, now)}
            className="text-[10px]"
          />
        </p>
      </div>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        onClick={onSwitch}
      >
        Switch
      </button>
    </section>
  );
}

function AddProviderAccount({
  providerLabel,
  onBack,
  onAdd,
  onComplete,
}: {
  providerLabel: string;
  onBack: () => void;
  onAdd?: (label: string) => Promise<ProviderAccount>;
  onComplete: () => void;
}) {
  const [label, setLabel] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onAdd || !label.trim() || running) return;
    setRunning(true);
    setError(null);
    try {
      await onAdd(label);
      onComplete();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not add this account",
      );
      setRunning(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)}>
      <div className="flex h-7 items-center gap-1">
        <button
          type="button"
          className="grid size-6 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content disabled:opacity-40"
          aria-label="Back to accounts"
          disabled={running}
          onClick={onBack}
        >
          <ArrowLeft className="size-3.5" strokeWidth={1.75} aria-hidden />
        </button>
        <h2 className="text-[13px] font-medium">Add {providerLabel} account</h2>
      </div>
      <p className="mt-1 px-1 text-[10px] leading-4 text-content/40">
        Give this account a local name, then finish sign-in in your browser.
      </p>
      <label className="mt-3 block text-[10px] font-medium text-content/55">
        Account name
        <input
          autoFocus
          type="text"
          maxLength={48}
          value={label}
          disabled={running}
          placeholder="Work or Personal"
          className="mt-1.5 h-8 w-full rounded-lg border border-content/10 bg-content/[0.04] px-2.5 text-[11px] text-content outline-none placeholder:text-content/25 focus:border-accent/45 disabled:opacity-55"
          onChange={(event) => setLabel(event.target.value)}
        />
      </label>
      <button
        type="submit"
        className="btn btn-primary mt-3 w-full"
        disabled={running || !label.trim()}
      >
        {running ? (
          <RefreshCw className="size-3.5 animate-spin" aria-hidden />
        ) : null}
        {running ? "Waiting for browser…" : "Sign in and add account"}
      </button>
      {error ? (
        <p className="mt-2 text-[10px] leading-4 text-red-500" role="status">
          {error}
        </p>
      ) : null}
    </form>
  );
}

export function usageWindows(limits: ProviderRateLimits): UsageWindowEntry[] {
  return [
    limits.session
      ? ({ key: "session", window: limits.session } as const)
      : null,
    limits.weekly ? ({ key: "weekly", window: limits.weekly } as const) : null,
    limits.monthly
      ? ({ key: "monthly", window: limits.monthly } as const)
      : null,
  ].filter((entry): entry is UsageWindowEntry => entry != null);
}

/** Every separately metered model group (Antigravity's), each with its windows. */
function UsageGroups({
  groups,
  now,
}: {
  groups: RateLimitGroup[];
  now: number;
}) {
  return (
    <div className="mt-2.5 flex flex-col gap-2.5" data-usage-groups>
      {groups.map((group) => (
        <section key={group.label} aria-label={`${group.label} usage`}>
          <h3 className="mb-1.5 px-1 text-[10px] font-medium uppercase tracking-wide text-content/40">
            {group.label}
          </h3>
          <div className="flex flex-col gap-1.5">
            {group.session ? (
              <UsageWindowCard kind="session" window={group.session} now={now} />
            ) : null}
            {group.weekly ? (
              <UsageWindowCard kind="weekly" window={group.weekly} now={now} />
            ) : null}
          </div>
        </section>
      ))}
    </div>
  );
}

export function UsageWindowCard({
  kind,
  window,
  now,
}: {
  kind: UsageWindowEntry["key"];
  window: RateLimitWindow;
  now: number;
}) {
  const showRemaining = useShowRemainingUsage();
  const pct = clampUsedPercent(window.usedPercent);
  const remaining = 100 - pct;
  const shown = showRemaining ? remaining : pct;
  const title =
    kind === "session"
      ? "5-hour limit"
      : kind === "weekly"
        ? "Weekly limit"
        : kind === "monthly"
          ? "Monthly limit"
          : `${formatWindowLabel(window.windowMinutes)} limit`;
  return (
    <section className="rounded-lg bg-content/[0.045] px-3 py-2.5 ring-1 ring-inset ring-content/[0.06]">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[11px] font-medium text-content/65">{title}</h3>
        <span className="shrink-0 text-[11px] font-medium tabular-nums">
          {formatUsagePercent(pct)} used
        </span>
      </div>
      <div
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-content/10"
        role="progressbar"
        aria-label={`${title} ${showRemaining ? "remaining" : "used"}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(shown)}
      >
        <span
          className={`block h-full rounded-full ${barClass(pct)}`}
          style={{ width: `${shown}%` }}
        />
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-3 text-[10px] leading-4 text-content/40">
        <span className="tabular-nums">{Math.round(remaining)}% remaining</span>
        <span
          className="truncate text-right tabular-nums"
          title={
            window.resetsAt == null
              ? undefined
              : new Date(window.resetsAt).toLocaleString()
          }
        >
          {window.resetsAt == null
            ? `${formatWindowLabel(window.windowMinutes)} window`
            : formatResetCountdown(window.resetsAt - now)}
        </span>
      </div>
    </section>
  );
}

function BankedResets({
  limits,
  now,
  action,
  activeResetKey,
  error,
  mascotProject,
  mascotName,
  mascotColor,
  onConfirm,
  onCancel,
  onUse,
  canUse,
}: {
  limits: ProviderRateLimits;
  now: number;
  action: ResetActionState;
  activeResetKey: string | null;
  error: string | null;
  mascotProject: string;
  mascotName: string | null;
  mascotColor: string;
  onConfirm: (rowKey: string) => void;
  onCancel: () => void;
  onUse: (credit: RateLimitResetCredit | undefined, rowKey: string) => void;
  canUse: boolean;
}) {
  const count = limits.resetCredits?.availableCount ?? 0;
  if (count <= 0) return null;

  const detailedCredits = (limits.resetCredits?.credits ?? []).filter(
    (credit) => credit.status === "available" || credit.status === "unknown",
  );
  const unlistedCount = Math.max(0, count - detailedCredits.length);
  const rows: Array<RateLimitResetCredit | null> = [
    ...detailedCredits,
    ...Array.from({ length: unlistedCount }, () => null),
  ];
  return (
    <section className="mt-2.5 border-t border-content/[0.08] pt-2.5">
      <div className="relative min-h-[78px] overflow-hidden rounded-lg bg-content/[0.04] px-3 py-3 pr-[84px] ring-1 ring-inset ring-content/[0.06]">
        <div className="relative z-10 min-w-0">
          <div className="flex items-center gap-1.5">
            <h3 className="text-[11px] font-medium">Banked resets</h3>
            <span className="rounded-full bg-content/[0.07] px-1.5 py-px text-[9px] font-medium tabular-nums text-content/65 ring-1 ring-inset ring-content/[0.07]">
              {count}
            </span>
          </div>
          <p className="mt-0.5 text-[10px] leading-4 text-content/40">
            {count} {count === 1 ? "reset" : "resets"} available
          </p>
        </div>
        <BankedResetMascot
          project={mascotProject}
          name={mascotName}
          color={mascotColor}
        />
      </div>

      <div
        className="mt-2 max-h-56 overflow-y-auto overscroll-contain"
        aria-label="Available banked resets"
      >
        <div className="flex flex-col gap-1.5">
          {rows.map((credit, index) => {
            const rowKey = credit?.id ?? `unlisted-${index}`;
            const selected = activeResetKey === rowKey;
            return (
              <BankedResetRow
                key={rowKey}
                credit={credit}
                index={index}
                now={now}
                action={selected ? action : "idle"}
                error={selected ? error : null}
                disabled={action === "using" && !selected}
                canUse={canUse}
                onConfirm={() => onConfirm(rowKey)}
                onCancel={onCancel}
                onUse={() => onUse(credit ?? undefined, rowKey)}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}

function BankedResetMascot({
  project,
  name,
  color,
}: {
  project: string;
  name: string | null;
  color: string;
}) {
  const mascot = projectMascot(project, name);
  const spritePath = `${mascot.restPath}${mascotFacePlatePath(mascot.rest)}`;
  const maskId = `banked-reset-mascot-${useId().replace(/:/g, "")}`;
  return (
    <div
      className="reset-mascot-scene"
      data-reset-mascot-mood="happy"
      data-mascot-name={mascot.name}
      style={{ color }}
      aria-hidden
    >
      <span className="reset-mascot-glow" />
      <span className="reset-mascot-spark reset-mascot-spark-a" />
      <span className="reset-mascot-spark reset-mascot-spark-b" />
      <svg
        className="reset-mascot-sprite"
        viewBox="0 0 8 8"
        shapeRendering="crispEdges"
      >
        <defs>
          <mask
            id={maskId}
            maskUnits="userSpaceOnUse"
            x="0"
            y="0"
            width="8"
            height="8"
          >
            <rect width="8" height="8" fill="black" />
            <path d={spritePath} fill="white" />
            <g fill="black">
              <rect x="2" y="3" width="1" height="1" />
              <rect x="5" y="3" width="1" height="1" />
              <rect x="2" y="4" width="1" height="1" />
              <rect x="5" y="4" width="1" height="1" />
              <rect x="3" y="5" width="2" height="1" />
            </g>
          </mask>
        </defs>
        <path d={spritePath} fill="currentColor" mask={`url(#${maskId})`} />
      </svg>
    </div>
  );
}

/** Fill only the middle of each face row before cutting the mood back out. */
function mascotFacePlatePath(rows: readonly string[]): string {
  return mascotPath(
    rows.map((row, y) => {
      if (y < 2 || y > 5) return ".".repeat(row.length);
      const first = row.indexOf("#");
      const last = row.lastIndexOf("#");
      if (first < 0) return ".".repeat(row.length);
      return `${".".repeat(first)}${"#".repeat(last - first + 1)}${".".repeat(row.length - last - 1)}`;
    }),
  );
}

function resetExpiryLabel(
  credit: RateLimitResetCredit | null,
  now: number,
): string {
  if (credit?.expiresAt == null) return "Expiry not provided";
  if (credit.expiresAt <= now) return "Expires now";
  return `Expires in ${formatResetDuration(credit.expiresAt - now)}`;
}

function BankedResetActionControl({
  action,
  error,
  disabled,
  canUse,
  onConfirm,
}: {
  action: ResetActionState;
  error: string | null;
  disabled: boolean;
  canUse: boolean;
  onConfirm: () => void;
}) {
  if (action === "using") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-[10px] text-content/45">
        <RefreshCw className="size-3 animate-spin" strokeWidth={1.75} aria-hidden />
        Applying…
      </span>
    );
  }
  if (isResetOutcome(action) || action === "error") {
    return (
      <span
        className={`shrink-0 text-[10px] ${
          action === "reset"
            ? "text-emerald-700 dark:text-emerald-300"
            : "text-content/50"
        }`}
        role="status"
      >
        {action === "error" ? error : resetOutcomeLabel(action)}
      </span>
    );
  }
  if (!canUse || action === "confirming") return null;
  return (
    <button
      type="button"
      className="h-6 shrink-0 rounded-md bg-content/[0.07] px-2.5 text-[10px] font-medium text-content/70 ring-1 ring-inset ring-content/[0.08] transition-[background-color,color,transform] duration-150 ease-out hover:bg-content/[0.11] hover:text-content active:scale-[0.97] disabled:pointer-events-none disabled:opacity-35"
      disabled={disabled}
      onClick={onConfirm}
    >
      Use reset
    </button>
  );
}

function BankedResetRow({
  credit,
  index,
  now,
  action,
  error,
  disabled,
  canUse,
  onConfirm,
  onCancel,
  onUse,
}: {
  credit: RateLimitResetCredit | null;
  index: number;
  now: number;
  action: ResetActionState;
  error: string | null;
  disabled: boolean;
  canUse: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onUse: () => void;
}) {
  return (
    <article className="rounded-lg bg-content/[0.04] px-2.5 py-2 ring-1 ring-inset ring-content/[0.06]">
      <h4 className="text-[10px] font-medium leading-4 text-content/70">
        {credit?.title ?? `Banked reset ${index + 1}`}
      </h4>
      {credit?.description ? (
        <p className="mt-0.5 text-[10px] leading-4 text-content/45">
          {credit.description}
        </p>
      ) : null}
      <div className="mt-1.5 flex min-h-6 items-center justify-between gap-2">
        <p
          className="min-w-0 truncate text-[10px] tabular-nums text-content/40"
          title={
            credit?.expiresAt == null
              ? undefined
              : new Date(credit.expiresAt).toLocaleString()
          }
        >
          {resetExpiryLabel(credit, now)}
        </p>
        <BankedResetActionControl
          action={action}
          error={error}
          disabled={disabled}
          canUse={canUse}
          onConfirm={onConfirm}
        />
      </div>
      {action === "confirming" ? (
        <div className="mt-2 flex items-center justify-between gap-2 border-t border-content/[0.07] pt-2">
          <p className="text-[10px] leading-4 text-content/50">
            Spend this reset now?
          </p>
          <div className="flex shrink-0 gap-1">
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={onCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              onClick={onUse}
            >
              Confirm
            </button>
          </div>
        </div>
      ) : null}
    </article>
  );
}

function EmptyUsageState({
  limits,
  loading,
}: {
  limits: ProviderRateLimits;
  loading: boolean;
}) {
  return (
    <div className="rounded-lg bg-content/[0.04] px-3 py-4 text-center ring-1 ring-inset ring-content/[0.06]">
      <p className="text-[11px] font-medium text-content/65">
        {loading
          ? "Loading usage…"
          : limits.billing === "apiKey"
            ? "API key account"
            : limits.status === "unavailable"
              ? "Not connected"
              : "Usage unavailable"}
      </p>
      {limits.billing === "apiKey" ? (
        <p className="mx-auto mt-1 max-w-[15rem] text-[10px] leading-4 text-content/40">
          {API_KEY_BILLING_NOTE}
        </p>
      ) : limits.error ? (
        <p className="mx-auto mt-1 max-w-[15rem] text-[10px] leading-4 text-content/40">
          {limits.error}
        </p>
      ) : null}
    </div>
  );
}

export function needsProviderLogin(limits: ProviderRateLimits): boolean {
  if (limits.status === "unavailable") return true;
  if (limits.status !== "error") return false;
  const text = limits.error?.toLowerCase() ?? "";
  return (
    text.includes("expired") ||
    text.includes("sign-in") ||
    text.includes("not signed in") ||
    text.includes("not connected") ||
    text.includes("authentication")
  );
}

function updatedLabel(limits: ProviderRateLimits, now: number): string {
  if (limits.updatedAt <= 0) return "Rate-limit details";
  const elapsedMinutes = Math.max(
    0,
    Math.floor((now - limits.updatedAt) / 60_000),
  );
  if (elapsedMinutes === 0) return "Updated just now";
  if (elapsedMinutes < 60) return `Updated ${elapsedMinutes}m ago`;
  return `Updated ${Math.floor(elapsedMinutes / 60)}h ago`;
}

function resetOutcomeLabel(outcome: CodexRateLimitResetOutcome): string {
  if (outcome === "reset") return "Codex usage was reset.";
  if (outcome === "nothingToReset") return "There’s no active usage to reset.";
  if (outcome === "noCredit") return "No banked resets are available.";
  return "That reset was already used.";
}

function isResetOutcome(
  value: ResetActionState,
): value is CodexRateLimitResetOutcome {
  return (
    value === "reset" ||
    value === "nothingToReset" ||
    value === "noCredit" ||
    value === "alreadyRedeemed"
  );
}

function emptyUsageLabel(limits: ProviderRateLimits): string {
  if (limits.billing === "apiKey") return "API key";
  if (limits.status !== "error") return "—";
  const text = limits.error?.toLowerCase() ?? "";
  if (text.includes("expired") || text.includes("sign-in")) return "expired";
  return "—";
}

export function MiniBar({ usedPct }: { usedPct: number }) {
  const showRemaining = useShowRemainingUsage();
  const pct = clampUsedPercent(usedPct);
  return (
    <span
      className="h-1 w-8 shrink-0 overflow-hidden rounded-full bg-content/10"
      aria-hidden
    >
      <span
        className={`block h-full rounded-full ${barClass(pct)}`}
        style={{ width: `${showRemaining ? 100 - pct : pct}%` }}
      />
    </span>
  );
}
