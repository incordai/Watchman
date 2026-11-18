// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { reasonText } from "../../notifications/model/errorNotices";
import type { TerminalAgentChoice } from "../../workspace/model/layout";
import {
  listTerminalAgents,
  sortTerminalAgents,
  type TerminalAgentInfo,
} from "../model/terminalAgents";

/** Picks an agent CLI to start in a new terminal tab in the project folder. */
export function TerminalAgentDialog({
  onPick,
  onClose,
}: {
  onPick: (agent: TerminalAgentChoice) => void;
  onClose: () => void;
}) {
  const [agents, setAgents] = useState<TerminalAgentInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listTerminalAgents()
      .then((list) => {
        if (!cancelled) setAgents(sortTerminalAgents(list));
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reasonText(reason));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Modal title="New Agent Terminal" size="sm" onClose={onClose}>
      <div className="flex flex-col gap-3 p-4 text-[12px]">
        <p className="text-[11px] text-content/45">
          Starts the agent's own command-line app in a terminal tab in this project. You work with it
          there directly.
        </p>
        {error ? (
          <p role="alert" className="text-[12px] text-red-400">
            {error}
          </p>
        ) : agents === null ? (
          <p className="text-content/45">Looking for installed agents…</p>
        ) : (
          <ul className="flex max-h-[360px] flex-col gap-0.5 overflow-y-auto">
            {agents.map((agent) => (
              <li key={agent.id}>
                <button
                  type="button"
                  disabled={!agent.installed}
                  onClick={() => onPick({ id: agent.id, label: agent.label })}
                  className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left hover:bg-content/8 disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent active:scale-[0.99]"
                >
                  <span className="font-medium">{agent.label}</span>
                  <span className="truncate font-mono text-[11px] text-content/45">
                    {agent.installed ? agent.command : `${agent.command.split(" ")[0]} not found`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 hover:bg-content/8 active:scale-[0.97]"
          >
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}
