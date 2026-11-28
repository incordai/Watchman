// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { homeDir } from "../../../../platform/tauri/fs";
import {
  modelsFor,
  nativeModelId,
  setHarnessModels,
  type AgentModel,
} from "../../../../features/sessions/model/models";
import type { HarnessId } from "../../../../features/sessions/model/session";
import { clearError, reasonText, reportError } from "../../../../features/notifications/model/errorNotices";
import { AcpClient } from "../../core/acp";
import { apiSourcesSnapshot, refreshApiSources, subscribeApiSources } from "../../../../features/settings/model/apiSources";
import {
  killChild,
  resolveIncodeBinary,
  spawnChild,
  unwatchChild,
  watchChild,
} from "../../core/child";
import {
  INCODE_AGENT_HARNESS,
  incodeDenyPermission,
  incodeSpawnArgs,
  modelsFromIncodeSession,
  type CliModel,
} from "./incodeProtocol";

const PROBE_ID = "watchman-incode-probe";
const CATALOG_ERROR = "incode:catalog";
// session/new builds the agent chain before it answers (~22s in a live probe).
const DISCOVERY_TIMEOUT_MS = 90_000;
const REQUEST_TIMEOUT_MS = 75_000;

let inflight: Promise<void> | null = null;

/**
 * THE PICKER FOLLOWS THE API LISTS (the owner's Mac, 2026-11-27: each API listed 2 models while the engine held 16, 13
 * and 441). Watchman asked the engine once, before it had read the services' lists, and the picker was never built
 * again. The last probe's answer is kept, the picker is built again from it whenever the API lists change, and the engine
 * is asked once more a little after the probe, so a list still being read arrives. No second probe.
 */
let lastSession: unknown = null;
let followingApiLists = false;
const ASK_AGAIN_MS = 15_000;

function followApiLists(): void {
  if (followingApiLists) return;
  followingApiLists = true;
  subscribeApiSources(() => {
    if (!lastSession) return;
    const models = modelsFromIncodeSession(lastSession, cliModelsOf, apiModelsOf);
    if (models.length) setHarnessModels("incode", models);
  });
}

/**
 * Incode's catalog: the agents incode can drive (advertised by session/new) and, for each agent CLI Watchman also
 * runs, that CLI's own models from Watchman's list for it, refreshed first (the owner, 2026-11-26: picking Incode
 * lists all three providers' models). Nothing is listed until incode has answered.
 */
export function refreshIncodeCatalog(): Promise<void> {
  if (inflight) return inflight;
  inflight = refreshUnderlyingCatalogs()
    .then(discoverIncodeAgents)
    .then((models) => {
      if (models.length === 0) {
        reportError(
          CATALOG_ERROR,
          "Incode offered no agents",
          {
            say: "Incode has no agent it can run yet. Check that Claude or Codex is installed and signed in, then try again.",
            details: "incode answered, but listed no agent it can run. Check that Claude, Codex or agy is installed and signed in.",
          },
        );
        return;
      }
      clearError(CATALOG_ERROR);
      setHarnessModels("incode", models);
      followApiLists();
      setTimeout(() => void refreshApiSources().catch(() => undefined), ASK_AGAIN_MS);
    })
    .catch((error: unknown) => {
      // Nothing else would say why the picker stays empty.
      reportError(CATALOG_ERROR, "Couldn't get Incode's agents", {
        say: "Incode's agent list could not be loaded. Try again in a moment.",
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
    () => acp.close(new Error("Incode catalog probe exited")),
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
        await refreshApiSources().catch(() => undefined);
        lastSession = created;
        return modelsFromIncodeSession(created, cliModelsOf, apiModelsOf);
      },
      () => {
        void stop();
      },
    );
  } finally {
    await stop();
  }
}

/** The agent CLIs' own lists, current before Incode's is built from them; one that cannot be read is left as is. */
async function refreshUnderlyingCatalogs(): Promise<void> {
  const { refreshHarnessCatalogs } = await import("../../core/registry");
  await refreshHarnessCatalogs(new Set(Object.values(INCODE_AGENT_HARNESS))).catch(() => undefined);
}

/** One agent CLI's models as Watchman lists them, each with the id its CLI launches. */
function cliModelsOf(harness: HarnessId): CliModel[] {
  return modelsFor(harness).map((model) => ({
    name: model.name,
    launchId: nativeModelId(model),
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
  }));
}

/**
 * One API agent's models as the engine lists them (`features/settings/model/apiSources.ts`: each value is
 * `<agent>::<model>`), each with the id Incode pins and the heading it is listed under when apart (its free ones).
 */
function apiModelsOf(agent: string): CliModel[] {
  const prefix = `${agent}::`;
  return apiSourcesSnapshot().flatMap((source) =>
    source.models
      .filter((model) => model.value.startsWith(prefix))
      .map((model) => ({
        name: model.label,
        launchId: model.value.slice(prefix.length),
        ...(model.group ? { group: model.group } : {}),
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
      })),
  );
}

function withTimeout<T>(
  ms: number,
  run: () => Promise<T>,
  onTimeout: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error("Incode agent discovery timed out"));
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
