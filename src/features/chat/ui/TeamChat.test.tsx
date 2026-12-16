// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const postTeamMessageMock = vi.fn().mockResolvedValue(undefined);
const fetchTeamMessagesMock = vi.fn().mockResolvedValue([]);
const fetchBindingsMock = vi.fn();
const checkLivePermissionsMock = vi.fn().mockResolvedValue({ allowed: true, entries: [] });

vi.mock("../model/teamChat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../model/teamChat")>();
  return {
    ...actual,
    fetchTeamMessages: (...args: unknown[]) => fetchTeamMessagesMock(...args),
    postTeamMessage: (...args: unknown[]) => postTeamMessageMock(...args),
  };
});

vi.mock("../../team/model/teamEngine", () => ({
  fetchBindings: (...args: unknown[]) => fetchBindingsMock(...args),
}));

vi.mock("../../memory/model/memoryEngine", () => ({
  MEMORY_ENGINE_ORIGIN: "http://127.0.0.1:9180",
  fetchTeamMemberEmails: vi.fn().mockResolvedValue({}),
}));

vi.mock("../../live/model/livePermissions", () => ({
  checkLivePermissions: (...args: unknown[]) => checkLivePermissionsMock(...args),
}));

vi.mock("../../live/ui/WatchmanLiveStage", () => ({
  WatchmanLiveStage: ({ mode }: { mode: string }) =>
    createElement("div", { "data-watchman-live-stage": mode }, "Mock Live Stage"),
}));

vi.mock("../../sessions/ui/Composer", () => ({
  Composer: ({
    actionsBeforeVoice,
    onSubmit,
  }: {
    actionsBeforeVoice?: React.ReactNode;
    onSubmit: (text: string) => boolean | void;
  }) =>
    createElement(
      "div",
      { "data-mock-composer": "true" },
      actionsBeforeVoice,
      createElement(
        "button",
        {
          type: "button",
          "data-mock-send": "true",
          onClick: () => onSubmit("hello team"),
        },
        "Send",
      ),
    ),
}));

import { TeamChat } from "./TeamChat";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", undefined);
  fetchTeamMessagesMock.mockReset().mockResolvedValue([]);
  postTeamMessageMock.mockReset().mockResolvedValue(undefined);
  fetchBindingsMock.mockReset().mockResolvedValue({ nodeId: "node-1", memberId: "m-1", bindings: [] });
  checkLivePermissionsMock.mockReset().mockResolvedValue({ allowed: true, entries: [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const renderTeamChat = async () => {
  await act(async () => {
    root.render(
      createElement(TeamChat, {
        harness: "antigravity",
        model: "gemini-4-hydrogen",
        modelSettings: {},
        onModelChange: () => undefined,
        onModelSettingsChange: () => undefined,
      }),
    );
  });
};

describe("TeamChat layout & no-team popup", () => {
  it("hides inline no-team text above composer and shows a 'No team connected' popup on Send", async () => {
    await renderTeamChat();

    // No static inline warning text above the composer.
    expect(host.textContent).not.toContain("This machine isn't in a team yet");
    expect(host.querySelector("[data-team-no-connection-popup='true']")).toBeNull();

    // Pressing Send while disconnected opens the popup and does NOT post.
    const sendBtn = host.querySelector("[data-mock-send='true']") as HTMLButtonElement;
    await act(async () => {
      sendBtn.click();
    });

    const popup = host.querySelector("[data-team-no-connection-popup='true']");
    expect(popup).not.toBeNull();
    expect(popup?.textContent).toContain("No team connected");
    expect(postTeamMessageMock).not.toHaveBeenCalled();

    // Dismissing via OK closes the popup cleanly.
    const okBtn = Array.from(popup!.querySelectorAll("button")).find((b) => b.textContent === "OK")!;
    await act(async () => {
      okBtn.click();
    });
    expect(host.querySelector("[data-team-no-connection-popup='true']")).toBeNull();
  });

  it("overlays Live inside the clipped chat view panel so Team chat title stays behind and never overlaps composer", async () => {
    await renderTeamChat();

    const toggleBtn = host.querySelector("[data-team-live-toggle='true']") as HTMLButtonElement;
    await act(async () => {
      toggleBtn.click();
    });

    const viewArea = host.querySelector("[data-team-chat-view='true']");
    const liveOverlay = host.querySelector("[data-team-live-overlay='true']");
    const composer = host.querySelector("[data-chat-composer]");

    expect(viewArea).not.toBeNull();
    expect(liveOverlay).not.toBeNull();
    expect(composer).not.toBeNull();

    // Live overlay lives INSIDE the overflow-hidden relative chat view panel (above composer, covering title behind it).
    expect(viewArea!.className).toContain("relative");
    expect(viewArea!.className).toContain("overflow-hidden");
    expect(viewArea!.contains(liveOverlay!)).toBe(true);
    expect(liveOverlay!.className).toContain("absolute");
    expect(liveOverlay!.className).toContain("inset-0");
    // Composer remains a separate sibling below the clipped view panel.
    expect(viewArea!.contains(composer!)).toBe(false);
  });

  it("sends normally when the machine is connected to a team with chat enabled", async () => {
    fetchBindingsMock.mockResolvedValue({
      nodeId: "node-1",
      memberId: "m-1",
      bindings: [
        {
          teamId: "team-1",
          folder: "/repo",
          project: "watchman",
          boundAt: 1,
          hasKey: true,
          codeMatch: true,
          codeMismatch: false,
          removed: false,
          grants: { chat: true, memory: true, decisions: true },
        },
      ],
    });
    await renderTeamChat();

    const sendBtn = host.querySelector("[data-mock-send='true']") as HTMLButtonElement;
    await act(async () => {
      sendBtn.click();
    });

    expect(host.querySelector("[data-team-no-connection-popup='true']")).toBeNull();
    expect(postTeamMessageMock).toHaveBeenCalledWith("hello team");
  });
});
