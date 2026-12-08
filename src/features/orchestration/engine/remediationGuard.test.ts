// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  evaluateMonotonicRemediation,
  planRemediationSnapshot,
} from "./remediationGuard";

describe("remediationGuard (W5 + W15)", () => {
  it("protects live multi-service databases with read_only_stateful strategy", () => {
    const plan = planRemediationSnapshot({
      hasGitRepo: true,
      hasLiveServiceSidecars: true,
      hasLargeBinaryArtifacts: false,
    });
    expect(plan.strategy).toBe("read_only_stateful");
  });

  it("excludes multi-GB VM and checkpoint binaries on non-git workspaces", () => {
    const plan = planRemediationSnapshot({
      hasGitRepo: false,
      hasLiveServiceSidecars: false,
      hasLargeBinaryArtifacts: true,
    });
    expect(plan.strategy).toBe("code_only_tar");
    expect(plan.excludedPatterns).toContain(".qcow2");
    expect(plan.excludedPatterns).toContain(".pt");
  });

  it("triggers rollback on timeout, non-zero exit, or check regression", () => {
    expect(
      evaluateMonotonicRemediation({
        remediationExitCode: 0,
        timedOut: true,
        baselinePassedCount: 10,
        postPassedCount: 10,
        snapshotTaken: true,
      }).shouldRollback,
    ).toBe(true);

    expect(
      evaluateMonotonicRemediation({
        remediationExitCode: 3,
        timedOut: false,
        baselinePassedCount: 10,
        postPassedCount: 10,
        snapshotTaken: true,
      }).shouldRollback,
    ).toBe(true);

    expect(
      evaluateMonotonicRemediation({
        remediationExitCode: 0,
        timedOut: false,
        baselinePassedCount: 28,
        postPassedCount: 27,
        snapshotTaken: true,
      }).shouldRollback,
    ).toBe(true);

    expect(
      evaluateMonotonicRemediation({
        remediationExitCode: 0,
        timedOut: false,
        baselinePassedCount: 33,
        postPassedCount: 37,
        snapshotTaken: true,
      }).shouldRollback,
    ).toBe(false);
  });
});
