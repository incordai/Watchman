// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState, type ComponentProps } from "react";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WorkspaceTitleActions } from "../../../app/shell/TitleBarControls";
import { WindowControls } from "../../../app/shell/WindowControls";
import { IS_MAC } from "../../../platform/tauri/platform";
import { ChatPage } from "../../chat/ui/ChatPage";
import type { ChatPageBridge } from "../../chat/ui/chatPageSlots";
import {
  ChatBrowserBar,
  ChatBrowserPage,
  ChatListHeaderActions,
  ChatTopBarActions,
  ChatTopBarSlot,
  type ChatPageActions,
} from "../../chat/ui/chatTopBar";
import { DesignComposerBar } from "./DesignComposerBar";
import { DesignSidebar } from "./DesignSidebar";
import { DesignStage } from "./DesignStage";
import { useDesignStudioController } from "./useDesignStudioController";

type Props = {
  besideRail?: boolean;
  compactRail?: boolean;
  cwd?: string;
  onClose: () => void;
  onToggleSidebar?: () => void;
  onOpenProvidersSettings?: () => void;
  onOpenDesignSettings?: () => void;
  titleActions?: ComponentProps<typeof WorkspaceTitleActions>;
};

function DesignWindowHeader({
  besideRail,
  compactRail,
  inList,
  actions,
  onClose,
  onToggleSidebar,
  setTabSlot,
}: {
  besideRail: boolean;
  compactRail: boolean;
  inList: boolean;
  actions: ComponentProps<typeof WorkspaceTitleActions> | null;
  onClose: () => void;
  onToggleSidebar?: () => void;
  setTabSlot: (el: HTMLDivElement | null) => void;
}) {
  return (
    <div className="flex h-10 shrink-0 select-none items-center border-b border-stroke" data-tauri-drag-region="deep">
      {IS_MAC && compactRail ? <div className="w-4 shrink-0" /> : null}
      {IS_MAC && !besideRail ? <div className="w-[78px] shrink-0" /> : null}
      {besideRail ? null : <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />}
      <div ref={setTabSlot} data-chat-tab-slot className="flex min-w-0 flex-1 items-center self-stretch" />
      {inList ? null : <WorkspaceTitleActions {...actions} />}
      {IS_MAC ? null : <WindowControls />}
    </div>
  );
}

export function DesignView({
  besideRail = false,
  compactRail = false,
  cwd = "~",
  onClose,
  onToggleSidebar,
  onOpenProvidersSettings,
  onOpenDesignSettings,
  titleActions,
}: Props) {
  const [tabSlot, setTabSlot] = useState<HTMLDivElement | null>(null);
  const [pageActions, setPageActions] = useState<ChatPageActions | null>(null);
  const bridgeRef = useRef<ChatPageBridge | null>(null);
  const studio = useDesignStudioController(cwd, bridgeRef);

  const actions = titleActions || pageActions ? { ...titleActions, ...pageActions } : null;
  const inList = besideRail && !compactRail;

  return (
    <div role="region" aria-label="Design" data-app-design className="flex min-h-0 min-w-0 flex-1 flex-col text-content">
      <DesignWindowHeader
        besideRail={besideRail}
        compactRail={compactRail}
        inList={inList}
        actions={actions}
        onClose={onClose}
        onToggleSidebar={onToggleSidebar}
        setTabSlot={setTabSlot}
      />

      <div className="flex min-h-0 min-w-0 flex-1">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ChatTopBarSlot.Provider value={tabSlot}>
            <ChatTopBarActions.Provider value={setPageActions}>
              <ChatListHeaderActions.Provider value={inList ? actions : null}>
                <ChatBrowserBar.Provider value={null}>
                  <ChatBrowserPage.Provider value={null}>
                    <ChatPage
                      scope={studio.scopeWithPlaceholder}
                      bridgeRef={bridgeRef}
                      extraSystemContext={studio.extraContext}
                      onActiveChatChange={studio.handleActiveChatChange}
                      onDraftChange={studio.setDraft}
                      onTurnSettled={studio.refreshHistory}
                      renderSidebar={(sidebarProps) => (
                        <DesignSidebar
                          {...sidebarProps}
                          activeSubType={studio.subType}
                          onSelectSubType={studio.handleSelectSubType}
                          assets={studio.assets}
                          activeAssetId={studio.selectedAssetId}
                          onSelectAsset={studio.onSelectSidebarAsset}
                          onDeleteAsset={studio.onDeleteAsset}
                          threadSubTypes={studio.threadSubTypes}
                        />
                      )}
                      aboveTranscript={
                        <DesignStage
                          subType={studio.subType}
                          assets={studio.assets}
                          selectedAsset={studio.selectedAsset}
                          activeRun={studio.activeRun}
                          guidance={studio.guidance}
                          onSelectAsset={(a) => studio.setSelectedAssetId(a.id)}
                          onDismissGuidance={() => studio.setGuidance(null)}
                          onOpenProvidersSettings={onOpenProvidersSettings}
                          onCancelRun={studio.cancelRun}
                          onUseAsFirstFrame={studio.onUseAsFirstFrame}
                          onEditImage={studio.onEditImage}
                          onAskAgent={studio.onAskAgent}
                        />
                      }
                      renderComposer={({ busy, placeholder, onSubmitChat }) => (
                        <DesignComposerBar
                          subType={studio.subType}
                          params={studio.params}
                          models={studio.models}
                          references={studio.references}
                          draft={studio.draft}
                          placeholder={placeholder}
                          generating={studio.activeRun !== null}
                          planning={studio.planning}
                          chatBusy={busy}
                          canGenerate={studio.canGenerate}
                          onChangeDraft={studio.setDraft}
                          onChangeParams={studio.updateParams}
                          onChangeReferences={studio.updateReferences}
                          onAutoDirect={() => void studio.handleAutoDirect()}
                          onGenerate={() => void studio.handleGenerate()}
                          onAskAgentChat={onSubmitChat}
                          onOpenDesignSettings={onOpenDesignSettings}
                        />
                      )}
                    />
                  </ChatBrowserPage.Provider>
                </ChatBrowserBar.Provider>
              </ChatListHeaderActions.Provider>
            </ChatTopBarActions.Provider>
          </ChatTopBarSlot.Provider>
        </main>
      </div>
    </div>
  );
}
