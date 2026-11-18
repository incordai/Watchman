// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { harnessUnavailableHint } from "./availability";

// Where to get an agent CLI is in src-tauri/memory-engine.json (watchman.agent_cli),
// the same entry the app's Rust side builds its own "not found" sentence from.
describe("harnessUnavailableHint", () => {
  it("shows the install command from the settings when the agent has one", () => {
    expect(harnessUnavailableHint("grok")).toBe(
      "Grok Build CLI not found (`curl -fsSL https://x.ai/cli/install.sh | bash`). Install it, or restart Watchman if it is already installed.",
    );
    expect(harnessUnavailableHint("pi")).toContain("`npm install -g @earendil-works/pi-coding-agent`");
  });

  it("shows the address when the agent has no command, and neither when it has none", () => {
    expect(harnessUnavailableHint("hermes")).toContain("(https://hermes-agent.nousresearch.com)");
    expect(harnessUnavailableHint("cursor")).toBe("Cursor CLI not found. Install it, or restart Watchman if it is already installed.");
  });
});
