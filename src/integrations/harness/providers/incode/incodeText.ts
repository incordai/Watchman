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
import {
  asRecord,
  expandIncodeCwd,
  incodeConfigChanges,
  incodeDenyPermission,
  incodeReplyText,
  incodeSessionId,
  incodeSpawnArgs,
  readIncodeConfigOptions,
} from "./incodeProtocol";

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

export async function runIncodeTextPrompt(input: TextPromptInput): Promise<string> {
  const [{ path }, home] = await Promise.all([resolveIncodeBinary(), homeDir()]);
  const cwd = expandIncodeCwd(input.cwd, home);
  const childId = `watchman-incode-text-${++nextId}`;
  running.add(childId);
  let output = "";
  const stderr: string[] = [];

  const acp = new AcpClient(childId, {
    onNotification: (method, params) => {
      if (method !== "session/update") return;
      const text = incodeReplyText(params);
      if (!text) return;
      output += text;
      input.onEvent?.({ type: "message.delta", text });
    },
    onRequest: (id, method, params) => {
      const response =
        method === "session/request_permission"
          ? acp.respond(id, incodeDenyPermission(params))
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
          `Incord Code exited (${code ?? "no code"}) before answering${said ? `: ${said}` : "."}`,
        ),
      );
    },
    (line) => {
      if (line.trim()) stderr.push(line.trim());
      if (stderr.length > 20) stderr.shift();
    },
  );

  const reply = async (): Promise<string> => {
    await spawnChild(childId, path, incodeSpawnArgs("read-only"), cwd, undefined, "incode");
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
    if (!sessionId) throw new Error("Incord Code did not return a session id");

    const agent = input.model?.trim().replace(/^incode:/, "");
    const changes = incodeConfigChanges(
      readIncodeConfigOptions(asRecord(created)?.configOptions),
      { agent, role: input.modelSettings?.role },
    );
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
      throw new Error("Incord Code stopped the reply.");
    }
    const text = output.trim();
    if (!text) throw new Error("Incord Code returned an empty reply.");
    return text;
  };

  const abort = abortTextPromptRace(input.signal, () => killChild(childId).catch(() => undefined));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Incord Code text generation timed out")),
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

/** Stops every reply still running. */
export async function stopIncodeTextPrompt(): Promise<void> {
  const ids = [...running];
  running.clear();
  await Promise.all(ids.map((id) => killChild(id).catch(() => undefined)));
}
