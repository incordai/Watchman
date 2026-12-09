// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState, type ComponentProps } from "react";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WorkspaceTitleActions } from "../../../app/shell/TitleBarControls";
import { WindowControls } from "../../../app/shell/WindowControls";
import { IS_MAC } from "../../../platform/tauri/platform";
import { Sparkles } from "../../../shared/ui/icons";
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
import { getSubTypeDef } from "../model/designCatalog";
import type { DesignSubTypeId } from "../model/designTypes";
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
  subType,
  actions,
  onClose,
  onToggleSidebar,
}: {
  besideRail: boolean;
  compactRail: boolean;
  subType: DesignSubTypeId;
  actions: ComponentProps<typeof WorkspaceTitleActions> | null;
  onClose: () => void;
  onToggleSidebar?: () => void;
}) {
  const def = getSubTypeDef(subType);
  return (
    <div className="flex h-10 shrink-0 select-none items-center border-b border-stroke" data-tauri-drag-region="deep">
      {IS_MAC && compactRail ? <div className="w-4 shrink-0" /> : null}
      {IS_MAC && !besideRail ? <div className="w-[78px] shrink-0" /> : null}
      {besideRail ? null : <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />}
      <div className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[13px]">
        <span className="shrink-0 font-medium text-content/55">Design</span>
        <span aria-hidden className="text-content/25">/</span>
        <span
          data-design-topbar-title
          title={def.description}
          className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium text-content"
        >
          <Sparkles className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate">{def.label}</span>
        </span>
      </div>
      {actions ? <WorkspaceTitleActions {...actions} /> : null}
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
  const [pageActions, setPageActions] = useState<ChatPageActions | null>(null);
  const [comingSoonRun, setComingSoonRun] = useState(0);
  const bridgeRef = useRef<ChatPageBridge | null>(null);
  const studio = useDesignStudioController(cwd, bridgeRef);

  const actions = titleActions || pageActions ? { ...titleActions, ...pageActions } : null;

  return (
    <div role="region" aria-label="Design" data-app-design className="flex min-h-0 min-w-0 flex-1 flex-col text-content">
      <DesignWindowHeader
        besideRail={besideRail}
        compactRail={compactRail}
        subType={studio.subType}
        actions={actions}
        onClose={onClose}
        onToggleSidebar={onToggleSidebar}
      />

      <div className="flex min-h-0 min-w-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          <ChatTopBarSlot.Provider value={null}>
            <ChatTopBarActions.Provider value={setPageActions}>
              <ChatListHeaderActions.Provider value={null}>
                <ChatBrowserBar.Provider value={null}>
                  <ChatBrowserPage.Provider value={null}>
                    <ChatPage
                      scope={studio.scopeWithPlaceholder}
                      bridgeRef={bridgeRef}
                      disablePersonalAssistant
                      extraSystemContext={studio.extraContext}
                      onActiveChatChange={studio.handleActiveChatChange}
                      onDraftChange={studio.setDraft}
                      onTurnSettled={studio.refreshHistory}
                      renderSidebar={(sidebarProps) => (
                        <DesignSidebar
                          {...sidebarProps}
                          activeSubType={studio.subType}
                          onSelectSubType={(next) => {
                            setComingSoonRun(0);
                            studio.handleSelectSubType(next);
                          }}
                          assets={studio.assets}
                          activeAssetId={studio.selectedAssetId}
                          onSelectAsset={(asset) => {
                            setComingSoonRun(0);
                            studio.onSelectSidebarAsset(asset);
                          }}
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
                          comingSoonRun={comingSoonRun}
                          modelId={studio.params.model}
                          provider={studio.models.find((m) => m.id === studio.params.model)?.provider ?? null}
                          onSelectAsset={(a) => studio.setSelectedAssetId(a.id)}
                          onDismissGuidance={() => studio.setGuidance(null)}
                          onDismissComingSoon={() => setComingSoonRun(0)}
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
                          canGenerate={true}
                          onChangeDraft={studio.setDraft}
                          onChangeParams={studio.updateParams}
                          onChangeReferences={studio.updateReferences}
                          onAutoDirect={() => void studio.handleAutoDirect()}
                          onGenerate={() => setComingSoonRun((n) => n + 1)}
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
