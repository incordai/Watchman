// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Pre-Remediation Snapshot & Monotonic Rollback Guard (W5 + W15).
 *
 * Ensures Watchman NEVER leaves a workspace worse off after a remediation turn:
 * 1. Classifies whether a workspace contains stateful live services or large binary
 *    artifacts (`.qcow2`, `.pt`, `.bin`, `.sqlite`) so snapshots stay code-only and safe.
 * 2. Decides monotonically whether to ACCEPT a remediation result or ROLL BACK to
 *    the pre-remediation checkpoint (on timeout, non-zero exit, or regression of
 *    previously passing checks).
 * 3. Emits real snapshot / rollback events into Watchman's embedded Inmetric engine.
 */

import { recordInmetricEvent } from "../../insights/model/inmetricClient";

export const LARGE_ARTIFACT_EXTENSIONS = [
  ".qcow2",
  ".vmdk",
  ".vdi",
  ".pt",
  ".pth",
  ".ckpt",
  ".safetensors",
  ".bin",
  ".sqlite",
  ".sqlite3",
  ".db",
  ".rdb",
] as const;

export type SnapshotStrategy = "git_checkpoint" | "code_only_tar" | "read_only_stateful";

export interface WorkspaceSnapshotPlan {
  strategy: SnapshotStrategy;
  excludedPatterns: string[];
  reason: string;
}

/** Chooses a safe pre-remediation snapshot strategy (W15). */
export function planRemediationSnapshot(opts: {
  hasGitRepo: boolean;
  hasLiveServiceSidecars: boolean;
  hasLargeBinaryArtifacts: boolean;
}): WorkspaceSnapshotPlan {
  if (opts.hasLiveServiceSidecars) {
    return {
      strategy: "read_only_stateful",
      excludedPatterns: [...LARGE_ARTIFACT_EXTENSIONS],
      reason: "Live database/service sidecars detected; avoid destructive filesystem rollbacks and keep diffs code-only.",
    };
  }
  if (opts.hasGitRepo) {
    return {
      strategy: "git_checkpoint",
      excludedPatterns: opts.hasLargeBinaryArtifacts ? [...LARGE_ARTIFACT_EXTENSIONS] : [],
      reason: "Git repository available; lightweight checkpoint commit/stash-tree ref preserves clean Phase 1 state.",
    };
  }
  return {
    strategy: "code_only_tar",
    excludedPatterns: ["node_modules", ".git", ".next", "target", ...LARGE_ARTIFACT_EXTENSIONS],
    reason: "Non-git workspace; code-only tarball snapshot excludes heavy binary/VM artifacts.",
  };
}

export interface RemediationOutcomeInput {
  remediationExitCode: number;
  timedOut: boolean;
  baselinePassedCount: number;
  postPassedCount: number;
  snapshotTaken: boolean;
}

export interface MonotonicDecision {
  shouldRollback: boolean;
  reason: string;
}

/** Monotonic Rollback Gate (W5): never accept a remediation that timed out, failed, or regressed passing checks. */
export function evaluateMonotonicRemediation(input: RemediationOutcomeInput): MonotonicDecision {
  if (!input.snapshotTaken) {
    return { shouldRollback: false, reason: "No pre-remediation snapshot available." };
  }
  if (input.timedOut) {
    return { shouldRollback: true, reason: "Remediation timed out before completing verification; restoring Phase 1 snapshot." };
  }
  if (input.remediationExitCode !== 0) {
    return {
      shouldRollback: true,
      reason: `Remediation exited with code ${input.remediationExitCode}; restoring Phase 1 snapshot.`,
    };
  }
  if (input.postPassedCount < input.baselinePassedCount) {
    return {
      shouldRollback: true,
      reason: `Regression detected (${input.postPassedCount} < ${input.baselinePassedCount} passing checks); restoring Phase 1 snapshot.`,
    };
  }
  return { shouldRollback: false, reason: "Remediation completed cleanly with zero regressions." };
}

/** Emits snapshot/rollback outcomes into Inmetric so Watchman Insights tracks remediation safety live. */
export async function recordRemediationGuardOutcome(snapshotTaken: boolean, rolledBack: boolean): Promise<void> {
  if (snapshotTaken) {
    await recordInmetricEvent({ kind: "orchestration_event", event_kind: "snapshot" });
  }
  if (rolledBack) {
    await recordInmetricEvent({ kind: "orchestration_event", event_kind: "rollback" });
    await recordInmetricEvent({ kind: "task_outcome", status: "rolled_back" });
  }
}
