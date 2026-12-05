// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { SecretInput } from "../../../shared/ui/PrivateText";
import { refreshIncodeCatalog } from "../../../integrations/harness/providers/incode/incodeCatalog";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { HARNESS_TITLE } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  Block,
  Card,
  ConfirmDialog,
  DANGER_BUTTON,
  INPUT,
  PRIMARY_BUTTON,
  Row,
  SECONDARY_BUTTON,
  type PendingConfirm,
} from "../../team/ui/parts";
import {
  KEY_PROVIDERS,
  providerKeysStatus,
  removeProviderKey,
  saveProviderKey,
  type KeyProvider,
  type ProviderKeyStatus,
} from "../model/providerKeys";

type Loaded = Partial<Record<KeyProvider, ProviderKeyStatus[]>>;
type Editing = { provider: KeyProvider; name: string; value: string } | null;

const ERROR_KEY = "providers:api-keys";

/**
 * Settings › Providers › API keys: keys for provider CLIs that call API models
 * (Incord Code's are the `key_env` names in its admin.json). Saved in the OS
 * credential store and handed only to that CLI when Watchman starts it; once
 * saved, a key is never shown again — only whether one is set.
 */
export function ProviderKeysSettings() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);

  const load = useCallback(async () => {
    const next: Loaded = {};
    const failures: string[] = [];
    await Promise.all(
      KEY_PROVIDERS.map(async (provider) => {
        try {
          next[provider] = await providerKeysStatus(provider);
        } catch (reason) {
          failures.push(`${HARNESS_TITLE[provider]}: ${reasonText(reason)}`);
        }
      }),
    );
    if (failures.length)
      reportError(ERROR_KEY, "Couldn't read saved API keys", {
        say: "Your saved API keys could not be read. Try again in a moment.",
        details: failures.join("\n"),
      });
    else clearError(ERROR_KEY);
    setLoaded(next);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** A new key can change which API agents Incord Code offers, so it is asked again. */
  const afterChange = async (provider: KeyProvider) => {
    await load();
    if (provider === "incode") void refreshIncodeCatalog();
  };

  const save = async () => {
    if (!editing || !editing.value.trim()) return;
    setBusy(true);
    try {
      await saveProviderKey(editing.provider, editing.name, editing.value);
      clearError(ERROR_KEY);
      const provider = editing.provider;
      setEditing(null);
      await afterChange(provider);
    } catch (reason) {
      reportError(ERROR_KEY, `Couldn't save ${editing.name}`, {
        say: "Your key was not saved. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (provider: KeyProvider, name: string) => {
    try {
      await removeProviderKey(provider, name);
      clearError(ERROR_KEY);
      await afterChange(provider);
    } catch (reason) {
      reportError(ERROR_KEY, `Couldn't remove ${name}`, {
        say: "Your key was not removed. Try again in a moment.",
        details: reasonText(reason),
      });
    }
  };

  const rows = KEY_PROVIDERS.flatMap((provider) =>
    (loaded?.[provider] ?? []).map((status) => ({ provider, ...status })),
  );

  return (
    <Card
      title="CLI Environment Keys (System Keychain)"
      description="Optional single-variable environment keys kept in your OS credential store for CLI launchers (never injected into Claude Code or Codex, where an API key would override your subscription sign-in). For multi-key Gemini, OpenAI/ChatGPT, Free/Paid pools and serial 429 fallback across Incode, Inagent, Insi, and Chat, use the Global API Keys pool above."
    >
      {loaded === null ? (
        <Block>
          <span className="text-[12px] text-content/45">Reading saved keys…</span>
        </Block>
      ) : rows.length === 0 ? (
        <Block>
          <span className="text-[12px] text-content/45">
            No installed provider asks for an API key. Incord Code lists the ones it needs in its admin.json.
          </span>
        </Block>
      ) : (
        rows.map(({ provider, name, set }) => {
          const open = editing?.provider === provider && editing.name === name;
          return (
            <Row
              key={`${provider}:${name}`}
              label={
                <span className="inline-flex items-center gap-2">
                  <HarnessIcon harness={provider} className="size-4" />
                  {HARNESS_TITLE[provider]}
                  <code className="rounded bg-content/[0.06] px-1.5 py-0.5 font-mono text-[11px] font-normal text-content/70">
                    {name}
                  </code>
                </span>
              }
              description={set ? "Saved" : "Not set"}
            >
              {open ? (
                <form
                  className="flex items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                  }}
                >
                  <SecretInput
                    revealLabel={name}
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    aria-label={`${name} for ${HARNESS_TITLE[provider]}`}
                    value={editing.value}
                    onChange={(event) => setEditing({ ...editing, value: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setEditing(null);
                    }}
                    placeholder="Paste the key"
                    wrapperClassName="w-64"
                    className={INPUT}
                  />
                  <button type="submit" className={PRIMARY_BUTTON} disabled={busy || !editing.value.trim()}>
                    {busy ? "Saving…" : "Save"}
                  </button>
                  <button type="button" className={SECONDARY_BUTTON} onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    onClick={() => setEditing({ provider, name, value: "" })}
                  >
                    {set ? "Replace" : "Add key"}
                  </button>
                  {set ? (
                    <button
                      type="button"
                      className={DANGER_BUTTON}
                      onClick={() =>
                        setConfirm({
                          title: `Remove ${name}?`,
                          body: `${HARNESS_TITLE[provider]} will no longer get this key from Watchman. A key you set yourself in your environment is not touched.`,
                          confirmLabel: "Remove key",
                          danger: true,
                          run: () => void remove(provider, name),
                        })
                      }
                    >
                      Remove
                    </button>
                  ) : null}
                </>
              )}
            </Row>
          );
        })
      )}
      {confirm ? (
        <ConfirmDialog
          {...confirm}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            confirm.run();
          }}
        />
      ) : null}
    </Card>
  );
}
