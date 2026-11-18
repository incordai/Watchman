// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../team/ui/parts";
import type { AgentBaseId } from "../model/spaces";
import { ConnectorSelect, picksForKind, useConnectedKinds, type ConnectorPicks } from "./ConnectorToggles";

export interface AgentDraft {
  base: AgentBaseId;
  name: string;
  instructions: string;
}

/**
 * Makes an agent, or changes one. An agent is built on a connector kind (its
 * base — the same list companies use), then given the connectors it uses, a
 * name and anything else it should know. Nothing is created until a base and
 * a name are both given.
 */
export function AgentDialog({
  initial,
  onCancel,
  onSave,
  onOpenConnectors,
}: {
  /** An existing agent to change; absent for a new one. */
  initial?: { id: string; base: AgentBaseId | null; name: string; instructions: string };
  onCancel: () => void;
  /** `picks`: the connectors to turn on for a new agent once it exists. */
  onSave: (draft: AgentDraft, picks: ConnectorPicks) => void;
  onOpenConnectors?: () => void;
}) {
  const [base, setBase] = useState<AgentBaseId | null>(initial?.base ?? null);
  const [name, setName] = useState(initial?.name ?? "");
  const [instructions, setInstructions] = useState(initial?.instructions ?? "");
  const { connectors } = useConnectedKinds();
  const ready = base !== null && name.trim().length > 0;
  const editing = initial !== undefined;

  const save = () => {
    if (!base || !name.trim()) return;
    // The chosen connector's accounts: its memory, and the account to act through.
    const picks = base === initial?.base ? {} : picksForKind(connectors, base, { memory: true, access: true });
    onSave({ base, name: name.trim(), instructions }, picks);
  };

  return (
    <Modal
      title={editing ? "Agent settings" : "New agent"}
      description="An agent works through connectors, and keeps its own memory."
      size="md"
      fitViewport
      onClose={onCancel}
    >
      <form
        className="space-y-4 px-5 pb-5"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div>
          <span className="block pb-1.5 text-[12px] font-medium text-content/70">Connector</span>
          <ConnectorSelect
            connectors={connectors}
            value={base ?? ""}
            onChange={setBase}
            label="Agent connector"
            placeholder="Choose the connector it works through…"
          />
          {onOpenConnectors ? (
            <button
              type="button"
              onClick={onOpenConnectors}
              className="mt-1.5 text-[11.5px] text-content/50 underline hover:text-content"
            >
              Connect another in Settings › Connectors
            </button>
          ) : null}
        </div>

        <label className="block">
          <span className="pb-1.5 block text-[12px] font-medium text-content/70">Name</span>
          <input
            autoFocus={editing}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Inbox assistant"
            className={INPUT}
          />
        </label>

        <label className="block">
          <span className="pb-1.5 block text-[12px] font-medium text-content/70">
            Instructions <span className="font-normal text-content/40">(optional)</span>
          </span>
          <textarea
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            rows={3}
            placeholder="Anything else it should know or always do."
            className="w-full resize-y rounded-md border border-content/10 bg-transparent px-2.5 py-2 text-[12.5px] leading-relaxed text-content placeholder:text-content/35 focus:border-accent/60 focus:outline-none"
          />
        </label>

        <div className="flex justify-end gap-2">
          <button type="button" className={SECONDARY_BUTTON} onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className={PRIMARY_BUTTON} disabled={!ready}>
            {editing ? "Save" : "Create agent"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
