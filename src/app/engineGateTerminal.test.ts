// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
// The start screen (engineGate.ts): ONE line under the ring that changes per step like code running ("› warming the
// search model… 3/22", the owner, 2026-11-21; it was a box with a list of rows, the owner, 2026-11-11), and the app
// does not open until every model has answered, not only downloaded.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadState, EngineModel, ModelWarm } from "../features/voice/model/modelDownloads";
import {
  allDone,
  bootSteps,
  installStopped,
  loadingText,
  MODELS_UNREAD_LIMIT_MS,
  modelsWaiting,
  OFFLINE_TEXT,
  warmedUp,
  warmFailures,
  whenMemoryReady,
  type EngineReady,
} from "./engineGate";

const PATHS = ["/v1/memory/health", "/v1/memory/skills", "/v1/memory/rules"];
const apis = (answered: number): EngineReady => ({
  ready: answered >= PATHS.length,
  waiting: PATHS.slice(answered),
  total: PATHS.length,
  overdue: false,
});
const model = (id: string, state: DownloadState, received = 0, total = 0, warm?: ModelWarm): EngineModel => ({
  id,
  label: `The ${id} model`,
  download: { state, receivedBytes: received, totalBytes: total, reason: "", retryInSecs: null },
  ...(warm ? { warm } : {}),
});
const warm: ModelWarm = { state: "warm", reason: "" };
const ready = ["search", "text", "speech", "voice"].map((id) => model(id, "ready", 0, 0, id === "text" ? { state: "exempt", reason: "" } : warm));
/** Every model downloaded, `id` in the given warm state, the rest warm. */
const withWarm = (id: string, state: ModelWarm["state"], reason = ""): EngineModel[] =>
  ready.map((m) => (m.id === id ? { ...m, warm: { state, reason } } : m));

const statusText = () => document.getElementById("boot-splash-status")?.textContent ?? "";

beforeEach(() => {
  document.body.innerHTML = `<div id="boot-splash"><div id="boot-ring"></div><div id="boot-ring-percent"></div><p id="boot-splash-status"></p><button id="boot-splash-skip" hidden></button><button id="boot-splash-open" hidden></button></div>`;
});

describe("every model is warm before the app opens", () => {
  // Fails if a model that is downloaded but has not answered a call lets the app open (the owner, 2026-11-21).
  it("is not done while a downloaded model has not answered, and is when it has", () => {
    for (const state of ["none", "warming", "failed"] as const) {
      const models = withWarm("voice", state);
      expect(modelsWaiting(models), state).toBe(true);
      expect(allDone(apis(3), models), state).toBe(false);
    }
    expect(modelsWaiting(ready)).toBe(false);
    expect(allDone(apis(3), ready)).toBe(true);
  });

  // Fails if text recognition were warmed or waited on: it loads only on demand (the owner, 2026-11-20).
  it("never waits for text recognition to warm, whatever the engine says of it", () => {
    for (const state of ["none", "warming", "failed", "warm", "exempt"] as const) {
      expect(warmedUp(model("text", "ready", 0, 0, { state, reason: "" })), state).toBe(true);
    }
    // It is still waited on until it is downloaded.
    expect(allDone(apis(3), [...ready.filter((m) => m.id !== "text"), model("text", "downloading", 1, 2)])).toBe(false);
    expect(warmFailures([model("text", "ready", 0, 0, { state: "failed", reason: "x" })])).toEqual([]);
  });

  // Fails if an engine from before the warm state, which cannot be asked, held the screen for ever.
  it("does not wait on an engine that does not say", () => {
    const older = ["search", "text", "speech", "voice"].map((id) => model(id, "ready"));
    expect(modelsWaiting(older)).toBe(false);
    expect(allDone(apis(3), older)).toBe(true);
  });

  it("holds the screen on a model that is warming, says which, and opens when it answers", async () => {
    const looks = [withWarm("voice", "none"), withWarm("voice", "warming"), withWarm("voice", "warming"), ready];
    let at = 0;
    const texts: string[] = [];
    await whenMemoryReady(
      async () => apis(3),
      async () => {
        if (statusText() !== "All good") texts.push(statusText());
        at += 1;
      },
      { askModels: async () => looks[Math.min(at, 3)], askEngine: async () => null, askBoot: async () => null, easeMs: 0 },
    );
    expect(texts[0]).toBe("waiting to warm the voice model… 10/10");
    expect(texts[1]).toBe("warming the voice model… 10/10");
    expect(texts.length, "three looks held it, and it opened on the fourth, when the model answered").toBe(3);
  });

  // Fails if an engine that is up, with every model downloaded but one not answering, skips the check.
  it("also holds an engine that is already up when a model is not answering (the fast path needs warm too)", async () => {
    let settled = false;
    let at = 0;
    void whenMemoryReady(
      async () => apis(3),
      async () => {
        at += 1;
        // The gate keeps looking; after a few looks the test stops it by never waking it.
        await new Promise<void>((go) => (at > 3 ? undefined : setTimeout(go, 0)));
      },
      { askModels: async () => withWarm("speech", "warming"), askEngine: async () => null, askBoot: async () => null, easeMs: 0 },
    ).then(() => {
      settled = true;
    });
    await new Promise((go) => setTimeout(go, 20));
    expect(settled).toBe(false);
    expect(document.getElementById("boot-splash")?.classList.contains("boot-checking")).toBe(true);
  });
});

describe("a model that cannot warm", () => {
  // Fails if the line does not say which model failed and why, or the owner can be locked out by it.
  it("says which model and why in plain words, keeps trying, and opens without it when asked", async () => {
    const failing = withWarm("voice", "failed", "the voice model could not load: no room in memory");
    const seen: { text: string; skip: string; hidden: boolean }[] = [];
    let at = 0;
    await whenMemoryReady(
      async () => apis(3),
      async () => {
        const skip = document.getElementById("boot-splash-skip") as HTMLButtonElement;
        seen.push({ text: statusText(), skip: skip.textContent ?? "", hidden: skip.hidden });
        if (at === 1) skip.click();
        at += 1;
      },
      { askModels: async () => failing, askEngine: async () => null, askBoot: async () => null, easeMs: 0 },
    );
    expect(seen[0]!.text).toBe("The voice model could not start: the voice model could not load: no room in memory. Trying again.");
    expect(seen[0]!.hidden).toBe(false);
    expect(seen[0]!.skip).toBe("Open without the voice model");
    // It kept looking until the choice (the extra calls are the green wave at the end), then opened.
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen[1]!.text).toBe(seen[0]!.text);
    // Gone with the rest of the check.
    expect((document.getElementById("boot-splash-skip") as HTMLButtonElement).hidden).toBe(true);
  });

  it("offers nothing to skip for a model that is only slow (warming) or whose download failed", async () => {
    const hidden: boolean[] = [];
    let at = 0;
    await whenMemoryReady(
      async () => apis(3),
      async () => {
        hidden.push((document.getElementById("boot-splash-skip") as HTMLButtonElement).hidden);
        at += 1;
      },
      { askModels: async () => (at < 2 ? withWarm("voice", "warming") : ready), askEngine: async () => null, askBoot: async () => null, easeMs: 0 },
    );
    expect(hidden.every(Boolean)).toBe(true);
  });
});

describe("the one line", () => {
  // Fails if the line's count is not the ring's own steps, or it is not "what… n/N".
  it("says what is happening and which step of how many, the same steps as the ring", () => {
    const models = withWarm("voice", "warming");
    const { steps, done } = bootSteps(apis(3), null, models);
    expect(loadingText(apis(3), null, 0, models)).toBe(`warming the voice model… ${Math.min(steps, Math.floor(done) + 1)}/${steps}`);
    expect(loadingText(apis(1), null, 0, ready)).toMatch(/^checking skills… \d+\/\d+$/);
  });

  // Fails if each new step is added under the last instead of replacing it, or if API health checks run before models warm.
  it("runs model downloads/warm before post-health API checks, replacing each step line cleanly", async () => {
    const lines: string[] = [];
    let at = 0;
    await whenMemoryReady(
      async () => (at < 2 ? apis(1) : apis(3)),
      async () => {
        lines.push(statusText());
        expect(document.querySelectorAll("#boot-splash-status").length, "one line").toBe(1);
        expect(document.getElementById("boot-splash-status")!.childElementCount, "text only").toBe(0);
        at += 1;
      },
      { askModels: async () => (at === 0 ? withWarm("voice", "warming") : ready), askEngine: async () => null, askBoot: async () => null, easeMs: 0 },
    );
    expect(lines[0]).toMatch(/^warming the voice model… \d+\/\d+$/);
    expect(lines[1]).toMatch(/^checking skills… \d+\/\d+$/);
  });

  // Fails if overdue triggers "Memory isn't answering" while models are still downloading or warming.
  it("suppresses overdue 'Memory isn't answering' while models download or warm", () => {
    const downloadingVoice = [...ready.slice(0, 3), model("voice", "downloading", 100, 1000)];
    const staleOverdueApis = { ready: false, waiting: PATHS.slice(1), total: PATHS.length, overdue: true };
    const text = loadingText(staleOverdueApis, null, 0, downloadingVoice, false);
    expect(text).toContain("downloading the voice model");
    expect(text).not.toContain("Memory isn't answering");
  });

  // Fails if the box (and its rows) came back to the page.
  it("is not in a box: the page has no terminal panel and no rows", () => {
    const html = readFileSync("index.html", "utf8");
    expect(html).not.toContain("boot-terminal");
    expect(html).not.toContain("boot-term-");
    expect(html).toContain('id="boot-splash-status"');
    expect(html).toContain('id="boot-splash-skip"');
  });
});

describe("the start screen's other words", () => {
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
    await whenMemoryReady(
      async () => apis(3),
      async () => {
        texts.push(statusText());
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
    expect(restart, "not while offline").toHaveBeenCalledTimes(1);
    expect(texts[2]).toContain("downloading the voice model");
  });

  it("a model that is here and only warming does not say there is no internet", async () => {
    let at = 0;
    const texts: string[] = [];
    await whenMemoryReady(
      async () => apis(3),
      async () => {
        texts.push(statusText());
        at += 1;
      },
      { askModels: async () => (at < 2 ? withWarm("voice", "warming") : ready), online: () => false, askEngine: async () => null, askBoot: async () => null, easeMs: 0 },
    );
    expect(texts.every((t) => t !== OFFLINE_TEXT)).toBe(true);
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

  it("offers Open without <model> when a model is blocked by an external link or custom folder", async () => {
    document.body.insertAdjacentHTML("beforeend", `<button id="boot-splash-restart" hidden></button>`);
    const blocked = [
      ...ready.slice(0, 3),
      {
        id: "language",
        label: "The local language model",
        download: {
          state: "blocked" as const,
          receivedBytes: 0,
          totalBytes: 1635125861,
          reason: "The model's folder is a link that does not hold the whole model, so it is left as it is.",
          retryInSecs: 2197,
        },
      },
    ];
    const skip = () => document.getElementById("boot-splash-skip") as HTMLButtonElement;
    const seen: { hidden: boolean; text: string }[] = [];
    let at = 0;
    await whenMemoryReady(
      async () => apis(3),
      async () => {
        seen.push({ hidden: skip().hidden, text: skip().textContent ?? "" });
        if (at === 0) skip().click();
        at += 1;
      },
      { askModels: async () => blocked, askEngine: async () => null, askBoot: async () => null, easeMs: 0 },
    );
    expect(seen[0]!.hidden).toBe(false);
    expect(seen[0]!.text).toBe("Open without the local language model");
    expect(skip().hidden).toBe(true);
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
});
