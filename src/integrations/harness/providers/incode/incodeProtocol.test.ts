// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { modelEffortSetting } from "../../../../features/sessions/model/models";
import {
  expandIncodeCwd,
  incodeAgentAndModel,
  incodeConfigChanges,
  incodeCurrentModeId,
  incodeDenyPermission,
  incodePermissionMode,
  incodeReplyText,
  incodeSessionId,
  incodeSpawnArgs,
  modelsFromIncodeSession,
  readIncodeConfigOptions,
  servedEntry,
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

  // The owner, 2026-11-26: picking Incode lists all three providers' models, not just Claude, Codex and agy by name.
  it("lists every model of each agent CLI, grouped by agent, when incode can pin a model", () => {
    const withModel = {
      ...SESSION_NEW,
      configOptions: [
        ...SESSION_NEW.configOptions,
        { id: "model", name: "Model", type: "select", currentValue: "default", options: [{ value: "default", name: "The role's model" }] },
      ],
    };
    const cli = (harness: string) =>
      harness === "claude"
        ? [{ name: "Opus 5.5", launchId: "claude-opus-5-5", contextWindow: 1_000_000 }, { name: "Sonnet 5.5", launchId: "claude-sonnet-5-5" }]
        : harness === "antigravity"
          ? [{ name: "Gemini Pro", launchId: "gemini-pro" }]
          : [];
    const models = modelsFromIncodeSession(withModel, cli as never);
    // The agent incode opened on (antigravity) first; codex has no list here, so it is the agent alone.
    expect(models.map((m) => m.id)).toEqual([
      "incode:antigravity::gemini-pro",
      "incode:claude-code::claude-opus-5-5",
      "incode:claude-code::claude-sonnet-5-5",
      "incode:codex",
    ]);
    expect(models[1]).toMatchObject({
      name: "Opus 5.5",
      nativeId: "claude-code::claude-opus-5-5",
      provider: { name: "Claude" },
      contextWindow: 1_000_000,
    });
    // An incode that sends no headings: a CLI agent is titled by Watchman's main name for it, never "Codex CLI".
    expect(models[3].provider?.name).toBe("Codex");
    expect(models[0].provider?.name).toBe("Antigravity");
    expect(models[3].settings?.[0].id).toBe("role");
    // An incode without the model option keeps one entry per agent.
    expect(modelsFromIncodeSession(SESSION_NEW, cli as never).map((m) => m.id)).toEqual([
      "incode:antigravity",
      "incode:claude-code",
      "incode:codex",
    ]);
  });

  // The owner, 2026-11-26: each agent and API service as a title; 2026-11-27: by its main name only (Claude, Codex,
  // Anthropic, Z.ai, OpenRouter, Manthan).
  it("lists each agent under the heading incode groups it in, API agents of one service together", () => {
    const grouped = {
      sessionId: "s",
      configOptions: [
        {
          id: "agent",
          type: "select",
          currentValue: "claude-code",
          options: [
            { group: "claude-code-cli", name: "Claude Code CLI", options: [{ value: "claude-code", name: "Claude Code" }] },
            { group: "z-ai-api", name: "Z.ai API", options: [{ value: "zai", name: "zai · glm-5.3" }, { value: "zai-api", name: "zai-api · glm-5.3" }] },
            { group: "manthan", name: "Manthan", options: [{ value: "incord", name: "incord · smart" }] },
          ],
        },
        { id: "model", type: "select", currentValue: "default", options: [{ value: "default", name: "The role's model" }] },
      ],
    };
    const cli = (harness: string) => (harness === "claude" ? [{ name: "Opus 5.5", launchId: "claude-opus-5-5" }] : []);
    const models = modelsFromIncodeSession(grouped, cli as never);
    expect(models.map((m) => [m.provider?.name, m.name])).toEqual([
      ["Claude", "Opus 5.5"],
      ["Z.ai", "zai · glm-5.3"],
      ["Z.ai", "zai-api · glm-5.3"],
      ["Manthan", "incord · smart"],
    ]);
    expect(models[1].provider?.id).toBe(models[2].provider?.id);
    expect(models[3].nativeId).toBe("incord");
    // The headings do not change what is sent: the agent's own id.
    const options = readIncodeConfigOptions(grouped.configOptions);
    expect(options[0].values.map((v) => v.value)).toEqual(["claude-code", "zai", "zai-api", "incord"]);
    expect(incodeConfigChanges(options, { agent: "zai" })).toEqual([{ configId: "agent", value: "zai" }]);

    // The owner, 2026-11-27: an API heading showed one line; it lists every model its service offers (the engine's
    // list), each pinning <agent>::<model>, the free ones under their own heading.
    const api = (agent: string) =>
      agent === "zai"
        ? [
            { name: "GLM-5.3", launchId: "glm-5.3" },
            { name: "GLM-4.5 (free)", launchId: "glm-4.5:free", group: "Z.ai free models" },
          ]
        : [];
    const listed = modelsFromIncodeSession(grouped, cli as never, api);
    expect(listed.map((m) => [m.provider?.name, m.name, m.nativeId])).toEqual([
      ["Claude", "Opus 5.5", "claude-code::claude-opus-5-5"],
      ["Z.ai", "GLM-5.3", "zai::glm-5.3"],
      ["Z.ai free models", "GLM-4.5 (free)", "zai::glm-4.5:free"],
      ["Z.ai", "zai-api · glm-5.3", "zai-api"],
      ["Manthan", "incord · smart", "incord"],
    ]);
    expect(incodeAgentAndModel("zai::glm-5.3")).toEqual({ agent: "zai", model: "glm-5.3" });
  });

  it("reads the agent and pinned model from an entry, and pins it, or default, when incode offers it", () => {
    expect(incodeAgentAndModel("claude-code::claude-opus-5-5")).toEqual({ agent: "claude-code", model: "claude-opus-5-5" });
    expect(incodeAgentAndModel("codex")).toEqual({ agent: "codex" });
    expect(incodeAgentAndModel("openrouter/x::anthropic/claude")).toEqual({ agent: "openrouter/x", model: "anthropic/claude" });
    const options = readIncodeConfigOptions([
      ...SESSION_NEW.configOptions,
      { id: "model", type: "select", currentValue: "default", options: [{ value: "default", name: "The role's model" }] },
    ]);
    expect(incodeConfigChanges(options, { agent: "claude-code", model: "claude-opus-5-5" })).toEqual([
      { configId: "agent", value: "claude-code" },
      { configId: "model", value: "claude-opus-5-5" },
    ]);
    expect(incodeConfigChanges(options, { agent: "antigravity" })).toEqual([]);
    const pinned = options.map((o) => (o.id === "model" ? { ...o, currentValue: "claude-opus-5-5" } : o));
    expect(incodeConfigChanges(pinned, { agent: "antigravity" })).toEqual([{ configId: "model", value: "default" }]);
    // An incode without the option is never sent one.
    expect(incodeConfigChanges(readIncodeConfigOptions(SESSION_NEW.configOptions), { agent: "codex", model: "x" })).toEqual([
      { configId: "agent", value: "codex" },
    ]);
  });

  // The owner, 2026-11-27: Incode's models had no high/low while every CLI's and API's had one.
  it("gives every Incode model the Effort incode offers, and sends the picked level, or default", () => {
    const effort = {
      id: "effort",
      type: "select",
      currentValue: "default",
      options: ["default", "low", "medium", "high", "xhigh", "max"].map((value) => ({ value, name: value })),
    };
    const result = {
      configOptions: [
        ...SESSION_NEW.configOptions,
        { id: "model", type: "select", currentValue: "default", options: [{ value: "default", name: "The role's model" }] },
        effort,
      ],
    };
    const catalog = modelsFromIncodeSession(result, (h) => (h === "claude" ? [{ name: "Opus 5.5", launchId: "claude-opus-5-5" }] : []));
    const opus = catalog.find((m) => m.nativeId === "claude-code::claude-opus-5-5");
    expect(opus?.settings?.map((s) => s.id)).toEqual(["effort"]);
    expect(opus && modelEffortSetting(opus)?.value).toBe("default");
    const routed = catalog.find((m) => m.nativeId === "codex");
    expect(routed?.settings?.map((s) => s.id)).toEqual(["role", "effort"]);

    const options = readIncodeConfigOptions(result.configOptions);
    expect(incodeConfigChanges(options, { agent: "claude-code", effort: "High" })).toContainEqual({ configId: "effort", value: "high" });
    expect(incodeConfigChanges(options, { agent: "claude-code", effort: "turbo" }).some((c) => c.configId === "effort")).toBe(false);
    const high = options.map((o) => (o.id === "effort" ? { ...o, currentValue: "high" } : o));
    expect(incodeConfigChanges(high, { agent: "claude-code" })).toContainEqual({ configId: "effort", value: "default" });
  });

  // The owner, 2026-11-27: after a fallback the chat box kept the model that failed; it shows the one that answered.
  it("names the entry of the agent that took over, and nothing when the serving agent did not change", () => {
    const opts = (agent: string) => readIncodeConfigOptions([{ id: "agent", type: "select", currentValue: agent, options: [] }]);
    const catalog = [
      { id: "incode:openrouter::free/m:free", harness: "incode", name: "Free M", nativeId: "openrouter::free/m:free" },
      { id: "incode:codex::gpt-x", harness: "incode", name: "GPT X", nativeId: "codex::gpt-x" },
      { id: "incode:codex::gpt-y", harness: "incode", name: "GPT Y", nativeId: "codex::gpt-y" },
    ] as never;
    expect(servedEntry(opts("openrouter"), opts("codex"), undefined, catalog)).toBe("incode:codex::gpt-x");
    expect(servedEntry(opts("codex"), opts("codex"), undefined, catalog)).toBeNull();
    expect(servedEntry(opts("openrouter"), opts("codex"), "incode:codex::gpt-y", catalog)).toBeNull();
    expect(servedEntry(opts("openrouter"), opts("nobody"), undefined, catalog)).toBeNull();

    // Regression: a worker on a non-first model of an API service must not flip to the service's first model on config_option_update.
    const withModel = (agent: string, model: string) =>
      readIncodeConfigOptions([
        { id: "agent", type: "select", currentValue: agent, options: [] },
        { id: "model", type: "select", currentValue: model, options: [] },
      ]);
    expect(
      servedEntry(withModel("claude-code", "default"), withModel("codex", "gpt-y"), "incode:codex::gpt-y", catalog),
    ).toBeNull();
    expect(
      servedEntry(withModel("claude-code", "default"), withModel("codex", "gpt-y"), undefined, catalog),
    ).toBe("incode:codex::gpt-y");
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
