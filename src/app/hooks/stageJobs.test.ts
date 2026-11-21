// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../features/sessions/model/session";
import type { ProvenResearch } from "../../features/memory/model/proxyResearch";

vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));

const { newSession } = await import("../../features/sessions/model/session");
const { runStageJob, researchAnswer, withStageMessage } = await import("./stageJobs");

/*
 * PLANNING AND RESEARCH RUN NO AGENT TURN (the owner, 2026-11-21: "each stage does exactly its job and stops"): the PRD
 * is the proxy's belief conversation, Research is the proxy's research with proof. Each case names what breaks it.
 */
const proven = (findings = 1, filed = 1): ProvenResearch => ({
  markdown: "## Research: does it stream?\n### 1. Streaming works (one source)\n- [official] T (docs.example.com, 2026-05) https://docs.example.com/a\n  > \"The library streams.\"\n",
  report: {
    question: "does it stream?",
    findings: Array.from({ length: findings }, () => ({
      claim: "Streaming works",
      sources: [{ url: "https://docs.example.com/a", host: "docs.example.com", title: "T", tier: "official", published: "2026-05", quote: "The library streams." }],
      corroborated: false,
      conflict: "",
      score: 70,
    })),
    gaps: [],
    dropped_sources: 0,
    generated_at: 1,
  },
  filed,
});

function harness(session: Session = newSession("claude", "/repo")) {
  const sessions = { current: [session] as Session[] };
  const setSessions = (next: Session[] | ((prev: Session[]) => Session[])) => {
    sessions.current = typeof next === "function" ? next(sessions.current) : next;
  };
  const logged: { event: string; detail: string }[] = [];
  const log = (event: string, detail: string) => logged.push({ event, detail });
  return { sessions, setSessions, logged, log, id: session.id };
}

const texts = (session: Session) => session.blocks.map((b) => `${b.role}:${b.text}`);

describe("the Planning stage", () => {
  // Fails if Planning does not send the proxy the research-first PRD message for this project, as the belief conversation.
  it("posts the PRD message to the proxy for the session's project and stops", async () => {
    const h = harness();
    const post = vi.fn().mockResolvedValue(undefined);
    const research = vi.fn();
    await runStageJob("planning", { sessionId: h.id, project: "/repo", text: "an invoicing app" }, { setSessions: h.setSessions, post, research, log: h.log });
    expect(post).toHaveBeenCalledTimes(1);
    const [message, project, kind] = post.mock.calls[0]!;
    expect(String(message).toLowerCase()).toContain("research first");
    expect(message).toContain("an invoicing app");
    expect(project).toBe("/repo");
    expect(kind).toBe("prd");
    // Exactly its job: no research call of its own, and no agent turn (the session is never marked busy).
    expect(research).not.toHaveBeenCalled();
    const session = h.sessions.current[0]!;
    expect(session.busy).not.toBe(true);
    expect(texts(session).join("\n")).toContain("Nothing was built and no agent was started");
    expect(h.logged.map((l) => l.detail)).toEqual([
      `session=${h.id} stage=planning start`,
      `session=${h.id} stage=planning done`,
    ]);
  });

  // Fails if a proxy that cannot be reached is swallowed instead of said in plain words and logged.
  it("says a failure in plain words and logs it", async () => {
    const h = harness();
    const post = vi.fn().mockRejectedValue(new Error("the memory engine answered 404: the proxy does not watch that project"));
    await runStageJob("planning", { sessionId: h.id, project: "/repo", text: "x" }, { setSessions: h.setSessions, post, log: h.log });
    const session = h.sessions.current[0]!;
    const error = session.blocks.find((b) => b.notice === "error");
    expect(error?.text).toContain("Planning (PRD) could not run: the memory engine answered 404");
    expect(h.logged.at(-1)!.detail).toContain("stage=planning error=the memory engine answered 404");
  });
});

describe("the Research stage", () => {
  // Fails if Research does not ask the proxy's one research path for the session's project, or drops the proof from the answer.
  it("asks the proxy to research, shows the findings with their proof and where they were filed, and stops", async () => {
    const h = harness();
    const research = vi.fn().mockResolvedValue(proven(2, 2));
    const post = vi.fn();
    await runStageJob("research", { sessionId: h.id, project: "/repo", text: "  does it stream?  " }, { setSessions: h.setSessions, post, research, log: h.log });
    expect(research).toHaveBeenCalledWith("/repo", "does it stream?");
    expect(post).not.toHaveBeenCalled();
    const session = h.sessions.current[0]!;
    const answer = session.blocks.filter((b) => b.role === "assistant").map((b) => b.text).join("\n");
    expect(answer).toContain("https://docs.example.com/a");
    expect(answer).toContain("The library streams.");
    expect(answer).toContain("Filed in the project's memory: 2 findings");
    expect(session.busy).not.toBe(true);
  });

  // Fails if a research that proved nothing is presented as an answer, or claims to have filed something.
  it("says when nothing could be proven and files nothing", () => {
    const text = researchAnswer({ ...proven(0, 0), markdown: "## Research: q\nNo claim could be proven with a source and a quote.\n" });
    expect(text).toContain("Nothing could be proven with a source and a quote");
    expect(text).not.toContain("Filed in the project's memory");
  });

  // Fails if a researcher that could not run is silent: the transcript says why and the log has the line.
  it("says a failure and logs it", async () => {
    const h = harness();
    const research = vi.fn().mockRejectedValue(new Error("the research agent could not run: no CLI"));
    await runStageJob("research", { sessionId: h.id, project: "/repo", text: "q" }, { setSessions: h.setSessions, research, log: h.log });
    expect(h.sessions.current[0]!.blocks.some((b) => b.notice === "error" && b.text.includes("Research could not run: the research agent could not run"))).toBe(true);
    expect(h.logged.at(-1)!.detail).toContain("stage=research error=the research agent could not run: no CLI");
  });
});

describe("the owner's message", () => {
  // Fails if the stage message is not shown as an Orchestrator message, or marks the session busy with no agent running.
  it("is added as an Orchestrator message without marking the session busy", () => {
    const next = withStageMessage(newSession("claude", "/repo"), "hello");
    const user = next.blocks.find((b) => b.role === "user")!;
    expect(user.text).toBe("hello");
    expect(user.intent).toBe("orchestrate");
    expect(next.busy).not.toBe(true);
  });
});
