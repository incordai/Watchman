// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { Check } from "../../../shared/ui/icons";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { clearInboxCache } from "../../inbox/model/githubTasks";
import {
  disconnectLinear,
  LINEAR_CHANGE_EVENT,
  linearConnected,
  listLinearTeams,
  loadHiddenLinearTeamIds,
  notifyLinearChange,
  saveHiddenLinearTeamIds,
  saveLinearToken,
  type LinearTeam,
} from "../../inbox/model/linear";
import { Row } from "./settingsControls";
import {
  ConnectButton,
  ConnectionError,
  TokenField,
} from "./TokenConnectionSettings";

/**
 * Settings › Inbox › Linear: the API key (kept in the system's credential
 * store) and the teams whose issues reach the inbox. Shown by `InboxPage` in
 * `InboxSettings.tsx`.
 */
export function LinearSettings() {
  const [token, setToken] = useState("");
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { teams, setTeams, hiddenTeamIds, loadTeams, toggleTeam } =
    useLinearTeams();

  useEffect(() => {
    let cancelled = false;
    void linearConnected()
      .then((status) => {
        if (cancelled) return;
        setConnected(status.connected);
        if (status.connected) void loadTeams();
      })
      .catch(() => {
        if (!cancelled) setConnected(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadTeams]);

  const onSave = async () => {
    if (!token.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await saveLinearToken(token);
      setToken("");
      setConnected(true);
      clearInboxCache();
      notifyLinearChange();
      await loadTeams();
    } catch (err: unknown) {
      setConnected(false);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const onDisconnect = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await disconnectLinear();
      setConnected(false);
      setTeams([]);
      clearInboxCache();
      notifyLinearChange();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Row
        label="API key"
        description="Create a personal API key in Linear → Settings → Security & Access. Disconnect deletes it."
      >
        {connected ? (
          <SecondaryButton onClick={() => void onDisconnect()} disabled={busy}>
            Disconnect
          </SecondaryButton>
        ) : (
          <div className="flex max-w-full flex-wrap items-center gap-2">
            <TokenField
              label="Linear API key"
              placeholder="lin_api_…"
              value={token}
              onChange={setToken}
              onSave={onSave}
            />
            <ConnectButton busy={busy} token={token} onSave={onSave} />
          </div>
        )}
      </Row>
      <ConnectionError error={error} />
      {connected && teams.length > 0 ? (
        <LinearTeams
          teams={teams}
          hiddenTeamIds={hiddenTeamIds}
          onToggle={toggleTeam}
        />
      ) : null}
    </>
  );
}

/** Linear's teams and the ones kept out of the inbox, for `LinearSettings`. */
function useLinearTeams() {
  const [teams, setTeams] = useState<LinearTeam[]>([]);
  const [hiddenTeamIds, setHiddenTeamIds] = useState(loadHiddenLinearTeamIds);

  const loadTeams = useCallback(async () => {
    try {
      const next = await listLinearTeams();
      setTeams(next);
    } catch {
      setTeams([]);
    }
  }, []);

  // The inbox filter menu writes the same list, so follow it while both are mounted.
  useEffect(() => {
    const onChange = () => setHiddenTeamIds(loadHiddenLinearTeamIds());
    window.addEventListener(LINEAR_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(LINEAR_CHANGE_EVENT, onChange);
  }, []);

  const toggleTeam = (id: string) => {
    const next = new Set(hiddenTeamIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    const ids = [...next];
    setHiddenTeamIds(ids);
    saveHiddenLinearTeamIds(ids);
    clearInboxCache();
  };

  return { teams, setTeams, hiddenTeamIds, loadTeams, toggleTeam };
}

function LinearTeams({
  teams,
  hiddenTeamIds,
  onToggle,
}: {
  teams: LinearTeam[];
  hiddenTeamIds: string[];
  onToggle: (id: string) => void;
}) {
  return (
    <div className="border-b border-content/5 px-4 py-3.5 last:border-b-0">
      <div className="text-[13px] font-medium text-content">Teams</div>
      <p className="mt-1 text-[12px] leading-relaxed text-content/45">
        Unchecked teams stay out of the inbox.
      </p>
      <div className="-mx-2 mt-2 flex flex-col gap-0.5">
        {teams.map((team) => {
          const checked = !hiddenTeamIds.includes(team.id);
          return (
            <button
              key={team.id}
              type="button"
              onClick={() => onToggle(team.id)}
              className="flex h-7 items-center gap-2 rounded-md px-2 text-left text-[13px] text-content hover:bg-content/5"
            >
              <span className="min-w-0 flex-1 truncate">
                {team.name}
                {team.key ? (
                  <span className="ml-1.5 text-content/40">{team.key}</span>
                ) : null}
              </span>
              {checked ? (
                <Check className="size-3.5 shrink-0" strokeWidth={2.25} />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
