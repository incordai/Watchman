// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  ALTERNATE_SEND_COMMAND,
  composerFollowUp,
  followUpBehaviorFor,
  isAlternateSend,
  preferredFollowUp,
} from "./followUpSend";
import { saveKeybindingOverride } from "../../settings/model/settings";

const enter = { key: "Enter", code: "Enter", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

beforeEach(() => localStorage.clear());

describe("followUpSend", () => {
  it("the alternate send flips the Settings choice (auto flips to explicit steer)", () => {
    expect(preferredFollowUp(false, "auto")).toBe("auto");
    expect(preferredFollowUp(true, "auto")).toBe("steer");
    expect(preferredFollowUp(false, "steer")).toBe("steer");
    expect(preferredFollowUp(true, "steer")).toBe("queue");
    expect(preferredFollowUp(true, "queue")).toBe("steer");
  });

  it("mode turns and a worktree in the making always queue; background work steers", () => {
    expect(followUpBehaviorFor({ requested: "steer", modeTurn: true })).toBe("queue");
    expect(followUpBehaviorFor({ requested: "steer", modeTurn: false, worktreePreparing: true })).toBe("queue");
    expect(followUpBehaviorFor({ requested: "queue", modeTurn: false, backgroundWork: true })).toBe("steer");
    expect(followUpBehaviorFor({ requested: "queue", modeTurn: false })).toBe("queue");
  });

  it("queues a message sent while Watchman compacts, never steering it into the hidden handoff turn", () => {
    // The Mac, 2026-11-11: steered into the handoff turn, the owner's message was answered out of
    // sight for minutes while the screen still said "Compacting context…".
    expect(followUpBehaviorFor({ requested: "steer", modeTurn: false, compacting: true })).toBe("queue");
    expect(followUpBehaviorFor({ requested: "steer", modeTurn: false, compacting: true, backgroundWork: true })).toBe("queue");
    expect(followUpBehaviorFor({ requested: "steer", modeTurn: false, compacting: false })).toBe("steer");
  });

  // SPEC CHANGED (the owner, 2026-11-26): agy refused chat sent in the middle of its work ("cannot take a follow-up
  // mid-turn"), which breaks orchestration. An agent that cannot be steered now has every mid-turn message queued and
  // sent as its turn ends, and the button says Queue, not nothing.
  it("labels nothing while idle, and Queue (never Steer) for an agent that cannot steer", () => {
    const base = { steerable: true, alternate: false, modeTurn: false, preference: "steer" as const };
    expect(composerFollowUp({ ...base, busy: false })).toBeNull();
    expect(composerFollowUp({ ...base, busy: true })).toBe("steer");
    expect(composerFollowUp({ ...base, busy: true, alternate: true })).toBe("queue");
    expect(composerFollowUp({ ...base, busy: true, steerable: false })).toBe("queue");
    expect(composerFollowUp({ ...base, busy: true, modeTurn: true, alternate: true })).toBe("queue");
  });

  it("queues every mid-turn message to an agent that cannot be steered, even with only background work left", () => {
    expect(followUpBehaviorFor({ requested: "steer", modeTurn: false, steerable: false })).toBe("queue");
    expect(followUpBehaviorFor({ requested: "steer", modeTurn: false, steerable: false, backgroundWork: true })).toBe("queue");
    expect(followUpBehaviorFor({ requested: "steer", modeTurn: false, steerable: true })).toBe("steer");
  });

  it("Ctrl+Enter is the alternate send off macOS, Cmd+Enter on it", () => {
    expect(isAlternateSend({ ...enter, ctrlKey: true }, false)).toBe(true);
    expect(isAlternateSend({ ...enter, metaKey: true }, false)).toBe(false);
    expect(isAlternateSend({ ...enter, metaKey: true }, true)).toBe(true);
    expect(isAlternateSend({ ...enter, ctrlKey: true }, true)).toBe(false);
    expect(isAlternateSend(enter, false)).toBe(false);
    expect(isAlternateSend({ ...enter, ctrlKey: true, shiftKey: true }, false)).toBe(false);
  });

  it("the owner can turn the alternate send off in Keyboard settings, while Ctrl+M always steers", () => {
    saveKeybindingOverride(ALTERNATE_SEND_COMMAND, { disabled: true });
    expect(isAlternateSend({ ...enter, ctrlKey: true }, false)).toBe(false);
    expect(
      isAlternateSend(
        { key: "m", code: "KeyM", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        false,
      ),
    ).toBe(true);
  });
});
