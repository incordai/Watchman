// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { installAction, installLabel, installTerminalId, softwareShort, softwareWords } from "./software";

/**
 * THE INSTALL BUTTON (the owner, 2026-11-20): a missing program installs in a Watchman terminal with its project's own
 * command; one whose project gives no command for this system opens its download page.
 */
describe("what the Install button does", () => {
  const base = { id: "copilot", name: "GitHub Copilot", installPage: "https://github.com/github/copilot-cli" };

  it("opens a terminal tab named for the software, which runs the command the app gave", () => {
    const action = installAction({ ...base, installCommand: "winget install GitHub.Copilot" });
    expect(action).toEqual({
      kind: "terminal",
      agent: { id: "install-copilot", label: "Install GitHub Copilot" },
      command: "winget install GitHub.Copilot",
    });
    expect(installLabel(action)).toBe("Install");
    // The tab id is what `software.rs` strips its prefix from.
    expect(installTerminalId("claude")).toBe("install-claude");
  });

  it("opens the project's page when it gives no command for this system", () => {
    const action = installAction({ id: "blender", name: "Blender", installCommand: null, installPage: "https://docs.blender.org/x" });
    expect(action).toEqual({ kind: "page", url: "https://docs.blender.org/x" });
    expect(installLabel(action)).toBe("Open download page");
  });
});

describe("what a row says", () => {
  it("is plain: installed with its version, installed without, or not installed", () => {
    expect(softwareWords({ installed: true, version: "0.167.0", note: null })).toBe("Installed · version 0.167.0");
    expect(softwareWords({ installed: true, version: null, note: "It is installed but did not answer: timed out" })).toBe(
      "Installed · It is installed but did not answer: timed out",
    );
    expect(softwareWords({ installed: true, version: null, note: null })).toBe("Installed");
    expect(softwareWords({ installed: false, version: null, note: null })).toBe("Not installed");
  });
});

// SPEC CHANGED (the owner, 2026-11-21): the connectors from Watchman are curves now (`curveLines`, tested with the page in
// `ui/ServicesPage.test.ts`); the straight lines and their "no line through a box" check are gone with them.
describe("what a small folder's front says", () => {
  it("is short: the version when it is here, else whether it is", () => {
    expect(softwareShort({ installed: true, version: "2.1.330" })).toBe("v2.1.330");
    expect(softwareShort({ installed: true, version: "v0.167.0" })).toBe("v0.167.0");
    expect(softwareShort({ installed: true, version: "  " })).toBe("Installed");
    expect(softwareShort({ installed: true, version: null })).toBe("Installed");
    expect(softwareShort({ installed: false, version: "9.9" })).toBe("Not installed");
  });
});
