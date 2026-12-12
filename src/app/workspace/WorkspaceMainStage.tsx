// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode } from "react";
import { PageShownContext } from "../shell/KeptOpen";
import { sameProjectPath } from "../../features/projects/model/recents";
import { PaneTree } from "../../features/workspace/ui/PaneTree";
import { SessionPane } from "../../features/sessions/ui/SessionPane";
import { SessionSurface } from "../../features/sessions/ui/SessionSurface";
import { ProjectTerminalDock } from "../../features/terminal/ui/ProjectTerminalDock";
import type { WorkspaceTab } from "../../features/workspace/model/layout";
import { LinkedWorkItemPanel } from "./WorkspaceLazySurfaces";
import type { WorkspaceModel } from "./useWorkspaceController";

function WorkspaceDockList({ model }: { model: WorkspaceModel }) {
  const { core, tabAndSession, pageAndKeys } = model;
  return (
    <>
      {core.projectTerminals.map((dock) => {
        const show = dock.open && sameProjectPath(dock.projectPath, core.projectCwd);
        return (
          <div
            key={dock.projectPath}
            className={show ? "h-full min-h-0 min-w-0 w-full overflow-hidden" : "hidden"}
            style={show ? { gridArea: "dock" } : undefined}
            aria-hidden={!show}
          >
            <ProjectTerminalDock
              dock={dock}
              focused={show && core.projectTerminalFocused}
              onFocus={tabAndSession.focusProjectTerminal}
              onHide={tabAndSession.onHideProjectTerminal}
              onSideChange={tabAndSession.onProjectTerminalSide}
              onSizePaint={pageAndKeys.paintDockSize}
              onSizeCommit={pageAndKeys.commitDockSize}
              onAddTerminal={tabAndSession.onNewTerminal}
              onSelectTerminal={tabAndSession.onSelectProjectTerminal}
              onCloseTerminal={tabAndSession.onCloseProjectTerminal}
              onCloseOtherTerminals={tabAndSession.onCloseOtherProjectTerminals}
              onReorderTerminals={tabAndSession.onReorderProjectTerminals}
              onOpenInTopBar={tabAndSession.onOpenTerminalInTopBar}
              onOpenBesideSession={tabAndSession.onOpenTerminalBesideSession}
              onTerminalMetaChange={tabAndSession.onTerminalMetaChange}
            />
          </div>
        );
      })}
    </>
  );
}

function resolveTabFocusedId(tab: WorkspaceTab, model: WorkspaceModel): string {
  const { core } = model;
  const isFocusedTab =
    tab.id === core.activeTabId &&
    !core.inboxViewOpen &&
    !tab.diffFocused &&
    !core.projectTerminalFocused;
  return isFocusedTab ? tab.focusedId : "";
}

function WorkspaceTabPanes({ model }: { model: WorkspaceModel }) {
  const { core, derived, bridge, tabAndSession, turnAndAgent, pageAndKeys } = model;
  return (
    <>
      {core.tabs.map((tab) => {
        const isActive = tab.id === core.activeTabId;
        return (
          <div
            key={tab.id}
            aria-hidden={!isActive}
            className={isActive ? "absolute inset-0 flex h-full min-h-0 flex-col" : "hidden"}
          >
            <PageShownContext.Provider value={!pageAndKeys.chromeSurfaceOpen && isActive}>
              <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
                <PaneTree
                  {...pageAndKeys.sessionPaneProps}
                  visible={isActive && !core.inboxViewOpen}
                  layout={tab.layout}
                  sessions={bridge.paneSessions}
                  editorPanes={[...tab.editorPanes, ...(tab.terminalPanes ?? [])]}
                  dirtyFileIds={core.dirtyFiles}
                  fileErrorCounts={core.fileErrorCounts}
                  focusedId={resolveTabFocusedId(tab, model)}
                  addToChatSessionId={isActive ? derived.active?.id : undefined}
                  composerFocused={core.composerFocused && !core.projectTerminalFocused}
                  composerFocusToken={core.composerFocusToken}
                  onSelectFile={tabAndSession.onSelectFileSurface}
                  onCloseFile={tabAndSession.onCloseFile}
                  onCloseOtherFiles={tabAndSession.onCloseOtherFiles}
                  onPinFile={tabAndSession.onPinFile}
                  onReorderFiles={tabAndSession.onReorderFiles}
                  onFileDirtyChange={tabAndSession.onFileDirtyChange}
                  onFileErrorCountChange={tabAndSession.onFileErrorCountChange}
                  transcriptPool={core.transcriptPool}
                  onRatio={(splitId, index, ratio) => tabAndSession.onRatio(tab.id, splitId, index, ratio)}
                  editorNavigation={core.editorNavigation}
                  onUpdatePlan={turnAndAgent.onUpdatePlan}
                  onMovePane={tabAndSession.onMovePane}
                  onDetachPane={tabAndSession.onDetachPane}
                  onTerminalMetaChange={tabAndSession.onTerminalMetaChange}
                />
              </div>
            </PageShownContext.Provider>
          </div>
        );
      })}
    </>
  );
}

function WorkspaceLinkedPanels({ model }: { model: WorkspaceModel }) {
  const { core, derived, pageAndKeys } = model;
  return (
    <>
      {[...core.linkedWorkItemPanels.values()].map((panel) => (
        <LinkedWorkItemPanel
          repairSessions={pageAndKeys.repairSessions}
          onRepairChecks={pageAndKeys.onRepairChecks}
          onOpenSession={(sessionId) => {
            core.closeLinkedWorkItemPanel(panel.sessionId);
            pageAndKeys.onOpenInboxSession(sessionId);
          }}
          key={panel.sessionId}
          target={panel.item}
          cwd={panel.cwd}
          recents={core.recents}
          visible={
            !pageAndKeys.chromeSurfaceOpen &&
            derived.activeLinkedWorkItemPanel?.sessionId === panel.sessionId
          }
          onClose={() => core.closeLinkedWorkItemPanel(panel.sessionId)}
        />
      ))}
    </>
  );
}

export function WorkspaceInboxAskPortals({ model }: { model: WorkspaceModel }) {
  const { core, pageAndKeys } = model;
  return (
    <div className="hidden" aria-hidden>
      {core.sessions
        .filter((session) => session.inboxAsk)
        .map((session) => {
          const visible = core.inboxViewOpen && core.inboxAskPortal?.sessionId === session.id;
          return (
            <PageShownContext.Provider key={session.id} value={visible}>
              <SessionSurface
                host={visible ? core.inboxAskPortal?.host : undefined}
              >
                <SessionPane
                  {...pageAndKeys.sessionPaneProps}
                  session={session}
                  visible={visible}
                  focused={visible}
                  inSplit={false}
                  composerFocused={core.composerFocused}
                  composerFocusToken={core.composerFocusToken}
                />
              </SessionSurface>
            </PageShownContext.Provider>
          );
        })}
    </div>
  );
}

export function WorkspaceMainStage({
  model,
  titleBar,
}: {
  model: WorkspaceModel;
  titleBar: ReactNode;
}) {
  const { pageAndKeys } = model;
  const hidden = pageAndKeys.chromeSurfaceOpen;
  return (
    <PageShownContext.Provider value={!hidden}>
      <div
        className={hidden ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col"}
        aria-hidden={hidden}
        inert={hidden || undefined}
      >
        {pageAndKeys.compactTitleBar ? null : titleBar}
        <main className="relative flex min-h-0 min-w-0 flex-1">
          <div ref={pageAndKeys.dockGridRef} className="grid h-full min-h-0 min-w-0 flex-1">
            <WorkspaceDockList model={model} />
            <div className="relative flex min-h-0 min-w-0 flex-row" style={{ gridArea: "main" }}>
              <div className="relative min-h-0 min-w-0 flex-1">
                <WorkspaceTabPanes model={model} />
              </div>
            </div>
          </div>
          <WorkspaceLinkedPanels model={model} />
        </main>
      </div>
    </PageShownContext.Provider>
  );
}
