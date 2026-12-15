// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, type ComponentProps } from "react";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WorkspaceTitleActions } from "../../../app/shell/TitleBarControls";
import { WindowControls } from "../../../app/shell/WindowControls";
import { IS_MAC } from "../../../platform/tauri/platform";
import { Bot, Building, ChevronRight, Settings } from "../../../shared/ui/icons";
import type { ChatScope } from "../../chat/model/chatScope";
import { ChatPage } from "../../chat/ui/ChatPage";
import {
  agentBase,
  agentInstructions,
  selectionChatPrefix,
  selectionMemory,
  selectionStoreKey,
  updateAgent,
  type SpaceSelection,
  type SpacesState,
} from "../model/spaces";
import { AgentDialog } from "./AgentDialog";
import { AgentsStudioView } from "./AgentsStudioView";
import { CompanyStudioView } from "./CompanyStudioView";
import { CONNECTOR_ICONS } from "./ConnectorDialog";
import { applyConnectorPicks } from "./ConnectorToggles";
import { commitSpaces, ensureSelectionMemory, useSpaces } from "./spacesStore";

type Props = {
  selection: SpaceSelection;
  besideRail?: boolean;
  compactRail?: boolean;
  onClose: () => void;
  onToggleSidebar?: () => void;
  /** Opens Settings › Connectors, where connectors are signed in to. */
  onOpenConnectors?: () => void;
  titleActions?: ComponentProps<typeof WorkspaceTitleActions>;
};

/** What the top bar names, and the scope the chat talks within, for a selection. */
function describe(state: SpacesState, selection: SpaceSelection): { trail: string[]; scope: ChatScope } | null {
  const memory = selectionMemory(state, selection);
  if (!memory) return null;
  const base = {
    storeKey: selectionStoreKey(selection),
    idPrefix: selectionChatPrefix(selection),
    save: memory.save,
    recall: memory.recall,
    chatWindow: false,
  };
  if (selection.kind === "agents-studio" || selection.kind === "company-studio") return null;
  if (selection.kind === "agent") {
    const agent = state.agents.find((a) => a.id === selection.agentId)!;
    const kind = agentBase(agent.base);
    return {
      trail: kind ? ["Agents", kind.label, agent.name] : ["Agents", agent.name],
      scope: {
        ...base,
        instructions: agentInstructions(agent),
        errorKey: `agent:${agent.id}`,
        heading: agent.name,
        blurb: "This agent keeps its own memory: what you tell it here is never mixed with your other agents or chats.",
        placeholder: `Message ${agent.name}…`,
      },
    };
  }
  const company = state.companies.find((c) => c.id === selection.companyId)!;
  const department = selection.departmentId
    ? company.departments.find((d) => d.id === selection.departmentId)!
    : null;
  return {
    trail: department ? ["Companies", company.name, department.name] : ["Companies", company.name],
    scope: {
      ...base,
      errorKey: `company:${company.id}:${department?.id ?? "all"}`,
      heading: department ? `${company.name} · ${department.name}` : company.name,
      blurb: department
        ? "This department keeps its own memory, apart from the other departments."
        : "The whole company: replies draw on the company's memory and every department's.",
      placeholder: department ? `Message ${department.name}…` : `Message ${company.name}…`,
    },
  };
}

/**
 * An agent, a company or one department: the chat window's chrome around a
 * chat whose memory is that one part alone (or, for the company as a whole,
 * the company and every department).
 */
export function SpacesView({
  selection,
  besideRail = false,
  compactRail = false,
  onClose,
  onToggleSidebar,
  onOpenConnectors,
  titleActions,
}: Props) {
  const spaces = useSpaces();
  const view = describe(spaces, selection);
  const agent = selection.kind === "agent" ? spaces.agents.find((a) => a.id === selection.agentId) : undefined;
  const [editing, setEditing] = useState(false);

  // Memory needs the engine's id for this agent or company: registered the
  // first time it is opened (spacesStore `ensureSelectionMemory`).
  const unregistered = !!view && view.scope.save === null;
  const selectionKey = selectionStoreKey(selection);
  useEffect(() => {
    if (unregistered) void ensureSelectionMemory(selection);
    // The key names the selection; the object is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey, unregistered]);

  if (selection.kind === "agents-studio") {
    return (
      <AgentsStudioView
        besideRail={besideRail}
        compactRail={compactRail}
        onClose={onClose}
        onToggleSidebar={onToggleSidebar}
        titleActions={titleActions}
      />
    );
  }

  if (selection.kind === "company-studio") {
    return (
      <CompanyStudioView
        besideRail={besideRail}
        compactRail={compactRail}
        onClose={onClose}
        onToggleSidebar={onToggleSidebar}
        titleActions={titleActions}
      />
    );
  }

  return (
    <div role="region" aria-label={view?.trail.join(" › ") ?? "Agents and companies"} className="flex min-h-0 min-w-0 flex-1 flex-col text-content">
      <div className="flex h-10 shrink-0 select-none items-center border-b border-stroke" data-tauri-drag-region="deep">
        {IS_MAC && compactRail ? <div className="w-4 shrink-0" /> : null}
        {IS_MAC && !besideRail ? <div className="w-[78px] shrink-0" /> : null}
        {besideRail ? null : <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />}
        <div className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[13px]">
          {selection.kind === "agent" ? (
            (() => {
              const Icon = agent?.base ? CONNECTOR_ICONS[agent.base] : Bot;
              return <Icon className="size-3.5 shrink-0 text-content/45" strokeWidth={1.75} />;
            })()
          ) : (
            <Building className="size-3.5 shrink-0 text-content/45" strokeWidth={1.75} />
          )}
          {(view?.trail ?? ["Not found"]).map((part, i, all) => (
            <span key={`${i}:${part}`} className="flex min-w-0 items-center gap-2">
              {i > 0 ? <ChevronRight className="size-3 shrink-0 text-content/30" /> : null}
              <span className={`truncate ${i === all.length - 1 ? "text-content" : "shrink-0 text-content/50"}`}>{part}</span>
            </span>
          ))}
        </div>
        {agent ? (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="mr-2 inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] text-content/60 hover:bg-content/10 hover:text-content"
          >
            <Settings className="size-3.5" />
            Agent settings
          </button>
        ) : null}
        {IS_MAC ? null : <WindowControls />}
      </div>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {agent && !agent.base ? (
          <div className="flex shrink-0 items-center gap-3 px-4 py-2 text-[12px] text-content/65">
            <span className="min-w-0 flex-1">This agent was made before agents had a base. Choose what it is for.</span>
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="shrink-0 rounded-md px-2 py-1 text-content/80 underline hover:text-content"
            >
              Choose a base
            </button>
          </div>
        ) : null}
        {view ? (
          // Keyed by the scope: switching agent or department starts that one's own page and memory.
          <ChatPage key={view.scope.storeKey} scope={view.scope} />
        ) : (
          <p className="grid flex-1 place-items-center text-[12.5px] text-content/45">This was removed.</p>
        )}
      </main>
      {editing && agent ? (
        <AgentDialog
          initial={agent}
          onCancel={() => setEditing(false)}
          onSave={(draft, picks) => {
            setEditing(false);
            commitSpaces((s) => updateAgent(s, agent.id, draft));
            void applyConnectorPicks({ kind: "agent", id: agent.id }, draft.name, picks);
          }}
          onOpenConnectors={
            onOpenConnectors
              ? () => {
                  setEditing(false);
                  onOpenConnectors();
                }
              : undefined
          }
        />
      ) : null}
    </div>
  );
}
