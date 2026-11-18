// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const invokeMock = vi.mocked(invoke);

describe("chatWorkspaceDir", () => {
  beforeEach(() => {
    vi.resetModules();
    invokeMock.mockReset();
  });

  it("asks the backend once and reuses the folder", async () => {
    invokeMock.mockResolvedValue("C:/data/chat-workspace");
    const { chatWorkspaceDir } = await import("./chatWorkspace");
    await expect(chatWorkspaceDir()).resolves.toBe("C:/data/chat-workspace");
    await expect(chatWorkspaceDir()).resolves.toBe("C:/data/chat-workspace");
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("chat_workspace_dir");
  });

  it("fails with the reason, never a fallback folder, and asks again next time", async () => {
    invokeMock.mockRejectedValueOnce("chat-workspace is a link").mockResolvedValueOnce("C:/data/chat-workspace");
    const { chatWorkspaceDir } = await import("./chatWorkspace");
    await expect(chatWorkspaceDir()).rejects.toBe("chat-workspace is a link");
    await expect(chatWorkspaceDir()).resolves.toBe("C:/data/chat-workspace");
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });
});
