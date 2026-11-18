// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => [] as string[]);
const streams = vi.hoisted(() => [] as string[]);

// The runtime answers as `watchman serve` does (`serve.rs` runtime_serving).
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => command === "runtime_serving"),
}));
vi.mock("../../memory/model/memoryEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../memory/model/memoryEngine")>();
  return {
    ...actual,
    engineJson: vi.fn(async (path: string) => {
      reads.push(path);
      return path === "/v1/owner/pending" ? [] : { mode: "off", briefs: [] };
    }),
  };
});

import { IncordCardToasts } from "./IncordCardToasts";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "EventSource",
    class {
      constructor(url: string) {
        streams.push(url);
      }
      addEventListener() {}
      close() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("decision cards in a server's hidden window", () => {
  it("reads nothing from the engine and opens no stream", async () => {
    await act(async () => root.render(createElement(IncordCardToasts)));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(reads).toEqual([]);
    expect(streams).toEqual([]);
  });
});
