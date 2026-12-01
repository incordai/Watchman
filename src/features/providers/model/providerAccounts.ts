// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { pathKey } from "../../../shared/lib/paths";
import type { HarnessId } from "../../sessions/model/session";

const ACCOUNTS_KEY = "watchman.providerAccounts.v1";
const SELECTIONS_KEY = "watchman.providerAccountSelections.v1";
const DEFAULTS_KEY = "watchman.providerDefaultAccounts.v1";
const CHANGE_EVENT = "watchman-provider-accounts-changed";

export const DEFAULT_PROVIDER_ACCOUNT_ID = "default";
const DEFAULT_PROVIDER_ACCOUNT_LABEL = "Default account";

/** Legacy sessions predate persisted account ids and belong to the default profile. */
export function sameProviderAccountId(
  left: string | undefined,
  right: string | undefined,
): boolean {
  return (
    (left ?? DEFAULT_PROVIDER_ACCOUNT_ID) ===
    (right ?? DEFAULT_PROVIDER_ACCOUNT_ID)
  );
}

/** Providers whose CLIs support isolated, locally named account profiles. */
export const PROVIDER_ACCOUNT_PROVIDERS = [
  "claude",
  "codex",
  "antigravity",
] as const satisfies readonly HarnessId[];

export type ProviderAccountProvider =
  (typeof PROVIDER_ACCOUNT_PROVIDERS)[number];

export function supportsProviderAccounts(
  provider: HarnessId,
): provider is ProviderAccountProvider {
  return PROVIDER_ACCOUNT_PROVIDERS.some((candidate) => candidate === provider);
}

/**
 * How an account signs in: the provider's own subscription sign-in, or an
 * API key billed per token. Absent means subscription, so accounts saved
 * before API keys existed keep behaving exactly as they did.
 */
export type ProviderAccountAuth = "subscription" | "apiKey";

export type ProviderAccount = {
  id: string;
  provider: ProviderAccountProvider;
  label: string;
  isDefault?: boolean;
  auth?: ProviderAccountAuth;
};

export function isApiKeyAccount(
  account: Pick<ProviderAccount, "auth"> | undefined,
): boolean {
  return account?.auth === "apiKey";
}

/** The sign-in kind of a stored account; unknown ids read as subscription. */
export function providerAccountAuth(
  provider: ProviderAccountProvider,
  accountId: string | undefined,
): ProviderAccountAuth {
  const account = providerAccounts(provider).find(
    (entry) => entry.id === (accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID),
  );
  return isApiKeyAccount(account) ? "apiKey" : "subscription";
}

type StoredAccounts = Partial<
  Record<ProviderAccountProvider, ProviderAccount[]>
>;
type StoredSelections = Record<
  string,
  Partial<Record<ProviderAccountProvider, string>>
>;
type StoredDefaults = Partial<Record<ProviderAccountProvider, string>>;

export function providerAccounts(
  provider: ProviderAccountProvider,
): ProviderAccount[] {
  const stored = readRecord<StoredAccounts>(ACCOUNTS_KEY);
  const seen = new Set<string>([DEFAULT_PROVIDER_ACCOUNT_ID]);
  const accounts = Array.isArray(stored[provider]) ? stored[provider] : [];
  let defaultLabel = DEFAULT_PROVIDER_ACCOUNT_LABEL;
  let foundDefault = false;
  const profiles = accounts.flatMap((account) => {
    const id = validAccountId(account?.id) ? account.id : "";
    const label = cleanLabel(account?.label);
    if (id === DEFAULT_PROVIDER_ACCOUNT_ID) {
      if (label && !foundDefault) {
        defaultLabel = label;
        foundDefault = true;
      }
      return [];
    }
    if (!id || !label || seen.has(id)) {
      return [];
    }
    seen.add(id);
    return [withAuth({ id, provider, label }, account?.auth)];
  });
  return [
    {
      id: DEFAULT_PROVIDER_ACCOUNT_ID,
      provider,
      label: defaultLabel,
      isDefault: true,
    },
    ...profiles,
  ];
}

export function newProviderAccount(
  provider: ProviderAccountProvider,
  label: string,
  auth: ProviderAccountAuth = "subscription",
): ProviderAccount {
  return withAuth(
    {
      id: `account-${crypto.randomUUID()}`,
      provider,
      label:
        cleanLabel(label) || `Account ${providerAccounts(provider).length + 1}`,
    },
    auth,
  );
}

export function saveProviderAccount(account: ProviderAccount): void {
  if (
    account.id === DEFAULT_PROVIDER_ACCOUNT_ID ||
    !validAccountId(account.id)
  ) {
    return;
  }
  const label = cleanLabel(account.label);
  if (!label) return;
  const stored = readRecord<StoredAccounts>(ACCOUNTS_KEY);
  const next = providerAccounts(account.provider).filter(
    (entry) => entry.id !== account.id,
  );
  stored[account.provider] = serializeProviderAccounts([
    ...next,
    withAuth(
      { id: account.id, provider: account.provider, label },
      account.auth,
    ),
  ]);
  writeJson(ACCOUNTS_KEY, stored);
  announceChange();
}

export function renameProviderAccount(
  provider: ProviderAccountProvider,
  accountId: string,
  label: string,
): ProviderAccount | null {
  if (!validAccountId(accountId)) return null;
  const nextLabel = cleanLabel(label);
  if (!nextLabel) return null;
  const accounts = providerAccounts(provider);
  const target = accounts.find((account) => account.id === accountId);
  if (!target) return null;
  const renamed = { ...target, label: nextLabel };
  const stored = readRecord<StoredAccounts>(ACCOUNTS_KEY);
  stored[provider] = serializeProviderAccounts(
    accounts.map((account) => (account.id === accountId ? renamed : account)),
  );
  writeJson(ACCOUNTS_KEY, stored);
  announceChange();
  return renamed;
}

/** Remove account metadata after native credential cleanup has succeeded. */
export function removeProviderAccount(
  provider: ProviderAccountProvider,
  accountId: string,
): boolean {
  if (accountId === DEFAULT_PROVIDER_ACCOUNT_ID || !validAccountId(accountId)) {
    return false;
  }
  const accounts = providerAccounts(provider);
  if (!accounts.some((account) => account.id === accountId)) return false;
  const stored = readRecord<StoredAccounts>(ACCOUNTS_KEY);
  stored[provider] = serializeProviderAccounts(
    accounts.filter((account) => account.id !== accountId),
  );
  writeJson(ACCOUNTS_KEY, stored);

  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  for (const [key, selection] of Object.entries(selections)) {
    if (!isRecord(selection) || selection[provider] !== accountId) continue;
    const nextSelection = { ...selection };
    delete nextSelection[provider];
    if (Object.keys(nextSelection).length === 0) delete selections[key];
    else selections[key] = nextSelection;
  }
  writeJson(SELECTIONS_KEY, selections);

  const defaults = readRecord<StoredDefaults>(DEFAULTS_KEY);
  if (defaults[provider] === accountId) {
    delete defaults[provider];
    writeJson(DEFAULTS_KEY, defaults);
  }
  announceChange();
  return true;
}

function serializeProviderAccounts(
  accounts: ProviderAccount[],
): ProviderAccount[] {
  return accounts.flatMap((account) => {
    const label = cleanLabel(account.label);
    if (!label) return [];
    if (
      account.id === DEFAULT_PROVIDER_ACCOUNT_ID &&
      label === DEFAULT_PROVIDER_ACCOUNT_LABEL
    ) {
      return [];
    }
    return [
      withAuth(
        { id: account.id, provider: account.provider, label },
        account.isDefault ? undefined : account.auth,
      ),
    ];
  });
}

/** Only an API-key account records its kind; anything else is subscription. */
function withAuth(account: ProviderAccount, auth: unknown): ProviderAccount {
  return auth === "apiKey" ? { ...account, auth: "apiKey" } : account;
}

export function providerAccountExists(
  provider: ProviderAccountProvider,
  accountId: string | undefined,
): boolean {
  return providerAccounts(provider).some((account) => account.id === accountId);
}

export function defaultProviderAccountId(
  provider: ProviderAccountProvider,
): string {
  const defaults = readRecord<StoredDefaults>(DEFAULTS_KEY);
  const id = defaults[provider];
  return providerAccounts(provider).some((account) => account.id === id)
    ? id!
    : DEFAULT_PROVIDER_ACCOUNT_ID;
}

export function setDefaultProviderAccount(
  provider: ProviderAccountProvider,
  accountId: string,
): void {
  if (!providerAccounts(provider).some((account) => account.id === accountId)) {
    return;
  }
  const defaults = readRecord<StoredDefaults>(DEFAULTS_KEY);
  if (accountId === DEFAULT_PROVIDER_ACCOUNT_ID) {
    delete defaults[provider];
  } else {
    defaults[provider] = accountId;
  }
  writeJson(DEFAULTS_KEY, defaults);

  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  let changedSelections = false;
  for (const [key, selection] of Object.entries(selections)) {
    if (!isRecord(selection) || !(provider in selection)) continue;
    const nextSelection = { ...selection };
    delete nextSelection[provider];
    if (Object.keys(nextSelection).length === 0) delete selections[key];
    else selections[key] = nextSelection;
    changedSelections = true;
  }
  if (changedSelections) {
    writeJson(SELECTIONS_KEY, selections);
  }
  announceChange();
}

export function isDefaultProviderAccount(
  provider: ProviderAccountProvider,
  accountId: string | undefined,
): boolean {
  return (
    (accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID) ===
    defaultProviderAccountId(provider)
  );
}

export function selectedProviderAccountId(
  provider: ProviderAccountProvider,
  project: string | undefined,
): string {
  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  const id = selections[selectionKey(project)]?.[provider];
  return providerAccounts(provider).some((account) => account.id === id)
    ? id!
    : defaultProviderAccountId(provider);
}

export function selectProviderAccount(
  provider: ProviderAccountProvider,
  project: string | undefined,
  accountId: string,
): void {
  if (!providerAccounts(provider).some((account) => account.id === accountId)) {
    return;
  }
  const selections = readRecord<StoredSelections>(SELECTIONS_KEY);
  const key = selectionKey(project);
  selections[key] = { ...selections[key], [provider]: accountId };
  writeJson(SELECTIONS_KEY, selections);
  announceChange();
}

export function providerAccountLabel(
  provider: ProviderAccountProvider,
  accountId: string | undefined,
): string {
  return (
    providerAccounts(provider).find((account) => account.id === accountId)
      ?.label ?? "Default account"
  );
}

export function subscribeProviderAccounts(listener: () => void): () => void {
  const local = () => listener();
  const storage = (event: StorageEvent) => {
    if (
      event.key === ACCOUNTS_KEY ||
      event.key === SELECTIONS_KEY ||
      event.key === DEFAULTS_KEY
    ) {
      listener();
    }
  };
  window.addEventListener(CHANGE_EVENT, local);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, local);
    window.removeEventListener("storage", storage);
  };
}

function selectionKey(project: string | undefined): string {
  return pathKey(project?.trim() || "~");
}

function cleanLabel(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, 48)
    : "";
}

function validAccountId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 80 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

function readRecord<T>(key: string): T {
  const value = readJson<unknown>(key, {});
  return isRecord(value) ? (value as T) : ({} as T);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A private or full storage area should not block the provider itself.
  }
}

function announceChange(): void {
  mirrorProviderAccountsToDisk();
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export type PersistedProviderAccounts = {
  accounts?: StoredAccounts;
  defaults?: StoredDefaults;
  selections?: StoredSelections;
};

function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

/** Snapshot of localStorage account metadata to mirror into `<app_data_dir>/provider-accounts.json`. */
function snapshotForDisk(): PersistedProviderAccounts {
  return {
    accounts: readRecord<StoredAccounts>(ACCOUNTS_KEY),
    defaults: readRecord<StoredDefaults>(DEFAULTS_KEY),
    selections: readRecord<StoredSelections>(SELECTIONS_KEY),
  };
}

let suppressDiskMirror = false;

function mirrorProviderAccountsToDisk(): void {
  if (suppressDiskMirror || !isTauriRuntime()) return;
  void invoke("provider_accounts_save", { state: snapshotForDisk() }).catch(
    () => undefined,
  );
}

/**
 * Pure merge of disk-persisted provider accounts (`provider-accounts.json` + recovered
 * `provider-accounts/<provider>/<account-id>` folders) into the current localStorage state.
 * Never drops an account present in either store.
 */
export function mergePersistedProviderAccounts(
  disk: PersistedProviderAccounts | null | undefined,
): { changedLocal: boolean; shouldSaveBackToDisk: boolean } {
  if (!disk || typeof disk !== "object") {
    return { changedLocal: false, shouldSaveBackToDisk: false };
  }
  const localAccounts = readRecord<StoredAccounts>(ACCOUNTS_KEY);
  const localDefaults = readRecord<StoredDefaults>(DEFAULTS_KEY);
  const localSelections = readRecord<StoredSelections>(SELECTIONS_KEY);

  let changedLocal = false;
  let shouldSaveBackToDisk = false;

  const nextAccounts: StoredAccounts = { ...localAccounts };
  for (const provider of PROVIDER_ACCOUNT_PROVIDERS) {
    const localList = Array.isArray(localAccounts[provider])
      ? localAccounts[provider]!
      : [];
    const diskList = Array.isArray(disk.accounts?.[provider])
      ? disk.accounts![provider]!
      : [];
    if (localList.length === 0 && diskList.length === 0) continue;

    const merged: ProviderAccount[] = [];
    const seen = new Set<string>();

    for (const item of localList) {
      if (!validAccountId(item?.id)) continue;
      const label = cleanLabel(item?.label);
      if (!label || seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(withAuth({ id: item.id, provider, label }, item.auth));
    }

    const diskIds = new Set<string>();
    for (const item of diskList) {
      if (!validAccountId(item?.id)) continue;
      const label = cleanLabel(item?.label);
      if (!label) continue;
      diskIds.add(item.id);
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(withAuth({ id: item.id, provider, label }, item.auth));
      changedLocal = true;
    }

    for (const item of localList) {
      if (validAccountId(item?.id) && !diskIds.has(item.id)) {
        shouldSaveBackToDisk = true;
      }
    }

    if (merged.length > 0) {
      nextAccounts[provider] = merged;
    }
  }

  const nextDefaults: StoredDefaults = { ...localDefaults };
  if (isRecord(disk.defaults)) {
    for (const provider of PROVIDER_ACCOUNT_PROVIDERS) {
      const diskDef = disk.defaults[provider];
      if (!nextDefaults[provider] && typeof diskDef === "string" && validAccountId(diskDef)) {
        nextDefaults[provider] = diskDef;
        changedLocal = true;
      } else if (nextDefaults[provider] && diskDef !== nextDefaults[provider]) {
        shouldSaveBackToDisk = true;
      }
    }
  }

  const nextSelections: StoredSelections = { ...localSelections };
  if (isRecord(disk.selections)) {
    for (const [projectKey, map] of Object.entries(disk.selections)) {
      if (!isRecord(map)) continue;
      const current = isRecord(nextSelections[projectKey])
        ? { ...nextSelections[projectKey] }
        : {};
      let touched = false;
      for (const provider of PROVIDER_ACCOUNT_PROVIDERS) {
        const diskSel = map[provider];
        if (!current[provider] && typeof diskSel === "string" && validAccountId(diskSel)) {
          current[provider] = diskSel;
          touched = true;
        }
      }
      if (touched) {
        nextSelections[projectKey] = current;
        changedLocal = true;
      }
    }
  }

  if (changedLocal) {
    writeJson(ACCOUNTS_KEY, nextAccounts);
    writeJson(DEFAULTS_KEY, nextDefaults);
    writeJson(SELECTIONS_KEY, nextSelections);
  }
  return { changedLocal, shouldSaveBackToDisk };
}

let hydrationPromise: Promise<void> | null = null;

/**
 * Loads `<app_data_dir>/provider-accounts.json` and reconciles any existing isolated
 * profile folders on disk (Claude, Codex, Antigravity) into localStorage so reinstalls
 * or WebKit resets never drop saved multi-account setups.
 */
export function hydrateProviderAccountsFromDisk(force = false): Promise<void> {
  if (!isTauriRuntime()) return Promise.resolve();
  if (hydrationPromise && !force) return hydrationPromise;
  const run = invoke<PersistedProviderAccounts>("provider_accounts_load")
    .then((disk) => {
      const { changedLocal, shouldSaveBackToDisk } =
        mergePersistedProviderAccounts(disk);
      if (changedLocal) {
        suppressDiskMirror = true;
        try {
          window.dispatchEvent(new Event(CHANGE_EVENT));
        } finally {
          suppressDiskMirror = false;
        }
      }
      if (shouldSaveBackToDisk) {
        mirrorProviderAccountsToDisk();
      }
    })
    .catch(() => undefined);
  hydrationPromise = run;
  return run;
}

if (isTauriRuntime()) {
  void hydrateProviderAccountsFromDisk();
}
