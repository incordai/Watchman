// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "./models";

export function isAstraModel(model: AgentModel): boolean {
  return [model.id, model.nativeId, model.name].some(
    (value) => value != null && /(^|[^a-z0-9])astra([^a-z0-9]|$)/i.test(value),
  );
}
