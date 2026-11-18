// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
// The start screen's terminal (engineGate.ts terminalLines): each module, then each memory API
// answering 200 before the app opens (the owner, 2026-11-11: "like a computer terminal").
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadState, EngineModel } from "../features/voice/model/modelDownloads";
import { installStopped, MODELS_UNREAD_LIMIT_MS, OFFLINE_TEXT, terminalLines, whenMemoryReady, type EngineReady } from "./engineGate";

const PATHS = ["/v1/memory/health", "/v1/memory/skills", "/v1/memory/rules"];
const apis = (answered: number): EngineReady => ({
  ready: answered >= PATHS.length,
  waiting: PATHS.slice(answered),
  total: PATHS.length,
  overdue: false,
});
const model = (id: string, state: DownloadState, received = 0, total = 0): EngineModel => ({
  id,
  label: `The ${id} model`,
  download: { state, receivedBytes: received, totalBytes: total, reason: "", retryInSecs: null },
});
const ready = ["search", "text", "speech", "voice"].map((id) => model(id, "ready"));

beforeEach(() => {
  document.body.innerHTML = `<div id="boot-splash"><div id="boot-ring"></div><div id="boot-ring-percent"></div><div id="boot-terminal"><div id="boot-terminal-lines"></div><p id="boot-splash-status"></p></div><button id="boot-splash-open" hidden></button></div>`;
});

describe("the start screen's terminal", () => {
  it("names each module and says downloading only while one really downloads", () => {
    const first = [model("search", "ready"), model("speech", "downloading", 212e6, 434e6), model("voice", "installing"), model("text", "queued")];
    const lines = terminalLines(apis(3), null, first, null);
    expect(lines.map((l) => `${l.mark} ${l.name}: ${l.detail}`)).toEqual([
      "ok memory engine: running",
      "ok rag module: ready",
      "run speech module: downloading 212 MB / 434 MB",
      "run voice module: preparing",
      "wait text module: queued",
      "ok memory APIs: 3/3 answered 200",
    ]);
    // A later start, every model in place: no line says downloading.
    const later = terminalLines(apis(3), null, ready, null);
    expect(later.every((l) => l.mark === "ok")).toBe(true);
    expect(later.some((l) => l.detail.includes("download"))).toBe(false);
  });

  it("shows each API it saw waiting answer 200, and the one it is testing", () => {
    const lines = terminalLines(apis(1), null, ready, null, PATHS);
    expect(lines.slice(-4).map((l) => `${l.mark} ${l.name.trim()}: ${l.detail}`)).toEqual([
      "run memory APIs: 1/3 · testing skills",
      "ok health: 200",
      "run skills: testing",
      "run rules: testing",
    ]);
  });

  it("before the engine serves, the APIs wait for it and the engine says its own step", () => {
    const boot = { stage: "opening" as const, step: 3, of: 7, label: "Loading the search model" };
    const lines = terminalLines(apis(0), null, null, boot);
    expect(lines[0]).toEqual({ mark: "run", name: "memory engine", detail: "opening 3/7 · loading the search model" });
    expect(lines.at(-1)).toEqual({ mark: "wait", name: "memory APIs", detail: "waiting for the engine" });
  });

  it("a module that failed says why, marked fail", () => {
    const failed = { ...model("voice", "failed"), download: { state: "failed" as const, receivedBytes: 0, totalBytes: 0, reason: "No network.", retryInSecs: 30 } };
    const line = terminalLines(apis(3), null, [failed], null).find((l) => l.name === "voice module");
    expect(line).toEqual({ mark: "fail", name: "voice module", detail: "No network, retry in 30 s" });
  });

  it("with no internet while models are to come it says so and waits, and restarts the downloads when it is back", async () => {
    const downloading = [...ready.slice(0, 3), model("voice", "downloading", 1e6, 3e8)];
    const looks = [
      { online: false, models: downloading },
      { online: false, models: downloading },
      { online: true, models: downloading },
      { online: true, models: ready },
    ];
    let at = 0;
    const restart = vi.fn(async () => null);
    const texts: string[] = [];
    const network: string[] = [];
    await whenMemoryReady(
      async () => apis(3),
      async () => {
        texts.push(document.getElementById("boot-splash-status")?.textContent ?? "");
        network.push(document.querySelector("#boot-terminal-lines .boot-term-row")?.textContent ?? "");
        at += 1;
      },
      {
        askModels: async () => looks[Math.min(at, 3)].models,
        online: () => looks[Math.min(at, 3)].online,
        restart,
        askEngine: async () => null,
        askBoot: async () => null,
        easeMs: 0,
      },
    );
    expect(texts[0]).toBe(OFFLINE_TEXT);
    expect(network[0]).toBe("[fail]networkno internet · waiting for a connection");
    expect(restart, "not while offline").toHaveBeenCalledTimes(1);
    expect(network[2]).toBe("[ ok ]networkconnected");
    expect(texts[2]).toContain("Downloading the voice model");
  });

  it("a download that failed part-way shows Restart installation, and pressing it restarts the downloads", async () => {
    document.body.insertAdjacentHTML("beforeend", `<button id="boot-splash-restart" hidden></button>`);
    const failed = [...ready.slice(0, 3), { ...model("voice", "failed"), download: { state: "failed" as const, receivedBytes: 0, totalBytes: 0, reason: "connection reset", retryInSecs: 60 } }];
    let at = 0;
    const restart = vi.fn(async () => null);
    const button = () => document.getElementById("boot-splash-restart") as HTMLButtonElement;
    const seen: boolean[] = [];
    await whenMemoryReady(
      async () => apis(3),
      async () => {
        seen.push(button().hidden);
        if (at === 0) button().click();
        at += 1;
      },
      { askModels: async () => (at < 2 ? failed : ready), online: () => true, restart, askEngine: async () => null, askBoot: async () => null, easeMs: 0 },
    );
    expect(seen[0], "shown while the download has failed").toBe(false);
    expect(restart).toHaveBeenCalledTimes(1);
    expect(button().hidden, "gone once every model is in place").toBe(true);
  });

  it("when the engine's own setup fails (its first run downloads the search model), the button runs the setup again", async () => {
    document.body.insertAdjacentHTML("beforeend", `<button id="boot-splash-restart" hidden></button>`);
    let at = 0;
    const repair = vi.fn(async () => undefined);
    const restart = vi.fn(async () => null);
    const button = () => document.getElementById("boot-splash-restart") as HTMLButtonElement;
    const seen: boolean[] = [];
    await whenMemoryReady(
      async () => (at < 2 ? apis(0) : apis(3)),
      async () => {
        seen.push(button().hidden);
        if (at === 0) button().click();
        at += 1;
      },
      {
        askEngine: async () => ({ stage: "error", message: "The memory engine could not be prepared: connection reset", output: [] }),
        askModels: async () => ready,
        askBoot: async () => null,
        online: () => true,
        restart,
        repair,
        easeMs: 0,
      },
    );
    expect(seen[0], "shown when the setup failed").toBe(false);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(restart, "the downloads route is not the one for the setup").not.toHaveBeenCalled();
  });

  it("offers Restart installation for a model held back by a full disk or blocked, not only a failed one", () => {
    const held = (state: DownloadState) => [...ready.slice(0, 3), model("voice", state)];
    expect(installStopped(held("low_disk"))).toBe(true);
    expect(installStopped(held("blocked"))).toBe(true);
    expect(installStopped(held("failed"))).toBe(true);
    expect(installStopped(held("downloading"))).toBe(false);
    expect(installStopped(ready)).toBe(false);
  });

  it("offers to open anyway when a serving engine never says where its models stand", async () => {
    let at = 0;
    const times = [0, MODELS_UNREAD_LIMIT_MS - 1, MODELS_UNREAD_LIMIT_MS + 1];
    const button = () => document.getElementById("boot-splash-open") as HTMLButtonElement;
    const seen: boolean[] = [];
    const gate = whenMemoryReady(
      async () => apis(3),
      async () => {
        seen.push(button().hidden);
        if (at === 2) button().click();
        at += 1;
      },
      { askModels: async () => null, askEngine: async () => null, askBoot: async () => null, now: () => times[Math.min(at, 2)]!, easeMs: 0 },
    );
    await gate;
    expect(seen.slice(0, 2), "hidden before the limit").toEqual([true, true]);
    expect(seen[2], "shown past it").toBe(false);
  });

  it("is drawn on the screen while the check runs, one row per line", async () => {
    const looks = [apis(1), apis(3)];
    let at = 0;
    const seen: number[] = [];
    await whenMemoryReady(
      async () => looks[Math.min(at, looks.length - 1)],
      async () => {
        seen.push(document.querySelectorAll("#boot-terminal-lines .boot-term-row").length);
        at += 1;
      },
      { askModels: async () => ready, askEngine: async () => null, askBoot: async () => null, easeMs: 0 },
    );
    // Engine, four modules, the APIs line and the two it saw waiting: eight rows.
    expect(seen[0]).toBe(8);
    // Opened: the terminal is cleared with the rest of the check.
    expect(document.getElementById("boot-terminal-lines")?.textContent).toBe("");
  });
});
