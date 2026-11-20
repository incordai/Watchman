// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { homeDir } from "../../../../platform/tauri/fs";
import { setHarnessModels } from "../../../../features/sessions/model/models";
import { killChild, resolveCopilotBinary, spawnChild, unwatchChild, watchChild } from "../../core/child";
import { modelsFromCopilotConfigHelp } from "./copilotProtocol";

/*
 * Copilot's model list, read from the CLI itself: `copilot help config` prints every model it offers under its `model`
 * key (Copilot CLI 1.0.114; ACP's `session/new` lists none). No model is named in Watchman's code. Run once at a time;
 * a list that cannot be read leaves the seed (`copilotSeed.ts`, Auto).
 */

const PROBE_ID = "watchman-copilot-models";
const DISCOVERY_TIMEOUT_MS = 30_000;

let inflight: Promise<void> | null = null;

export function refreshCopilotCatalog(): Promise<void> {
  if (inflight) return inflight;
  inflight = readConfigHelp()
    .then((text) => {
      const models = modelsFromCopilotConfigHelp(text);
      if (models.length > 0) setHarnessModels("copilot", models);
    })
    .catch((error: unknown) => {
      console.debug("[watchman] copilot catalog", error);
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** The text `copilot help config` prints, whole, once the CLI exits; rejected past `DISCOVERY_TIMEOUT_MS`. */
async function readConfigHelp(): Promise<string> {
  const { path } = await resolveCopilotBinary();
  const cwd = await homeDir();
  const lines: string[] = [];
  const stop = async () => {
    unwatchChild(PROBE_ID);
    await killChild(PROBE_ID).catch(() => undefined);
  };
  try {
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Copilot's model list timed out")), DISCOVERY_TIMEOUT_MS);
      watchChild(
        PROBE_ID,
        (line) => lines.push(line),
        () => {
          clearTimeout(timer);
          resolve(lines.join("\n"));
        },
      );
      spawnChild(PROBE_ID, path, ["help", "config"], cwd, undefined, "copilot").catch((error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  } finally {
    await stop();
  }
}
