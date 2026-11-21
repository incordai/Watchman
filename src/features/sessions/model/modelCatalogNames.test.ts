// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import { modelsFor, resetHarnessModelOverlays, setHarnessModels, type AgentModel } from "./models";
import { HARNESS_TITLE } from "./session";

/*
 * NO PICKER SHOWS THE WORD "DEFAULT" FOR A MODEL (the owner, 2026-11-21, binding): a CLI's catalog entry that is named only
 * "Default" ("Default (recommended)") is the model that CLI is set to, so it is named for its agent until the CLI names the
 * model. Each test names what fails it.
 */

afterEach(() => resetHarnessModelOverlays());

const row = (id: string, name: string): AgentModel => ({ id, harness: "pi", name, nativeId: id.replace("pi:", "") }) as AgentModel;

describe("a catalog entry named Default", () => {
  // Fails if the composer's picker, or any list built from the catalog, shows a model called "Default".
  it("is named for its agent, whatever the case or suffix", () => {
    setHarnessModels("pi", [row("pi:default", "Default"), row("pi:rec", "Default (recommended)"), row("pi:x", "DEFAULT model")]);
    expect(modelsFor("pi").map((model) => model.name)).toEqual([`${HARNESS_TITLE.pi}'s current model`, `${HARNESS_TITLE.pi}'s current model`, `${HARNESS_TITLE.pi}'s current model`]);
  });

  // Fails if a real model's name is changed, or one that only CONTAINS the word is renamed.
  it("leaves a model that has a name of its own alone", () => {
    setHarnessModels("pi", [row("pi:a", "Pi Sonnet"), row("pi:b", "Undefaulted"), row("pi:c", "Opus (default tier)")]);
    expect(modelsFor("pi").map((model) => model.name)).toEqual(["Pi Sonnet", "Undefaulted", "Opus (default tier)"]);
  });
});
