// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  ExternalLink,
  FolderOpen,
  Pencil,
  RefreshCw,
} from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { FolderIconButton } from "../../../shared/ui/FolderIconButton";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import {
  inspectHarnessBinary,
  type HarnessBinaryInspection,
} from "../../../integrations/harness/core/child";
import {
  loadProviderBinaryPath,
  providerBinaryPathChangePending,
  saveProviderBinaryPath,
  type ConfigurableBinaryProvider,
} from "../../providers/model/providerBinaryPaths";
import {
  compareSemver,
  MINIMUM_OPENCODE_VERSION,
  parseOpenCodeVersion,
} from "../../../integrations/harness/providers/opencode/opencodeProtocol";
import { revealPath } from "../../../platform/tauri/fs";
import { HARNESS_TITLE } from "../../sessions/model/session";

/**
 * The folder button beside each agent CLI in Settings › Providers
 * (`ProviderRow` in `ProvidersPage.tsx`) and its popover: where the CLI was
 * found, its version, Open location, and a global path override that applies
 * after Watchman restarts (`providers/model/providerBinaryPaths.ts`).
 */

type BinaryInspection = HarnessBinaryInspection & { overridden: boolean };

function binaryInspectionError(
  provider: ConfigurableBinaryProvider,
  inspection: HarnessBinaryInspection,
): string | null {
  if (inspection.error) return inspection.error;
  if (provider === "codex" && !/^codex-cli\s+\d+\.\d+\.\d+/.test(inspection.version ?? "")) {
    return "Codex CLI returned an invalid version.";
  }
  if (provider === "opencode") {
    const version = parseOpenCodeVersion(inspection.version ?? "");
    if (!version) return "OpenCode CLI returned an invalid version.";
    if (compareSemver(version, MINIMUM_OPENCODE_VERSION) < 0) {
      return `OpenCode v${version} is too old. Upgrade to v${MINIMUM_OPENCODE_VERSION} or newer.`;
    }
  }
  return null;
}

/** The last check of a provider's CLI: what it resolved to, and why it failed or could not be opened. */
function useBinaryInspection(provider: ConfigurableBinaryProvider) {
  const [inspection, setInspection] = useState<BinaryInspection>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);

  const inspect = useCallback(
    async (binaryPath?: string | null) => {
      setWorking(true);
      setInspection(undefined);
      setError(null);
      setRevealError(null);
      try {
        const next = await inspectHarnessBinary(provider, binaryPath);
        setInspection({
          ...next,
          overridden: Boolean(binaryPath?.trim()),
        });
        setError(binaryInspectionError(provider, next));
        return next;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(message);
        return null;
      } finally {
        setWorking(false);
      }
    },
    [provider],
  );

  const reveal = () => {
    if (inspection) {
      void revealPath(inspection.path).catch((cause) => {
        setRevealError(cause instanceof Error ? cause.message : String(cause));
      });
    }
  };

  return { inspection, setInspection, working, error, setError, revealError, inspect, reveal };
}

/** The path being edited and whether one is saved; saving checks it first and keeps the old path if it fails. */
function useBinaryPathOverride(
  provider: ConfigurableBinaryProvider,
  check: ReturnType<typeof useBinaryInspection>,
  onSaved: () => void,
) {
  const [draft, setDraft] = useState(() => loadProviderBinaryPath(provider) ?? "");
  const [overridden, setOverridden] = useState(() =>
    Boolean(loadProviderBinaryPath(provider)),
  );
  const { working, inspect, setInspection, setError } = check;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (working) return;
    const value = draft.trim();
    if (!value) {
      await useAuto();
      return;
    }
    const next = await inspect(value);
    if (!next) return;
    const validationError = binaryInspectionError(provider, next);
    if (validationError) {
      setError(validationError);
      return;
    }
    if (!saveProviderBinaryPath(provider, value)) {
      setInspection(undefined);
      setError("Could not save the binary path.");
      return;
    }
    setOverridden(true);
    onSaved();
  };

  const useAuto = async () => {
    if (working) return;
    const next = await inspect(null);
    if (!next || binaryInspectionError(provider, next)) return;
    if (!saveProviderBinaryPath(provider, null)) {
      setInspection(undefined);
      setError("Could not save the binary path.");
      return;
    }
    setDraft("");
    setOverridden(false);
    onSaved();
  };

  /** Checks again whatever is in use: the configured path, or auto-detect. */
  const retry = () => void inspect(overridden ? draft.trim() || null : null);

  return { draft, setDraft, overridden, submit, useAuto, retry };
}

/** Keeps Tab inside the popover, wrapping at either end. */
function trapTabFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab") return;
  const focusable = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    ),
  );
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function ProviderBinaryControl({
  provider,
}: {
  provider: ConfigurableBinaryProvider;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const editInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);

  const dismiss = (restoreFocus = false) => {
    setOpen(false);
    setEditing(false);
    if (restoreFocus) queueMicrotask(() => trigger.current?.focus());
  };

  const check = useBinaryInspection(provider);
  const path = useBinaryPathOverride(provider, check, () => dismiss(true));
  const { inspection, working, error } = check;

  useEffect(() => {
    if (editing) editInput.current?.focus();
  }, [editing]);

  const title = HARNESS_TITLE[provider];
  const restartRequired = providerBinaryPathChangePending(provider);

  return (
    <span ref={root} className="inline-flex align-middle">
      <BinaryTrigger
        button={trigger}
        provider={provider}
        title={title}
        open={open}
        restartRequired={restartRequired}
        onClick={() => {
          if (!open && !inspection && !working && !error) {
            void check.inspect(loadProviderBinaryPath(provider));
          }
          setOpen((value) => !value);
          setEditing(false);
        }}
      />
      {open ? (
        <Popover
          id={`${provider}-binary-popover`}
          role="dialog"
          aria-label={`${title} CLI details`}
          aria-busy={working}
          tabIndex={-1}
          anchor={root}
          side="bottom"
          align="start"
          width={440}
          className="p-3"
          autoFocus
          onKeyDown={trapTabFocus}
          onDismiss={(reason) => dismiss(reason === "escape")}
        >
          <BinaryPopoverHeader title={title} status={binaryStatus(error, restartRequired, path.overridden)} />
          {editing ? (
            <BinaryPathForm
              provider={provider}
              input={editInput}
              draft={path.draft}
              placeholder={inspection?.path ?? "Auto-detected path"}
              working={working}
              error={error}
              overridden={path.overridden}
              onDraft={path.setDraft}
              onSubmit={path.submit}
              onUseAuto={() => void path.useAuto()}
              onCancel={() => {
                path.setDraft(loadProviderBinaryPath(provider) ?? "");
                setEditing(false);
                queueMicrotask(() => trigger.current?.focus());
              }}
            />
          ) : (
            <BinaryDetails
              title={title}
              inspection={inspection}
              working={working}
              error={error}
              revealError={check.revealError}
              overridden={path.overridden}
              onRetry={path.retry}
              onReveal={check.reveal}
              onEdit={() => setEditing(true)}
            />
          )}
        </Popover>
      ) : null}
    </span>
  );
}

/** The folder button that opens the popover; amber while a path change waits for a restart. */
function BinaryTrigger({
  button,
  provider,
  title,
  open,
  restartRequired,
  onClick,
}: {
  button: RefObject<HTMLButtonElement | null>;
  provider: ConfigurableBinaryProvider;
  title: string;
  open: boolean;
  restartRequired: boolean;
  onClick: () => void;
}) {
  return (
    <button
      ref={button}
      type="button"
      aria-label={
        restartRequired
          ? `Show ${title} CLI details, restart required`
          : `Show ${title} CLI details`
      }
      aria-expanded={open}
      aria-controls={`${provider}-binary-popover`}
      aria-haspopup="dialog"
      title={`${title} CLI path${restartRequired ? " — restart required" : ""}`}
      onClick={onClick}
      className={`grid size-6 place-items-center rounded hover:bg-content/10 focus-visible:outline-2 focus-visible:outline-accent ${
        restartRequired ? "text-amber-300" : "text-content/35 hover:text-content"
      }`}
    >
      <FolderOpen className="size-3.5" strokeWidth={1.75} />
    </button>
  );
}

function binaryStatus(
  error: string | null,
  restartRequired: boolean,
  overridden: boolean,
): string {
  if (error) return "Needs attention";
  if (restartRequired) return "Restart required";
  return overridden ? "Configured" : "Auto-detected";
}

function BinaryPopoverHeader({ title, status }: { title: string; status: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[12px] font-medium text-content">
        {title} CLI
      </span>
      <div className="flex items-center gap-1.5">
        <span className="rounded-full bg-content/10 px-1.5 py-0.5 text-[10px] text-content/50">
          Global path
        </span>
        <span className="rounded-full bg-content/10 px-1.5 py-0.5 text-[10px] text-content/50">
          {status}
        </span>
      </div>
    </div>
  );
}

/** The popover's edit view: the path field, Cancel, Use auto-detected path, and Save path. */
function BinaryPathForm({
  provider,
  input,
  draft,
  placeholder,
  working,
  error,
  overridden,
  onDraft,
  onSubmit,
  onUseAuto,
  onCancel,
}: {
  provider: ConfigurableBinaryProvider;
  input: RefObject<HTMLInputElement | null>;
  draft: string;
  placeholder: string;
  working: boolean;
  error: string | null;
  overridden: boolean;
  onDraft: (draft: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onUseAuto: () => void;
  onCancel: () => void;
}) {
  return (
    <form className="mt-2" onSubmit={onSubmit}>
      <label
        htmlFor={`${provider}-binary-path`}
        className="text-[11px] text-content/50"
      >
        CLI path
      </label>
      <input
        id={`${provider}-binary-path`}
        ref={input}
        type="text"
        value={draft}
        placeholder={placeholder}
        disabled={working}
        autoFocus
        onChange={(event) => onDraft(event.target.value)}
        className="mt-1.5 h-8 w-full rounded-md border border-content/10 bg-content/[0.04] px-2 font-mono text-[11px] text-content outline-none placeholder:font-sans placeholder:text-content/35 focus:border-accent/45 disabled:opacity-50"
      />
      <p className="mt-1.5 text-[10px] text-content/40">
        Enter the absolute path to the CLI executable. Changes apply after restarting Watchman.
      </p>
      {error ? (
        <span
          role="alert"
          className="mt-1.5 block text-[11px] text-red-400"
        >
          {error}
        </span>
      ) : null}
      <div className="mt-3 flex justify-end gap-2">
        <SecondaryButton disabled={working} onClick={onCancel}>
          Cancel
        </SecondaryButton>
        {overridden ? (
          <SecondaryButton disabled={working} onClick={onUseAuto}>
            Use auto-detected path
          </SecondaryButton>
        ) : null}
        <SecondaryButton type="submit" disabled={working}>
          Save path
        </SecondaryButton>
      </div>
    </form>
  );
}

/** The popover's details view: path and version, any failure, and Retry, Open location and Edit path. */
function BinaryDetails({
  title,
  inspection,
  working,
  error,
  revealError,
  overridden,
  onRetry,
  onReveal,
  onEdit,
}: {
  title: string;
  inspection: BinaryInspection | undefined;
  working: boolean;
  error: string | null;
  revealError: string | null;
  overridden: boolean;
  onRetry: () => void;
  onReveal: () => void;
  onEdit: () => void;
}) {
  return (
    <>
      <div className="mt-2 rounded-md border border-content/10 bg-content/[0.03] px-2.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 flex-1 max-h-10 overflow-y-auto whitespace-pre-wrap break-words text-[10px] text-content/65">
            {inspection?.path
              ? (inspection.version ??
                (error ? "Retry to check this CLI" : "Checking version…"))
              : error
                ? "CLI could not be resolved"
                : "Checking the selected CLI…"}
          </span>
          {inspection?.path ? (
            <FolderIconButton path={inspection.path} label="Open binary folder" />
          ) : null}
        </div>
        {!inspection?.path ? (
          <span className="mt-1 block max-h-10 overflow-y-auto whitespace-pre-wrap break-words text-[10px] text-content/40">
            {inspection?.version ??
              (error ? "Retry to check this CLI" : "Checking version…")}
          </span>
        ) : null}
      </div>
      {error ? (
        <span
          role="alert"
          title={error}
          className="mt-1.5 block max-h-20 overflow-y-auto whitespace-pre-wrap break-words text-[10px] leading-4 text-red-400"
        >
          {error}
        </span>
      ) : null}
      {revealError ? (
        <span
          role="alert"
          className="mt-1.5 block max-h-20 overflow-y-auto whitespace-pre-wrap break-words text-[10px] leading-4 text-red-400"
        >
          Could not open the CLI location: {revealError}
        </span>
      ) : null}
      <div className="mt-3 flex justify-end gap-2">
        {error ? (
          <SecondaryButton
            disabled={working}
            aria-label={`Retry ${title} ${
              overridden ? "configured path" : "auto-detect"
            }`}
            onClick={onRetry}
          >
            <RefreshCw className="size-3.5" strokeWidth={1.75} />
            {overridden ? "Retry configured path" : "Retry auto-detect"}
          </SecondaryButton>
        ) : null}
        <SecondaryButton
          aria-label={`Open ${title} CLI location`}
          disabled={!inspection}
          onClick={onReveal}
        >
          <ExternalLink className="size-3.5" strokeWidth={1.75} />
          Open location
        </SecondaryButton>
        <SecondaryButton
          aria-label={`Edit ${title} CLI path`}
          disabled={working}
          onClick={onEdit}
        >
          <Pencil className="size-3.5" strokeWidth={1.75} />
          Edit path
        </SecondaryButton>
      </div>
    </>
  );
}
