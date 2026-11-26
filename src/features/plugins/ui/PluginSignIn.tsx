// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { InfoTooltip } from "../../settings/ui/settingsControls";
import { reasonText } from "../../notifications/model/errorNotices";
import {
  keyState,
  listPluginSignIns,
  savePluginKey,
  signInBadge,
  signOutPlugin,
  startPluginSignIn,
  type PluginKey,
  type PluginSignIn as Entry,
} from "../model/pluginSignIn";

/** The plugin page's text field (`PluginLibrary.tsx` search): a bordered box around a bare input. */
const FIELD = "flex h-7 min-w-0 flex-1 items-center rounded-md border border-content/10 px-2 focus-within:border-content/20";
const FIELD_INPUT = "min-w-0 flex-1 bg-transparent text-[12px] text-content outline-none placeholder:text-content/35";
/** How often the list is read again while a browser sign-in is under way. */
const WAITING_POLL_MS = 2000;

/**
 * Settings › Plugins › Plugin sign-in: each plugin tool server agents reach
 * through the memory engine's index, with the key it takes (pasted once,
 * kept by the engine, shown only as set or not) or a browser sign-in for one
 * that signs in with OAuth (`model/pluginSignIn.ts`). Shown under the
 * official plugins (`settings/ui/SettingsView.tsx`).
 */
export function PluginSignIn() {
  const [servers, setServers] = useState<Entry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      setServers(await listPluginSignIns());
      setLoadError(null);
    } catch (reason) {
      setLoadError(reasonText(reason));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A browser sign-in finishes in the engine; read the list until it has.
  const waiting = servers?.some((s) => s.oauth.waiting) ?? false;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(), WAITING_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  const replace = (entry: Entry) =>
    setServers((all) => all?.map((s) => (s.server === entry.server ? entry : s)) ?? all);

  const run = async (server: string, work: () => Promise<void>) => {
    setBusy(server);
    setFailed((f) => Object.fromEntries(Object.entries(f).filter(([name]) => name !== server)));
    try {
      await work();
    } catch (reason) {
      setFailed((f) => ({ ...f, [server]: reasonText(reason) }));
    } finally {
      setBusy(null);
    }
  };

  const saveKey = (entry: Entry, key: PluginKey, value: string) =>
    run(entry.server, async () => replace(await savePluginKey(entry.server, key.name, value)));
  const signIn = (entry: Entry) =>
    run(entry.server, async () => {
      await openUrl(await startPluginSignIn(entry.server));
      await load();
    });
  const signOut = (entry: Entry) => run(entry.server, async () => replace(await signOutPlugin(entry.server)));

  return (
    <section aria-label="Plugin sign-in" className="flex flex-col gap-3 text-[12px]">
      <div className="flex items-center gap-1.5">
        <span className="text-[12px] text-content/50">Tool server credentials</span>
        <InfoTooltip text="Agents reach these plugins' tools through the memory engine. Paste a plugin's key once, or sign in with your browser; the engine keeps it on this computer and never shows it again." />
      </div>
      {loadError ? (
        <div className="flex items-center gap-2 text-content/70">
          <span className="min-w-0 flex-1">Couldn't read the plugin sign-ins: {loadError}</span>
          <button type="button" className="btn btn-sm" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : servers === null ? (
        <p className="text-content/45">Loading…</p>
      ) : servers.length === 0 ? (
        <p className="text-content/45">No installed plugin has a tool server.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {servers.map((entry) => (
            <SignInRow
              key={entry.server}
              entry={entry}
              busy={busy !== null}
              failed={failed[entry.server] ?? null}
              onSaveKey={saveKey}
              onSignIn={signIn}
              onSignOut={signOut}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** One tool server: its state, a field per key it takes, and its OAuth buttons. */
function SignInRow({
  entry,
  busy,
  failed,
  onSaveKey,
  onSignIn,
  onSignOut,
}: {
  entry: Entry;
  busy: boolean;
  failed: string | null;
  onSaveKey: (entry: Entry, key: PluginKey, value: string) => Promise<void>;
  onSignIn: (entry: Entry) => Promise<void>;
  onSignOut: (entry: Entry) => Promise<void>;
}) {
  const badge = signInBadge(entry);
  return (
    <li className="flex flex-col gap-1.5 rounded-md border border-content/10 p-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="truncate font-medium text-content">{entry.server}</span>
        <span
          className={`rounded-full px-1.5 text-[10px] ${
            badge.ok ? "bg-emerald-400/10 text-emerald-400" : "bg-amber-400/10 text-amber-300"
          }`}
        >
          {badge.label}
        </span>
        <span className="text-[11px] text-content/45">{entry.plugin}</span>
      </div>
      {entry.signIn ? <div className="text-content/60">{entry.signIn}</div> : null}
      {entry.keys.map((key) => (
        <KeyField key={key.name} entry={entry} field={key} busy={busy} onSave={onSaveKey} />
      ))}
      {entry.oauth.possible ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 text-content/60">
            {entry.oauth.waiting
              ? "Finish signing in in your browser."
              : entry.oauth.signedIn
                ? "Signed in with your browser."
                : "Signs in with your browser (OAuth)."}
          </span>
          {entry.oauth.signedIn ? (
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void onSignOut(entry)}>
              Sign out
            </button>
          ) : null}
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void onSignIn(entry)}>
            {entry.oauth.signedIn ? "Sign in again" : "Sign in"}
          </button>
        </div>
      ) : null}
      {entry.oauth.error ? <div className="text-red-300">The last sign-in failed: {entry.oauth.error}</div> : null}
      {failed ? <div className="text-red-300">{failed}</div> : null}
    </li>
  );
}

/** One key: whether it is set, a field to paste a new one, and Save / Remove. */
function KeyField({
  entry,
  field,
  busy,
  onSave,
}: {
  entry: Entry;
  field: PluginKey;
  busy: boolean;
  onSave: (entry: Entry, key: PluginKey, value: string) => Promise<void>;
}) {
  const [value, setValue] = useState("");
  const save = async (next: string) => {
    await onSave(entry, field, next);
    // The key went to the engine; nothing here keeps it.
    setValue("");
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-mono text-[11px] text-content/70">{field.name}</span>
      <span className="text-[11px] text-content/45">{keyState(field)}</span>
      <label className={FIELD}>
        <input
          type="password"
          aria-label={`${field.name} for ${entry.server}`}
          placeholder={field.set ? "Paste a new key to replace it" : "Paste the key"}
          autoComplete="off"
          spellCheck={false}
          className={FIELD_INPUT}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      <button type="button" className="btn btn-sm" disabled={busy || !value.trim()} onClick={() => void save(value)}>
        Save
      </button>
      {field.from === "engine" ? (
        <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void save("")}>
          Remove
        </button>
      ) : null}
    </div>
  );
}
