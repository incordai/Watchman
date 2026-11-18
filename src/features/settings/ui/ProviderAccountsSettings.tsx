// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, type FormEvent } from "react";
import { Plus } from "../../../shared/ui/icons";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { HARNESS_TITLE } from "../../sessions/model/session";
import {
  isApiKeyAccount,
  providerAccounts,
  PROVIDER_ACCOUNT_PROVIDERS,
  subscribeProviderAccounts,
  type ProviderAccount,
  type ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import { requestAgentTerminal } from "../../terminal/model/openAgentTerminal";
import { useMissingProviderAccountKeys } from "../../providers/model/providerAccountCredentials";
import {
  identityKey,
  useProviderAccountIdentities,
  type ProviderAccountIdentity,
} from "../../providers/model/providerAccountIdentity";
import {
  saveMaskEmails,
  saveShowRemainingUsage,
  useMaskEmails,
  useShowRemainingUsage,
} from "../model/displayPrefs";
import {
  accountStatus,
  accountUsageKey,
  useProviderAccountUsage,
  type AccountUsage,
} from "../../providers/model/accountUsage";
import {
  loadRateLimits,
  useCachedRateLimits,
} from "../../providers/model/rateLimitsCache";
import {
  AccountStatusLabel,
  AccountUsageMeters,
  AccountUsageRefresh,
} from "../../providers/ui/ProviderAccountUsage";
import {
  ProviderAccountEditor,
  type AccountEditor,
  type AccountEditorHandlers,
} from "./ProviderAccountEditor";
import { ProviderAccountRow } from "./ProviderAccountRow";
import { useProviderAccountEditor } from "./useProviderAccountEditor";
import { Group, Row, Toggle } from "./settingsControls";

/**
 * Settings › Providers, its account cards: usage display and privacy, then each
 * provider's isolated sign-ins (`providers/model/providerAccounts.ts`, signed
 * in through the provider's own CLI or an API key kept in the system's
 * credential store), and Antigravity's single account. Shown by the Providers
 * page in `SettingsView.tsx`. Each account row is `ProviderAccountRow.tsx`, the
 * add-or-rename form `ProviderAccountEditor.tsx`, and their actions
 * `useProviderAccountEditor.ts`.
 */
export function UsageDisplaySettings() {
  const showRemainingUsage = useShowRemainingUsage();
  const maskEmails = useMaskEmails();
  return (
    <Group title="Usage and privacy">
      <Row
        id="show-remaining-usage"
        label="Show remaining usage"
        description="Fill usage meters with what is left in each limit instead of what has been used."
      >
        <Toggle
          label="Show remaining usage"
          on={showRemainingUsage}
          onChange={saveShowRemainingUsage}
        />
      </Row>
      <Row
        id="mask-emails"
        label="Mask account emails"
        description="Blur account emails in Settings and the usage popover until you click one, so they stay out of screenshots."
      >
        <Toggle
          label="Mask account emails"
          on={maskEmails}
          onChange={saveMaskEmails}
        />
      </Row>
    </Group>
  );
}

/**
 * Antigravity in Accounts, with ONE account (the owner, 2026-10-26). It keeps
 * its sign-in in a single system entry (Windows Credential Manager
 * `gemini:antigravity`), so a second account in another folder would sign in
 * as the first: there is no Add account. It signs in only from its own screen
 * (`/login`), so Sign in opens it in a Watchman terminal.
 *
 * Its usage is metered per model group, each with a five-hour and a weekly
 * window (`fetchAntigravityRateLimits`, read from `agy -p /quota`): one row of
 * meters per group.
 */
function AntigravityAccount() {
  const limits = useCachedRateLimits("antigravity");
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    void loadRateLimits("antigravity");
  }, []);
  const refresh = () => {
    setRefreshing(true);
    void loadRateLimits("antigravity", "default", true).finally(() => setRefreshing(false));
  };
  const now = Date.now();
  return (
    <div data-antigravity-account className="border-b border-content/5 last:border-b-0">
      <div className="flex items-center gap-4 px-4 py-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-content/[0.05] ring-1 ring-inset ring-content/[0.06]">
            <HarnessIcon harness="antigravity" className="size-4" />
          </span>
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-content">{HARNESS_TITLE.antigravity}</div>
            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-content/40">
              <span className="shrink-0">1 account ·</span>
              <AccountStatusLabel status={accountStatus(limits, now)} className="min-w-0" />
            </div>
          </div>
        </div>
        <AccountUsageRefresh usage={{ refreshing, refresh }} />
        <button
          type="button"
          onClick={() => requestAgentTerminal({ id: "antigravity", label: "Antigravity" })}
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-content/10 px-2.5 py-1 text-[12px] text-content/70 transition-transform duration-150 hover:bg-content/10 hover:text-content active:scale-[0.97]"
        >
          Sign in
        </button>
      </div>
      {limits.groups?.map((group) => (
        <div
          key={group.label}
          data-antigravity-usage-group
          className="flex items-center gap-4 px-4 pb-3 pl-14"
        >
          <span className="min-w-0 flex-1 truncate text-[11px] text-content/55">{group.label}</span>
          <AccountUsageMeters
            limits={{ ...limits, session: group.session, weekly: group.weekly, monthly: null }}
            now={now}
          />
        </div>
      ))}
      <p className="border-t border-content/5 bg-content/[0.015] px-4 py-2 pl-14 text-[10.5px] leading-4 text-content/40">
        Opens Antigravity in a terminal. Type <code>/login</code> there to sign in or switch.
      </p>
    </div>
  );
}

export function ProviderAccountsSettings() {
  const [version, setVersion] = useState(0);
  const accounts = useProviderAccountEditor();

  useEffect(
    () => subscribeProviderAccounts(() => setVersion((value) => value + 1)),
    [],
  );

  const identities = useProviderAccountIdentities(
    PROVIDER_ACCOUNT_PROVIDERS.flatMap(providerAccounts),
    version,
  );
  const usage = useProviderAccountUsage(version);
  const missingKeys = useMissingProviderAccountKeys(
    PROVIDER_ACCOUNT_PROVIDERS.flatMap(providerAccounts),
    version,
  );

  return (
    <Group
      id="provider-accounts"
      title="Accounts"
      description="Create isolated sign-ins for providers that support account profiles. Account switching stays available from the usage control in the footer."
      action={<AccountUsageRefresh usage={usage} />}
    >
      {PROVIDER_ACCOUNT_PROVIDERS.map((provider) => (
        <ProviderAccountsSection
          key={provider}
          provider={provider}
          editor={accounts.editor}
          working={accounts.working}
          identities={identities}
          usage={usage}
          missingKeys={missingKeys}
          editorHandlers={accounts.editorHandlers}
          onSubmit={accounts.submitEditor}
          onAdd={() => accounts.startAdd(provider)}
          onRename={accounts.startRename}
          onRemove={(account) => void accounts.removeAccount(account)}
        />
      ))}
      <AntigravityAccount />
      {accounts.error ? (
        <p
          className="border-t border-content/5 px-4 py-2.5 text-[11px] leading-4 text-red-400"
          role="alert"
        >
          {accounts.error}
        </p>
      ) : null}
    </Group>
  );
}

/** One provider's card in Accounts: its count and Add account, then each account or the open editor. */
function ProviderAccountsSection({
  provider,
  editor,
  working,
  identities,
  usage,
  missingKeys,
  editorHandlers,
  onSubmit,
  onAdd,
  onRename,
  onRemove,
}: {
  provider: ProviderAccountProvider;
  editor: AccountEditor | null;
  /** The account action in flight, keyed by what it is doing. */
  working: string | null;
  identities: Record<string, ProviderAccountIdentity | null>;
  usage: AccountUsage;
  missingKeys: ReadonlySet<string>;
  editorHandlers: AccountEditorHandlers;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onAdd: () => void;
  onRename: (account: ProviderAccount) => void;
  onRemove: (account: ProviderAccount) => void;
}) {
  const accounts = providerAccounts(provider);
  const adding = editor?.provider === provider && !editor.accountId;
  return (
    <div className="border-b border-content/5 last:border-b-0">
      <div className="flex items-center gap-4 px-4 py-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-content/[0.05] ring-1 ring-inset ring-content/[0.06]">
            <HarnessIcon harness={provider} className="size-4" />
          </span>
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-content">
              {HARNESS_TITLE[provider]}
            </div>
            <div className="mt-0.5 text-[11px] text-content/40">
              {accounts.length}{" "}
              {accounts.length === 1 ? "account" : "accounts"}
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={Boolean(working)}
          onClick={onAdd}
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-content/10 px-2.5 py-1 text-[12px] text-content/70 transition-transform duration-150 hover:bg-content/10 hover:text-content active:scale-[0.97] disabled:cursor-default disabled:opacity-40"
        >
          <Plus className="size-3.5" strokeWidth={1.75} aria-hidden />
          Add account
        </button>
      </div>
      <div className="border-t border-content/5 bg-content/[0.015] pl-10">
        {accounts.map((account) =>
          editor?.provider === provider && editor.accountId === account.id ? (
            <ProviderAccountEditor
              key={account.id}
              editor={editor}
              working={Boolean(working)}
              {...editorHandlers}
              onSubmit={onSubmit}
            />
          ) : (
            <ProviderAccountRow
              key={account.id}
              account={account}
              identity={identities[identityKey(account)]}
              limits={usage.usage[accountUsageKey(account)]}
              now={usage.now}
              keyMissing={isApiKeyAccount(account) && missingKeys.has(account.id)}
              working={Boolean(working)}
              removing={working === `remove:${provider}:${account.id}`}
              onRename={() => onRename(account)}
              onRemove={() => onRemove(account)}
            />
          ),
        )}
        {adding && editor ? (
          <ProviderAccountEditor
            editor={editor}
            working={Boolean(working)}
            {...editorHandlers}
            onSubmit={onSubmit}
          />
        ) : null}
      </div>
    </div>
  );
}
