// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { FormEvent } from "react";
import { Loader } from "../../../shared/ui/icons";
import { SecretInput } from "../../../shared/ui/PrivateText";
import { HARNESS_TITLE } from "../../sessions/model/session";
import type {
  ProviderAccountAuth,
  ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import { API_KEY_BILLING_NOTE } from "../../providers/model/rateLimits";

/**
 * The inline form that adds or renames a provider account in Settings ›
 * Providers › Accounts (`ProviderAccountsSettings.tsx`), with the state it
 * edits (`useProviderAccountEditor.ts`).
 */
export type AccountEditor = {
  provider: ProviderAccountProvider;
  accountId?: string;
  label: string;
  /** How a new account signs in; renames keep the account's own. */
  auth: ProviderAccountAuth;
  /** Held only until submit; never persisted or logged. */
  apiKey: string;
};

/** What the editor's fields report back, besides submit. */
export type AccountEditorHandlers = {
  onLabel: (label: string) => void;
  onAuth: (auth: ProviderAccountAuth) => void;
  onApiKey: (apiKey: string) => void;
  onCancel: () => void;
};

const ACCOUNT_AUTH_CHOICES: { auth: ProviderAccountAuth; label: string }[] = [
  { auth: "subscription", label: "Subscription" },
  { auth: "apiKey", label: "API key" },
];

const EDITOR_INPUT_CLASS =
  "h-full w-full bg-transparent px-2.5 text-[12px] text-content outline-none placeholder:text-content/25 disabled:opacity-50";

function submitLabel(
  withApiKey: boolean,
  adding: boolean,
  working: boolean,
  isAntigravity: boolean,
) {
  if (withApiKey) return working ? "Saving key…" : "Add with key";
  if (adding && isAntigravity) return working ? "Creating profile…" : "Add & sign in";
  if (adding) return working ? "Waiting for browser…" : "Sign in and add";
  return "Save";
}

export function ProviderAccountEditor({
  editor,
  working,
  onLabel,
  onAuth,
  onApiKey,
  onCancel,
  onSubmit,
}: AccountEditorHandlers & {
  editor: AccountEditor;
  working: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const adding = !editor.accountId;
  const isAntigravity = editor.provider === "antigravity";
  const withApiKey = adding && !isAntigravity && editor.auth === "apiKey";
  return (
    <form
      className={`border-b border-content/5 px-4 py-2 last:border-b-0 ${adding ? "" : "flex h-12 items-center"}`}
      onSubmit={onSubmit}
    >
      {adding && isAntigravity ? (
        <p className="mb-2 text-[10.5px] leading-4 text-content/45">
          Opens Antigravity in a terminal — run <code>/login</code> there to sign in to this isolated account.
        </p>
      ) : adding ? (
        <AccountAuthChoice
          editor={editor}
          working={working}
          withApiKey={withApiKey}
          onAuth={onAuth}
        />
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
            className={EDITOR_INPUT_CLASS}
          />
        </label>
        {withApiKey ? (
          <label className="h-full min-w-0 flex-1 border-l border-content/10">
            <span className="sr-only">API key</span>
            <SecretInput
              revealLabel="API key"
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
              wrapperClassName="h-full"
              className={EDITOR_INPUT_CLASS}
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
          {submitLabel(withApiKey, adding, working, isAntigravity)}
        </button>
      </div>
    </form>
  );
}

/** A new account's sign-in method, Subscription or API key, and what it means. */
function AccountAuthChoice({
  editor,
  working,
  withApiKey,
  onAuth,
}: {
  editor: AccountEditor;
  working: boolean;
  withApiKey: boolean;
  onAuth: (auth: ProviderAccountAuth) => void;
}) {
  return (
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
  );
}
