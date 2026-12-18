// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadErrorNotices, resetErrorNoticesForTests } from "../../notifications/model/errorNotices";
import { LocalModelsSettings } from "./LocalModelsSettings";

/*
 * Settings › Local models, driven as the owner would: pick a speech model, and
 * see that Watchman saves it (the `local_models_choose` command) and then asks
 * the engine to read it (POST /v1/memory/models/replan), in that order. The
 * command and the engine are stubbed; nothing leaves the process. Spec change
 * (2026-11-10): the embedder and reranker and the Mini LLM ship at q4 only, so
 * speech is the one switch.
 */

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

const download = (state: string, extra: Record<string, unknown> = {}) => ({
  state,
  received_bytes: 0,
  total_bytes: 0,
  ...extra,
});

const model = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  label: id,
  download: download("ready"),
  choice: null,
  installed: null,
  offered: [],
  restart_needed: false,
  ...extra,
});

let host: HTMLDivElement;
let root: Root;
/** What the stubbed engine answers to GET /v1/memory/models/status. */
let status: { models: unknown[] };
/** Every command and engine call, in the order they happened. */
let calls: string[];
let saved: { speech: string };

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  saved = { speech: "fast" };
  status = {
    models: [
      model("search", { installed: "rag-q4-v3.tar.gz", offered: [{ archive: "rag-q4-v3.tar.gz", archive_bytes: 2_000_000, unpacked_bytes: 5_000_000 }] }),
      model("language"),
      model("speech", { choice: "fast" }),
      model("speech-small", { choice: "fast", download: download("none") }),
      model("voice"),
      model("text"),
    ],
  };
  mocks.invoke.mockReset().mockImplementation(async (command: string, args?: { model: string; value: string }) => {
    if (command === "local_models_choices") return saved;
    if (command === "local_models_choose" && args) {
      calls.push(`choose ${args.model}=${args.value}`);
      saved = { ...saved, [args.model]: args.value };
      return saved;
    }
    if (command === "local_models_restart_engine") {
      calls.push("restart");
      return undefined;
    }
    return undefined;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === "/v1/memory/models/replan") {
        calls.push(`${init?.method} replan`);
        return json(status);
      }
      if (path === "/v1/memory/models/status") {
        calls.push("GET status");
        return json(status);
      }
      return new Response("not found", { status: 404 });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(LocalModelsSettings)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  resetErrorNoticesForTests();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const radio = (group: string, option: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(`[role=radiogroup][aria-label="${group}"] [role=radio]`)].find(
    (button) => button.textContent === option,
  );

describe("Settings › Local models", () => {
  it("lists every model, with the one switch on speech and no q4/q8 anywhere", () => {
    const text = document.body.textContent ?? "";
    for (const name of ["Memory embedder and reranker", "Mini LLM", "Speech to text", "Voice (text to speech)", "Text recognition (OCR)"]) {
      expect(text).toContain(name);
    }
    expect(radio("Speech to text version", "Both")).toBeDefined();
    expect(document.querySelectorAll("[role=radiogroup]")).toHaveLength(1);
    expect(text).toContain("2 MB to download, 5 MB on disk");
    expect(text).not.toMatch(/q8|better answers/);
  });

  it("saves a choice through the command, then asks the engine to read it", async () => {
    calls.length = 0;
    await act(async () => radio("Speech to text version", "Both")!.click());
    expect(mocks.invoke).toHaveBeenCalledWith("local_models_choose", { model: "speech", value: "both" });
    expect(calls).toEqual(["choose speech=both", "POST replan"]);
    expect(radio("Speech to text version", "Both")!.getAttribute("aria-checked")).toBe("true");
  });

  it("says so when the choice could not be saved, and does not ask the engine", async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "local_models_choose") throw new Error("the settings file is broken");
      if (command === "local_models_choices") return saved;
      return undefined;
    });
    calls.length = 0;
    await act(async () => radio("Speech to text version", "Small")!.click());
    expect(document.querySelector("[role=alert]")).toBeNull();
    const notice = loadErrorNotices().find((n) => n.key === "settings:local-models");
    expect(notice?.detail || notice?.say).toContain("the settings file is broken");
    expect(calls).toEqual([]);
  });

  it("offers a restart when the engine says one is needed, through the engine restart command", async () => {
    expect(document.body.textContent).not.toContain("Restart the engine to use");
    status = { models: [model("search", { restart_needed: true }), model("speech", { choice: "fast" })] };
    await act(async () => radio("Speech to text version", "Small")!.click());
    expect(document.body.textContent).toContain("Restart the engine to use the new memory embedder and reranker");
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent === "Restart the engine")!;
    await act(async () => button.click());
    expect(calls).toContain("restart");
  });

  it("asks again every few seconds while a model downloads, and stops when it is done", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    status = { models: [model("search", { download: download("downloading", { received_bytes: 10, total_bytes: 100 }) })] };
    await act(async () => root.render(createElement("div")));
    await act(async () => root.render(createElement(LocalModelsSettings)));
    expect(document.body.textContent).toContain("Downloading 10%");
    calls.length = 0;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(calls).toEqual(["GET status"]);
    status = { models: [model("search")] };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(document.body.textContent).not.toContain("Downloading");
    calls.length = 0;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(calls).toEqual([]);
  });
});
