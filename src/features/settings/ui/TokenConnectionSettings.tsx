// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { PrivateText, SecretInput } from "../../../shared/ui/PrivateText";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { OfflineBadge } from "../../../shared/ui/OfflineBadge";
import { isOfflineError, useReportInlineError } from "../../notifications/model/networkStatus";
import { Row } from "./settingsControls";
import type { useTokenConnection } from "./useTokenConnection";

/**
 * The fields of an inbox source connected by token, for the cards in
 * `InboxSettings.tsx`: GitLab and ADO (`TokenUrlConnection`, URL and token),
 * and Linear (token only, from the parts below).
 */

const FIELD_CLASS =
  "flex h-7 w-52 max-w-full shrink-0 items-center rounded-md border border-content/10 px-2 focus-within:border-content/20";
const INPUT_CLASS =
  "min-w-0 flex-1 bg-transparent text-[12px] text-content outline-none placeholder:text-content/35";

export function UrlField({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className={FIELD_CLASS}>
      <input
        type="url"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="url"
        spellCheck={false}
        className={INPUT_CLASS}
      />
    </label>
  );
}

/** A secret field; Enter connects, as the Connect button does. */
export function TokenField({
  label,
  placeholder,
  value,
  onChange,
  onSave,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onSave: () => Promise<void>;
}) {
  return (
    <div className="w-52 max-w-full shrink-0">
      <SecretInput
        revealLabel="token"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void onSave();
        }}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        className="h-7 w-full min-w-0 rounded-md border border-content/10 bg-transparent pl-2 text-[12px] text-content outline-none placeholder:text-content/35 focus:border-content/20"
      />
    </div>
  );
}

export function ConnectButton({
  busy,
  token,
  onSave,
}: {
  busy: boolean;
  token: string;
  onSave: () => Promise<void>;
}) {
  return (
    <SecondaryButton
      onClick={() => void onSave()}
      disabled={busy || !token.trim()}
    >
      {busy ? "Saving" : "Connect"}
    </SecondaryButton>
  );
}

export function ConnectionError({ error }: { error: string | null }) {
  useReportInlineError("settings:connection", "Connection failed", error);
  if (!error || !isOfflineError(error)) return null;
  return (
    <div className="border-b border-content/5 px-4 pb-3 last:border-b-0">
      <OfflineBadge compact />
    </div>
  );
}

/** A source reached at a URL with a token: GitLab and ADO. */
export function TokenUrlConnection({
  description,
  urlLabel,
  urlPlaceholder,
  tokenLabel,
  tokenPlaceholder,
  connection,
}: {
  description: string;
  urlLabel: string;
  urlPlaceholder: string;
  tokenLabel: string;
  tokenPlaceholder: string;
  connection: ReturnType<typeof useTokenConnection>;
}) {
  const { url, token, connected, busy, error, onSave, onDisconnect } =
    connection;
  return (
    <>
      <Row label="Connection" description={description}>
        {connected ? (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <span className="inline-flex max-w-56 min-w-0 items-center text-[12px] text-content/50">
              <PrivateText value={url} label="site URL" showEye />
            </span>
            <SecondaryButton
              onClick={() => void onDisconnect()}
              disabled={busy}
            >
              Disconnect
            </SecondaryButton>
          </div>
        ) : (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <UrlField
              label={urlLabel}
              placeholder={urlPlaceholder}
              value={url}
              onChange={connection.setUrl}
            />
            <TokenField
              label={tokenLabel}
              placeholder={tokenPlaceholder}
              value={token}
              onChange={connection.setToken}
              onSave={onSave}
            />
            <ConnectButton busy={busy} token={token} onSave={onSave} />
          </div>
        )}
      </Row>
      <ConnectionError error={error} />
    </>
  );
}
