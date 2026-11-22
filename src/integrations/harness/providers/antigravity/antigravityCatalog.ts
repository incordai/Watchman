// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { homeDir } from "../../../../platform/tauri/fs";
import { setHarnessModels } from "../../../../features/sessions/model/models";
import { clearError, reasonText, reportError } from "../../../../features/notifications/model/errorNotices";
import { AcpClient } from "../../core/acp";
import {
  killChild,
  resolveAntigravityBinary,
  spawnChild,
  unwatchChild,
  watchChild,
} from "../../core/child";
import { antigravitySpawnCwd, modelsFromSessionNew } from "./antigravityProtocol";
import { agyCliModels } from "./antigravityText";

const PROBE_ID = "watchman-antigravity-probe";
const CATALOG_ERROR = "antigravity:catalog";
const REQUEST_TIMEOUT_MS = 12_000;
let inflight: Promise<void> | null = null;

export function refreshAntigravityCatalog(): Promise<void> {
  if (inflight) return inflight;
  inflight = discoverModels()
    .then((models) => {
      if (models.length > 0) setHarnessModels("antigravity", models);
      clearError(CATALOG_ERROR);
    })
    .catch((error: unknown) => {
      // The last live catalog stays in place; the card says why it didn't refresh.
      reportError(CATALOG_ERROR, "Couldn't load Antigravity models", {
        say: "The Antigravity model list could not be refreshed. The last list is still showing. Try again in a moment.",
        details: reasonText(error),
      });
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

async function discoverModels() {
  // No ACP server (always so on Windows): the `agy` CLI can still list them.
  const server = await resolveAntigravityBinary().catch(() => null);
  if (!server) return agyCliModels();
  const { path, args } = server;
  const cwd = await homeDir();
  const acp = new AcpClient(PROBE_ID, {
    onRequest: (id, method) => {
      const response = method === "session/request_permission"
        ? acp.respond(id, { outcome: { outcome: "cancelled" } })
        : acp.respondError(id, { code: -32601, message: `Method not found: ${method}` });
      void response.catch(() => undefined);
    },
  });
  watchChild(
    PROBE_ID,
    (line) => acp.pushLine(line),
    () => acp.close(new Error("Antigravity probe exited")),
  );
  try {
    await spawnChild(
      PROBE_ID,
      path,
      args,
      antigravitySpawnCwd(path, cwd),
      undefined,
      "antigravity",
    );
    await acp.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          // Without this claim a compliant agent may omit configOptions from
          // session/new, leaving the catalog with nothing to enumerate.
          session: { configOptions: { boolean: {} } },
        },
        clientInfo: { name: "watchman", version: "0.1.0" },
      },
      REQUEST_TIMEOUT_MS,
    );
    // Authentication stays in the provider's Terminal UI; never start OAuth here.
    const created = await acp.request(
      "session/new",
      { cwd, mcpServers: [] },
      REQUEST_TIMEOUT_MS,
    );
    return modelsFromSessionNew(created);
  } finally {
    acp.close();
    unwatchChild(PROBE_ID);
    await killChild(PROBE_ID).catch(() => undefined);
  }
}
