// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  expandIncodeCwd,
  incodeConfigChanges,
  incodeCurrentModeId,
  incodeDenyPermission,
  incodePermissionMode,
  incodeReplyText,
  incodeSessionId,
  incodeSpawnArgs,
  modelsFromIncodeSession,
  readIncodeConfigOptions,
} from "./incodeProtocol";

// session/new as `incode --acp -p read-only` 0.1.0 answered it (descriptions trimmed).
const SESSION_NEW = {
  sessionId: "fa6e7a60-6a4a-4776-a380-fdc090dfe367",
  modes: {
    currentModeId: "read-only",
    availableModes: [
      { id: "read-only", name: "Read only" },
      { id: "workspace-write", name: "Workspace write" },
      { id: "danger-full-access", name: "Full access" },
    ],
  },
  configOptions: [
    {
      id: "agent",
      name: "Agent",
      type: "select",
      currentValue: "antigravity",
      options: [
        { value: "claude-code", name: "Claude Code", description: "`claude-code` in incode's agent catalogue" },
        { value: "codex", name: "Codex CLI", description: "`codex` in incode's agent catalogue" },
        { value: "antigravity", name: "Antigravity", description: "`antigravity` in incode's agent catalogue" },
      ],
    },
    {
      id: "role",
      name: "Role",
      category: "model",
      type: "select",
      currentValue: "plan",
      options: [
        { value: "explore", name: "Explore" },
        { value: "diagnose", name: "Diagnose" },
        { value: "plan", name: "Plan" },
        { value: "implement", name: "Implement" },
        { value: "review", name: "Review" },
        { value: "frontend", name: "Frontend" },
        { value: "grunt", name: "Grunt" },
      ],
    },
  ],
};

describe("incode ACP protocol", () => {
  it("maps Watchman turns onto incode's three ACP permission modes", () => {
    expect(incodePermissionMode("supervised")).toBe("workspace-write");
    expect(incodePermissionMode("auto-accept-edits")).toBe("workspace-write");
    expect(incodePermissionMode("auto")).toBe("workspace-write");
    expect(incodePermissionMode("full-access")).toBe("danger-full-access");
    expect(incodePermissionMode("full-access", true)).toBe("read-only");
    expect(incodePermissionMode("supervised", true)).toBe("read-only");
    expect(incodeSpawnArgs("read-only")).toEqual(["--acp", "-p", "read-only"]);
  });

  it("reads the session id and current mode from session/new", () => {
    expect(incodeSessionId(SESSION_NEW)).toBe("fa6e7a60-6a4a-4776-a380-fdc090dfe367");
    expect(incodeSessionId({})).toBeUndefined();
    expect(incodeCurrentModeId(SESSION_NEW)).toBe("read-only");
    expect(incodeCurrentModeId({ modes: null })).toBeUndefined();
  });

  it("builds one catalog entry per agent, current agent first, role as a setting", () => {
    const models = modelsFromIncodeSession(SESSION_NEW);
    expect(models.map((model) => model.id)).toEqual([
      "incode:antigravity",
      "incode:claude-code",
      "incode:codex",
    ]);
    expect(models[1]).toMatchObject({
      harness: "incode",
      name: "Claude Code",
      nativeId: "claude-code",
    });
    const role = models[0].settings?.[0];
    expect(role).toMatchObject({ id: "role", kind: "select", value: "plan" });
    expect(role?.options.map((option) => option.value)).toEqual([
      "explore",
      "diagnose",
      "plan",
      "implement",
      "review",
      "frontend",
      "grunt",
    ]);
  });

  it("offers no catalog when incode advertises no agents", () => {
    expect(modelsFromIncodeSession({ sessionId: "s", configOptions: [] })).toEqual([]);
    expect(modelsFromIncodeSession(null)).toEqual([]);
  });

  it("sets only advertised options, to advertised values, when they differ", () => {
    const options = readIncodeConfigOptions(SESSION_NEW.configOptions);
    expect(incodeConfigChanges(options, { agent: "claude-code", role: "implement" })).toEqual([
      { configId: "agent", value: "claude-code" },
      { configId: "role", value: "implement" },
    ]);
    expect(incodeConfigChanges(options, { agent: "antigravity", role: "plan" })).toEqual([]);
    expect(incodeConfigChanges(options, { agent: "", role: undefined })).toEqual([]);
    expect(incodeConfigChanges(options, { agent: "default" })).toEqual([]);
    expect(incodeConfigChanges(options, { agent: "not-an-agent", role: "--yolo" })).toEqual([]);
    expect(incodeConfigChanges([], { agent: "codex", role: "plan" })).toEqual([]);
  });

  it("collects reply text from agent_message_chunk updates only", () => {
    const chunk = (sessionUpdate: string, text: string) => ({
      sessionId: "s",
      update: { sessionUpdate, content: { type: "text", text } },
    });
    const updates = [
      { sessionId: "s", update: { sessionUpdate: "available_commands_update", availableCommands: [] } },
      chunk("agent_thought_chunk", "thinking"),
      chunk("agent_message_chunk", "incode works"),
      chunk("agent_message_chunk", "\n"),
    ];
    expect(updates.map(incodeReplyText).join("")).toBe("incode works\n");
  });

  it("refuses a permission request with its reject option, else cancels", () => {
    expect(
      incodeDenyPermission({
        sessionId: "s",
        toolCall: { toolCallId: "t1" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      }),
    ).toEqual({ outcome: { outcome: "selected", optionId: "reject" } });
    expect(
      incodeDenyPermission({ options: [{ optionId: "allow", kind: "allow_once" }] }),
    ).toEqual({ outcome: { outcome: "cancelled" } });
    expect(incodeDenyPermission(undefined)).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("resolves a home-relative cwd, since incode needs an absolute directory", () => {
    expect(expandIncodeCwd("~", "C:\\Users\\me")).toBe("C:\\Users\\me");
    expect(expandIncodeCwd("  ", "/home/me")).toBe("/home/me");
    expect(expandIncodeCwd("~/work", "/home/me/")).toBe("/home/me/work");
    expect(expandIncodeCwd("~\\work", "C:\\Users\\me")).toBe("C:\\Users\\me\\work");
    expect(expandIncodeCwd("D:\\Projects\\x", "C:\\Users\\me")).toBe("D:\\Projects\\x");
  });
});
