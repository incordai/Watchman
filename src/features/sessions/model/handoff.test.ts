// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import * as handoff from "./handoff";
import {
  appendPreparingHandoff,
  appendReadyHandoff,
  buildHandoffComposerCard,
  completeHandoff,
  consumeHandoff,
  handoffTurnCard,
  hasSessionEdits,
  pendingHandoff,
  planComposerSwitch,
  sessionChildHarnesses,
  sessionThroughTurn,
  shouldAskOutgoingAgent,
  userMessagesAfterHandoff,
  withOrchestratorClosed,
} from "./handoff";
import { newSession, type Block, type Session } from "./session";

function sessionWith(
  blocks: Block[],
  extra?: Partial<Session>,
): Session {
  return {
    ...newSession("cursor", "/tmp/project"),
    blocks,
    ...extra,
  };
}

describe("planComposerSwitch", () => {
  it("only updates the composer on an empty session", () => {
    expect(planComposerSwitch(newSession("cursor", "/tmp"), "claude")).toEqual({
      kind: "empty",
      forget: "cursor",
    });
  });

  it("arms a handoff for later instead of running it on picker change", () => {
    const session = sessionWith(
      [{ id: "u1", role: "user", text: "hey" }],
      { providerSessionId: "acp-1" },
    );
    expect(planComposerSwitch(session, "fx")).toEqual({
      kind: "arm",
      pending: {
        from: "cursor",
        fromModel: session.model,
        fromSettings: session.modelSettings,
        fromProviderSessionId: "acp-1",
      },
    });
  });

  it("keeps the original provider when retargeting before send", () => {
    const session = sessionWith([{ id: "u1", role: "user", text: "hey" }], {
      harness: "fx",
      pendingSwitch: {
        from: "cursor",
        fromModel: "cursor:composer-2",
        fromSettings: {},
        fromProviderSessionId: "acp-1",
      },
    });
    const plan = planComposerSwitch(session, "claude");
    expect(plan).toMatchObject({
      kind: "arm",
      pending: { from: "cursor", fromProviderSessionId: "acp-1" },
    });
  });

  it("reverts to the original provider if the user switches back", () => {
    const session = sessionWith([{ id: "u1", role: "user", text: "hey" }], {
      harness: "fx",
      pendingSwitch: {
        from: "cursor",
        fromModel: "cursor:composer-2",
        fromSettings: {},
        fromProviderSessionId: "acp-1",
      },
    });
    expect(planComposerSwitch(session, "cursor")).toEqual({
      kind: "revert",
      restoreProviderSessionId: "acp-1",
    });
  });
});

describe("asking the outgoing agent", () => {
  it("does not treat a greeting-only chat as having session edits", () => {
    const session = sessionWith([
      { id: "u1", role: "user", text: "hey" },
      { id: "a1", role: "assistant", text: "hello" },
      {
        id: "t1",
        role: "tool",
        text: "Read src/App.tsx",
        tool: {
          title: "Read src/App.tsx",
          kind: "read",
          preview: { kind: "read", path: "/tmp/project/src/App.tsx" },
        },
      },
    ]);
    expect(hasSessionEdits(session)).toBe(false);
    // SPEC CHANGED (the owner, 2026-11-25: a handoff whenever the agent worked, edits or not): an answered message is
    // enough for the outgoing agent to write what the next one must know.
    const switching = {
      ...session,
      pendingSwitch: {
        from: "cursor" as const,
        fromModel: session.model,
        fromSettings: {},
        fromProviderSessionId: "acp-1",
      },
    };
    expect(shouldAskOutgoingAgent(switching)).toBe(true);
    // Nothing answered yet: nothing to hand over.
    expect(shouldAskOutgoingAgent({ ...switching, blocks: [{ id: "u1", role: "user", text: "hey" }] })).toBe(false);
    // No live thread to ask.
    expect(shouldAskOutgoingAgent({ ...switching, pendingSwitch: { ...switching.pendingSwitch, fromProviderSessionId: undefined } })).toBe(false);
  });
});

// The owner, 2026-11-25: closing the Orchestrator makes the chat a normal agent's, so a chat that ran as the
// Orchestrator hands off and starts fresh on the same agent; any other chat is left as it is.
describe("closing the Orchestrator", () => {
  const ran: Block[] = [
    { id: "u1", role: "user", text: "build the site", intent: "orchestrate" },
    { id: "a1", role: "assistant", text: "here is the plan" },
  ];

  it("arms a fresh thread on the same agent, after the lead writes its handoff", () => {
    const session = sessionWith(ran, { providerSessionId: "lead-1", model: "cursor:composer-2" });
    const closed = withOrchestratorClosed(session);
    expect(closed.providerSessionId).toBeUndefined();
    expect(closed.pendingSwitch).toMatchObject({ from: "cursor", fromModel: "cursor:composer-2", fromProviderSessionId: "lead-1" });
    expect(closed.pendingSwitch?.skipOutgoingRecap).toBeUndefined();
    expect(shouldAskOutgoingAgent(closed)).toBe(true);
  });

  it("leaves a chat that never ran as the Orchestrator, or has no thread, as it is", () => {
    const plain = sessionWith([{ id: "u1", role: "user", text: "hi" }, { id: "a1", role: "assistant", text: "hello" }], {
      providerSessionId: "t-1",
    });
    expect(withOrchestratorClosed(plain)).toBe(plain);
    const noThread = sessionWith(ran);
    expect(withOrchestratorClosed(noThread)).toBe(noThread);
  });
});

describe("handoff block lifecycle", () => {
  it("keeps the memory handoff pending until the incoming harness accepts a turn", () => {
    let session = appendPreparingHandoff(
      sessionWith([{ id: "u1", role: "user", text: "go" }]),
      "cursor",
      "claude",
    );
    session = completeHandoff(session);
    expect(pendingHandoff(session)).toEqual({ from: "cursor", to: "claude" });
    session = consumeHandoff(session);
    expect(pendingHandoff(session)).toBeNull();
  });

  it("writes no brief of Watchman's own into the divider (the owner, 2026-10-24: ONE system)", () => {
    // The handoff's words live in memory (`memoryHandoff.ts`); the divider
    // keeps only who handed to whom. Fails if a transcript recap comes back.
    const session = completeHandoff(
      appendPreparingHandoff(
        sessionWith([
          { id: "u1", role: "user", text: "add dark mode" },
          { id: "a1", role: "assistant", text: "Shipped tokens in src/index.css" },
        ]),
        "cursor",
        "claude",
      ),
    );
    const divider = session.blocks.at(-1)!;
    expect(divider.text).toBe("");
    expect(JSON.stringify(divider)).not.toMatch(/dark mode|Shipped tokens/);
    for (const removed of ["buildDeterministicHandoff", "chooseHandoffBrief", "wrapHandoffPrompt", "buildOutgoingHandoffPrompt"]) {
      expect(handoff).not.toHaveProperty(removed);
    }
  });

  it("keeps a ready divider pending, with its plain note, so a failed first turn reads memory again", () => {
    const session = appendReadyHandoff(
      sessionWith([{ id: "u1", role: "user", text: "go" }]),
      "cursor",
      "fx",
      "The previous working copy was deleted.",
    );
    expect(pendingHandoff(session)).toEqual({
      from: "cursor",
      to: "fx",
      note: "The previous working copy was deleted.",
    });
    const afterFailedSend = {
      ...session,
      blocks: [
        ...session.blocks,
        { id: "u2", role: "user", text: "hey what is this" },
        { id: "e1", role: "system", text: "fx did not start. fx exited" },
      ],
    };
    expect(pendingHandoff(afterFailedSend)?.from).toBe("cursor");
    expect(userMessagesAfterHandoff(afterFailedSend)).toEqual([
      "hey what is this",
    ]);
  });

  it("tracks the outgoing child while a switch is armed or preparing", () => {
    const armed = sessionWith([{ id: "u1", role: "user", text: "go" }], {
      harness: "claude",
      pendingSwitch: {
        from: "cursor",
        fromModel: "cursor:composer-2",
        fromSettings: {},
      },
    });
    expect(sessionChildHarnesses(armed).sort()).toEqual(["claude", "cursor"]);

    const preparing = {
      ...appendPreparingHandoff(
        sessionWith([{ id: "u1", role: "user", text: "go" }]),
        "cursor",
        "claude",
      ),
      harness: "claude" as const,
    };
    expect(sessionChildHarnesses(preparing).sort()).toEqual([
      "claude",
      "cursor",
    ]);
  });
});

describe("sessionThroughTurn", () => {
  it("keeps blocks through the chosen turn and drops later ones", () => {
    const first: Block[] = [
      { id: "u1", role: "user", text: "go" },
      { id: "a1", role: "assistant", text: "working" },
    ];
    const later: Block[] = [{ id: "u2", role: "user", text: "keep going" }];
    const session = sessionWith([...first, ...later]);
    expect(sessionThroughTurn(session, first).blocks).toEqual(first);
  });

  it("returns the session when the turn is not in the transcript", () => {
    const session = sessionWith([{ id: "u1", role: "user", text: "go" }]);
    expect(
      sessionThroughTurn(session, [{ id: "missing", role: "user", text: "go" }])
        .blocks,
    ).toEqual(session.blocks);
  });
});

describe("handoff composer card", () => {
  it("keeps a short request and the file count for the chip, and no brief", () => {
    expect(
      buildHandoffComposerCard({
        from: "claude",
        to: "codex",
        userRequest: "  fix the footer\nplease  ",
        files: ["a.ts", "b.ts"],
      }),
    ).toEqual({
      from: "claude",
      to: "codex",
      request: "fix the footer please",
      files: 2,
    });
  });

  it("drops empty request and file fields on the transcript card", () => {
    expect(
      handoffTurnCard(
        buildHandoffComposerCard({
          from: "cursor",
          to: "pi",
          userRequest: "   ",
          files: [],
        }),
      ),
    ).toEqual({ from: "cursor", to: "pi", kind: "handoff" });
  });
});

// The owner, 2026-10-25: a new model in the same agent does not re-read the
// whole chat. Above MODEL_SWITCH_CARRY_TOKENS the old model compacts it, or,
// where the agent cannot compact, hands off to memory; below, it just switches.
describe("modelSwitchCarry", () => {
  const big = sessionWith([], {
    harness: "claude",
    model: "claude:opus",
    providerSessionId: "conv-1",
    context: { used: 80_176, window: 1_000_000 },
  });

  it("compacts a large chat with the old model when the agent can compact", () => {
    expect(handoff.modelSwitchCarry(big, "claude", "claude:sonnet-5", true)).toBe("compact");
  });

  it("hands off to memory instead when the agent cannot compact", () => {
    expect(handoff.modelSwitchCarry(big, "claude", "claude:sonnet-5", false)).toBe("handoff");
  });

  it("just switches a small chat, the same model, another agent, or a chat not begun", () => {
    const small = { ...big, context: { used: handoff.MODEL_SWITCH_CARRY_TOKENS } };
    expect(handoff.modelSwitchCarry(small, "claude", "claude:sonnet-5", true)).toBe("none");
    expect(handoff.modelSwitchCarry(big, "claude", "claude:opus", true)).toBe("none");
    expect(handoff.modelSwitchCarry(big, "codex", "codex:gpt-5.6-terra", true)).toBe("none");
    expect(handoff.modelSwitchCarry({ ...big, providerSessionId: undefined }, "claude", "claude:sonnet-5", true)).toBe("none");
  });

  it("just switches at 57k, as on the Mac: 60k, not 20k, is where carrying starts (the owner, 2026-11-11)", () => {
    expect(handoff.MODEL_SWITCH_CARRY_TOKENS).toBe(60_000);
    const mac = { ...big, context: { used: 56_822, window: 1_000_000 } };
    expect(handoff.modelSwitchCarry(mac, "claude", "claude:sonnet-5", true)).toBe("none");
  });

  // What App.tsx onModelChange runs.
  it("runs the compaction or the handoff it decided, and logs the change either way", () => {
    const run = () => ({ compact: vi.fn(), handoff: vi.fn(), log: vi.fn() });

    const compacting = run();
    expect(handoff.carryChatAcrossModelChange(big, "claude", "claude:sonnet-5", true, compacting)).toBe("compact");
    expect(compacting.compact).toHaveBeenCalledWith(big.id);
    expect(compacting.handoff).not.toHaveBeenCalled();
    expect(compacting.log.mock.calls[0][1]).toContain("claude:claude:opus -> claude:claude:sonnet-5 carry=compact used=80176");

    const handing = run();
    handoff.carryChatAcrossModelChange(big, "claude", "claude:sonnet-5", false, handing);
    expect(handing.handoff).toHaveBeenCalledWith(big.id);
    expect(handing.compact).not.toHaveBeenCalled();

    const small = run();
    handoff.carryChatAcrossModelChange({ ...big, context: { used: 5_000 } }, "claude", "claude:sonnet-5", true, small);
    expect(small.compact).not.toHaveBeenCalled();
    expect(small.handoff).not.toHaveBeenCalled();
    expect(small.log).toHaveBeenCalledTimes(1);
  });
});
