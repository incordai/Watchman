// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const connectors = vi.fn();
vi.mock("../../spaces/model/connectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../spaces/model/connectors")>()),
  listConnectors: () => connectors(),
}));

import { DEFAULT_RESEARCH_SETTINGS, type ResearchSettings } from "../../chat/model/research/researchSettings";
import { ACCOUNT_RISK_NOTE } from "../../spaces/model/connectors";
import { ResearchConnectors } from "./ResearchConnectors";

/** Settings › Research › Accounts, rendered with the connectors Settings › Connectors holds. */
async function render(settings: ResearchSettings) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const saved: ResearchSettings[] = [];
  await act(async () => {
    root.render(createElement(ResearchConnectors, { settings, save: (next: ResearchSettings) => saved.push(next) }));
  });
  return {
    text: () => container.textContent ?? "",
    tooltips: () =>
      [...container.querySelectorAll<HTMLElement>("[title]")]
        .map((el) => el.getAttribute("title") ?? "")
        .join("\n"),
    saved,
    done: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("research's accounts", () => {
  const list = [
    { id: "c1", kind: "reddit", label: "Reddit (me)", auth: "login-window", status: "ok", error: "", profile: "p1" },
    { id: "c2", kind: "x", label: "X API", auth: "api", status: "ok", error: "", profile: "" },
    { id: "c3", kind: "linkedin", label: "LinkedIn", auth: "login-window", status: "ok", error: "", profile: "p3" },
  ];

  it("shows the account-risk note when research reads a site as the user, and the API's limits otherwise", async () => {
    connectors.mockResolvedValue(list);
    const view = await render({ ...DEFAULT_RESEARCH_SETTINGS, connectors: { reddit: "c1", x: "c2" } });
    try {
      expect(view.tooltips()).toContain(ACCOUNT_RISK_NOTE);
      expect(view.tooltips()).toContain("recent search covers the last 7 days");
      // Only Reddit, X and GitHub rows: LinkedIn is not offered to research.
      expect(view.text()).not.toContain("LinkedIn");
    } finally {
      view.done();
    }
  });

  it("shows no risk note while every site is on its public route", async () => {
    connectors.mockResolvedValue(list);
    const view = await render(DEFAULT_RESEARCH_SETTINGS);
    try {
      expect(view.tooltips()).not.toContain(ACCOUNT_RISK_NOTE);
      expect(view.text()).toContain("None: Reddit's public pages");
    } finally {
      view.done();
    }
  });
});
