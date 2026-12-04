// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import settings from "../../src-tauri/memory-engine.json";

/*
 * THE PROXY'S AND THE AUDITOR'S MODEL SPECS AS THE ENGINE IS TESTED ON THEM. The engine's test of the proxy's model per CLI
 * (`guard/proxy/tests/proxy_held_cards.rs`, SHIPPED_AUDIT_DEFAULTS) runs on this exact block; a change here without the same
 * change there would leave that test speaking for a file the owner's machines no longer run (the review of proxy-first,
 * 2026-11-24). Change both together.
 */
const ENGINE_TESTED = {
  order: ["claude", "codex", "antigravity", "incode"],
  models: { claude: ["opus"], codex: ["newest:sol"], antigravity: ["top:neon", "top:hydrogen"], incode: ["opus"] },
  proxy_models: {
    claude: ["sonnet"],
    codex: ["newest:terra", "newest:luna"],
    copilot: ["newest:mai-code-flash"],
    antigravity: ["top:hydrogen", "top:flash"],
    incode: ["sonnet"],
  },
};

describe("the shipped audit defaults (src-tauri/memory-engine.json)", () => {
  /** Fails if the shipped specs drift from the block the engine's proxy-model test runs on. */
  it("are the block the engine's proxy-model test runs on", () => {
    const shipped: Record<string, unknown> = { ...(settings as { watchman: { audit_defaults: Record<string, unknown> } }).watchman.audit_defaults };
    delete shipped.$comment;
    expect(shipped).toEqual(ENGINE_TESTED);
  });

  /** The proxy never shares the auditor's first spec on any CLI both list (the owner, 2026-11-23). */
  it("give the proxy its own first model on every CLI the auditor also runs", () => {
    for (const [agent, specs] of Object.entries(ENGINE_TESTED.models)) {
      const proxy = (ENGINE_TESTED.proxy_models as Record<string, string[]>)[agent];
      expect(proxy, agent).toBeDefined();
      expect(proxy[0], agent).not.toBe(specs[0]);
    }
  });
});
