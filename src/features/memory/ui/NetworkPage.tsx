// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { LoaderCircle } from "../../../shared/ui/icons";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import {
  errorText,
  fetchPeers,
  fetchTeams,
  TeamError,
  watchTeams,
  type Team,
  type TeamPeers,
} from "../../team/model/teamEngine";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { MEMORY_ENGINE_ORIGIN } from "../model/memoryEngine";
import { Globe } from "./network/Globe";
import { networkVitals, p2pDisabled } from "./network/networkModel";
import { TeamMap } from "./network/TeamMap";
import { Stat } from "./OverviewPage";

type MapMode = "globe" | "flat" | "topology";

// Remembered for the run, like the other pages' choices.
let rememberedTeam = "";
let rememberedMode: MapMode = "globe";

const POLL_MS = 10_000;

const MODES: { id: MapMode; label: string }[] = [
  { id: "globe", label: "Globe" },
  { id: "flat", label: "Map" },
  { id: "topology", label: "Topology" },
];

interface PeersFailure {
  p2pOff: boolean;
}

/**
 * Network: the team's machines, and how they reach each other. Ported from the
 * Incord dashboard's `Network.tsx`: the same roster (`/v1/memory/p2p/teams/
 * {id}/peers`), polled every ten seconds and refreshed the moment the engine
 * announces a change on its `teams` stream.
 *
 * Unlike the dashboard, a failure is said as one: an unreachable engine is not
 * drawn as "not in a team", and a failed roster read is not drawn as "device
 * sync is off" unless the engine says that is the reason.
 */
export function NetworkPage() {
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [teamsFailed, setTeamsFailed] = useState(false);
  const [teamId, setTeamId] = useState(rememberedTeam);
  const [roster, setRoster] = useState<TeamPeers | null>(null);
  const [failure, setFailure] = useState<PeersFailure | null>(null);
  const [mode, setModeState] = useState<MapMode>(rememberedMode);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();

  const setMode = (next: MapMode) => {
    rememberedMode = next;
    setModeState(next);
  };

  const loadTeams = useCallback(() => {
    fetchTeams()
      .then((rows) => {
        setTeams(rows);
        setTeamsFailed(false);
        clearError("network:teams");
        setTeamId((current) => (current && rows.some((t) => t.id === current) ? current : (rows[0]?.id ?? "")));
      })
      .catch((reason: unknown) => {
        setTeamsFailed(true);
        reportError(
          "network:teams",
          "Couldn't read your teams",
          {
            say: "Your teams could not be loaded. Check that Incord is running, then try again.",
            details: `Watchman reads the team roster from Incord at ${MEMORY_ENGINE_ORIGIN} — is Incord running? (${errorText(reason)})`,
          },
        );
      });
  }, []);

  useEffect(loadTeams, [loadTeams]);

  // The team whose roster is on screen; a response for another team is dropped.
  const shown = useRef("");
  const loadRoster = useCallback((id: string) => {
    if (!id) return;
    fetchPeers(id)
      .then((next) => {
        if (shown.current !== id) return;
        setRoster(next);
        setFailure(null);
        clearError("network:peers");
      })
      .catch((reason: unknown) => {
        if (shown.current !== id) return;
        const message = errorText(reason);
        const status = reason instanceof TeamError ? reason.status : 0;
        const p2pOff = p2pDisabled(status, message);
        // The last good roster stays on screen; the failure is said in a card.
        setFailure({ p2pOff });
        reportError(
          "network:peers",
          p2pOff ? "Device sync isn't running here" : "Couldn't read this team's machines",
          p2pOff
            ? {
                say: "This computer is not syncing with the team's other computers. Turn on device sync, then try again.",
                details: `This node hasn't met any of the team's machines. Start the memory service with MEMORY_P2P_ENABLED=1. (${message})`,
              }
            : {
                say: "This team's computers could not be loaded. The last list is still showing. Try again in a moment.",
                details: message,
              },
        );
      });
  }, []);

  useEffect(() => {
    if (!teamId) return;
    rememberedTeam = teamId;
    shown.current = teamId;
    setRoster(null);
    setFailure(null);
    loadRoster(teamId);
    // Liveness is the point: a teammate who came online twenty seconds ago
    // should not still be drawn dark. The stream below is the fast path; this
    // poll is the floor for when it is down.
    const timer = window.setInterval(() => loadRoster(teamId), POLL_MS);
    return () => window.clearInterval(timer);
  }, [teamId, loadRoster]);

  useEffect(
    () =>
      watchTeams(() => {
        loadTeams();
        if (shown.current) loadRoster(shown.current);
      }),
    [loadTeams, loadRoster],
  );

  const teamOptions = useMemo(
    () =>
      (teams ?? []).map((t) => ({
        value: t.id,
        label: t.role ? `${t.name || t.id} · ${t.role === "viewer" ? "read-only" : t.role}` : t.name || t.id,
        keywords: t.id,
      })),
    [teams],
  );

  const self = roster?.self ?? null;
  const peers = roster?.peers ?? [];
  const vitals = networkVitals(self, peers);
  const team = teams?.find((t) => t.id === teamId);

  // The world is drawn from bundled geometry and needs no engine; only the pins
  // do. So the map always shows, and whatever keeps the pins off it — no engine,
  // no team, no roster yet — is said under it rather than in place of it.
  // A failed read is said in an error card; here it is only a muted placeholder.
  const notice: ReactNode = !teams ? (
    teamsFailed ? (
      <Unavailable>Not available</Unavailable>
    ) : (
      <Loading>Reading the roster…</Loading>
    )
  ) : teams.length === 0 ? (
    <Notice title="You're not in a team yet">
      There are no machines to pin. Create or join one in{" "}
      <b className="font-medium text-content/75">Settings › Team</b> — this fills in as members bind the team and come
      online.
    </Notice>
  ) : !roster ? (
    failure ? (
      <Unavailable>{failure.p2pOff ? "Device sync is off on this machine" : "Not available"}</Unavailable>
    ) : (
      <Loading>Reading the team's machines…</Loading>
    )
  ) : !self ? (
    <Notice title="This machine isn't in the roster">
      The engine didn't say which machine this is, so there is nothing to centre the map on.
    </Notice>
  ) : null;

  return (
    <div ref={lockOverscroll} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-6 py-5 pb-10">
        <div className="flex flex-wrap items-center gap-4 border-b border-stroke px-1 pb-3.5">
          <div className="grid min-w-[300px] flex-1 grid-cols-4 gap-3.5">
            <Stat label="Machines" value={roster ? String(vitals.total) : "—"} />
            <Stat label="Live now" value={roster ? String(vitals.live) : "—"} />
            <Stat label="Countries" value={roster ? String(vitals.countries) : "—"} />
            <Stat label="Via relay" value={roster ? String(vitals.relay) : "—"} />
          </div>
          {teams && teams.length > 1 ? (
            <div className="w-60 shrink-0">
              <SearchableSelect
                label="Team"
                value={teamId}
                options={teamOptions}
                onChange={setTeamId}
                searchPlaceholder="Search teams…"
                emptyLabel="No matching team"
                align="end"
              />
            </div>
          ) : (
            <span className="shrink-0 truncate text-[12px] text-content/50">{team?.name}</span>
          )}
        </div>

        {/* No card: the globe and map sit on the page itself, as on the dashboard (`Tile bare`). */}
        <section className="px-1">
          <header className="mb-3 flex items-center gap-2">
            <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium text-content">Team machines</h2>
            <div role="radiogroup" aria-label="Map view" className="flex gap-1">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={mode === m.id}
                  onClick={() => setMode(m.id)}
                  className={`h-6 rounded-md px-2.5 text-[11px] font-medium transition-colors ${
                    mode === m.id
                      ? "bg-selection text-content"
                      : "text-content/50 hover:bg-content/5 hover:text-content"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </header>

          {mode !== "topology" ? (
            <Globe self={self} peers={peers} mode={mode} height={460} />
          ) : self ? (
            // The only view that can place a LAN or VPN machine: it maps reachability, not geography.
            <TeamMap self={self} peers={peers} size={380} />
          ) : (
            // Topology has no geography to fall back on: it is drawn around this machine.
            <p className="grid min-h-[200px] place-items-center px-6 text-center text-[12px] text-content/45">
              Topology is drawn around this machine, so it appears once this machine is in a team's roster.
            </p>
          )}

          {notice ? <div className="mt-3">{notice}</div> : null}

          {roster ? (
            // Why a machine is missing from the map. Each line is a different reason.
            <div className="mt-3 grid gap-1.5">
              {mode !== "topology" && vitals.youPinned && self?.countryFrom === "observed" ? (
                <Line tone="accent">
                  <b className="font-medium text-content">This machine is pinned by its own public IP.</b> It still
                  advertises <Code>{self.addr || "no address"}</Code> to teammates, which is a{" "}
                  {self.scope === "loopback" ? "loopback" : "local"} address — so the pin says where you are, not
                  where teammates can reach you. <b className="font-medium">Topology</b> shows reachability.
                </Line>
              ) : null}

              {mode !== "topology" && !vitals.youPinned ? (
                <Line tone="accent">
                  <b className="font-medium text-content">This machine isn't on the map.</b>{" "}
                  {self?.scope === "loopback" || self?.scope === "private" ? (
                    <>
                      It advertises <Code>{self.addr || "no address"}</Code> — a{" "}
                      {self.scope === "loopback" ? "loopback" : "local network"} address, which has no country.
                      Point <Code>MEMORY_P2P_PUBLIC_ADDR</Code> at the address teammates actually reach you on.
                    </>
                  ) : !roster.geoEnabled ? (
                    <>
                      No IP-to-country database is configured. Point <Code>MEMORY_GEOIP_DB</Code> at a local{" "}
                      <Code>.mmdb</Code> file and restart — the lookup runs on this machine and no address is sent
                      anywhere.
                    </>
                  ) : (
                    <>
                      Your address is public but the database has no row for it — no country is claimed rather
                      than a wrong one.
                    </>
                  )}
                </Line>
              ) : null}

              {!roster.bound ? (
                <Line tone="warn">
                  This device isn't syncing this team yet, so it hasn't met any teammates. Bind a folder in{" "}
                  <b className="font-medium">Settings › Team</b>.
                </Line>
              ) : null}

              {mode !== "topology" && vitals.privateNet > 1 && !vitals.youPinned ? (
                <Line tone="muted">
                  <b className="font-medium text-content/75">{vitals.privateNet}</b> machines are on a{" "}
                  <b className="font-medium text-content/75">local network</b> (LAN, VPN or carrier NAT). Those
                  aren't on the public internet, so they have no country and can't be pinned.{" "}
                  <b className="font-medium">Topology</b> shows them.
                </Line>
              ) : null}

              {mode !== "topology" && vitals.privateNet > 1 && vitals.youPinned ? (
                <Line tone="muted">
                  <b className="font-medium text-content/75">{vitals.privateNet}</b> machines are on a{" "}
                  <b className="font-medium text-content/75">local network</b> (LAN or VPN). Since they have no
                  public country of their own, they are mapped to your location.
                </Line>
              ) : null}

              {vitals.relay > 0 ? (
                <Line tone="muted">
                  <b className="font-medium text-content/75">{vitals.relay}</b> reached through the relay — behind
                  NAT with no published address. The relay carries a sealed blob it cannot read.
                </Line>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

/** Why the map has no pins yet, said under it. */
function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="status" className="rounded-lg border border-stroke px-3.5 py-3">
      <p className="text-[12.5px] font-medium text-content">{title}</p>
      <p className="mt-1 text-[12px] leading-snug text-content/50">{children}</p>
    </div>
  );
}

function Unavailable({ children }: { children: ReactNode }) {
  return <p className="px-1 text-[12px] text-content/45">{children}</p>;
}

function Loading({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-center gap-2 px-1 text-[12px] text-content/45">
      <LoaderCircle className="size-4 animate-spin" />
      {children}
    </div>
  );
}

function Line({ tone, children }: { tone: "accent" | "warn" | "muted"; children: ReactNode }) {
  const dot = tone === "accent" ? "bg-accent" : tone === "warn" ? "bg-amber-500" : "bg-content/30";
  return (
    <div className="flex items-start gap-2 text-[11.5px] leading-relaxed text-content/55">
      <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${dot}`} />
      <span className="min-w-0">{children}</span>
    </div>
  );
}

function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-content/5 px-1 font-mono text-[11px] text-content/75">{children}</code>;
}
