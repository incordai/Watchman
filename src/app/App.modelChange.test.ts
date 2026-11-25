// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { expect, it, vi } from "vitest";

vi.mock("../shared/appLog", () => ({ appLog: vi.fn() }));

import { modelChangeRunners } from "./App";
import { appLog } from "../shared/appLog";

// onModelChange is defined before the compact and handoff actions, so the refs
// hold placeholders when the runners could first be made. The runners must call
// whatever the refs hold at the moment of the model change.
it("calls the compact and handoff actions the refs hold at the moment of the change", () => {
  const compact = { current: vi.fn((_id: string) => false) };
  const handoff = { current: vi.fn((_id: string) => undefined) };
  const runners = modelChangeRunners(compact, handoff);

  const realCompact = vi.fn((_id: string) => true);
  const realHandoff = vi.fn((_id: string) => undefined);
  compact.current = realCompact;
  handoff.current = realHandoff;

  runners.compact("s1");
  runners.handoff("s2");
  // A model change's compaction says so: the new model's next turn then carries the saved handoff (the owner,
  // 2026-11-25: a compaction can drop what was done and what was not).
  expect(realCompact).toHaveBeenCalledWith("s1", { modelChange: true });
  expect(realHandoff).toHaveBeenCalledWith("s2");
  expect(runners.log).toBe(appLog);
});
