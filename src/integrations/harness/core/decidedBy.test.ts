// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { noteDecidedBy, takeDecidedBy } from "./decidedBy";

/*
 * The decider of an approval or a question travels from the window's answer to the write that
 * reaches the agent (`core/decidedBy.ts`); the session event log marks the write with it.
 */

describe("who decided", () => {
  it("is taken once, as the origin of the answer", () => {
    const live = {};
    noteDecidedBy(live, 3, "proxy");
    expect(takeDecidedBy(live, 3)).toEqual([{ origin: "proxy" }]);
    expect(takeDecidedBy(live, 3)).toBeUndefined();
  });

  it("is left unmarked when nobody was named, and never marks another request", () => {
    const live = {};
    noteDecidedBy(live, 3, undefined);
    expect(takeDecidedBy(live, 3)).toBeUndefined();

    noteDecidedBy(live, 4, "owner");
    expect(takeDecidedBy(live, 5)).toBeUndefined();
    expect(takeDecidedBy(live, 4)).toEqual([{ origin: "owner" }]);
  });

  it("belongs to the run it was noted for", () => {
    const first = {};
    const second = {};
    noteDecidedBy(first, 1, "owner");
    expect(takeDecidedBy(second, 1)).toBeUndefined();
    expect(takeDecidedBy(first, 1)).toEqual([{ origin: "owner" }]);
  });
});
