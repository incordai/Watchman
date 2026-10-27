import { useEffect, useState, type FormEvent } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { Loader, Pencil, Plus, Trash2 } from "../../../shared/ui/icons";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { loginHarness } from "../../../integrations/harness/core/auth";
import { HARNESS_TITLE } from "../../sessions/model/session";
import {
  isApiKeyAccount,
  newProviderAccount,
  providerAccounts,
  PROVIDER_ACCOUNT_PROVIDERS,
  removeProviderAccount,
  renameProviderAccount,
  saveProviderAccount,
  subscribeProviderAccounts,
  type ProviderAccount,
  type ProviderAccountAuth,
  type ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import { registerAccountFolder } from "../../providers/model/accountFolders";
import { requestAgentTerminal } from "../../terminal/model/openAgentTerminal";
import {
  removeProviderAccountCredentials,
  signInProviderAccountWithApiKey,
  useMissingProviderAccountKeys,
} from "../../providers/model/providerAccountCredentials";
import { API_KEY_BILLING_NOTE } from "../../providers/model/rateLimits";
import {
  identityKey,
  identityOrganizationTag,
  useProviderAccountIdentities,
} from "../../providers/model/providerAccountIdentity";
import { ProviderAccountSubtitle } from "../../providers/ui/ProviderAccountSubtitle";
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
} from "../../providers/model/accountUsage";
import {
  clearCachedRateLimits,
  loadRateLimits,
  useCachedRateLimits,
} from "../../providers/model/rateLimitsCache";
import {
  AccountStatusLabel,
  AccountUsageMeters,
  AccountUsageRefresh,
} from "../../providers/ui/ProviderAccountUsage";
import { Group, Row, Toggle } from "./settingsControls";

/**
 * Settings › Providers, its account cards: usage display and privacy, then each
 * provider's isolated sign-ins (`providers/model/providerAccounts.ts`, signed
 * in through the provider's own CLI or an API key kept in the system's
 * credential store), and Antigravity's single account. Shown by the Providers
 * page in `SettingsView.tsx`.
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

type AccountEditor = {
  provider: ProviderAccountProvider;
  accountId?: string;
  label: string;
  /** How a new account signs in; renames keep the account's own. */
  auth: ProviderAccountAuth;
  /** Held only until submit; never persisted or logged. */
  apiKey: string;
};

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
  const [editor, setEditor] = useState<AccountEditor | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () => subscribeProviderAccounts(() => setVersion((value) => value + 1)),
    [],
  );

  const startAdd = (provider: ProviderAccountProvider) => {
    setError(null);
    setEditor({ provider, label: "", auth: "subscription", apiKey: "" });
  };

  const startRename = (account: ProviderAccount) => {
    setError(null);
    setEditor({
      provider: account.provider,
      accountId: account.id,
      label: account.label,
      auth: isApiKeyAccount(account) ? "apiKey" : "subscription",
      apiKey: "",
    });
  };

  const submitEditor = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editor || !editor.label.trim() || working) return;
    const withApiKey = !editor.accountId && editor.auth === "apiKey";
    if (withApiKey && !editor.apiKey.trim()) return;
    const key = editor.accountId
      ? `rename:${editor.provider}:${editor.accountId}`
      : `add:${editor.provider}`;
    setWorking(key);
    setError(null);
    try {
      if (editor.accountId) {
        renameProviderAccount(editor.provider, editor.accountId, editor.label);
      } else if (withApiKey) {
        const account = newProviderAccount(
          editor.provider,
          editor.label,
          "apiKey",
        );
        try {
          await signInProviderAccountWithApiKey(
            editor.provider,
            account.id,
            editor.apiKey,
          );
        } catch (caught) {
          // Leave nothing behind for an account that was never added.
          await removeProviderAccountCredentials(
            editor.provider,
            account.id,
          ).catch(() => undefined);
          throw caught;
        }
        saveProviderAccount(account);
        // Incord into the account's own folder, before its first session.
        void registerAccountFolder(account);
      } else {
        const account = newProviderAccount(editor.provider, editor.label);
        await loginHarness(editor.provider, account.id);
        saveProviderAccount(account);
        void registerAccountFolder(account);
      }
      setEditor(null);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : typeof caught === "string" && caught
            ? caught
            : "Could not save this account",
      );
    } finally {
      setWorking(null);
    }
  };

  const removeAccount = async (account: ProviderAccount) => {
    if (account.isDefault || working) return;
    const confirmed = await ask(
      `Remove “${account.label}”? Its stored credentials will be deleted and any running turns for this account will stop. Existing conversations stay in history, but cannot continue until you switch accounts.`,
      {
        title: `Remove ${HARNESS_TITLE[account.provider]} account`,
        kind: "warning",
        okLabel: "Remove account",
        cancelLabel: "Cancel",
      },
    );
    if (!confirmed) return;
    const key = `remove:${account.provider}:${account.id}`;
    setWorking(key);
    setError(null);
    try {
      await removeProviderAccountCredentials(account.provider, account.id);
      removeProviderAccount(account.provider, account.id);
      clearCachedRateLimits(account.provider, account.id);
      if (
        editor?.provider === account.provider &&
        editor.accountId === account.id
      ) {
        setEditor(null);
      }
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not remove this account",
      );
    } finally {
      setWorking(null);
    }
  };

  const identities = useProviderAccountIdentities(
    PROVIDER_ACCOUNT_PROVIDERS.flatMap(providerAccounts),
    version,
  );
  const usage = useProviderAccountUsage(version);
  const missingKeys = useMissingProviderAccountKeys(
    PROVIDER_ACCOUNT_PROVIDERS.flatMap(providerAccounts),
    version,
  );
  const editorHandlers = {
    onLabel: (label: string) =>
      setEditor((current) => (current ? { ...current, label } : current)),
    onAuth: (auth: ProviderAccountAuth) =>
      setEditor((current) =>
        current ? { ...current, auth, apiKey: "" } : current,
      ),
    onApiKey: (apiKey: string) =>
      setEditor((current) => (current ? { ...current, apiKey } : current)),
    onCancel: () => setEditor(null),
  };

  return (
    <Group
      id="provider-accounts"
      title="Accounts"
      description="Create isolated sign-ins for providers that support account profiles. Account switching stays available from the usage control in the footer."
      action={<AccountUsageRefresh usage={usage} />}
    >
      {PROVIDER_ACCOUNT_PROVIDERS.map((provider) => {
        const accounts = providerAccounts(provider);
        const adding = editor?.provider === provider && !editor.accountId;
        return (
          <div
            key={provider}
            className="border-b border-content/5 last:border-b-0"
          >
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
                onClick={() => startAdd(provider)}
                className="flex shrink-0 items-center gap-1.5 rounded-md border border-content/10 px-2.5 py-1 text-[12px] text-content/70 transition-transform duration-150 hover:bg-content/10 hover:text-content active:scale-[0.97] disabled:cursor-default disabled:opacity-40"
              >
                <Plus className="size-3.5" strokeWidth={1.75} aria-hidden />
                Add account
              </button>
            </div>
            <div className="border-t border-content/5 bg-content/[0.015] pl-10">
              {accounts.map((account) => {
                const editing =
                  editor?.provider === provider &&
                  editor.accountId === account.id;
                const removing = working === `remove:${provider}:${account.id}`;
                const identity = identities[identityKey(account)];
                const orgTag = identityOrganizationTag(identity);
                const limits = usage.usage[accountUsageKey(account)];
                const apiKey = isApiKeyAccount(account);
                const keyMissing = apiKey && missingKeys.has(account.id);
                return editing ? (
                  <ProviderAccountEditor
                    key={account.id}
                    editor={editor}
                    working={Boolean(working)}
                    {...editorHandlers}
                    onSubmit={submitEditor}
                  />
                ) : (
                  <div
                    key={account.id}
                    className="flex h-12 items-center gap-3 border-b border-content/5 px-4 py-2 last:border-b-0"
                  >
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
                      {apiKey ? (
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
                            status={accountStatus(limits, usage.now)}
                            className="shrink-0"
                          />
                          <ProviderAccountSubtitle
                            identity={identity}
                            fallback={
                              account.isDefault
                                ? "Provider CLI profile"
                                : "Isolated profile"
                            }
                            className="truncate text-content/30"
                          />
                        </div>
                      )}
                    </div>
                    <AccountUsageMeters limits={limits} now={usage.now} />
                    <div className="flex w-24 shrink-0 items-center justify-end gap-1">
                      {account.isDefault ? (
                        <span className="mr-1 text-[10px] font-medium uppercase tracking-wide text-content/30">
                          Default
                        </span>
                      ) : null}
                      <button
                        type="button"
                        disabled={Boolean(working)}
                        aria-label={`Rename ${account.label}`}
                        title="Rename account"
                        onClick={() => startRename(account)}
                        className="grid size-7 place-items-center rounded-md text-content/40 transition-transform duration-150 hover:bg-content/10 hover:text-content active:scale-[0.96] disabled:opacity-35"
                      >
                        <Pencil className="size-3.5" strokeWidth={1.75} />
                      </button>
                      {!account.isDefault ? (
                        <button
                          type="button"
                          disabled={Boolean(working)}
                          aria-label={`Remove ${account.label}`}
                          title="Remove account"
                          onClick={() => void removeAccount(account)}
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
              })}
              {adding && editor ? (
                <ProviderAccountEditor
                  editor={editor}
                  working={Boolean(working)}
                  {...editorHandlers}
                  onSubmit={submitEditor}
                />
              ) : null}
            </div>
          </div>
        );
      })}
      <AntigravityAccount />
      {error ? (
        <p
          className="border-t border-content/5 px-4 py-2.5 text-[11px] leading-4 text-red-400"
          role="alert"
        >
          {error}
        </p>
      ) : null}
    </Group>
  );
}

const ACCOUNT_AUTH_CHOICES: { auth: ProviderAccountAuth; label: string }[] = [
  { auth: "subscription", label: "Subscription" },
  { auth: "apiKey", label: "API key" },
];

function ProviderAccountEditor({
  editor,
  working,
  onLabel,
  onAuth,
  onApiKey,
  onCancel,
  onSubmit,
}: {
  editor: AccountEditor;
  working: boolean;
  onLabel: (label: string) => void;
  onAuth: (auth: ProviderAccountAuth) => void;
  onApiKey: (apiKey: string) => void;
  onCancel: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const adding = !editor.accountId;
  const withApiKey = adding && editor.auth === "apiKey";
  return (
    <form
      className={`border-b border-content/5 px-4 py-2 last:border-b-0 ${adding ? "" : "flex h-12 items-center"}`}
      onSubmit={onSubmit}
    >
      {adding ? (
        <div className="mb-2 flex min-w-0 items-center gap-1">
          <div
            role="radiogroup"
            aria-label={`${HARNESS_TITLE[editor.provider]} sign-in method`}
            className="flex shrink-0 items-center gap-1"
          >
            {ACCOUNT_AUTH_CHOICES.map((choice) => {
              const checked = editor.auth === choice.auth;
              return (
                <button
                  key={choice.auth}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={working}
                  onClick={() => onAuth(choice.auth)}
                  className={`flex h-6 shrink-0 items-center rounded-[4.5px] px-2.5 text-[11px] transition-transform duration-150 active:scale-[0.97] disabled:opacity-40 ${checked ? "bg-content/10 text-content" : "text-content/45 hover:bg-content/[0.05] hover:text-content"}`}
                >
                  {choice.label}
                </button>
              );
            })}
          </div>
          <span className="ml-1.5 min-w-0 truncate text-[10px] text-content/35">
            {withApiKey
              ? API_KEY_BILLING_NOTE
              : `Signs in through ${HARNESS_TITLE[editor.provider]} in your browser`}
          </span>
        </div>
      ) : null}
      <div
        data-provider-account-editor-field
        className="flex items-center pr-1 h-8 min-w-0 flex-1 overflow-hidden rounded-md border border-content/10 bg-content/[0.04] focus-within:border-accent/45"
      >
        <label className="h-full min-w-0 flex-1">
          <span className="sr-only">Account name</span>
          <input
            autoFocus
            type="text"
            maxLength={48}
            value={editor.label}
            disabled={working}
            placeholder="Work or Personal"
            aria-label={`${adding ? "New" : "Rename"} ${HARNESS_TITLE[editor.provider]} account`}
            onChange={(event) => onLabel(event.target.value)}
            className="h-full w-full bg-transparent px-2.5 text-[12px] text-content outline-none placeholder:text-content/25 disabled:opacity-50"
          />
        </label>
        {withApiKey ? (
          <label className="h-full min-w-0 flex-1 border-l border-content/10">
            <span className="sr-only">API key</span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={editor.apiKey}
              disabled={working}
              placeholder={
                editor.provider === "codex"
                  ? "OpenAI API key"
                  : "Anthropic API key"
              }
              aria-label={`${HARNESS_TITLE[editor.provider]} API key`}
              onChange={(event) => onApiKey(event.target.value)}
              className="h-full w-full bg-transparent px-2.5 text-[12px] text-content outline-none placeholder:text-content/25 disabled:opacity-50"
            />
          </label>
        ) : null}
        <button
          type="button"
          disabled={working}
          onClick={onCancel}
          className="btn btn-xs"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={
            working ||
            !editor.label.trim() ||
            (withApiKey && !editor.apiKey.trim())
          }
          className="btn btn-primary btn-xs ml-1"
        >
          {working ? <Loader className="size-3 animate-spin" /> : null}
          {withApiKey
            ? working
              ? "Saving key…"
              : "Add with key"
            : adding
              ? working
                ? "Waiting for browser…"
                : "Sign in and add"
              : "Save"}
        </button>
      </div>
    </form>
  );
}
