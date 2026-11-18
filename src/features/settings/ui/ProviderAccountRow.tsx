// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Loader, Pencil, Trash2 } from "../../../shared/ui/icons";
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
 * (`ProviderAccountsSettings.tsx`): its name and kind, usage, and Rename and
 * Remove.
 */
export function ProviderAccountRow({
  account,
  identity,
  limits,
  now,
  keyMissing,
  working,
  removing,
  onRename,
  onRemove,
}: {
  account: ProviderAccount;
  identity: ProviderAccountIdentity | null | undefined;
  limits: ProviderRateLimits | undefined;
  now: number;
  /** An API-key account whose saved key is gone. */
  keyMissing: boolean;
  /** Any account action is running, so the buttons wait. */
  working: boolean;
  /** This account is the one being removed. */
  removing: boolean;
  onRename: () => void;
  onRemove: () => void;
}) {
  const apiKey = isApiKeyAccount(account);
  const orgTag = identityOrganizationTag(identity);
  return (
    <div className="flex h-12 items-center gap-3 border-b border-content/5 px-4 py-2 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[12px] text-content/85">
            {account.label}
          </span>
          {!account.isDefault ? (
            <span className="shrink-0 rounded bg-content/[0.07] px-1 text-[9px] leading-4 text-content/50">
              {apiKey ? "API key" : "Subscription"}
            </span>
          ) : null}
          {orgTag ? (
            <span className="max-w-[8rem] shrink-0 truncate rounded bg-content/[0.07] px-1 text-[9px] leading-4 text-content/50">
              {orgTag}
            </span>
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
      <AccountUsageMeters limits={limits} now={now} />
      <div className="flex w-24 shrink-0 items-center justify-end gap-1">
        {account.isDefault ? (
          <span className="mr-1 text-[10px] font-medium uppercase tracking-wide text-content/30">
            Default
          </span>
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
