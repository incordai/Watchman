import { describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import type { UserQuestion } from "../../sessions/model/userQuestion";
import { applyBarAnswer, barAsks, minibarStatus } from "./useMinimizeToBar";

const session = (patch: Partial<Session> = {}): Session => ({ ...newSession("claude", "/work/a"), ...patch });

const question = (patch: Partial<UserQuestion> = {}): UserQuestion => ({
  id: "q1",
  prompt: "Which branch?",
  multiSelect: false,
  allowCustom: true,
  options: [
    { id: "main", label: "main" },
    { id: "dev", label: "dev", description: "The work branch" },
    { id: "other", label: "Other" },
  ],
  ...patch,
});

const waitingApproval = () =>
  session({
    blocks: [
      { id: "a", role: "tool", text: "npm test -- --run", tool: { title: "Run tests", detail: "npm test -- --run" }, approval: { requestId: 1 } },
    ],
  });

const handlers = () => ({ onApproval: vi.fn(), onQuestionReply: vi.fn() });

describe("the floating bar's status", () => {
  it("counts the sessions with a turn running", () => {
    expect(minibarStatus([session({ busy: true }), session({ busy: true }), session()]).working).toBe(2);
    expect(minibarStatus([session()]).working).toBe(0);
  });

  it("raises its dot while an approval or a question waits on the owner, and lowers it once answered", () => {
    const waiting = session({ blocks: [{ id: "a", role: "tool", text: "Run npm test", approval: { requestId: 1 } }] });
    expect(minibarStatus([waiting]).attention).toBe(true);
    const answered = { ...waiting, blocks: [{ ...waiting.blocks[0]!, approval: { requestId: 1, decided: "allow" as const } }] };
    expect(minibarStatus([answered]).attention).toBe(false);
    expect(minibarStatus([session({ pendingQuestion: { requestId: 2, questions: [] } })]).attention).toBe(true);
  });
});

describe("what pops up above the bar from the sessions", () => {
  it("shows an approval with the tool and its command", () => {
    const [ask] = barAsks([waitingApproval()]);
    expect(ask).toMatchObject({ kind: "approval", requestId: 1, text: "Run tests", detail: "npm test -- --run" });
  });

  it("offers a single-choice question's options in one tap, leaving out its free-text Other", () => {
    const [ask] = barAsks([session({ pendingQuestion: { requestId: 7, questions: [question()] } })]);
    expect(ask).toMatchObject({ kind: "question", requestId: 7, text: "Which branch?" });
    expect(ask?.options?.map((option) => option.id)).toEqual(["main", "dev"]);
  });

  it("sends a multi-choice or several-part question to Watchman instead", () => {
    const multi = barAsks([session({ pendingQuestion: { requestId: 7, questions: [question({ multiSelect: true })] } })]);
    expect(multi[0]?.options).toBeUndefined();
    const several = barAsks([session({ pendingQuestion: { requestId: 7, questions: [question(), question({ id: "q2" })] } })]);
    expect(several[0]?.options).toBeUndefined();
  });
});

describe("the bar's answers, applied by the workspace", () => {
  it("allows or denies an approval that is still open", () => {
    const waiting = waitingApproval();
    const h = handlers();
    expect(applyBarAnswer({ kind: "approval", sessionId: waiting.id, requestId: 1, decision: "allow" }, [waiting], h)).toBe(true);
    expect(h.onApproval).toHaveBeenCalledWith(waiting.id, 1, "allow");
  });

  it("turns down an approval already decided, another request, or an unknown session", () => {
    const waiting = waitingApproval();
    const decided = { ...waiting, blocks: [{ ...waiting.blocks[0]!, approval: { requestId: 1, decided: "deny" as const } }] };
    const h = handlers();
    expect(applyBarAnswer({ kind: "approval", sessionId: decided.id, requestId: 1, decision: "allow" }, [decided], h)).toBe(false);
    expect(applyBarAnswer({ kind: "approval", sessionId: waiting.id, requestId: 2, decision: "allow" }, [waiting], h)).toBe(false);
    expect(applyBarAnswer({ kind: "approval", sessionId: "nobody", requestId: 1, decision: "allow" }, [waiting], h)).toBe(false);
    expect(h.onApproval).not.toHaveBeenCalled();
  });

  it("answers a question with the tapped option, and only with one of its own", () => {
    const asking = session({ pendingQuestion: { requestId: 7, questions: [question()] } });
    const h = handlers();
    expect(applyBarAnswer({ kind: "question", sessionId: asking.id, requestId: 7, optionId: "dev" }, [asking], h)).toBe(true);
    expect(h.onQuestionReply).toHaveBeenCalledWith(asking.id, 7, { kind: "answered", answers: { q1: ["dev"] } });
    expect(applyBarAnswer({ kind: "question", sessionId: asking.id, requestId: 7, optionId: "made-up" }, [asking], h)).toBe(false);
    expect(applyBarAnswer({ kind: "question", sessionId: asking.id, requestId: 6, optionId: "dev" }, [asking], h)).toBe(false);
    expect(h.onQuestionReply).toHaveBeenCalledTimes(1);
  });
});
