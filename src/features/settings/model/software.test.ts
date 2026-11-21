// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { fanLines, crossesAnother } from "./servicesLines";
import { installAction, installLabel, installTerminalId, softwareWords } from "./software";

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

describe("the lines from Watchman", () => {
  const rows = [10, 70, 130, 190].map((top, i) => ({ id: `s${i}`, left: 300, top, height: 50, width: 200 }));
  const from = { x: 120, y: 125 };

  it("run from one point on Watchman to the middle of each box's left edge, one line each", () => {
    const lines = fanLines(from, rows);
    expect(lines).toHaveLength(4);
    expect(lines.map((line) => [line.x1, line.y1])).toEqual([[120, 125], [120, 125], [120, 125], [120, 125]]);
    expect(lines.map((line) => [line.x2, line.y2])).toEqual([[300, 35], [300, 95], [300, 155], [300, 215]]);
    expect(new Set(lines.map((line) => line.id)).size).toBe(4);
  });

  it("stay in the gap: no line crosses a box that is not its own", () => {
    for (const line of fanLines(from, rows)) expect(crossesAnother(line, rows)).toBe(false);
  });

  it("is told when a line does cross another's box", () => {
    // A box in the gap, on the way to the top row.
    const inTheWay = [{ id: "block", left: 200, top: 40, height: 60, width: 60 }, ...rows];
    const top = fanLines(from, rows)[0]!;
    expect(crossesAnother(top, inTheWay)).toBe(true);
  });
});
