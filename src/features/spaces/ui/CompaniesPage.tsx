// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { forgetChatStore } from "../../chat/model/chatStore";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import {
  Block,
  Card,
  ConfirmDialog,
  DANGER_BUTTON,
  INPUT,
  PRIMARY_BUTTON,
  Row,
  SECONDARY_BUTTON,
  type PendingConfirm,
} from "../../team/ui/parts";
import {
  addCompany,
  addDepartment,
  companyNameTaken,
  removeCompany,
  removeDepartment,
  renameCompany,
  renameDepartment,
  selectionStoreKey,
  type Company,
} from "../model/spaces";
import type { ConnectorKind } from "../model/connectors";
import {
  applyConnectorPicks,
  ConnectorSelect,
  ConnectorToggles,
  picksForKind,
  useConnectedKinds,
} from "./ConnectorToggles";
import { commitSpaces, useSpaces } from "./spacesStore";

/**
 * Settings › Companies: where companies and their departments are made and
 * removed, and where each company's data sources belong. The sidebar only
 * lists what is made here.
 */
function CompanyListItem({
  company,
  renaming,
  onStartRename,
  onChangeRename,
  onCancelRename,
  onSaveRename,
  onConfirm,
}: {
  company: Company;
  renaming: { id: string; name: string } | null;
  onStartRename: () => void;
  onChangeRename: (name: string) => void;
  onCancelRename: () => void;
  onSaveRename: () => void;
  onConfirm: (confirm: PendingConfirm) => void;
}) {
  if (renaming?.id === company.id) {
    return (
      <Block>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onSaveRename();
          }}
        >
          <input
            autoFocus
            aria-label="Company name"
            value={renaming.name}
            onChange={(event) => onChangeRename(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onCancelRename();
            }}
            className={INPUT}
          />
          <button type="submit" className={PRIMARY_BUTTON}>
            Save
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={onCancelRename}>
            Cancel
          </button>
        </form>
      </Block>
    );
  }
  const desc = company.departments.length
    ? `${company.departments.length} department${company.departments.length === 1 ? "" : "s"}`
    : "No departments yet";
  return (
    <Row label={company.name} description={desc}>
      <div className="flex gap-2">
        <button type="button" className={SECONDARY_BUTTON} onClick={onStartRename}>
          Rename
        </button>
        <button
          type="button"
          className={DANGER_BUTTON}
          onClick={() =>
            onConfirm({
              title: `Delete "${company.name}"?`,
              body: "It is removed with its departments and their chat lists on this machine. What it remembered stays in memory.",
              confirmLabel: "Delete company",
              danger: true,
              run: () => deleteCompany(company),
            })
          }
        >
          Delete
        </button>
      </div>
    </Row>
  );
}

export function CompaniesPage({ onOpenConnectors }: { onOpenConnectors?: () => void } = {}) {
  const spaces = useSpaces();
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);

  const saveRename = () => {
    if (!renaming) return;
    const name = renaming.name.trim();
    if (name && companyNameTaken({ ...spaces, companies: spaces.companies.filter((c) => c.id !== renaming.id) }, name)) {
      reportError("spaces:company-name", "That company already exists", {
        say: `A company named "${name}" is already listed. Pick a different name.`,
      });
      return;
    }
    clearError("spaces:company-name");
    if (name) commitSpaces((s) => renameCompany(s, renaming.id, name));
    setRenaming(null);
  };

  return (
    <div className="space-y-8">
      <Card
        title="Companies"
        description="Each company has its own memory, and each of its departments keeps a memory of its own. Talking to the company as a whole draws on all of them."
        action={
          <button type="button" className={PRIMARY_BUTTON} onClick={() => setCreating(true)}>
            New company
          </button>
        }
      >
        {spaces.companies.length ? (
          spaces.companies.map((company) => (
            <CompanyListItem
              key={company.id}
              company={company}
              renaming={renaming}
              onStartRename={() => setRenaming({ id: company.id, name: company.name })}
              onChangeRename={(name) => setRenaming({ id: company.id, name })}
              onCancelRename={() => setRenaming(null)}
              onSaveRename={saveRename}
              onConfirm={setConfirm}
            />
          ))
        ) : (
          <Block>
            <span className="text-[12px] text-content/45">No companies yet.</span>
          </Block>
        )}
      </Card>

      {spaces.companies.map((company) => (
        <CompanyDetail key={company.id} company={company} onConfirm={setConfirm} onOpenConnectors={onOpenConnectors} />
      ))}

      {creating ? <NewCompanyDialog onClose={() => setCreating(false)} /> : null}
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
    </div>
  );
}

function deleteCompany(company: Company) {
  forgetChatStore(selectionStoreKey({ kind: "company", companyId: company.id, departmentId: null }));
  for (const d of company.departments) {
    forgetChatStore(selectionStoreKey({ kind: "company", companyId: company.id, departmentId: d.id }));
  }
  commitSpaces((s) => removeCompany(s, company.id));
}

function DepartmentListItem({
  companyId,
  department,
  renaming,
  onStartRename,
  onChangeRename,
  onCancelRename,
  onSaveRename,
  onConfirm,
}: {
  companyId: string;
  department: Company["departments"][number];
  renaming: { id: string; name: string } | null;
  onStartRename: () => void;
  onChangeRename: (name: string) => void;
  onCancelRename: () => void;
  onSaveRename: () => void;
  onConfirm: (confirm: PendingConfirm) => void;
}) {
  if (renaming?.id === department.id) {
    return (
      <Block>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onSaveRename();
          }}
        >
          <input
            autoFocus
            aria-label="Department name"
            value={renaming.name}
            onChange={(event) => onChangeRename(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onCancelRename();
            }}
            className={INPUT}
          />
          <button type="submit" className={PRIMARY_BUTTON}>
            Save
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={onCancelRename}>
            Cancel
          </button>
        </form>
      </Block>
    );
  }
  return (
    <Row label={department.name} description="Its own memory, apart from other departments.">
      <div className="flex gap-2">
        <button type="button" className={SECONDARY_BUTTON} onClick={onStartRename}>
          Rename
        </button>
        <button
          type="button"
          className={DANGER_BUTTON}
          onClick={() =>
            onConfirm({
              title: `Delete "${department.name}"?`,
              body: "It is removed from this company with its chat list on this machine. What it remembered stays in memory.",
              confirmLabel: "Delete department",
              danger: true,
              run: () => {
                forgetChatStore(selectionStoreKey({ kind: "company", companyId, departmentId: department.id }));
                commitSpaces((s) => removeDepartment(s, companyId, department.id));
              },
            })
          }
        >
          Delete
        </button>
      </div>
    </Row>
  );
}

/** One company's departments and data sources. */
function CompanyDetail({
  company,
  onConfirm,
  onOpenConnectors,
}: {
  company: Company;
  onConfirm: (confirm: PendingConfirm) => void;
  onOpenConnectors?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const errorKey = `spaces:department:${company.id}`;

  const add = () => {
    const name = draft.trim();
    if (!name) return;
    let added = false;
    commitSpaces((s) => {
      const result = addDepartment(s, company.id, name);
      if (!result) return s;
      added = true;
      return result[0];
    });
    if (added) {
      clearError(errorKey);
      setDraft("");
    } else {
      reportError(errorKey, "That department already exists", {
        say: `"${name}" is already in ${company.name}. Pick a different name.`,
      });
    }
  };

  const saveRename = () => {
    if (!renaming) return;
    if (renaming.name.trim()) commitSpaces((s) => renameDepartment(s, company.id, renaming.id, renaming.name));
    setRenaming(null);
  };

  return (
    <Card
      title={company.name}
      description="Its departments, each with a memory of its own, and the connectors that fill the company's memory."
    >
      {company.departments.map((department) => (
        <DepartmentListItem
          key={department.id}
          companyId={company.id}
          department={department}
          renaming={renaming}
          onStartRename={() => setRenaming({ id: department.id, name: department.name })}
          onChangeRename={(name) => setRenaming({ id: department.id, name })}
          onCancelRename={() => setRenaming(null)}
          onSaveRename={saveRename}
          onConfirm={onConfirm}
        />
      ))}
      <Block>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <input
            aria-label={`New department in ${company.name}`}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="New department, e.g. Sales"
            className={INPUT}
          />
          <button type="submit" className={SECONDARY_BUTTON} disabled={!draft.trim()}>
            Add department
          </button>
        </form>
      </Block>
      <div className="border-b border-content/5 px-4 pb-1 pt-3.5 text-[13px] font-medium text-content last:border-b-0">
        Connectors
        <span className="ml-2 text-[12px] font-normal text-content/45">
          Turn one on to fill this company's memory, or one department's.
        </span>
      </div>
      <ConnectorToggles
        owner={{ kind: "company", id: company.id }}
        ownerName={company.name}
        departments={company.departments}
        useKinds={["memory"]}
        onOpenConnectors={onOpenConnectors}
      />
    </Card>
  );
}

/** Makes a company. Its name is its memory, so it is set here once. */
function NewCompanyDialog({ onClose }: { onClose: () => void }) {
  const spaces = useSpaces();
  const [name, setName] = useState("");
  const [departments, setDepartments] = useState("");
  const { connectors } = useConnectedKinds();
  const [kind, setKind] = useState<ConnectorKind | "">("");
  const taken = name.trim() !== "" && companyNameTaken(spaces, name);

  const create = () => {
    const label = name.trim();
    if (!label || taken) return;
    let createdId: string | null = null;
    commitSpaces((s) => {
      const result = addCompany(s, label);
      if (!result) return s;
      let [next] = result;
      const company = result[1];
      createdId = company.id;
      for (const dep of departments.split(",")) {
        const added = dep.trim() ? addDepartment(next, company.id, dep) : null;
        if (added) next = added[0];
      }
      return next;
    });
    if (createdId) {
      const picks = picksForKind(connectors, kind, { memory: true, access: false });
      void applyConnectorPicks({ kind: "company", id: createdId }, label, picks);
    }
    onClose();
  };

  return (
    <Modal
      title="New company"
      description="The company gets its own id, and its memory is kept apart under it, like a project."
      size="md"
      fitViewport
      onClose={onClose}
    >
      <form
        className="space-y-4 px-5 pb-5"
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <label className="block">
          <span className="block pb-1.5 text-[12px] font-medium text-content/70">Name</span>
          <input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Acme"
            className={INPUT}
          />
          {taken ? <span className="mt-1 block text-[11.5px] text-red-400">A company with this name already exists.</span> : null}
        </label>
        <label className="block">
          <span className="block pb-1.5 text-[12px] font-medium text-content/70">
            Departments <span className="font-normal text-content/40">(optional, comma separated)</span>
          </span>
          <input
            value={departments}
            onChange={(event) => setDepartments(event.target.value)}
            placeholder="e.g. Sales, Engineering, Support"
            className={INPUT}
          />
        </label>
        <div>
          <span className="block pb-1.5 text-[12px] font-medium text-content/70">
            Connector <span className="font-normal text-content/40">(optional — fills this company's memory)</span>
          </span>
          <ConnectorSelect
            connectors={connectors}
            value={kind}
            onChange={setKind}
            label="Company connector"
            placeholder="Choose a connector…"
          />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className={SECONDARY_BUTTON} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={PRIMARY_BUTTON} disabled={!name.trim() || taken}>
            Create company
          </button>
        </div>
      </form>
    </Modal>
  );
}
