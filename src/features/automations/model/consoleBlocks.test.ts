import { describe, expect, it } from "vitest";
import { auditTranscript, openQuestion, proxyTranscript } from "./consoleBlocks";

const post = (id: string, at: number, by: string, kind: string, replyTo = "") => ({
  id, at, by, kind, project: "app", text: `${kind} ${id}`, replyTo,
});

describe("proxy transcript", () => {
  it("puts the owner, the proxy and waiting cards in time order", () => {
    const { blocks, actions } = proxyTranscript(
      [post("a", 1, "owner", "prd"), post("b", 3, "proxy", "status", "a")],
      [{
        token: "tok", title: "Run tests", detail: "cargo test", severity: 3, source: "forward",
        project: "app", createdAt: 2, pinRequired: false, proxyReviewed: true, proxyNote: "", round: 0,
      }],
    );
    expect(blocks.map((b) => b.role)).toEqual(["user", "tool", "assistant"]);
    expect(blocks[1].approval?.requestId).toBe(1);
    expect(actions.get(1)).toBe("tok");
  });

  it("finds the proxy's question still waiting for the owner", () => {
    const answered = [post("q1", 1, "proxy", "question"), post("r", 2, "owner", "prd", "q1")];
    expect(openQuestion(answered)).toBeNull();
    expect(openQuestion([...answered, post("q2", 3, "proxy", "question")])?.id).toBe("q2");
  });
});

describe("audit transcript", () => {
  it("shows the rounds and asks only on open findings", () => {
    const finding = (id: string, status: string) => ({
      id, file: "src/a.rs", symbol: "run", category: "bug", severity: 4, status, updatedAt: 1,
      rounds: [{ author: "auditor", text: "Off by one", at: 1 }, { author: "coder", text: "Agreed", at: 2 }],
    });
    const { blocks, actions } = auditTranscript([finding("f1", "approved"), finding("f2", "resolved")]);
    expect(blocks.filter((b) => b.approval).length).toBe(1);
    expect([...actions.values()]).toEqual(["f1"]);
    expect(blocks.some((b) => b.text.startsWith("**Fixer:**"))).toBe(true);
  });
});
