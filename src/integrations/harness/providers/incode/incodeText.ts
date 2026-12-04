// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { homeDir } from "../../../../platform/tauri/fs";
import { AcpClient } from "../../core/acp";
import { abortTextPromptRace } from "../../core/abortTextPrompt";
import {
  killChild,
  resolveIncodeBinary,
  spawnChild,
  unwatchChild,
  watchChild,
} from "../../core/child";
import type { TextPromptInput } from "../../core/registry";
import { runApiTextPrompt } from "../api/apiText";
import { activeModel } from "../../../../features/providers/model/activeCli";
import { apiLevelModel, incodeRunsOn, routeOf } from "../../../../features/providers/model/apiServiceTiers";
import { INCODE_DRIVES } from "../../../../features/providers/model/incodeFollow";
import {
  asRecord,
  expandIncodeCwd,
  INCODE_EFFORT_OPTION,
  incodeAgentAndModel,
  incodeAssistantPermission,
  incodeConfigChanges,
  incodeDenyPermission,
  incodeReplyText,
  incodeSessionId,
  incodeSpawnArgs,
  incodeSupportsAgent,
  readIncodeConfigOptions,
} from "./incodeProtocol";
import { eventsFromAcpUpdate } from "../grok/grokProtocol";

/*
 * One-shot replies over incode's ACP server: one `incode --acp -p read-only`
 * child per prompt, a fresh session in `cwd`, one session/prompt, and the
 * agent_message_chunk text streamed back as it arrives. Every permission
 * request is refused, so a chat reply can never edit files or run commands.
 * The child is killed when the reply ends, fails, times out or is stopped.
 */

const REQUEST_TIMEOUT_MS = 120_000;
const CONTROL_TIMEOUT_MS = 20_000;

let nextId = 0;
const running = new Set<string>();

const CLI_AGENTS = new Set(Object.values(INCODE_DRIVES));

/** Resolves an API route `<route>::<model>` for a tool-less Incode text prompt; null when targeting a CLI agent. */
function directApiModel(input: TextPromptInput): string | null {
  if (input.research) return null;
  const raw = input.model?.trim().replace(/^incode:/, "") ?? "";
  if (raw) {
    const route = routeOf(raw);
    if (route && !CLI_AGENTS.has(route)) return raw;
    return null;
  }
  const on = incodeRunsOn("incode", activeModel());
  if (on && !on.cli) {
    return apiLevelModel(on.route, "background", on.picked) || on.picked || null;
  }
  return null;
}

async function runIncodeAcpPrompt(
  input: TextPromptInput,
  mode: "read-only" | "prompt",
): Promise<string> {
  const [{ path }, home] = await Promise.all([resolveIncodeBinary(), homeDir()]);
  const cwd = expandIncodeCwd(input.cwd, home);
  const childId = `watchman-incode-text-${++nextId}`;
  running.add(childId);
  let output = "";
  const stderr: string[] = [];

  const acp = new AcpClient(childId, {
    onNotification: (method, params) => {
      if (method !== "session/update") return;
      if (mode === "prompt") {
        for (const event of eventsFromAcpUpdate(params)) {
          if (event.type === "message.delta") {
            output += event.text;
          }
          input.onEvent?.(event);
        }
        return;
      }
      const text = incodeReplyText(params);
      if (!text) return;
      output += text;
      input.onEvent?.({ type: "message.delta", text });
    },
    onRequest: (id, method, params) => {
      const response =
        method === "session/request_permission"
          ? acp.respond(
              id,
              mode === "prompt" ? incodeAssistantPermission(params) : incodeDenyPermission(params),
            )
          : acp.respondError(id, {
              code: -32601,
              message: `Method not found: ${method}`,
            });
      void response.catch(() => undefined);
    },
  });
  watchChild(
    childId,
    (line) => acp.pushLine(line),
    (code) => {
      const said = stderr.slice(-3).join(" ").trim();
      acp.close(
        new Error(
          `Incode exited (${code ?? "no code"}) before answering${said ? `: ${said}` : "."}`,
        ),
      );
    },
    (line) => {
      if (line.trim()) stderr.push(line.trim());
      if (stderr.length > 20) stderr.shift();
    },
  );

  const reply = async (): Promise<string> => {
    await spawnChild(childId, path, incodeSpawnArgs(mode), cwd, undefined, "incode");
    await acp.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "watchman", version: "0.1.0" },
      },
      CONTROL_TIMEOUT_MS,
    );
    const created = await acp.request<unknown>("session/new", { cwd, mcpServers: [] });
    const sessionId = incodeSessionId(created);
    if (!sessionId) throw new Error("Incode did not return a session id");

    // The model value names Incode's agent and, after `::`, the model pinned on it (`zai::glm-5.3`): each goes to its own
    // option, with the effort picked, so a side question, a title or research runs on the model and level chosen (the whole
    // value was sent as the agent, which Incode does not list, and the run fell back to its role's model).
    const named = incodeAgentAndModel(input.model?.trim().replace(/^incode:/, "") ?? "");
    const options = readIncodeConfigOptions(asRecord(created)?.configOptions);
    if (mode === "prompt" && named.agent && !incodeSupportsAgent(options, named.agent)) {
      throw new Error(`Incode does not advertise API route "${named.agent}"; falling back to direct engine API route.`);
    }
    const changes = incodeConfigChanges(options, {
      agent: named.agent || undefined,
      role: input.modelSettings?.role,
      ...(named.model ? { model: named.model } : {}),
      ...(input.modelSettings?.[INCODE_EFFORT_OPTION] ? { effort: input.modelSettings[INCODE_EFFORT_OPTION] } : {}),
    });
    for (const { configId, value } of changes) {
      await acp.request(
        "session/set_config_option",
        { sessionId, configId, value },
        CONTROL_TIMEOUT_MS,
      );
    }

    const result = await acp.request<unknown>("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: input.prompt }],
    });
    if (asRecord(result)?.stopReason === "cancelled") {
      throw new Error("Incode stopped the reply.");
    }
    const text = output.trim();
    if (!text) throw new Error("Incode returned an empty reply.");
    return text;
  };

  const abort = abortTextPromptRace(input.signal, () => killChild(childId).catch(() => undefined));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Incode text generation timed out")),
      input.timeoutMs ?? REQUEST_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([reply(), timeout, ...(abort.promise ? [abort.promise] : [])]);
  } finally {
    clearTimeout(timer);
    abort.detach();
    running.delete(childId);
    acp.close();
    unwatchChild(childId);
    await killChild(childId).catch(() => undefined);
  }
}

export async function runIncodeTextPrompt(input: TextPromptInput): Promise<string> {
  if (input.assistantTools) {
    return runIncodeAcpPrompt(input, "prompt");
  }
  const apiModel = directApiModel(input);
  if (apiModel) {
    return runApiTextPrompt({ ...input, model: apiModel });
  }
  return runIncodeAcpPrompt(input, "read-only");
}

/**
 * Runs an Assistant Chat turn through Incode's native tool-calling runtime
 * (`incode --acp -p prompt`), giving API models (Z.AI, OpenAI, Anthropic,
 * OpenRouter, etc.) native access to WebSearch, WebFetch, Screenshot, Read,
 * Memory/Recall, and pooled Inmem plugins (`personal.*`, `whiteboard.*`,
 * `inbrowse.*`, `trendkia.*`) while strictly blocking Bash/file mutations.
 */
export async function runIncodeAssistantPrompt(input: TextPromptInput): Promise<string> {
  return runIncodeAcpPrompt(input, "prompt");
}

/** Stops every reply still running. */
export async function stopIncodeTextPrompt(): Promise<void> {
  const ids = [...running];
  running.clear();
  await Promise.all(ids.map((id) => killChild(id).catch(() => undefined)));
}
