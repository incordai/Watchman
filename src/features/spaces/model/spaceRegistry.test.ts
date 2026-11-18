// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { addAgent, addCompany, addDepartment, type SpacesState } from "./spaces";
import { ensureSelectionIds, registerSpace, SpaceRegistryError, withMintedIds } from "./spaceRegistry";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => fetchMock.mockReset());

const empty: SpacesState = { agents: [], companies: [] };

describe("registerSpace", () => {
  it("asks the engine to register it and keeps the id the engine minted", async () => {
    fetchMock.mockResolvedValueOnce(
      json({ space: { id: "inbox-bot-a7k2p9", name: "Inbox bot", kind: "agent", created_at_ms: 1 } }, 201),
    );
    expect(await registerSpace("Inbox bot", "agent")).toBe("inbox-bot-a7k2p9");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/v1\/memory\/registry\/spaces$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ name: "Inbox bot", kind: "agent" });
  });

  it("names a department's company as its parent", async () => {
    fetchMock.mockResolvedValueOnce(json({ space: { id: "eng-b1c2d3", name: "Engineering", kind: "department" } }, 201));
    await registerSpace("Engineering", "department", "acme-x1y2z3");
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      name: "Engineering",
      kind: "department",
      parent: "acme-x1y2z3",
    });
  });

  it("answers with the space already there when the name is taken, instead of a second one", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ error: "a live agent is already named Inbox bot" }, 409))
      .mockResolvedValueOnce(
        json({
          spaces: [
            { id: "inbox-bot-a7k2p9", name: "inbox bot", kind: "agent" },
            { id: "inbox-bot-zz9999", name: "Inbox bot", kind: "department", parent_id: "acme-x1y2z3" },
          ],
        }),
      );
    expect(await registerSpace("Inbox bot", "agent")).toBe("inbox-bot-a7k2p9");
    expect(String(fetchMock.mock.calls[1]![0])).toMatch(/\/v1\/memory\/registry\/spaces$/);
  });

  it("says when the engine has no registry, and passes on any other refusal", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 404 }));
    await expect(registerSpace("A", "agent")).rejects.toThrow("no registry for agents and companies");
    fetchMock
      .mockResolvedValueOnce(json({ error: "a name has no control characters" }, 400))
      .mockResolvedValueOnce(json({ spaces: [] }));
    const refused = registerSpace("A", "agent").catch((e: unknown) => e);
    expect(await refused).toBeInstanceOf(SpaceRegistryError);
    expect(String(await refused)).toContain("a name has no control characters");
  });

  it("refuses an answer that carries no engine id", async () => {
    fetchMock.mockResolvedValueOnce(json({ space: { id: "../personal", name: "A", kind: "agent" } }, 201));
    await expect(registerSpace("A", "agent")).rejects.toThrow("sent back no id");
  });
});

describe("ensureSelectionIds", () => {
  it("registers an agent once, and nothing when it already has an id", async () => {
    const [state, agent] = addAgent(empty, { name: "Inbox", base: "email" })!;
    const register = vi.fn(async () => "inbox-a1b2c3");
    const minted = await ensureSelectionIds(state, { kind: "agent", agentId: agent.id }, register);
    expect(register).toHaveBeenCalledWith("Inbox", "agent");
    const next = withMintedIds(state, minted);
    expect(next.agents[0]!.memoryId).toBe("inbox-a1b2c3");
    expect((await ensureSelectionIds(next, { kind: "agent", agentId: agent.id }, register)).size).toBe(0);
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("registers the company before its departments, each under it", async () => {
    const [s1, co] = addCompany(empty, "Acme")!;
    const [s2] = addDepartment(s1, co.id, "Engineering")!;
    const [s3] = addDepartment(s2, co.id, "Ops")!;
    const calls: string[] = [];
    const register = vi.fn(async (name: string, kind: string, parent?: string) => {
      calls.push(`${kind}:${name}:${parent ?? "-"}`);
      return `${name.toLowerCase()}-000001`;
    });
    const minted = await ensureSelectionIds(s3, { kind: "company", companyId: co.id, departmentId: null }, register);
    expect(calls).toEqual(["company:Acme:-", "department:Engineering:acme-000001", "department:Ops:acme-000001"]);
    const next = withMintedIds(s3, minted);
    expect(next.companies[0]!.memoryId).toBe("acme-000001");
    expect(next.companies[0]!.departments.map((d) => d.memoryId)).toEqual(["engineering-000001", "ops-000001"]);
  });

  it("registers only the department chosen, under a company that already has its id", async () => {
    const [s1, co] = addCompany(empty, "Acme")!;
    const [s2, eng] = addDepartment(s1, co.id, "Engineering")!;
    const [s3] = addDepartment(s2, co.id, "Ops")!;
    const withCompany = withMintedIds(s3, new Map([[co.id, "acme-000001"]]));
    const register = vi.fn(async () => "eng-000002");
    const minted = await ensureSelectionIds(
      withCompany,
      { kind: "company", companyId: co.id, departmentId: eng.id },
      register,
    );
    expect(register).toHaveBeenCalledExactlyOnceWith("Engineering", "department", "acme-000001");
    expect([...minted]).toEqual([[eng.id, "eng-000002"]]);
  });
});

describe("withMintedIds", () => {
  it("puts ids on the lists as they are now, never over an id already there", () => {
    const [s1, a] = addAgent(empty, { name: "A", base: "email" })!;
    const [s2, b] = addAgent(s1, { name: "B", base: "email" })!;
    const later = withMintedIds(s2, new Map([[b.id, "b-old000"]]));
    // `a` was removed while its id was being minted; `b` got one meanwhile.
    const current = { ...later, agents: later.agents.filter((x) => x.id !== a.id) };
    const next = withMintedIds(current, new Map([[a.id, "a-new000"], [b.id, "b-new000"]]));
    expect(next.agents).toHaveLength(1);
    expect(next.agents[0]!.memoryId).toBe("b-old000");
    expect(next).toBe(current);
  });
});
