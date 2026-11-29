// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { RotateCcw, Search } from "../../../shared/ui/icons";
import { Group } from "./settingsControls";
import { IS_MAC } from "../../../platform/tauri/platform";
import {
  currentKeybindings,
  filterKeybindings,
  loadKeybindingOverrides,
  loadQuickComposerEnabled,
  loadQuickComposerShortcut,
  saveKeybindingOverride,
  saveQuickComposerEnabled,
  saveQuickComposerShortcut,
  subscribeKeybindings,
  validateKeybindingShortcut,
  type KeybindingOverride,
} from "../model/settings";
import { setQuickComposerShortcut } from "../../quick-composer/model/quickComposer";
import {
  isGlobalShortcut,
  QUICK_COMPOSER_DEFAULT_SHORTCUT,
  quickComposerShortcutLabel,
  quickComposerShortcutPreview,
  shortcutFromKeyEvent,
} from "../../quick-composer/model/quickComposerShortcut";

type ShortcutModifier = "metaKey" | "ctrlKey" | "altKey" | "shiftKey";
type HeldModifiers = Record<ShortcutModifier, boolean>;

function shortcutModifier(event: KeyboardEvent): ShortcutModifier | null {
  if (event.key === "Meta" || event.code.startsWith("Meta")) return "metaKey";
  if (event.key === "Control" || event.code.startsWith("Control")) return "ctrlKey";
  if (event.key === "Alt" || event.code.startsWith("Alt")) return "altKey";
  if (event.key === "Shift" || event.code.startsWith("Shift")) return "shiftKey";
  return null;
}

function combinedModifiers(event: KeyboardEvent, held: HeldModifiers): HeldModifiers {
  return {
    metaKey: event.metaKey || held.metaKey,
    ctrlKey: event.ctrlKey || held.ctrlKey,
    altKey: event.altKey || held.altKey,
    shiftKey: event.shiftKey || held.shiftKey,
  };
}

function handleRecorderKeyDown(
  event: KeyboardEvent,
  held: MutableRefObject<HeldModifiers>,
  setRecording: (next: boolean) => void,
  setError: (next: string | null) => void,
  setPreview: (next: string) => void,
  run: (action: () => void | Promise<void>) => Promise<void>,
  onDisable: () => void | Promise<void>,
  onApply: (shortcut: string) => void | Promise<void>,
) {
  const bare = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
  if (bare && event.code === "Tab") {
    setRecording(false);
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.code === "Escape") {
    setRecording(false);
    setError(null);
    return;
  }
  if (bare && (event.code === "Backspace" || event.code === "Delete")) {
    void run(onDisable);
    return;
  }
  const modifier = shortcutModifier(event);
  if (modifier) held.current[modifier] = true;
  const modifiers = combinedModifiers(event, held.current);
  setPreview(quickComposerShortcutPreview(modifiers, modifier ? undefined : event.code, event.key));
  if (modifier) return;
  const next = shortcutFromKeyEvent({ ...modifiers, code: event.code });
  if (next) void run(() => onApply(next));
}

function handleRecorderKeyUp(
  event: KeyboardEvent,
  held: MutableRefObject<HeldModifiers>,
  setPreview: (next: string) => void,
) {
  const modifier = shortcutModifier(event);
  if (!modifier) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  held.current[modifier] = false;
  const modifiers = combinedModifiers(event, held.current);
  modifiers[modifier] = false;
  setPreview(quickComposerShortcutPreview(modifiers));
}

function useShortcutRecorder(
  onApply: (shortcut: string) => void | Promise<void>,
  onDisable: () => void | Promise<void>,
) {
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState("");
  const held = useRef<HeldModifiers>({
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
  });

  const run = async (action: () => void | Promise<void>) => {
    setRecording(false);
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  };

  const beginRecording = () => {
    held.current = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    setPreview("");
    setError(null);
    setRecording(true);
  };

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) =>
      handleRecorderKeyDown(
        event, held, setRecording, setError, setPreview, run, onDisable, onApply,
      );
    const onKeyUp = (event: KeyboardEvent) => handleRecorderKeyUp(event, held, setPreview);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [onApply, onDisable, recording]);

  return { recording, setRecording, busy, error, preview, run, beginRecording };
}

function ShortcutEditor({
  name,
  display,
  resetVisible,
  onApply,
  onDisable,
  onReset,
}: {
  name: string;
  display: string | null;
  resetVisible: boolean;
  onApply: (shortcut: string) => void | Promise<void>;
  onDisable: () => void | Promise<void>;
  onReset: () => void | Promise<void>;
}) {
  const r = useShortcutRecorder(onApply, onDisable);
  const inputValue = r.recording || r.busy ? r.preview || "Record…" : (display ?? "Disabled");
  const borderClass =
    display === null
      ? "border-dashed border-content/15 text-content/35"
      : "border-content/15 text-content/80 hover:bg-content/10";

  return (
    <div className="relative w-40 shrink-0">
      <div className="flex items-center gap-0.5">
        <input
          type="text"
          readOnly
          aria-label={`Change ${name} shortcut`}
          data-shortcut-recorder-active={r.recording ? "true" : undefined}
          aria-busy={r.busy || undefined}
          value={inputValue}
          onFocus={r.beginRecording}
          onClick={r.beginRecording}
          onBlur={() => r.setRecording(false)}
          className={`h-6 w-28 shrink-0 truncate rounded-md border bg-transparent px-1.5 py-0 font-mono text-[11px] leading-none outline-none focus:border-accent ${
            r.busy ? "opacity-50" : ""
          } ${borderClass}`}
        />
        {resetVisible ? (
          <button
            type="button"
            aria-label={`Reset ${name} shortcut`}
            disabled={r.busy}
            onClick={() => void r.run(onReset)}
            className="rounded-md px-1 py-1 text-content/35 hover:bg-content/10 hover:text-content disabled:opacity-50"
          >
            <RotateCcw className="size-3.5" />
          </button>
        ) : null}
      </div>
      {r.recording ? (
        <p
          className="pointer-events-none absolute top-1/2 right-full z-40 mr-3 -translate-y-1/2 text-[10px] whitespace-nowrap text-content/50"
          aria-live="polite"
        >
          Del disables · Esc cancels
        </p>
      ) : null}
      {r.error ? (
        <p
          role="alert"
          className="absolute top-full left-0 z-40 mt-1.5 w-max max-w-64 rounded-md border border-content/10 bg-background-base/95 px-2 py-1 text-[11px] whitespace-nowrap text-red-400 shadow-lg"
        >
          {r.error}
        </p>
      ) : null}
    </div>
  );
}

function QuickComposerShortcutEditor() {
  const [shortcut, setShortcut] = useState(loadQuickComposerShortcut);
  const [enabled, setEnabled] = useState(loadQuickComposerEnabled);
  const apply = async (next: string) => {
    if (!isGlobalShortcut(next))
      throw new Error("Quick Composer needs ⌘ or Ctrl as a global hotkey");
    validateKeybindingShortcut("App: Quick Composer", next);
    if (enabled) await setQuickComposerShortcut(true, next);
    saveQuickComposerShortcut(next);
    setShortcut(next);
  };
  const reset = async () => {
    validateKeybindingShortcut("App: Quick Composer", QUICK_COMPOSER_DEFAULT_SHORTCUT);
    await setQuickComposerShortcut(true, QUICK_COMPOSER_DEFAULT_SHORTCUT);
    saveQuickComposerEnabled(true);
    saveQuickComposerShortcut(QUICK_COMPOSER_DEFAULT_SHORTCUT);
    setShortcut(QUICK_COMPOSER_DEFAULT_SHORTCUT);
    setEnabled(true);
  };
  return (
    <ShortcutEditor
      name="quick composer"
      display={enabled ? quickComposerShortcutLabel(shortcut) : null}
      resetVisible={enabled !== true || shortcut !== QUICK_COMPOSER_DEFAULT_SHORTCUT}
      onApply={apply}
      onDisable={async () => {
        await setQuickComposerShortcut(false);
        saveQuickComposerEnabled(false);
        setEnabled(false);
      }}
      onReset={reset}
    />
  );
}

function KeybindingShortcutEditor({
  command,
  display,
  modified,
  onSave,
}: {
  command: string;
  display: string | null;
  modified: boolean;
  onSave: (command: string, override: KeybindingOverride) => void | Promise<void>;
}) {
  return (
    <ShortcutEditor
      name={command}
      display={display}
      resetVisible={modified}
      onApply={(shortcut) => onSave(command, { shortcut })}
      onDisable={() => onSave(command, { disabled: true })}
      onReset={() => onSave(command, {})}
    />
  );
}

export function KeybindingsPage() {
  const [query, setQuery] = useState("");
  const [overrides, setOverrides] = useState(loadKeybindingOverrides);
  useEffect(() => subscribeKeybindings(() => setOverrides(loadKeybindingOverrides())), []);
  const rows = useMemo(() => filterKeybindings(currentKeybindings(), query), [query, overrides]);

  const save = async (command: string, override: KeybindingOverride) => {
    const next = saveKeybindingOverride(command, override);
    if (IS_MAC) await invoke("keybindings_set_overrides", { overrides: next });
  };

  return (
    <Group
      title="Shortcuts"
      description="Click a shortcut to record new keys. Press Delete while recording to disable it."
      action={
        <div className="flex items-center gap-3">
          <span className="shrink-0 text-[12px] text-content/40 tabular-nums">
            {rows.length} {rows.length === 1 ? "binding" : "bindings"}
          </span>
          <label className="flex h-7 w-44 shrink-0 items-center gap-2 rounded-md border border-content/10 px-2 text-content/45 focus-within:border-content/20">
            <Search className="size-3.5 shrink-0" strokeWidth={1.75} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter"
              aria-label="Filter keybindings"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 bg-transparent text-[12px] text-content outline-none placeholder:text-content/35"
            />
          </label>
        </div>
      }
    >
      <div className="flex items-center border-b border-stroke bg-content/5 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-content/40">
        <span className="min-w-0 flex-1">Command</span>
        <span className="w-40 shrink-0">Keybinding</span>
        <span className="w-28 shrink-0">When</span>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-3 text-[12px] text-content/45">No matching bindings</p>
      ) : (
        rows.map((row) => {
          const override = overrides[row.command];
          const disabled = override?.disabled === true;
          return (
            <div
              key={row.command}
              className="flex h-11 items-center border-b border-content/5 px-4 text-[12px] last:border-b-0"
            >
              <span className={`min-w-0 flex-1 truncate ${disabled ? "text-content/45" : ""}`}>
                {row.command}
              </span>
              {row.fixed ? (
                <span className="w-40 shrink-0">
                  <span className="inline-block h-6 w-28 truncate rounded-md border border-content/10 px-1.5 font-mono text-[11px] leading-6 text-content/60">
                    {row.keys}
                  </span>
                </span>
              ) : row.command === "App: Quick Composer" ? (
                <QuickComposerShortcutEditor />
              ) : (
                <KeybindingShortcutEditor
                  command={row.command}
                  display={disabled ? null : row.keys}
                  modified={Boolean(override)}
                  onSave={save}
                />
              )}
              <span className="w-28 shrink-0 font-mono text-[11px] text-content/40">{row.when}</span>
            </div>
          );
        })
      )}
    </Group>
  );
}
