// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { adminCard } from "../../features/agent-app/model/agentTools";
import { ConfirmDialog } from "../../features/team/ui/parts";
import {
  NewProjectDialog,
  OpenProjectDialog,
  RefusedFolderDialog,
} from "../../features/projects/ui/NewProjectDialog";
import { PhoneFooter } from "../mobile/PhoneFooter";
import { FilePicker } from "../../features/files/ui/FilePicker";
import { DeleteSessionDialog } from "../../features/sessions/ui/DeleteSessionDialog";
import { UsageFooter } from "../shell/UsageFooter";
import { TerminalAgentDialog } from "../../features/terminal/ui/TerminalAgentDialog";
import { TaskBoardDrawer } from "../../features/tasks/ui/TaskBoardDrawer";
import { looksLikeProject } from "../../features/projects/model/recents";
import type { AdminAskState } from "./workspaceTypes";
import type { WorkspaceModel } from "./useWorkspaceController";

function renderAdminCardPart(part: ReturnType<typeof adminCard>[number], index: number) {
  if (part.kind === "quote") {
    return (
      <div key={index} className="space-y-1">
        <div className="text-[11.5px] font-medium text-content/55">{part.label}</div>
        <blockquote className="whitespace-pre-wrap break-words border-l-2 border-content/20 pl-3 text-[12.5px] italic leading-relaxed text-content/80">
          {part.text}
        </blockquote>
      </div>
    );
  }
  if (part.kind === "warning") {
    return (
      <p key={index} className="rounded-md bg-amber-400/10 px-3 py-2 text-[12px] leading-relaxed text-amber-700 dark:text-amber-300">
        {part.text}
      </p>
    );
  }
  if (part.kind === "code") {
    return (
      <div key={index} className="space-y-1">
        <div className="text-[11.5px] font-medium text-content/55">{part.label}</div>
        <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md bg-content/5 px-3 py-2 font-mono text-[11.5px] leading-relaxed text-content/85">
          {part.text}
        </pre>
      </div>
    );
  }
  return (
    <p key={index} className="break-all text-[12.5px] leading-relaxed text-content/65">
      {part.text}
    </p>
  );
}

function AdminConfirmDialog({ adminAsk }: { adminAsk: AdminAskState }) {
  const [intro, ...parts] = adminCard(adminAsk.request);
  return (
    <ConfirmDialog
      title="Run as administrator?"
      body={intro.text}
      confirmLabel="Allow"
      cancelLabel="Deny"
      danger
      onConfirm={() => adminAsk.answer(true)}
      onCancel={() => adminAsk.answer(false)}
    >
      {parts.map((part, index) => renderAdminCardPart(part, index))}
    </ConfirmDialog>
  );
}

function WorkspaceFooterBar({
  model,
  tasksOpen,
  onToggleTasks,
}: {
  model: WorkspaceModel;
  tasksOpen: boolean;
  onToggleTasks: () => void;
}) {
  const { core, derived, creators, tabAndSession, turnAndAgent, pageAndKeys } = model;
  if (pageAndKeys.phone) {
    return (
      <PhoneFooter
        active={pageAndKeys.phoneSurface}
        inboxUnseen={pageAndKeys.inboxUnseen}
        notesEnabled={core.notesEnabled}
        onShowSessions={pageAndKeys.showWorkspace}
        onShowProjects={() => {
          pageAndKeys.showWorkspace();
          pageAndKeys.showProjectsDrawer();
        }}
        onNewSession={() => {
          pageAndKeys.showWorkspace();
          creators.onNew();
        }}
        onOpenChat={pageAndKeys.onOpenChat}
        onOpenDesign={pageAndKeys.onOpenDesign}
        onOpenInbox={pageAndKeys.onOpenInbox}
        onOpenAutomations={pageAndKeys.onOpenAutomations}
        onShowFiles={() => pageAndKeys.showWorkspaceDrawer("files")}
        onShowChanges={() => pageAndKeys.showWorkspaceDrawer("changes")}
        onToggleTerminal={() => {
          pageAndKeys.showWorkspace();
          tabAndSession.onToggleProjectTerminal();
        }}
        onOpenMemory={pageAndKeys.onOpenMemory}
        onOpenNotes={pageAndKeys.onOpenNotes}
        onOpenNetwork={pageAndKeys.onOpenNetwork}
        onOpenSearch={pageAndKeys.onOpenSearch}
        onOpenSettings={pageAndKeys.onOpenSettings}
        liveAgents={derived.liveAgents}
        activeSessionId={derived.active?.id}
        onSelectAgent={(id) => {
          pageAndKeys.showWorkspace();
          turnAndAgent.onSelectLiveAgent(id);
        }}
      />
    );
  }
  const hasProject = looksLikeProject(core.projectCwd);
  const terminalFooterProps = pageAndKeys.chromeSurfaceOpen
    ? {}
    : {
        terminals: derived.runningTerminals,
        terminalOpen: derived.runningTerminalOpen,
        onToggleTerminal: tabAndSession.onToggleRunningTerminal,
        onNewTerminal: hasProject ? tabAndSession.onNewTerminal : undefined,
        onToggleProjectTerminal: hasProject ? tabAndSession.onToggleProjectTerminal : undefined,
        projectTerminalActive: Boolean(
          core.currentProjectDock && core.currentProjectDock.pane.files.length > 0,
        ),
        projectTerminalOpen: Boolean(core.currentProjectDock?.open),
      };
  return (
    <UsageFooter
      providers={derived.usageProviders}
      session={derived.usageSession}
      project={derived.active?.cwd ?? core.projectCwd}
      onSelectAccount={creators.onSelectProviderAccount}
      onManageAccounts={() => pageAndKeys.openSettings("providers", "provider-accounts")}
      onToggleTasks={hasProject && !pageAndKeys.chromeSurfaceOpen ? onToggleTasks : undefined}
      tasksOpen={tasksOpen}
      {...terminalFooterProps}
    />
  );
}

export function WorkspaceFooterAndDialogs({ model }: { model: WorkspaceModel }) {
  const { core, derived, browser, creators, tabAndSession, pageAndKeys } = model;
  const [taskBoardOpen, setTaskBoardOpen] = useState(false);
  const taskBoardCwd = derived.active?.cwd ?? core.projectCwd;
  const hasProject = looksLikeProject(taskBoardCwd);
  return (
    <>
      <WorkspaceFooterBar
        model={model}
        tasksOpen={taskBoardOpen}
        onToggleTasks={() => setTaskBoardOpen((open) => !open)}
      />
      {taskBoardOpen && hasProject ? (
        <TaskBoardDrawer
          open
          cwd={taskBoardCwd}
          onClose={() => setTaskBoardOpen(false)}
        />
      ) : null}
      {core.filePickerOpen ? (
        <FilePicker
          key={core.filePickerResetToken}
          open
          cwd={derived.gitCwd}
          openPaths={pageAndKeys.openFilePaths}
          initialQuery={core.filePickerInitialQuery}
          onOpenFile={tabAndSession.onOpenFile}
          onRunAction={(id) => {
            if (id === "reload") pageAndKeys.actions.current.onReload();
            else if (id === "open_browser") browser.openBrowserDialog();
            else if (id === "new_agent_terminal") core.openTerminalAgentDialog();
          }}
          onClose={() => core.setFilePickerOpen(false)}
        />
      ) : null}
      {core.newProjectAsk?.kind === "new" ? (
        <NewProjectDialog request={core.newProjectAsk.request} onAnswer={core.newProjectAsk.answer} />
      ) : null}
      {core.newProjectAsk?.kind === "open" ? (
        <OpenProjectDialog request={core.newProjectAsk.request} onAnswer={core.newProjectAsk.answer} />
      ) : null}
      {core.refusedFolder ? (
        <RefusedFolderDialog
          folder={core.refusedFolder.folder}
          place={core.refusedFolder.place}
          onStartHere={() => {
            const folder = core.refusedFolder!.folder;
            core.setRefusedFolder(null);
            creators.startSessionIn(folder);
          }}
          onPickSubfolder={() => {
            const folder = core.refusedFolder!.folder;
            core.setRefusedFolder(null);
            void tabAndSession.pickSubfolder(folder);
          }}
          onClose={() => core.setRefusedFolder(null)}
        />
      ) : null}
      {core.adminAsk ? <AdminConfirmDialog adminAsk={core.adminAsk} /> : null}
      {core.terminalAgentDialogOpen ? (
        <TerminalAgentDialog
          onPick={tabAndSession.onNewAgentTerminal}
          onClose={() => core.setTerminalAgentDialogOpen(false)}
        />
      ) : null}
      {core.sessionDeleteDialog ? (
        <DeleteSessionDialog
          title={core.sessionDeleteDialog.title}
          unusedWorktree={core.sessionDeleteDialog.unusedWorktree}
          close={core.sessionDeleteDialog.close}
          onClose={(choice) => {
            core.sessionDeleteDialog?.resolve(choice);
            core.setSessionDeleteDialog(undefined);
          }}
        />
      ) : null}
    </>
  );
}
