// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type ReactNode } from "react";
import { useLockOverscroll } from "../../../../shared/hooks/useLockOverscroll";
import { LoaderCircle, MessageSquare, Settings, Trash2 } from "../../../../shared/ui/icons";
import { FolderIconButton } from "../../../../shared/ui/FolderIconButton";
import { SearchableSelect } from "../../../../shared/ui/SearchableSelect";
import { SearchableProjectPicker } from "../../../projects/ui/SearchableProjectPicker";
import type { RecentProject } from "../../../projects/model/recents";
import { ToggleSwitch } from "../ToggleSwitch";
import { ModelPicker } from "../../../sessions/ui/ModelPicker";
import { AccessPicker } from "../../../sessions/ui/AccessPicker";
import type { HarnessId } from "../../../sessions/model/session";
import { ENGINE_HARNESSES } from "../../model/builtinSetups";
import type { EngineGuideline } from "../../model/engineGuidelines";
import { MEMORY_ENGINE_ORIGIN } from "../../../memory/model/memoryEngine";
import { reasonText, reportError } from "../../../notifications/model/errorNotices";

/*
 * The automation editor's look, for the built-in agents (Proxy, Auditor,
 * Background jobs): the same header, section titles, bordered settings rows and
 * pill selects, so a built-in reads as one more automation.
 */

const projectBaseName = (project: string) =>
  project.replace(/\\/g, "/").split("/").filter(Boolean).pop() || project;

/** The panels' main and other actions: the app's buttons (`.btn` in styles/index.css). */
export const ACTION_FILLED = "btn btn-primary btn-sm";
export const ACTION_OUTLINE = "btn btn-sm";

export function PanelShell({
  title,
  status,
  actions,
  tabs,
  children,
}: {
  title: string;
  /** The line under the title: on/off switch and a short state. */
  status?: ReactNode;
  actions?: ReactNode;
  tabs?: ReactNode;
  children: ReactNode;
}) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="relative w-full shrink-0 border-b border-stroke">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-2.5 px-8 pt-5">
          <div className="flex items-start gap-6">
            <h1 className="min-w-0 flex-1 truncate text-[20px] font-semibold leading-tight text-content">
              {title}
            </h1>
            {actions ? (
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                {actions}
              </div>
            ) : null}
          </div>
          {status ? (
            <div className="flex min-w-0 items-center gap-2 text-[12px] text-content/50">
              {status}
            </div>
          ) : null}
          {tabs ?? <div className="pb-3" />}
        </div>
      </div>
      <div ref={lockOverscroll} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none">
        <div className="mx-auto w-full max-w-5xl space-y-8 px-8 py-5 pb-10">{children}</div>
      </div>
    </div>
  );
}

/**
 * The automation editor's frame for a built-in set up per project: the title,
 * the actions, and the line under it with the on/off switch, the project, and a
 * menu holding Remove — laid out exactly as "Start from scratch" is.
 */
export function EditorFrame({
  title,
  actions,
  enabled,
  enabledLabel,
  onEnabledChange,
  project,
  isNew,
  cwd,
  recents,
  onPickProject,
  notice,
  removeLabel,
  onRemove,
  chat,
  chatLabel,
  defaultChatOpen = false,
  children,
}: {
  title: string;
  actions: ReactNode;
  /** The agent's conversation, opened beside Settings via a segmented icon tab bar. */
  chat?: ReactNode;
  chatLabel?: string;
  /** Open directly into Chat by default when a chat view exists (e.g. Proxy). */
  defaultChatOpen?: boolean;
  enabled: boolean;
  /** Names what the switch turns on and off, for its label. */
  enabledLabel: string;
  onEnabledChange: (enabled: boolean) => void;
  project: string;
  isNew: boolean;
  cwd: string;
  recents: RecentProject[];
  onPickProject: (path: string) => void;
  notice?: ReactNode;
  removeLabel?: string;
  onRemove?: () => void;
  children: ReactNode;
}) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const [chatOpen, setChatOpen] = useState(() => defaultChatOpen && Boolean(chat));
  const showChat = chatOpen && Boolean(chat);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="relative w-full shrink-0 border-b border-stroke">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-2.5 px-8 pt-5">
          <header className="flex flex-col gap-2.5">
            <div className="flex items-start gap-6">
              <h1 className="min-w-0 flex-1 truncate text-[20px] font-semibold leading-tight text-content">
                {title}
              </h1>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                {chat ? (
                  <div
                    role="tablist"
                    aria-label={`${title} views`}
                    className="inline-flex items-center gap-0.5 rounded-lg border border-content/10 bg-content/4 p-0.5 text-[12px]"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={showChat}
                      title={chatLabel ?? "Chat"}
                      onClick={() => setChatOpen(true)}
                      className={`inline-flex h-6.5 items-center gap-1.5 rounded-md px-2.5 font-medium transition-colors ${
                        showChat
                          ? "bg-selection text-content shadow-xs"
                          : "text-content/55 hover:bg-content/5 hover:text-content"
                      }`}
                    >
                      <MessageSquare className="size-3.5" strokeWidth={1.75} />
                      <span>Chat</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!showChat}
                      title="Settings"
                      onClick={() => setChatOpen(false)}
                      className={`inline-flex h-6.5 items-center gap-1.5 rounded-md px-2.5 font-medium transition-colors ${
                        !showChat
                          ? "bg-selection text-content shadow-xs"
                          : "text-content/55 hover:bg-content/5 hover:text-content"
                      }`}
                    >
                      <Settings className="size-3.5" strokeWidth={1.75} />
                      <span>Settings</span>
                    </button>
                  </div>
                ) : null}
                {!showChat ? actions : null}
              </div>
            </div>
            <div className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-[12px] text-content/55">
              <ToggleSwitch
                label={enabled ? `Turn off ${enabledLabel}` : `Turn on ${enabledLabel}`}
                on={enabled}
                onChange={onEnabledChange}
                compact
              />
              <span className={`shrink-0 font-medium ${enabled ? "text-emerald-400/90" : "text-content/45"}`}>
                {enabled ? "On" : "Off"}
              </span>
              <span aria-hidden className="ml-1 h-3 w-px shrink-0 bg-content/15" />
              {isNew ? (
                <SearchableProjectPicker
                  cwd={project || cwd}
                  recents={recents}
                  onSelectProject={onPickProject}
                />
              ) : (
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 truncate font-medium text-content/85" title={projectBaseName(project)}>
                    {projectBaseName(project)}
                  </span>
                  {project ? <FolderIconButton path={project} label={`Open ${projectBaseName(project)} folder`} /> : null}
                </span>
              )}
              {notice}
              {onRemove ? (
                <>
                  <span aria-hidden className="ml-auto h-3 w-px shrink-0 bg-content/15" />
                  <button
                    type="button"
                    title={removeLabel ?? "Remove from this project"}
                    aria-label={removeLabel ?? "Remove from this project"}
                    onClick={onRemove}
                    className="inline-flex h-6.5 shrink-0 items-center gap-1 rounded-md px-2 text-[11.5px] text-content/50 transition-colors hover:bg-red-500/12 hover:text-red-300"
                  >
                    <Trash2 className="size-3.5" strokeWidth={1.75} />
                    <span>Remove</span>
                  </button>
                </>
              ) : null}
            </div>
          </header>
          <div className="pb-4" />
        </div>
      </div>
      {showChat ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{chat}</div>
      ) : (
        <div ref={lockOverscroll} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none">
          <div className="mx-auto w-full max-w-5xl space-y-8 px-8 py-5 pb-10">{children}</div>
        </div>
      )}
    </div>
  );
}

export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2 px-1">
      <h2 className="mr-auto text-[12px] font-medium text-content/50">{children}</h2>
      {aside}
    </div>
  );
}

/** One of the engine's fixed guidelines, read-only, as the agent receives it. */
export function GuidelineBlock({ guideline }: { guideline: EngineGuideline }) {
  return (
    <details open className="group/guide px-3 py-2.5">
      <summary className="flex cursor-default list-none items-baseline gap-2">
        <span className="text-[12px] font-medium text-content/75">{guideline.title}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-content/40">{guideline.use}</span>
        <span className="shrink-0 font-mono text-[10px] text-content/30" title="Fixed in the Incord engine">
          {guideline.source}
        </span>
      </summary>
      <p className="mt-1.5 whitespace-pre-wrap text-[12.5px] leading-relaxed text-content/65 select-text">
        {guideline.text}
      </p>
    </details>
  );
}

/** One trigger, as a sentence of pills: the automation editor's trigger row. */
export function TriggerLine({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-10 items-center gap-2.5 py-1">
      <span className="grid size-3.5 shrink-0 place-items-center text-content/45">{icon}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-content/70">
        {children}
      </div>
    </div>
  );
}

export function Pill({
  label,
  value,
  options,
  onChange,
  disabled,
  align,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
  align?: "start" | "end";
}) {
  return (
    <SearchableSelect
      variant="pill"
      searchable={options.length > 8}
      label={label}
      value={value}
      options={options}
      onChange={onChange}
      disabled={disabled}
      align={align}
      placeholder="Choose…"
    />
  );
}

/**
 * The model picker under the instructions, as in the automation editor: the
 * same Watchman picker, limited to the agent CLIs the Incord engine runs, and
 * read from Watchman's own model list, so nothing connects while it is set up.
 * `checker` adds the auditor's second model, on the same CLI: the one that checks
 * each finding against the code before it reaches the owner.
 */
export function PickerBar({
  harness,
  model,
  modelSettings,
  project,
  label,
  checker,
  harnesses = ENGINE_HARNESSES,
  onChange,
  onSettingsChange,
}: {
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
  project: string;
  /** Kept for caller compatibility; all built-ins follow the main selected provider account. */
  slotKey?: string;
  /** Names the main model when a second one sits beside it. */
  label?: string;
  /** What the built-in can run on; the engine's agent CLIs unless it says more. */
  harnesses?: readonly HarnessId[];
  checker?: { model: string; onChange: (model: string) => void };
  onChange: (harness: HarnessId, model: string) => void;
  onSettingsChange: (settings: Record<string, string>) => void;
}) {
  const tag = (text: string) => <span className="px-1 text-[11px] text-content/40">{text}</span>;
  return (
    <div className="flex items-center gap-1 px-2 pb-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {label ? tag(label) : null}
        <ModelPicker
          harness={harness}
          model={model}
          values={modelSettings}
          project={project || undefined}
          allowedHarnesses={harnesses}
          onChange={onChange}
          onSettingsChange={onSettingsChange}
        />
        {checker ? (
          <>
            {tag("Checker")}
            <ModelPicker
              harness={harness}
              model={checker.model}
              values={modelSettings}
              project={project || undefined}
              allowedHarnesses={[harness]}
              hideSettings
              onChange={(_, next) => checker.onChange(next)}
              onSettingsChange={onSettingsChange}
            />
          </>
        ) : null}
        <AccessPicker
          value="auto"
          onChange={() => undefined}
          lockedNote="Fixed for Incord's built-in agents: the Incord engine runs them itself and sets what they may do."
        />
      </div>
    </div>
  );
}

export function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      <div className="flex items-baseline gap-2 px-1">
        <h2 className="mr-auto text-[12px] font-medium text-content/50">{title}</h2>
        {aside}
      </div>
      <div className="mt-3 divide-y divide-content/8 rounded-md border border-content/10">
        {children}
      </div>
    </section>
  );
}

export function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-2.5">
      <span className="min-w-0">
        <span className="block text-[12px] text-content/75">{label}</span>
        {hint ? (
          <span className="mt-0.5 block text-[11px] leading-snug text-content/40">{hint}</span>
        ) : null}
      </span>
      <span className="shrink-0">{children}</span>
    </div>
  );
}

export function NumberField({
  label,
  value,
  min,
  max,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  return (
    <input
      type="number"
      aria-label={label}
      value={value}
      min={min}
      max={max}
      disabled={disabled}
      onChange={(event) => {
        const next = Math.round(Number(event.target.value));
        if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, next)));
      }}
      className="h-7 w-24 rounded-md border border-content/10 bg-transparent px-2 text-right text-[12px] text-content tabular-nums outline-none focus:border-content/25 disabled:opacity-40"
    />
  );
}

export function PanelLoading({ label }: { label: string }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-[12px] text-content/45">
      <LoaderCircle className="size-4 animate-spin" />
      {label}
    </div>
  );
}

/** Where a panel's content would be when it could not be read; the reason is in a notification card. */
export function PanelUnavailable({ what }: { what: string }) {
  return (
    <div className="mx-auto w-full max-w-5xl px-8 py-8">
      <p className="text-[12px] leading-snug text-content/45">Nothing to show for {what} right now.</p>
    </div>
  );
}

/** Says in a notification card that a panel could not be read from the Incord engine. */
export function reportUnavailable(key: string, what: string, reason: unknown) {
  reportError(
    key,
    `Couldn't load ${what}`,
    {
      say: "Watchman could not reach Incord on this computer. Make sure Incord is running, then try again.",
      details: `Watchman reads this from the Incord engine at ${MEMORY_ENGINE_ORIGIN}. ${reasonText(reason)}`,
    },
  );
}

/** A save's confirmation; a failed save is said in a notification card. */
export function SaveNote({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <span role="status" className="text-[12px] text-emerald-400">
      {message}
    </span>
  );
}

