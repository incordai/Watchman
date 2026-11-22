// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { detectSite, type SiteStart } from "./projectSite";
import { detectProjectSite, restartOnNetwork, runSite, waitForPort, type SiteHost } from "./projectSiteRun";

const vite: SiteStart = detectSite({
  packageJson: JSON.stringify({ scripts: { dev: "vite" }, devDependencies: { vite: "5" } }),
  names: [],
})!;

function host(over: Partial<SiteHost> = {}) {
  const written: string[] = [];
  const fake: SiteHost = {
    windows: false,
    openTerminal: vi.fn(() => "t-site"),
    running: vi.fn(async () => true),
    write: vi.fn(async (_id: string, data: string) => {
      written.push(data);
    }),
    read: vi.fn(async () => null),
    wait: vi.fn(async () => {}),
    lanAddress: vi.fn(async () => "192.168.1.20"),
    readFiles: vi.fn(async () => ({ names: ["package.json"], packageJson: JSON.stringify({ scripts: { dev: "vite" } }) })),
    openLink: vi.fn(async () => "tab-1"),
    ...over,
  };
  return { fake, written };
}

describe("running a project's site in a Watchman terminal", () => {
  it("detects what the folder runs from its files, for this system", async () => {
    const { fake } = host();
    expect((await detectProjectSite(fake, "/work/app"))?.command).toBe("npm run dev");
    expect(fake.readFiles).toHaveBeenCalledWith("/work/app");
    const plain = host({ readFiles: vi.fn(async () => ({ names: ["index.html"], packageJson: null })), windows: true });
    expect((await detectProjectSite(plain.fake, "/work/page"))?.command).toBe("python -m http.server 8000");
  });

  it("opens a terminal in the project's folder, named for the site, and types the command once the shell runs", async () => {
    const { fake, written } = host();
    fake.running = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const run = await runSite(fake, "/work/app", vite, { name: "app" });
    expect(fake.openTerminal).toHaveBeenCalledWith("/work/app", "/work/app", "app site");
    expect(written).toEqual(["npm run dev\r"]);
    expect(run).toEqual({ terminalId: "t-site", command: "npm run dev" });
  });

  it("types the network command when it is asked to listen on the network, and the plain one when there is none", async () => {
    const network = host();
    await runSite(network.fake, "/work/app", vite, { name: "app", network: true });
    expect(network.written).toEqual(["npm run dev -- --host\r"]);
    const listening = detectSite({ packageJson: null, names: ["index.html"] })!;
    const plain = host();
    await runSite(plain.fake, "/work/page", listening, { name: "page", network: true });
    expect(plain.written).toEqual(["python3 -m http.server 8000\r"]);
  });

  it("types nothing, and says so, when the shell never starts", async () => {
    const { fake, written } = host({ running: vi.fn(async () => false) });
    await expect(runSite(fake, "/work/app", vite, { name: "app" })).rejects.toThrow("shell did not start, so the site was not started");
    expect(written).toEqual([]);
  });

  it("reads the port from what the terminal prints, as it is printed", async () => {
    const outputs = ["> app@1.0.0 dev\n> vite\n", "> app dev\n  VITE ready\n  ➜  Local:   http://localhost:5199/\n"];
    const { fake } = host({ read: vi.fn(async () => outputs.shift() ?? outputs[0] ?? "") });
    expect(await waitForPort(fake, "t-site", 10_000)).toMatchObject({ port: 5199, network: false });
  });

  it("gives up with null when no address is ever printed", async () => {
    const { fake } = host({ read: vi.fn(async () => "error: missing script") });
    expect(await waitForPort(fake, "t-site", 2000)).toBeNull();
  });

  it("reads only what was printed after a restart, so the old run's address is not taken for the new one", async () => {
    const before = "  ➜  Local:   http://localhost:5173/\n";
    const after = before + "restarting\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: http://192.168.1.20:5173/\n";
    const { fake } = host({ read: vi.fn(async () => after) });
    expect(await waitForPort(fake, "t-site", 2000, before.length)).toMatchObject({ port: 5173, network: true });
    const stale = host({ read: vi.fn(async () => before) });
    expect(await waitForPort(stale.fake, "t-site", 1000, before.length)).toBeNull();
  });

  it("restarts in the same terminal: Ctrl-C, then the network command, once the shell is back", async () => {
    const { fake, written } = host();
    const run = await restartOnNetwork(fake, "t-site", vite);
    expect(written).toEqual(["\x03", "npm run dev -- --host\r"]);
    expect(run).toEqual({ terminalId: "t-site", command: "npm run dev -- --host" });
    const order = vi.mocked(fake.wait).mock.invocationCallOrder[0]!;
    expect(vi.mocked(fake.write).mock.invocationCallOrder[0]!).toBeLessThan(order);
    expect(vi.mocked(fake.write).mock.invocationCallOrder[1]!).toBeGreaterThan(order);
  });
});
