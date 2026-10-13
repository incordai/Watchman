import { describe, expect, it, vi } from "vitest";

const minted = vi.hoisted(() => [] as unknown[][]);

vi.mock("../../team/model/teamEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../team/model/teamEngine")>();
  return {
    ...actual,
    createOwnerInvite: vi.fn(async (...args: unknown[]) => {
      minted.push(args);
      return { code: "PAIR-1234", uses: 2, expiresInHours: 1 };
    }),
  };
});

import { createPhonePairingCode, phonePairScope } from "./phonePairing";

const binding = (teamId: string, removed = false) => ({ teamId, removed }) as never;

describe("where this machine pairs a phone", () => {
  it("pairs into the first team it syncs", () => {
    expect(phonePairScope({ bindings: [binding("team-a"), binding("team-b")], memberId: "m1" })).toBe("team-a");
  });

  it("skips a team the owner removed this device from", () => {
    expect(phonePairScope({ bindings: [binding("team-a", true), binding("team-b")], memberId: "m1" })).toBe("team-b");
  });

  it("pairs into the account's own devices when there is no team", () => {
    expect(phonePairScope({ bindings: [], memberId: " m1 " })).toBe("own:m1");
    expect(phonePairScope({ bindings: [binding("team-a", true)], memberId: "m1" })).toBe("own:m1");
  });

  it("has nowhere to pair with neither a team nor an account", () => {
    expect(phonePairScope({ bindings: [], memberId: "" })).toBe("");
  });
});

describe("a phone pairing code", () => {
  it("is minted under the scope with two uses for one hour, as the config sets", async () => {
    const code = await createPhonePairingCode("own:m1");
    expect(minted).toEqual([["own:m1", 2, 1]]);
    expect(code.code).toBe("PAIR-1234");
  });
});
