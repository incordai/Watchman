// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ContextUsage } from "../model/contextUsage";
import type { RecentProject } from "../../projects/model/recents";
import type { WorkspaceMode } from "../model/session";
import type { Worktree } from "../../source-control/model/worktrees";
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
  if (p.hideTopBar && !p.resolvedVoiceHelpPageId) return null;

  return (
    <div className="flex min-w-0 items-center gap-2.5 overflow-hidden px-3 pt-2.5">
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
