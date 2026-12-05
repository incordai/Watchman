// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { SecretInput } from "../../../shared/ui/PrivateText";
import { engineUsage, syncResearchToEngine, usedOf, type EngineUsage } from "../../chat/model/research/researchEngineSync";
import { loadResearchSettings, type ResearchSettings } from "../../chat/model/research/researchSettings";
import { PROVIDER_LIMITS } from "../../chat/model/research/webLimits";
import { removeKey, saveKey, savedKeysStatus, type KeyField } from "../../chat/model/research/savedKeys";
import { WEB_PROVIDER_IDS, WEB_PROVIDERS, webProviderStore } from "../../chat/model/research/webProviders";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON, DANGER_BUTTON } from "../../team/ui/parts";
import { Group, Row, Select, Toggle } from "./settingsControls";

/*
 * Settings › Research › Web search: who runs Research's web searches. The
 * memory engine runs them (for Chat, every agent and Insi): the built-in
 * choice is its own free search; the others are paid APIs used with the
 * owner's own key (chat/model/research/webProviders.ts), each shown with its
 * limits in plain words (webLimits.ts) and today's or this month's usage as
 * the engine counts it, and with the switch that lets it go past the free
 * quota. Keys are saved to the OS credential store through provider_keys.rs
 * and copied into the engine (researchEngineSync.ts, research_engine.rs);
 * never read back here: only whether each is set. Rendered by
 * ResearchSettings.tsx.
 */

const ERROR_KEY = "research:web-search-keys";
const SYNC_ERROR_KEY = "research:engine-sync";

/** Brings the engine up to date with Settings › Research; a failure is said, never thrown. */
export function syncResearch(settings: ResearchSettings = loadResearchSettings()): void {
  syncResearchToEngine(settings).then(
    () => clearError(SYNC_ERROR_KEY),
    (reason) =>
      reportError(SYNC_ERROR_KEY, "Research's keys didn't reach the memory engine", {
        say: "Your research keys were not passed on, so research may not work yet. Check that Incord is running, then try again.",
        details: reasonText(reason),
      }),
  );
}
const PERIOD: Record<"day" | "month" | "once", string> = { day: "today", month: "this month", once: "so far" };

/** "Window note" for the time-window row: what the chosen provider can't cover. */
export function webWindowNote(settings: ResearchSettings): string | null {
  if (settings.webSearch === "builtin") return null;
  const limits = PROVIDER_LIMITS[settings.webSearch];
  const name = WEB_PROVIDERS[settings.webSearch].name;
  if (!limits.filtersByDate) return `${name} can't search by date: its results are filtered to the window afterwards.`;
  if (limits.maxDays !== null && limits.maxDays < settings.windowDays) {
    return `${name} searches back ${limits.maxDays} days at most, so its part covers ${limits.maxDays} of the ${settings.windowDays} days.`;
  }
  return null;
}

function KeyFieldRow({
  field,
  name,
  status,
  editing,
  busy,
  onStartEdit,
  onChangeValue,
  onCancel,
  onSave,
  onRemove,
}: {
  field: KeyField;
  name: string;
  status: { name: string; set: boolean }[] | null;
  editing: { name: string; value: string } | null;
  busy: boolean;
  onStartEdit: () => void;
  onChangeValue: (value: string) => void;
  onCancel: () => void;
  onSave: () => void;
  onRemove: () => void;
}) {
  const set = status?.find((s) => s.name === field.name)?.set ?? false;
  const open = editing?.name === field.name;
  return (
    <Row
      label={field.label}
      description={status === null ? "Reading…" : set ? "Saved in your system's credential store" : "Not set"}
    >
      {open ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onSave();
          }}
        >
          <SecretInput
            revealLabel={`${name} ${field.label}`}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            aria-label={`${name} ${field.label}`}
            value={editing.value}
            onChange={(event) => onChangeValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onCancel();
            }}
            placeholder="Paste it here"
            wrapperClassName="w-56"
            className={INPUT}
          />
          <button type="submit" className={PRIMARY_BUTTON} disabled={busy || !editing.value.trim()}>
            {busy ? "Saving…" : "Save"}
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={onCancel}>
            Cancel
          </button>
        </form>
      ) : (
        <>
          <button type="button" className={SECONDARY_BUTTON} onClick={onStartEdit}>
            {set ? "Replace" : "Add"}
          </button>
          {set ? (
            <button type="button" className={DANGER_BUTTON} onClick={onRemove}>
              Remove
            </button>
          ) : null}
        </>
      )}
    </Row>
  );
}

/**
 * The saved-key rows of one service: `store` is the `provider_keys.rs` provider
 * its values are kept under, `name` the service as the owner knows it. Also
 * rendered by ResearchKeys.tsx for the research sources' keys.
 */
export function KeyRows({ store, name, fields }: { store: string; name: string; fields: readonly KeyField[] }) {
  const [status, setStatus] = useState<{ name: string; set: boolean }[] | null>(null);
  const [editing, setEditing] = useState<{ name: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus(await savedKeysStatus(store));
      clearError(ERROR_KEY);
    } catch (reason) {
      reportError(ERROR_KEY, `Couldn't read ${name}'s saved key`, {
        say: `The saved ${name} key could not be read. Try again in a moment.`,
        details: reasonText(reason),
      });
    }
  }, [store, name]);

  useEffect(() => {
    setEditing(null);
    void load();
  }, [load]);

  const save = async () => {
    if (!editing?.value.trim()) return;
    setBusy(true);
    try {
      await saveKey(store, editing.name, editing.value);
      setEditing(null);
      await load();
      syncResearch();
    } catch (reason) {
      reportError(ERROR_KEY, `Couldn't save ${name}'s key`, {
        say: `Your ${name} key was not saved. Try again in a moment.`,
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (field: string) => {
    try {
      await removeKey(store, field);
      await load();
      syncResearch();
    } catch (reason) {
      reportError(ERROR_KEY, `Couldn't remove ${name}'s key`, {
        say: `Your ${name} key was not removed. Try again in a moment.`,
        details: reasonText(reason),
      });
    }
  };

  return (
    <>
      {fields.map((field) => (
        <KeyFieldRow
          key={field.name}
          field={field}
          name={name}
          status={status}
          editing={editing}
          busy={busy}
          onStartEdit={() => setEditing({ name: field.name, value: "" })}
          onChangeValue={(value) => setEditing((cur) => (cur ? { ...cur, value } : null))}
          onCancel={() => setEditing(null)}
          onSave={() => void save()}
          onRemove={() => void remove(field.name)}
        />
      ))}
    </>
  );
}

export function ResearchWebSearch({
  settings,
  save,
}: {
  settings: ResearchSettings;
  save: (next: ResearchSettings) => void;
}) {
  const choice = settings.webSearch;
  const provider = choice === "builtin" ? null : WEB_PROVIDERS[choice];
  const limits = choice === "builtin" ? null : PROVIDER_LIMITS[choice];
  // The engine counts each paid search; null while it is read, or when it can't be.
  const [usage, setUsage] = useState<EngineUsage | null>(null);
  useEffect(() => {
    let live = true;
    setUsage(null);
    if (choice !== "builtin") engineUsage().then((u) => live && setUsage(u), () => live && setUsage(null));
    return () => {
      live = false;
    };
  }, [choice]);
  const used = choice !== "builtin" && limits && usage ? `${usedOf(usage[choice], limits.free.per)}` : "unknown";
  return (
    <Group
      title="Web search"
      description="Who runs Research's web searches, for Chat and for coding agents alike (the memory engine runs them). Built-in is its own search, at no cost; a provider uses your own key, kept in your system's credential store and the engine's, and sent only to that provider."
    >
      <Row
        id="research-web-search"
        label="Search with"
        description={provider ? `${provider.name}: ${limits!.words}${provider.note ? ` ${provider.note}` : ""}` : "The memory engine's own web search (free)."}
      >
        <Select
          label="Web search provider"
          value={choice}
          options={[
            { value: "builtin", label: "Built-in" },
            ...WEB_PROVIDER_IDS.map((id) => ({ value: id, label: WEB_PROVIDERS[id].name })),
          ]}
          onChange={(value) => save({ ...settings, webSearch: value as ResearchSettings["webSearch"] })}
        />
      </Row>
      {provider && choice !== "builtin" ? (
        <>
          <KeyRows store={webProviderStore(choice)} name={provider.name} fields={provider.fields} />
          {limits ? (
            <Row
              label="Allow paid use beyond the free quota"
              description={
                limits.free.searches === 0
                  ? `${provider.name} has no free searches: Research searches it only with this on.`
                  : `Used ${PERIOD[limits.free.per]}: ${used} of ${limits.free.searches} free. Off, Research stops searching ${provider.name} when the free searches are used.`
              }
            >
              <Toggle
                label="Allow paid use beyond the free quota"
                on={settings.allowPaid[choice] === true}
                onChange={(on) => save({ ...settings, allowPaid: { ...settings.allowPaid, [choice]: on } })}
              />
            </Row>
          ) : null}
        </>
      ) : null}
    </Group>
  );
}
