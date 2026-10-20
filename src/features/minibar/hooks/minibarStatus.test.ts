import { describe, expect, it } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import { minibarStatus } from "./useMinimizeToBar";

const session = (patch: Partial<Session> = {}): Session => ({ ...newSession("claude", "/work/a"), ...patch });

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
