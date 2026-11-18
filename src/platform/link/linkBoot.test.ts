// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { importLinkKey } from "./seal";
import { memoryStorage } from "./linkStore";
import { PairingError, type PairedPhone, type PairingLink } from "./pairing";
import { deviceName, pairedPhone, type BootDeps } from "./linkBoot";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const LINK = `#v=1&a=u1&c=K7M2Q9XA&k=${KEY}&e=pc`;

async function phoneFor(link: PairingLink): Promise<PairedPhone> {
  return { account: link.account, deviceId: `dev-${link.code}`, deviceToken: "tok", link: await importLinkKey(link.key), engine: link.engine, engines: [] };
}

function deps(over: Partial<BootDeps> = {}) {
  const storage = memoryStorage();
  const asked: (string | undefined)[] = [];
  const answers: string[] = [];
  const base: BootDeps = {
    hash: "",
    clearFragment: vi.fn(),
    storage,
    pair: vi.fn(phoneFor),
    askForLink: vi.fn(async (message?: string) => {
      asked.push(message);
      const next = answers.shift();
      if (next === undefined) throw new Error("asked once too often");
      return next;
    }),
    ...over,
  };
  return { deps: base, storage, asked, answers };
}

describe("finding the computer this phone belongs to", () => {
  it("pairs from the link it was opened with, wipes the key from the address bar, and keeps the pairing", async () => {
    const t = deps({ hash: LINK });
    const phone = await pairedPhone(t.deps);
    expect(phone.deviceId).toBe("dev-K7M2Q9XA");
    expect(t.deps.clearFragment).toHaveBeenCalled();
    expect(await t.storage.load()).toBe(phone);
    expect(t.deps.askForLink).not.toHaveBeenCalled();
  });

  it("uses the pairing it kept when opened without a link", async () => {
    const t = deps();
    const kept = await phoneFor({ account: "u1", code: "OLD", key: new Uint8Array(32), engine: "pc" });
    await t.storage.save(kept);
    expect(await pairedPhone(t.deps)).toBe(kept);
    expect(t.deps.pair).not.toHaveBeenCalled();
  });

  it("asks for a link when there is none, and again with the reason when one won't pair", async () => {
    const pair = vi
      .fn<BootDeps["pair"]>()
      .mockRejectedValueOnce(new PairingError("That pairing code has expired or was already used."))
      .mockImplementation(phoneFor);
    const t = deps({ pair });
    t.answers.push("not a link at all", `https://pair.example.test/${LINK}`, `https://pair.example.test/${LINK}`);
    const phone = await pairedPhone(t.deps);
    expect(phone.engine).toBe("pc");
    expect(t.asked).toEqual([undefined, expect.stringMatching(/isn't a pairing link|incomplete/), expect.stringMatching(/expired/)]);
  });

  it("says why when it was opened with a broken link, and still wipes it", async () => {
    const t = deps({ hash: "#v=1&a=u1&c=K7M2Q9XA&k=short&e=pc" });
    t.answers.push(LINK);
    await pairedPhone(t.deps);
    expect(t.deps.clearFragment).toHaveBeenCalled();
    expect(t.asked[0]).toMatch(/damaged/);
  });
});

describe("the name the computer shows for this phone", () => {
  it("comes from what the browser says it is", () => {
    expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)")).toBe("iPhone");
    expect(deviceName("Mozilla/5.0 (Linux; Android 14) Mobile Safari")).toBe("Android phone");
    expect(deviceName("Mozilla/5.0 (Windows NT 10.0)")).toBe("Browser");
  });
});
