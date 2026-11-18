// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { SelfNode, TeamPeer } from "../../../team/model/teamEngine";
import { addrHost, networkVitals, p2pDisabled, placeByCountry, reachLabel } from "./networkModel";

const self = (over: Partial<SelfNode> = {}): SelfNode => ({
  nodeId: "self-node",
  addr: "",
  relayOnly: true,
  scope: "private",
  country: "DE",
  countryFrom: "observed",
  ...over,
});

const peer = (over: Partial<TeamPeer> = {}): TeamPeer => ({
  nodeId: "peer-node",
  addr: "",
  scope: "public",
  country: "US",
  relayOnly: false,
  role: "member",
  canWrite: true,
  protocol: 1,
  compatible: true,
  healthy: true,
  lastSeenMs: 0,
  paused: false,
  ...over,
});

describe("placeByCountry", () => {
  it("groups machines by country and counts only connected teammates as live", () => {
    const placed = placeByCountry(self(), [
      peer({ nodeId: "a", country: "US" }),
      peer({ nodeId: "b", country: "US", compatible: false }),
    ]);
    const us = placed.find((p) => p.iso === "US");
    expect(us?.machines.map((m) => m.id)).toEqual(["a", "b"]);
    expect(us?.live).toBe(1);
    expect(placed.find((p) => p.iso === "DE")?.you).toBe(true);
  });

  it("maps a LAN machine to this machine's country, and drops one with no country at all", () => {
    const placed = placeByCountry(self(), [
      peer({ nodeId: "lan", country: null, scope: "private" }),
      peer({ nodeId: "nowhere", country: null, scope: "public" }),
    ]);
    const ids = placed.flatMap((p) => p.machines.map((m) => m.id));
    expect(ids).toContain("lan");
    expect(ids).not.toContain("nowhere");
  });

  it("never places a country the map does not know", () => {
    expect(placeByCountry(self({ country: "ZZ" }), [])).toEqual([]);
  });

  it("places nothing before there is a roster, so the map draws the bare world", () => {
    expect(placeByCountry(null, [])).toEqual([]);
  });

  it("with no roster self, places public peers and leaves a LAN peer unplaced", () => {
    const placed = placeByCountry(null, [
      peer({ nodeId: "pub", country: "US" }),
      peer({ nodeId: "lan", country: null, scope: "private" }),
    ]);
    expect(placed.flatMap((p) => p.machines.map((m) => m.id))).toEqual(["pub"]);
    expect(placed.some((p) => p.you)).toBe(false);
  });
});

describe("networkVitals", () => {
  it("counts you plus live teammates, and a relay-only peer is live even though its probe fails", () => {
    const v = networkVitals(self(), [
      peer({ nodeId: "direct-down", healthy: false }),
      peer({ nodeId: "relay", relayOnly: true, healthy: false, country: null, scope: "" }),
      peer({ nodeId: "old", compatible: false }),
    ]);
    expect(v.total).toBe(4);
    expect(v.live).toBe(2);
    expect(v.relay).toBe(1);
    expect(v.countries).toBe(2);
    expect(v.privateNet).toBe(1);
    expect(v.youPinned).toBe(true);
  });

  it("is only you when nothing was read", () => {
    expect(networkVitals(null, [])).toMatchObject({ total: 1, live: 1, countries: 0, youPinned: false });
  });
});

describe("labels", () => {
  it("reduces an address to its host", () => {
    expect(addrHost("http://10.0.0.4:9180")).toBe("10.0.0.4");
    expect(addrHost("203.0.113.9:7000")).toBe("203.0.113.9");
  });

  it("says how a teammate is reached", () => {
    expect(reachLabel(peer())).toBe("direct · same network");
    expect(reachLabel(peer({ relayOnly: true }))).toBe("connected via relay");
    expect(reachLabel(peer({ compatible: false }))).toBe("protocol mismatch");
  });

  it("calls device sync off only when the engine says so", () => {
    expect(p2pDisabled(404, "memory engine answered 404")).toBe(true);
    expect(p2pDisabled(503, "p2p sync is not enabled")).toBe(true);
    expect(p2pDisabled(500, "database locked")).toBe(false);
  });
});
