// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Loader, Pencil, Trash2 } from "../../../shared/ui/icons";
import { PrivateText } from "../../../shared/ui/PrivateText";
import {
  isApiKeyAccount,
  type ProviderAccount,
} from "../../providers/model/providerAccounts";
import {
  API_KEY_BILLING_NOTE,
  type ProviderRateLimits,
} from "../../providers/model/rateLimits";
import {
  identityOrganizationTag,
  type ProviderAccountIdentity,
} from "../../providers/model/providerAccountIdentity";
import { ProviderAccountSubtitle } from "../../providers/ui/ProviderAccountSubtitle";
import { accountStatus } from "../../providers/model/accountUsage";
import {
  AccountStatusLabel,
  AccountUsageMeters,
} from "../../providers/ui/ProviderAccountUsage";

/**
 * One signed-in account under its provider in Settings › Providers › Accounts
 * (`ProviderAccountsSettings.tsx`): its name and kind, usage (including per-group
 * meters for Antigravity), Default badge / Set default, optional Sign in, and
 * Rename and Remove.
 */
export function ProviderAccountRow({
  account,
  identity,
  limits,
  now,
  keyMissing,
  isChosenDefault,
  working,
  removing,
  onSetDefault,
  onSignIn,
  onRename,
  onRemove,
}: {
  account: ProviderAccount;
  identity: ProviderAccountIdentity | null | undefined;
  limits: ProviderRateLimits | undefined;
  now: number;
  /** An API-key account whose saved key is gone. */
  keyMissing: boolean;
  /** Whether this account is currently the provider's chosen default. */
  isChosenDefault: boolean;
  /** Any account action is running, so the buttons wait. */
  working: boolean;
  /** This account is the one being removed. */
  removing: boolean;
  onSetDefault: () => void;
  /** Opens a terminal login flow for providers that sign in interactively (Antigravity). */
  onSignIn?: () => void;
  onRename: () => void;
  onRemove: () => void;
}) {
  const apiKey = isApiKeyAccount(account);
  const orgTag = identityOrganizationTag(identity);
  const hasGroups = Boolean(limits?.groups && limits.groups.length > 0);
  return (
    <div
      data-provider-account-row={`${account.provider}:${account.id}`}
      className="border-b border-content/5 last:border-b-0"
    >
      <div className="flex min-h-12 items-center gap-3 px-4 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <PrivateText
              value={account.label}
              label="account name"
              className="text-[12px] text-content/85"
            />
            {!account.isDefault ? (
              <span className="shrink-0 rounded bg-content/[0.07] px-1 text-[9px] leading-4 text-content/50">
                {apiKey ? "API key" : "Subscription"}
              </span>
            ) : null}
            {orgTag ? (
              <PrivateText
                value={orgTag}
                label="organization"
                className="max-w-[8rem] shrink-0 rounded bg-content/[0.07] px-1 text-[9px] leading-4 text-content/50"
              />
            ) : null}
          </div>
          <AccountRowDetail
            account={account}
            apiKey={apiKey}
            keyMissing={keyMissing}
            identity={identity}
            limits={limits}
            now={now}
          />
        </div>
        {!hasGroups ? <AccountUsageMeters limits={limits} now={now} /> : null}
        <div className="flex shrink-0 items-center justify-end gap-1.5">
          {isChosenDefault ? (
            <span
              data-default-badge
              className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-accent"
            >
              Default
            </span>
          ) : (
            <button
              type="button"
              disabled={working}
              aria-label={`Set ${account.label} as default`}
              onClick={onSetDefault}
              className="rounded-md border border-content/10 px-2 py-1 text-[11px] text-content/65 transition-transform duration-150 hover:bg-content/10 hover:text-content active:scale-[0.97] disabled:cursor-default disabled:opacity-35"
            >
              Set default
            </button>
          )}
          {onSignIn ? (
            <button
              type="button"
              disabled={working}
              aria-label={`Sign in ${account.label}`}
              title="Open Antigravity in terminal to run /login"
              onClick={onSignIn}
              className="rounded-md border border-content/10 px-2 py-1 text-[11px] text-content/65 transition-transform duration-150 hover:bg-content/10 hover:text-content active:scale-[0.97] disabled:cursor-default disabled:opacity-35"
            >
              Sign in
            </button>
          ) : null}
          <button
            type="button"
            disabled={working}
            aria-label={`Rename ${account.label}`}
            title="Rename account"
            onClick={onRename}
            className="grid size-7 place-items-center rounded-md text-content/40 transition-transform duration-150 hover:bg-content/10 hover:text-content active:scale-[0.96] disabled:opacity-35"
          >
            <Pencil className="size-3.5" strokeWidth={1.75} />
          </button>
          {!account.isDefault ? (
            <button
              type="button"
              disabled={working}
              aria-label={`Remove ${account.label}`}
              title="Remove account"
              onClick={onRemove}
              className="grid size-7 place-items-center rounded-md text-content/35 transition-transform duration-150 hover:bg-red-400/10 hover:text-red-400 active:scale-[0.96] disabled:opacity-35"
            >
              {removing ? (
                <Loader className="size-3.5 animate-spin" />
              ) : (
                <Trash2 className="size-3.5" strokeWidth={1.75} />
              )}
            </button>
          ) : null}
        </div>
      </div>
      {hasGroups && limits?.groups ? (
        <div className="flex flex-col gap-1.5 px-4 pb-2.5">
          {limits.groups.map((group) => (
            <div
              key={group.label}
              data-antigravity-usage-group
              className="flex items-center gap-4"
            >
              <span className="min-w-0 flex-1 truncate text-[11px] text-content/50">
                {group.label}
              </span>
              <AccountUsageMeters
                limits={{
                  ...limits,
                  session: group.session,
                  weekly: group.weekly,
                  monthly: null,
                }}
                now={now}
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Under the account's name: the key's billing note (or that it is gone), else its status and who it is. */
function AccountRowDetail({
  account,
  apiKey,
  keyMissing,
  identity,
  limits,
  now,
}: {
  account: ProviderAccount;
  apiKey: boolean;
  keyMissing: boolean;
  identity: ProviderAccountIdentity | null | undefined;
  limits: ProviderRateLimits | undefined;
  now: number;
}) {
  return apiKey ? (
    <div
      className={`mt-0.5 truncate text-[10px] ${keyMissing ? "text-red-400" : "text-content/30"}`}
      title={API_KEY_BILLING_NOTE}
    >
      {keyMissing
        ? "Saved key not found. Remove this account and add it again."
        : API_KEY_BILLING_NOTE}
    </div>
  ) : (
    <div className="mt-0.5 flex min-w-0 items-center gap-2.5 text-[10px]">
      <AccountStatusLabel
        status={accountStatus(limits, now)}
        className="shrink-0"
      />
      <ProviderAccountSubtitle
        identity={identity}
        fallback={
          account.isDefault ? "Provider CLI profile" : "Isolated profile"
        }
        className="truncate text-content/30"
      />
    </div>
  );
}
