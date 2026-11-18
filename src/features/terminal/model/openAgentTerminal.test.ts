// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { OPEN_AGENT_TERMINAL_EVENT, requestAgentTerminal } from "./openAgentTerminal";

// Settings › Accounts asks for Antigravity's own screen to sign in (`/login`);
// App.tsx opens the terminal on this event.
it("asks the workspace for an agent terminal", () => {
  const seen: unknown[] = [];
  const listen = (event: Event) => seen.push((event as CustomEvent).detail);
  window.addEventListener(OPEN_AGENT_TERMINAL_EVENT, listen);
  requestAgentTerminal({ id: "antigravity", label: "Antigravity" });
  window.removeEventListener(OPEN_AGENT_TERMINAL_EVENT, listen);
  expect(seen).toEqual([{ id: "antigravity", label: "Antigravity" }]);
});
