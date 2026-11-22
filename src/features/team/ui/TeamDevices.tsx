// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { Badge } from "../../memory/ui/settingsList";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { errorText, fetchPeers, setSyncPaused, watchTeams, type TeamPeers } from "../model/teamEngine";
import { Block, Card, ConfirmDialog, DANGER_BUTTON, SECONDARY_BUTTON, type PendingConfirm } from "./parts";

interface DeviceRow {
  nodeId: string;
  role: string;
  country: string | null;
  paused: boolean;
  self: boolean;
}

function rows(peers: TeamPeers): DeviceRow[] {
  const out: DeviceRow[] = [];
  if (peers.self) {
    out.push({ nodeId: peers.self.nodeId, role: "", country: peers.self.country, paused: false, self: true });
  }
  for (const p of peers.peers) {
    out.push({ nodeId: p.nodeId, role: p.role, country: p.country, paused: p.paused, self: false });
  }
  return out;
}

/**
 * The owner's view of every machine in the team, with a stop switch per
 * device and one for all of them. A stopped device cannot rejoin on its own.
 */
export function TeamDevices({ teamId }: { teamId: string }) {
  const [devices, setDevices] = useState<DeviceRow[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);

  const load = useCallback(() => {
    fetchPeers(teamId).then(
      (peers) => {
        setDevices(rows(peers));
        setLoadFailed(false);
        clearError(`team:devices:${teamId}`);
      },
      (reason: unknown) => {
        setLoadFailed(true);
        reportError(`team:devices:${teamId}`, "Couldn't read the team's devices", {
          say: "The team's devices could not be loaded. Try again in a moment.",
          details: errorText(reason),
        });
      },
    );
  }, [teamId]);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 10_000);
    const stop = watchTeams(load);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, [load]);

  const pause = async (nodeId: string, paused: boolean) => {
    setWorking(nodeId || "*");
    try {
      const body = await setSyncPaused(teamId, nodeId, paused);
      if (typeof body.error === "string" && body.error)
        reportError("team:device-sync", "Couldn't change the device's sync", {
          say: "The device's sync was not changed. Try again in a moment.",
          details: body.error,
        });
      else clearError("team:device-sync");
      load();
    } catch (reason) {
      reportError(
        "team:device-sync",
        "Couldn't change the device's sync",
        {
          say: "That did not go through, so the device's sync was not changed. Try again in a moment.",
          details: `That didn't reach the server — nothing was changed. (${errorText(reason)})`,
        },
      );
    } finally {
      setWorking(null);
    }
  };

  return (
    <Card
      title="Devices"
      description="Every machine syncing this team. Removing one stops it at once."
      action={
        <button
          type="button"
          className={DANGER_BUTTON}
          disabled={working !== null || !devices?.length}
          onClick={() =>
            setConfirm({
              title: "Stop sync on every device?",
              body: "Every machine in this team stops sending and receiving its memory until you allow it again.",
              confirmLabel: "Stop every device",
              danger: true,
              run: () => void pause("", true),
            })
          }
        >
          Stop sync on every device
        </button>
      }
    >
      {loadFailed && !devices ? (
        <Block>
          <span className="text-[12px] text-content/45">Not available</span>
        </Block>
      ) : !devices ? (
        <Block>
          <span className="text-[12px] text-content/45">Reading devices…</span>
        </Block>
      ) : !devices.length ? (
        <Block>
          <span className="text-[12px] text-content/45">No devices have announced yet.</span>
        </Block>
      ) : (
        devices.map((d) => (
          <div key={d.nodeId} className="flex items-center gap-2 border-b border-content/5 px-4 py-2.5 last:border-b-0">
            <span className="min-w-0 truncate font-mono text-[12px] text-content/85" title={d.nodeId}>
              {d.nodeId.slice(0, 12)}…
            </span>
            {d.self ? <Badge tone="accent">this machine</Badge> : null}
            {d.role ? <Badge>{d.role === "viewer" ? "read-only" : d.role}</Badge> : null}
            {d.paused ? <Badge tone="warn">removed</Badge> : null}
            <span className="flex-1 text-[11.5px] text-content/45">{d.country ?? ""}</span>
            {!d.self ? (
              <button
                type="button"
                className={d.paused ? SECONDARY_BUTTON : DANGER_BUTTON}
                disabled={working !== null}
                onClick={() =>
                  d.paused
                    ? void pause(d.nodeId, false)
                    : setConfirm({
                        title: `Remove ${d.nodeId.slice(0, 12)}…?`,
                        body: "It stops syncing immediately and cannot rejoin on its own — you would have to allow it again here.",
                        confirmLabel: "Remove device",
                        danger: true,
                        run: () => void pause(d.nodeId, true),
                      })
                }
              >
                {working === d.nodeId ? "Working…" : d.paused ? "Allow again" : "Remove"}
              </button>
            ) : null}
          </div>
        ))
      )}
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
    </Card>
  );
}
