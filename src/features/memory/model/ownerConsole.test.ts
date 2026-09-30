import { describe, expect, it } from "vitest";
import { parseCard, parseFeed, parseFindings, projectMatches } from "./ownerConsole";

describe("projectMatches", () => {
  it("matches a path, its name, or a shared last segment", () => {
    expect(projectMatches("D:/Projects/app", "d:\\projects\\app")).toBe(true);
    expect(projectMatches("app", "D:/Projects/app")).toBe(true);
    expect(projectMatches("C:/Old/app", "D:/New/app")).toBe(true);
  });

  it("keeps other projects and unassigned rows out", () => {
    expect(projectMatches("D:/Projects/app", "D:/Projects/site")).toBe(false);
    expect(projectMatches("app", "")).toBe(false);
    expect(projectMatches("", "anything")).toBe(true);
  });
});

describe("owner console shapes", () => {
  it("reads a feed post", () => {
    const [post] = parseFeed({
      posts: [{ id: "p1", at: 5, by: "proxy", kind: "status", project: "app", text: "Done.", reply_to: "a1" }],
    });
    expect(post).toEqual({ id: "p1", at: 5, by: "proxy", kind: "status", project: "app", text: "Done.", replyTo: "a1" });
  });

  it("reads a decision card", () => {
    const card = parseCard({
      token: "t", title: "Run", detail: "cargo test", severity: 3, source: "forward", project: "app",
      created_at: 9, pin_required: true, proxy_reviewed: true, proxy_note: "Escalated", round: 1,
    });
    expect(card).toMatchObject({ token: "t", severity: 3, pinRequired: true, proxyReviewed: true, round: 1 });
  });

  it("reads a finding with its rounds", () => {
    const [finding] = parseFindings({
      findings: [{
        id: "f1", file: "src/a.rs", symbol: "run", category: "bug", severity: 4, status: "disputed",
        rounds: [{ author: "auditor", text: "Off by one", at: 1 }, { author: "coder", text: "Intended", at: 2 }],
        updated_at: 2,
      }],
    });
    expect(finding.rounds.map((r) => r.author)).toEqual(["auditor", "coder"]);
    expect(finding.status).toBe("disputed");
  });
});
