// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { newTab, type WorkspaceTab } from "./layout";
import type { Session } from "../../sessions/model/session";
import { planWorkspaceTabClose, sharedBarTabs } from "./workspaceTabGroups";

function session(id: string, cwd: string): Session {
  return { id, cwd } as Session;
}
function tab(id: string, sessionId: string): WorkspaceTab {
  return { ...newTab(sessionId), id };
}

// ONE BAR FOR THE PROJECTS OPENED IN THIS WINDOW (the owner, 2026-10-26: "open
// incord-code, then click Betting — it opens a separate page, not the same").
describe("sharedBarTabs", () => {
  const sessions = [
    session("c1", "D:/Projects/incord-code"),
    session("b1", "D:/Projects/Betting"),
    session("o1", "D:/Projects/old-project"),
    session("x1", "~"),
  ];
  const tabs = [tab("tc1", "c1"), tab("tb1", "b1"), tab("to1", "o1"), tab("tx1", "x1")];

  it("shows the tabs of every project opened in this window, side by side", () => {
    const opened = ["D:/Projects/incord-code", "D:/Projects/Betting"];
    expect(sharedBarTabs(tabs, sessions, opened, "tb1").map((t) => t.id)).toEqual(["tc1", "tb1"]);
  });

  it("keeps a project never opened in this window out of the bar, and its tabs open", () => {
    const shown = sharedBarTabs(tabs, sessions, ["D:/Projects/incord-code"], "tc1").map((t) => t.id);
    expect(shown).not.toContain("to1");
    expect(shown).not.toContain("tb1");
  });

  it("matches project paths however they are written", () => {
    expect(sharedBarTabs(tabs, sessions, ["d:\\projects\\BETTING"], "tb1").map((t) => t.id)).toEqual(["tb1"]);
  });

  it("always shows the active tab, a projectless one included", () => {
    expect(sharedBarTabs(tabs, sessions, ["D:/Projects/incord-code"], "tx1").map((t) => t.id)).toEqual(["tc1", "tx1"]);
  });

  // Closing uses the bar's own scope ("workspace"): a project's last tab
  // closes, and the neighbour in the bar becomes active, whatever its project.
  // As App.tsx `onCloseTab` calls it: every tab, with the bar's as `shown`. A
  // tab of a project not in the bar sits between them and is passed over.
  it("closes a project's last tab and activates its neighbour in the bar, not a hidden tab", () => {
    const all = [tab("tc1", "c1"), tab("to1", "o1"), tab("tb1", "b1")];
    const bar = new Set(
      sharedBarTabs(all, sessions, ["D:/Projects/incord-code", "D:/Projects/Betting"], "tb1").map((t) => t.id),
    );
    expect(
      planWorkspaceTabClose({ tabs: all, sessions, closingTabId: "tb1", scope: "workspace", shown: (t) => bar.has(t.id) }),
    ).toEqual({ action: "close", nextActiveTabId: "tc1" });
    // With no bar tab left, any tab takes over rather than the close being refused.
    expect(
      planWorkspaceTabClose({ tabs: all, sessions, closingTabId: "tb1", scope: "workspace", shown: () => false }),
    ).toEqual({ action: "close", nextActiveTabId: "to1" });
  });
});
