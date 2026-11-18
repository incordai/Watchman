// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { homeDir } from "../../../../platform/tauri/fs";
import { setHarnessModels } from "../../../../features/sessions/model/models";
import { execChild, resolveFxBinary } from "../../core/child";
import {
  mergeFxCatalogModels,
  modelFromFxStatusOutput,
  modelsFromFxOutput,
} from "./fxProtocol";

let inflight: Promise<void> | null = null;

export function refreshFxCatalog(): Promise<void> {
  if (inflight) return inflight;
  inflight = discoverFxModels()
    .then((models) => {
      if (models.length > 0) setHarnessModels("fx", models);
    })
    .catch((error: unknown) => {
      console.debug("[watchman] fx catalog", error);
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

async function discoverFxModels() {
  const { path } = await resolveFxBinary();
  const cwd = await homeDir();
  const [modelsOutput, statusOutput] = await Promise.all([
    execChild(path, ["models", "--json"], cwd, "fx"),
    execChild(path, ["status", "--json"], cwd, "fx").catch(() => ""),
  ]);
  return mergeFxCatalogModels(
    modelsFromFxOutput(modelsOutput),
    modelFromFxStatusOutput(statusOutput),
  );
}
