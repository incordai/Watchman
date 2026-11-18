// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, type ReactNode } from "react";
import {
  Bot,
  Building,
  ChevronDown,
  ChevronRight,
  Plus,
  Settings,
  Trash2,
  type IconComponent,
} from "../../../shared/ui/icons";
import { RailList, RailSectionFrame, RailSectionHeader, type RailSectionPlace } from "../../../app/shell/RailSection";
import { forgetChatStore } from "../../chat/model/chatStore";
import { ConfirmDialog, type PendingConfirm } from "../../team/ui/parts";
import { applyConnectorPicks } from "./ConnectorToggles";
import { addAgent, removeAgent, selectionStoreKey, type SpaceSelection } from "../model/spaces";
import { AgentDialog } from "./AgentDialog";
import { CONNECTOR_ICONS } from "./ConnectorDialog";
import { commitSpaces, useSpaces } from "./spacesStore";

const HEADER_BUTTON =
  "grid size-5 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/8 hover:text-content";
const ROW_ACTION =
  "hidden size-6 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/10 hover:text-content group-hover/row:grid";

const same = (a: SpaceSelection | null, b: SpaceSelection) =>
  !!a &&
  (a.kind === "agent" && b.kind === "agent"
    ? a.agentId === b.agentId
    : a.kind === "company" && b.kind === "company"
      ? a.companyId === b.companyId && a.departmentId === b.departmentId
      : false);

/**
 * The Agents and Companies sections under the project list. Each agent, each
 * company and each department opens its own chat with its own memory.
 * Agents are made here, on a base; companies are made in Settings › Companies
 * and only listed here.
 */
export function SpacesRailSections({
  selection,
  capped = true,
  only,
  onOpen,
  onManageCompanies,
  onOpenConnectors,
  places,
  onEmpty,
}: {
  selection: SpaceSelection | null;
  /** Each list shows five rows and scrolls past them; off in the phone's drawer, which lists everything. */
  capped?: boolean;
  /**
   * One section instead of both: the phone's Agent ▾ menu lists the agents and
   * its Company ▾ menu the companies (`app/mobile/PhoneRailMenus.tsx`). The
   * desktop rail shows both.
   */
  only?: "agents" | "companies";
  onOpen: (selection: SpaceSelection) => void;
  /** Opens Settings › Companies, where companies and departments are made. */
  onManageCompanies?: () => void;
  /** Opens Settings › Connectors, where connectors are signed in to. */
  onOpenConnectors?: () => void;
  /** Where each section sits in the rail and how it is dragged (`app/shell/useRailSectionPlaces.ts`); none on a phone. */
  places?: { agents: RailSectionPlace; companies: RailSectionPlace };
  /** Told which sections have no rows, so the rail puts them last. */
  onEmpty?: (empty: { agents: boolean; companies: boolean }) => void;
}) {
  const spaces = useSpaces();
  const noAgents = spaces.agents.length === 0;
  const noCompanies = spaces.companies.length === 0;
  useEffect(() => {
    onEmpty?.({ agents: noAgents, companies: noCompanies });
  }, [noAgents, noCompanies, onEmpty]);
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  // The open chat's row is kept in view inside its list (RailSection.tsx `RailList`).
  const focusKey = selection ? JSON.stringify(selection) : "";

  const toggle = (companyId: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(companyId)) next.delete(companyId);
      else next.add(companyId);
      return next;
    });

  return (
    <>
      {only !== "companies" ? (
      <Section
        id="agents"
        place={places?.agents}
        icon={Bot}
        label="Agents"
        capped={capped}
        focusKey={focusKey}
        action={
          <button
            type="button"
            title="New agent"
            aria-label="New agent"
            onClick={() => setCreatingAgent(true)}
            className={HEADER_BUTTON}
          >
            <Plus className="size-3.5" strokeWidth={1.75} />
          </button>
        }
      >
        {spaces.agents.map((agent) => {
          const Icon = agent.base ? CONNECTOR_ICONS[agent.base] : Bot;
          return (
            <Row
              key={agent.id}
              icon={<Icon className="size-3.5 shrink-0" strokeWidth={1.75} />}
              label={agent.name}
              active={same(selection, { kind: "agent", agentId: agent.id })}
              onClick={() => onOpen({ kind: "agent", agentId: agent.id })}
              onDelete={() =>
                setConfirm({
                  title: `Delete "${agent.name}"?`,
                  body: "It is removed from this list with its chat list on this machine. What it remembered stays in memory.",
                  confirmLabel: "Delete agent",
                  danger: true,
                  run: () => {
                    forgetChatStore(selectionStoreKey({ kind: "agent", agentId: agent.id }));
                    commitSpaces((s) => removeAgent(s, agent.id));
                  },
                })
              }
            />
          );
        })}
        {!spaces.agents.length ? <Empty>No agents yet.</Empty> : null}
      </Section>
      ) : null}

      {only !== "agents" ? (
      <Section
        id="companies"
        place={places?.companies}
        icon={Building}
        label="Companies"
        capped={capped}
        focusKey={focusKey}
        action={
          onManageCompanies ? (
            <button
              type="button"
              title="Manage companies in Settings"
              aria-label="Manage companies in Settings"
              onClick={onManageCompanies}
              className={HEADER_BUTTON}
            >
              <Settings className="size-3.5" strokeWidth={1.75} />
            </button>
          ) : null
        }
      >
        {spaces.companies.map((company) => {
          const expanded = open.has(company.id);
          return (
            <div key={company.id}>
              <Row
                icon={
                  <span className="flex shrink-0 items-center">
                    <button
                      type="button"
                      aria-label={expanded ? "Hide departments" : "Show departments"}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggle(company.id);
                      }}
                      className="grid size-3.5 place-items-center text-content/45 hover:text-content"
                    >
                      {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                    </button>
                    <Building className="ml-0.5 size-3.5" strokeWidth={1.75} />
                  </span>
                }
                label={company.name}
                active={same(selection, { kind: "company", companyId: company.id, departmentId: null })}
                onClick={() => {
                  if (!expanded) toggle(company.id);
                  onOpen({ kind: "company", companyId: company.id, departmentId: null });
                }}
              />
              {expanded ? (
                <div className="ml-4 flex flex-col gap-px pl-1.5">
                  {company.departments.map((department) => (
                    <Row
                      key={department.id}
                      label={department.name}
                      active={same(selection, { kind: "company", companyId: company.id, departmentId: department.id })}
                      onClick={() => onOpen({ kind: "company", companyId: company.id, departmentId: department.id })}
                    />
                  ))}
                  {!company.departments.length ? <Empty>No departments yet.</Empty> : null}
                </div>
              ) : null}
            </div>
          );
        })}
        {!spaces.companies.length ? (
          <Empty>
            No companies yet.
            {onManageCompanies ? (
              <>
                {" "}
                <button type="button" onClick={onManageCompanies} className="underline hover:text-content">
                  Add one in Settings
                </button>
              </>
            ) : null}
          </Empty>
        ) : null}
      </Section>
      ) : null}

      {creatingAgent ? (
        <AgentDialog
          onOpenConnectors={
            onOpenConnectors
              ? () => {
                  setCreatingAgent(false);
                  onOpenConnectors();
                }
              : undefined
          }
          onCancel={() => setCreatingAgent(false)}
          onSave={(draft, picks) => {
            setCreatingAgent(false);
            let created: string | null = null;
            commitSpaces((s) => {
              const result = addAgent(s, draft);
              if (!result) return s;
              created = result[1].id;
              return result[0];
            });
            if (!created) return;
            onOpen({ kind: "agent", agentId: created });
            void applyConnectorPicks({ kind: "agent", id: created }, draft.name, picks);
          }}
        />
      ) : null}

      {confirm ? (
        <ConfirmDialog
          {...confirm}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            confirm.run();
          }}
        />
      ) : null}
    </>
  );
}

/**
 * A section as the rail draws them (app/shell/RailSection.tsx): an icon
 * header to move it by, then a list of five rows or as many as it was dragged to.
 */
function Section({
  id,
  place,
  icon,
  label,
  action,
  capped,
  focusKey,
  children,
}: {
  id: "agents" | "companies";
  place?: RailSectionPlace;
  icon: IconComponent;
  label: string;
  action: ReactNode;
  capped: boolean;
  focusKey: string;
  children: ReactNode;
}) {
  return (
    <RailSectionFrame id={id} place={place}>
      <RailSectionHeader icon={icon} label={label} onGrab={place?.onGrab}>
        {action}
      </RailSectionHeader>
      <RailList capped={capped} focusKey={focusKey} sizeKey={id} label={label}>
        {children}
      </RailList>
    </RailSectionFrame>
  );
}

function Row({
  icon,
  label,
  active,
  onClick,
  onDelete,
}: {
  icon?: ReactNode;
  label: string;
  active: boolean;
  onClick: () => void;
  onDelete?: () => void;
}) {
  return (
    <div
      className={`group/row flex h-8 items-center gap-2 rounded-md px-2 text-[13px] ${
        active ? "bg-selection-strong text-content" : "text-content opacity-65 hover:bg-content/5 hover:opacity-100"
      }`}
    >
      <button
        type="button"
        onClick={onClick}
        aria-current={active ? "true" : undefined}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
      {onDelete ? (
        <button type="button" title="Delete" aria-label={`Delete ${label}`} onClick={onDelete} className={ROW_ACTION}>
          <Trash2 className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="px-2 pb-1 text-[11px] leading-tight text-content/40">{children}</p>;
}
