// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { SelfNode, TeamPeer } from "../../../team/model/teamEngine";
import { peerLive } from "../../../team/model/teamEngine";
import { COUNTRY_LL } from "./geoWorld";

/*
 * What the Network page derives from the team's roster, kept pure so it is
 * tested without a canvas. Ported from the Incord dashboard's `Network.tsx`
 * and `viz/Globe.tsx`.
 */

/** A machine placed in a country, as the globe draws and the tooltip lists it. */
export interface PlacedMachine {
  id: string;
  addr: string;
  /**
   * In the team's roster and speaking our protocol. NOT `healthy`, which is a
   * direct liveness probe a machine behind NAT can never pass while it syncs
   * perfectly well through the relay — direct-vs-relay is `relay`, drawn as
   * the dashed arc.
   */
  connected: boolean;
  /** Protocol-incompatible: excluded from sync for a real reason. */
  compatible: boolean;
  /** Reachable only through the relay (it advertises no address). */
  relay: boolean;
  you: boolean;
}

export interface PlacedCountry {
  iso: string;
  name: string;
  lon: number;
  lat: number;
  machines: PlacedMachine[];
  /** Connected teammates here (you are not counted). */
  live: number;
  you: boolean;
}

const isLocal = (scope: string) => scope === "private" || scope === "loopback";

/**
 * Groups the machines that can be placed by country. Only a resolved country
 * earns a point; a LAN or VPN machine has none of its own and is drawn at this
 * machine's country when that is known, never at a guessed one. With no roster
 * yet (`self` null) there is nothing to place, and the map draws the bare world.
 */
export function placeByCountry(self: SelfNode | null, peers: readonly TeamPeer[]): PlacedCountry[] {
  const all = [
    ...(self
      ? [
          {
            id: self.nodeId,
            addr: self.addr,
            country: self.country,
            scope: self.scope,
            connected: true,
            compatible: true,
            relay: false,
            you: true,
          },
        ]
      : []),
    ...peers.map((p) => ({
      id: p.nodeId,
      addr: p.addr,
      country: p.country,
      scope: p.scope,
      connected: p.compatible,
      compatible: p.compatible,
      relay: p.relayOnly,
      you: false,
    })),
  ];
  const byIso = new Map<string, PlacedCountry>();
  for (const n of all) {
    let iso = n.country;
    if (!iso && isLocal(n.scope) && self?.country) iso = self.country;
    if (!iso) continue;
    const at = COUNTRY_LL[iso];
    if (!at) continue;
    const [lon, lat, name] = at;
    const cur = byIso.get(iso) ?? { iso, name, lon, lat, machines: [], live: 0, you: false };
    cur.machines.push({
      id: n.id,
      addr: n.addr,
      connected: n.connected,
      compatible: n.compatible,
      relay: n.relay,
      you: n.you,
    });
    if (n.connected && !n.you) cur.live += 1;
    if (n.you) cur.you = true;
    byIso.set(iso, cur);
  }
  return [...byIso.values()];
}

export interface NetworkVitals {
  /** Every machine, you included. */
  total: number;
  /** You, plus every teammate that is live (see `peerLive`). */
  live: number;
  /** Countries with a machine the map can place. */
  countries: number;
  /** Teammates reached only through the relay. */
  relay: number;
  /** Machines on a LAN, VPN or carrier NAT: no public country of their own. */
  privateNet: number;
  /** This machine has a country the map knows. */
  youPinned: boolean;
}

export function networkVitals(self: SelfNode | null, peers: readonly TeamPeer[]): NetworkVitals {
  const nodes = [
    { country: self?.country ?? null, scope: self?.scope ?? "" },
    ...peers.map((p) => ({ country: p.country, scope: p.scope })),
  ];
  const countries = new Set(
    nodes.map((n) => n.country).filter((c): c is string => !!c && !!COUNTRY_LL[c]),
  );
  return {
    total: peers.length + 1,
    // Directly reachable peers answer the liveness probe, so it decides for
    // them; a relay-only peer cannot be probed, so a failed probe says nothing.
    live: peers.filter(peerLive).length + 1,
    countries: countries.size,
    relay: peers.filter((p) => p.relayOnly).length,
    privateNet: nodes.filter((n) => isLocal(n.scope)).length,
    youPinned: !!self?.country && !!COUNTRY_LL[self.country],
  };
}

/** An advertised address as a host, for a tooltip: "http://1.2.3.4:9180" → "1.2.3.4". */
export function addrHost(addr: string): string {
  return addr.replace(/^https?:\/\//, "").split(/[:/]/)[0] ?? "";
}

/** How a teammate is reached, in words (the topology tooltip's third line). */
export function reachLabel(peer: TeamPeer): string {
  if (!peer.compatible) return "protocol mismatch";
  // Dialled successfully just now, so this reading is real. Otherwise it syncs
  // through the relay; no last-seen age, which only tracks direct contact.
  return peer.healthy && !peer.relayOnly ? "direct · same network" : "connected via relay";
}

/** Device sync is switched off on this engine, rather than the call failing for another reason. */
export function p2pDisabled(status: number, message: string): boolean {
  return status === 404 || /p2p|MEMORY_P2P_ENABLED|device sync/i.test(message);
}
