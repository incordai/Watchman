// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState } from "react";
import type { ContextUsage } from "../model/contextUsage";
import type { RecentProject } from "../../projects/model/recents";
import type { WorkspaceMode } from "../model/session";
import type { Worktree } from "../../source-control/model/worktrees";
import type { UploadPreset } from "../model/attachments";
import { worksHere } from "../../../platform/web/surface";
import {
  Camera,
  CloudUpload,
  File,
  FilePlus,
  ImagePlus,
  Mic,
} from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { ContextMeter } from "./ContextMeter";
import { CacheMeter } from "./CacheMeter";
import { VoiceHelpBlob } from "../../voice-help/ui/VoiceHelpBlob";
import { BranchPicker } from "../../source-control/ui/BranchPicker";
import { WorktreePicker } from "../../source-control/ui/WorktreePicker";
import {
  WorkspaceIdentity,
  WorkspacePicker,
} from "../../workspace/ui/WorkspacePicker";
import { CwdPicker } from "../../projects/ui/CwdPicker";
import { pathKey } from "../../../shared/lib/paths";
import type { ComposerCacheInfo } from "./composerTypes";

const UPLOAD_OPTIONS: {
  preset: UploadPreset;
  label: string;
  hint: string;
  Icon: typeof FilePlus;
}[] = [
  { preset: "video", label: "Upload video", hint: "Speech, captions & frames", Icon: Camera },
  { preset: "audio", label: "Upload audio", hint: "Transcribe speech locally", Icon: Mic },
  { preset: "image", label: "Upload image", hint: "Direct image (no OCR)", Icon: ImagePlus },
  { preset: "pdf-scan", label: "PDF scan (OCR)", hint: "Extract & OCR PDF text", Icon: File },
];

/** Dedicated top-left upload icon in Chat & Session windows (owner, 2026-12-01). */
function ComposerTopLeftUploadMenu({
  enabled,
  attachmentsSupported,
  onUploadFile,
  onUploadPreset,
  onRefocus,
}: {
  enabled: boolean;
  attachmentsSupported: boolean;
  onUploadFile?: () => void;
  onUploadPreset: (preset: UploadPreset) => void;
  onRefocus: () => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  if (!worksHere("composer:upload-file")) return null;
  const disabled = !enabled || !attachmentsSupported;

  return (
    <div ref={anchorRef} className="relative shrink-0">
      <button
        type="button"
        disabled={disabled}
        aria-label="Upload media or scan PDF"
        title="Upload file, video, audio, image or PDF scan"
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((v) => !v)}
        className={`flex h-6 w-6 items-center justify-center rounded-md border border-content/10 text-content/65 transition-colors hover:bg-content/10 hover:text-content disabled:cursor-not-allowed disabled:opacity-40 ${
          open ? "bg-content/12 text-content" : "bg-content/[0.03]"
        }`}
      >
        <CloudUpload className="size-3.5" strokeWidth={1.6} />
      </button>
      {open ? (
        <Popover
          anchor={anchorRef}
          side="top"
          align="start"
          width={235}
          onDismiss={() => setOpen(false)}
          data-composer-upload-menu
          className="p-1.5"
        >
          <p className="px-2 pb-1 pt-0.5 text-[10px] font-medium uppercase tracking-wide text-content/40">
            Upload &amp; scan
          </p>
          {onUploadFile ? (
            <button
              type="button"
              data-upload-preset="file"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setOpen(false);
                onUploadFile();
                onRefocus();
              }}
              className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
            >
              <FilePlus className="mt-0.5 size-4 shrink-0 text-content/75" />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px]">Upload file</span>
                <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
                  Attach any document, code, or image
                </span>
              </span>
            </button>
          ) : null}
          {UPLOAD_OPTIONS.map(({ preset, label, hint, Icon }) => (
            <button
              key={preset}
              type="button"
              data-upload-preset={preset}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setOpen(false);
                onUploadPreset(preset);
                onRefocus();
              }}
              className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
            >
              <Icon className="mt-0.5 size-4 shrink-0 text-content/75" />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px]">{label}</span>
                <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
                  {hint}
                </span>
              </span>
            </button>
          ))}
        </Popover>
      ) : null}
    </div>
  );
}

function ComposerBranchAndWorktreeControls({
  cwd,
  executionCwd,
  branch,
  enabled,
  busy,
  draftWorkspace,
  workspaceMode,
  resolvedWorktreeBase,
  worktreeRemoved,
  onBranchChange,
  onWorktreeChange,
  onWorkspaceModeChange,
  onWorktreeBaseChange,
  onManageWorktrees,
  onRefocus,
}: {
  cwd: string;
  executionCwd: string;
  branch?: string;
  enabled: boolean;
  busy: boolean;
  draftWorkspace: boolean;
  workspaceMode?: WorkspaceMode;
  resolvedWorktreeBase?: string;
  worktreeRemoved: boolean;
  onBranchChange?: () => void;
  onWorktreeChange?: (tree: Worktree) => Promise<void>;
  onWorkspaceModeChange?: (mode: WorkspaceMode, base?: string) => void;
  onWorktreeBaseChange?: (base: string) => void;
  onManageWorktrees?: () => void;
  onRefocus: () => void;
}) {
  if (draftWorkspace && onWorkspaceModeChange && onWorktreeBaseChange) {
    return (
      <>
        <WorkspacePicker
          cwd={executionCwd}
          mode={workspaceMode ?? "current"}
          base={resolvedWorktreeBase}
          enabled={enabled && !busy}
          onModeChange={onWorkspaceModeChange}
          onBaseChange={onWorktreeBaseChange}
          onSelectWorktree={onWorktreeChange}
          onOpenSettings={onManageWorktrees}
          onClose={onRefocus}
        />
        {(workspaceMode ?? "current") === "current" ? (
          <BranchPicker
            cwd={executionCwd}
            branch={branch}
            enabled={enabled && !busy}
            onChange={onBranchChange}
            onClose={onRefocus}
          />
        ) : null}
      </>
    );
  }
  if (worktreeRemoved && onWorktreeChange) {
    return (
      <WorktreePicker
        cwd={cwd}
        executionCwd={executionCwd}
        enabled={enabled && !busy}
        onSelect={onWorktreeChange}
        worktreeRemoved={worktreeRemoved}
        onBranchChange={onBranchChange}
        onManage={onManageWorktrees}
        onClose={onRefocus}
      />
    );
  }
  return (
    <>
      {onWorktreeChange ? (
        <WorkspaceIdentity worktree={pathKey(cwd) !== pathKey(executionCwd)} />
      ) : null}
      <BranchPicker
        cwd={executionCwd}
        branch={branch}
        enabled={enabled && !busy}
        onChange={onBranchChange}
        onClose={onRefocus}
      />
    </>
  );
}

type ComposerTopBarProps = {
  hideTopBar: boolean;
  hideProjectPicker: boolean;
  hideBranchPicker: boolean;
  resolvedVoiceHelpPageId: string | null;
  cwd: string;
  executionCwd: string;
  branch?: string;
  recents: RecentProject[];
  projectLogoPath?: string;
  enabled: boolean;
  busy: boolean;
  draftWorkspace: boolean;
  workspaceMode?: WorkspaceMode;
  resolvedWorktreeBase?: string;
  worktreeRemoved: boolean;
  cache: ComposerCacheInfo | null;
  context?: ContextUsage;
  compactSupported: boolean;
  attachmentsSupported?: boolean;
  onUploadFile?: () => void;
  onUploadPreset?: (preset: UploadPreset) => void;
  onCwdChange: (cwd: string) => void;
  onNewTerminal?: () => void;
  onBranchChange?: () => void;
  onWorktreeChange?: (tree: Worktree) => Promise<void>;
  onWorkspaceModeChange?: (mode: WorkspaceMode, base?: string) => void;
  onWorktreeBaseChange?: (base: string) => void;
  onManageWorktrees?: () => void;
  onCompactContext?: () => boolean;
  onRefocus: () => void;
};

export function ComposerTopBar(p: ComposerTopBarProps) {
  const showUpload = Boolean(p.onUploadPreset) && worksHere("composer:upload-file");
  if (p.hideTopBar && !p.resolvedVoiceHelpPageId && !showUpload) return null;

  return (
    <div className="flex min-w-0 items-center gap-2.5 overflow-hidden px-3 pt-2.5">
      {showUpload && p.onUploadPreset ? (
        <ComposerTopLeftUploadMenu
          enabled={p.enabled}
          attachmentsSupported={Boolean(p.attachmentsSupported)}
          onUploadFile={p.onUploadFile}
          onUploadPreset={p.onUploadPreset}
          onRefocus={p.onRefocus}
        />
      ) : null}
      {p.hideTopBar || p.hideProjectPicker ? null : (
        <CwdPicker
          cwd={p.cwd}
          recents={p.recents}
          projectLogoPath={p.projectLogoPath}
          enabled={p.enabled}
          onCwdChange={p.onCwdChange}
          onNewTerminal={p.worktreeRemoved ? undefined : p.onNewTerminal}
          onClose={p.onRefocus}
        />
      )}
      {p.hideTopBar || p.hideBranchPicker ? null : (
        <ComposerBranchAndWorktreeControls
          cwd={p.cwd}
          executionCwd={p.executionCwd}
          branch={p.branch}
          enabled={p.enabled}
          busy={p.busy}
          draftWorkspace={p.draftWorkspace}
          workspaceMode={p.workspaceMode}
          resolvedWorktreeBase={p.resolvedWorktreeBase}
          worktreeRemoved={p.worktreeRemoved}
          onBranchChange={p.onBranchChange}
          onWorktreeChange={p.onWorktreeChange}
          onWorkspaceModeChange={p.onWorkspaceModeChange}
          onWorktreeBaseChange={p.onWorktreeBaseChange}
          onManageWorktrees={p.onManageWorktrees}
          onRefocus={p.onRefocus}
        />
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {/* Docked inline Voice Mode controls (Mic / Minimise / Close): sits right beside Help Blob
            in Chat, and cleanly BEFORE Cold/Hot (CacheMeter) & Compact (ContextMeter) in Station! */}
        <div data-composer-voice-controls="" className="flex shrink-0 items-center empty:hidden" />
        {p.hideTopBar ? null : (
          <>
            {p.cache ? <CacheMeter cache={p.cache} /> : null}
            <ContextMeter
              usage={p.context}
              onCompact={p.compactSupported && !p.worktreeRemoved ? p.onCompactContext : undefined}
              compactDisabled={p.busy}
            />
          </>
        )}
        {p.resolvedVoiceHelpPageId ? (
          <VoiceHelpBlob pageId={p.resolvedVoiceHelpPageId} variant="composer" />
        ) : null}
      </div>
    </div>
  );
}
