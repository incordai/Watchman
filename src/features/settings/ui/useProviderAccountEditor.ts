// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type FormEvent } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { loginHarness } from "../../../integrations/harness/core/auth";
import { HARNESS_TITLE } from "../../sessions/model/session";
import {
  isApiKeyAccount,
  newProviderAccount,
  removeProviderAccount,
  renameProviderAccount,
  saveProviderAccount,
  type ProviderAccount,
  type ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import { registerAccountFolder } from "../../providers/model/accountFolders";
import {
  removeProviderAccountCredentials,
  signInProviderAccountWithApiKey,
} from "../../providers/model/providerAccountCredentials";
import {
  stopAntigravityAccountLoginWatch,
  watchAntigravityAccountLogin,
} from "../../providers/model/antigravityLoginWatch";
import { clearCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { requestAgentTerminal } from "../../terminal/model/openAgentTerminal";
import type {
  AccountEditor,
  AccountEditorHandlers,
} from "./ProviderAccountEditor";

/**
 * Settings › Providers › Accounts: the open add-or-rename editor, the action
 * in flight (`working`, keyed by what it is doing) and its error, with the
 * add, rename and remove actions. Used by `ProviderAccountsSettings`.
 */
export function useProviderAccountEditor() {
  const [editor, setEditor] = useState<AccountEditor | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    const withApiKey =
      !editor.accountId &&
      editor.provider !== "antigravity" &&
      editor.auth === "apiKey";
    if (withApiKey && !editor.apiKey.trim()) return;
    const key = editor.accountId
      ? `rename:${editor.provider}:${editor.accountId}`
      : `add:${editor.provider}`;
    setWorking(key);
    setError(null);
    try {
      await saveAccountEditor(editor, withApiKey);
      setEditor(null);
    } catch (caught) {
      setError(saveErrorMessage(caught));
    } finally {
      setWorking(null);
    }
  };

  const removeAccount = async (account: ProviderAccount) => {
    if (account.isDefault || working) return;
    if (!(await confirmRemoveAccount(account))) return;
    const key = `remove:${account.provider}:${account.id}`;
    setWorking(key);
    setError(null);
    try {
      await removeProviderAccountCredentials(account.provider, account.id);
      if (account.provider === "antigravity") {
        stopAntigravityAccountLoginWatch(account.id);
      }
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

  const editorHandlers: AccountEditorHandlers = {
    onLabel: (label) =>
      setEditor((current) => (current ? { ...current, label } : current)),
    onAuth: (auth) =>
      setEditor((current) =>
        current ? { ...current, auth, apiKey: "" } : current,
      ),
    onApiKey: (apiKey) =>
      setEditor((current) => (current ? { ...current, apiKey } : current)),
    onCancel: () => setEditor(null),
  };

  return {
    editor,
    working,
    error,
    startAdd,
    startRename,
    submitEditor,
    removeAccount,
    editorHandlers,
  };
}

/** A failed add or rename as the card shows it; sign-in can fail with a bare string. */
function saveErrorMessage(caught: unknown): string {
  if (caught instanceof Error) return caught.message;
  return typeof caught === "string" && caught
    ? caught
    : "Could not save this account";
}

function confirmRemoveAccount(account: ProviderAccount): Promise<boolean> {
  return ask(
    `Remove “${account.label}”? Its stored credentials will be deleted and any running turns for this account will stop. Existing conversations stay in history, but cannot continue until you switch accounts.`,
    {
      title: `Remove ${HARNESS_TITLE[account.provider]} account`,
      kind: "warning",
      okLabel: "Remove account",
      cancelLabel: "Cancel",
    },
  );
}

/** Renames the edited account, or adds it signed in by API key or by the provider's own sign-in. */
async function saveAccountEditor(editor: AccountEditor, withApiKey: boolean) {
  if (editor.accountId) {
    renameProviderAccount(editor.provider, editor.accountId, editor.label);
  } else if (editor.provider === "antigravity") {
    const account = newProviderAccount(
      "antigravity",
      editor.label,
      "subscription",
    );
    saveProviderAccount(account);
    await registerAccountFolder(account);
    requestAgentTerminal({
      id: "antigravity",
      label: `Antigravity (${account.label})`,
      accountId: account.id,
    });
    watchAntigravityAccountLogin(account.id);
  } else if (withApiKey) {
    const account = newProviderAccount(editor.provider, editor.label, "apiKey");
    try {
      await signInProviderAccountWithApiKey(
        editor.provider,
        account.id,
        editor.apiKey,
      );
    } catch (caught) {
      // Leave nothing behind for an account that was never added.
      await removeProviderAccountCredentials(editor.provider, account.id).catch(
        () => undefined,
      );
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
}
