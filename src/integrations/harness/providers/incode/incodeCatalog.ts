// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { homeDir } from "../../../../platform/tauri/fs";
import { setHarnessModels, type AgentModel } from "../../../../features/sessions/model/models";
import { clearError, reasonText, reportError } from "../../../../features/notifications/model/errorNotices";
import { AcpClient } from "../../core/acp";
import {
  killChild,
  resolveIncodeBinary,
  spawnChild,
  unwatchChild,
  watchChild,
} from "../../core/child";
import {
  incodeDenyPermission,
  incodeSpawnArgs,
  modelsFromIncodeSession,
} from "./incodeProtocol";

const PROBE_ID = "watchman-incode-probe";
const CATALOG_ERROR = "incode:catalog";
// session/new builds the agent chain before it answers (~22s in a live probe).
const DISCOVERY_TIMEOUT_MS = 90_000;
const REQUEST_TIMEOUT_MS = 75_000;

let inflight: Promise<void> | null = null;

/**
 * incode has no model list: its pickers are the agents it can drive and the
 * role that routes each turn's model, both advertised by session/new. Nothing
 * is listed until incode has answered.
 */
export function refreshIncodeCatalog(): Promise<void> {
  if (inflight) return inflight;
  inflight = discoverIncodeAgents()
    .then((models) => {
      if (models.length === 0) {
        reportError(
          CATALOG_ERROR,
          "Incord Code offered no agents",
          {
            say: "Incord Code has no agent it can run yet. Check that Claude Code or Codex is installed and signed in, then try again.",
            details: "incode answered, but listed no agent it can run. Check that Claude Code, Codex or agy is installed and signed in.",
          },
        );
        return;
      }
      clearError(CATALOG_ERROR);
      setHarnessModels("incode", models);
    })
    .catch((error: unknown) => {
      // Nothing else would say why the picker stays empty.
      reportError(CATALOG_ERROR, "Couldn't get Incord Code's agents", {
        say: "Incord Code's agent list could not be loaded. Try again in a moment.",
        details: reasonText(error),
      });
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

async function discoverIncodeAgents(): Promise<AgentModel[]> {
  const { path } = await resolveIncodeBinary();
  const cwd = await homeDir();
  const acp = new AcpClient(PROBE_ID, {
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

  const stop = async () => {
    acp.close();
    unwatchChild(PROBE_ID);
    await killChild(PROBE_ID).catch(() => undefined);
  };

  watchChild(
    PROBE_ID,
    (line) => acp.pushLine(line),
    () => acp.close(new Error("Incord Code catalog probe exited")),
  );

  try {
    // Read-only: the probe never prompts, and must not be able to write.
    await spawnChild(
      PROBE_ID,
      path,
      incodeSpawnArgs("read-only"),
      cwd,
      undefined,
      "incode",
    );
    return await withTimeout(
      DISCOVERY_TIMEOUT_MS,
      async () => {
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
          REQUEST_TIMEOUT_MS,
        );
        const created = await acp.request<unknown>(
          "session/new",
          { cwd, mcpServers: [] },
          REQUEST_TIMEOUT_MS,
        );
        return modelsFromIncodeSession(created);
      },
      () => {
        void stop();
      },
    );
  } finally {
    await stop();
  }
}

function withTimeout<T>(
  ms: number,
  run: () => Promise<T>,
  onTimeout: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error("Incord Code agent discovery timed out"));
    }, ms);
    void run().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
