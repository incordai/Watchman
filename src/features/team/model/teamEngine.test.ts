// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  deviceSyncing,
  looksLikeNodeKey,
  looksLikeTeamKey,
  makeBundle,
  parseBindings,
  parsePeers,
  parseTeams,
  readBundle,
} from "./teamEngine";
import { contestedSymbols } from "../ui/MergePanel";

const TEAM_KEY = `${"A".repeat(43)}=`;

describe("team engine shapes", () => {
  it("reads the team list and drops rows without an id", () => {
    expect(
      parseTeams({ teams: [{ id: "team-1", name: "Crew", owner_id: "o", role: "owner" }, { name: "no id" }] }),
    ).toEqual([{ id: "team-1", name: "Crew", owner_id: "o", role: "owner" }]);
    expect(parseTeams(null)).toEqual([]);
  });

  it("reads bindings as bind_api.rs `list` writes them", () => {
    const b = parseBindings({
      node_id: "n1",
      member_id: "m1",
      bindings: [
        {
          team_id: "team-1",
          folder: "D:\\work",
          project: "work",
          bound_at: 5,
          has_key: true,
          code_match: 91,
          code_mismatch: false,
          removed: false,
          grants: { chat: true, memory: false, decisions: false },
        },
        { team_id: "team-2", folder: "E:\\x", has_key: false, code_match: null, grants: null },
      ],
    });
    expect(b.nodeId).toBe("n1");
    expect(b.memberId).toBe("m1");
    expect(b.bindings[0]).toMatchObject({ teamId: "team-1", hasKey: true, codeMatch: 91, grants: { memory: false } });
    expect(b.bindings[1]).toMatchObject({ teamId: "team-2", hasKey: false, codeMatch: null, grants: null });
  });

  it("treats an absent compatible/healthy as true, and only an explicit false as out", () => {
    const peers = parsePeers({
      team_id: "t",
      bound: true,
      geo_enabled: false,
      self: { node_id: "me", addr: "", relay_only: true, scope: "private", country: null, country_from: "unknown" },
      peers: [
        { node_id: "a", relay_only: false },
        { node_id: "b", compatible: false, healthy: true },
      ],
    });
    expect(peers.peers.map((p) => [p.nodeId, p.compatible, p.healthy])).toEqual([
      ["a", true, true],
      ["b", false, true],
    ]);
    expect(deviceSyncing(peers, "me")).toBe(true);
    expect(deviceSyncing(peers, "someone-else")).toBe(false);
    expect(deviceSyncing({ ...peers, bound: false }, "me")).toBe(false);
    expect(deviceSyncing({ ...peers, peers: peers.peers.slice(1) }, "me")).toBe(false);
    expect(deviceSyncing({ ...peers, peers: [] }, "me")).toBe(true);
  });
});

describe("invitation bundles", () => {
  it("round-trips a crew bundle and keeps the bare code without a key", () => {
    expect(makeBundle("CODE", "", "crew")).toBe("CODE");
    const bundle = makeBundle("CODE", TEAM_KEY, "crew");
    expect(readBundle(bundle)).toEqual({ kind: "crew", code: "CODE", teamKey: TEAM_KEY, ownerKey: "" });
  });

  it("carries the owner key in an owner bundle and accepts the INCORD- prefix", () => {
    const bundle = makeBundle("C2", TEAM_KEY, "owner", "OK");
    expect(readBundle(`INCORD-OWNER-${bundle}`)).toEqual({ kind: "owner", code: "C2", teamKey: TEAM_KEY, ownerKey: "OK" });
  });

  it("reads anything else as a bare code", () => {
    expect(readBundle("  plain-code ")).toEqual({ kind: null, code: "plain-code", teamKey: "", ownerKey: "" });
  });

  it("tells the two keys apart", () => {
    expect(looksLikeTeamKey(TEAM_KEY)).toBe(true);
    expect(looksLikeTeamKey("f".repeat(64))).toBe(false);
    expect(looksLikeNodeKey("f".repeat(64))).toBe(true);
    expect(looksLikeNodeKey(TEAM_KEY)).toBe(false);
  });
});

describe("merge choices", () => {
  it("keeps only functions with competing versions, sorted", () => {
    const v = (symbol: string, chunk: string) => ({ chunk, symbol, authorId: "", mine: false, at: 0, preview: "" });
    const slots = contestedSymbols([v("b", "1"), v("a", "2"), v("b", "3"), v("c", "4"), v("a", "5")]);
    expect(slots.map(([s, vs]) => [s, vs.map((x) => x.chunk)])).toEqual([
      ["a", ["2", "5"]],
      ["b", ["1", "3"]],
    ]);
  });
});
