import { describe, expect, it, vi } from "vitest";
import {
  completeOrchestrationProposal,
  completeOrRepairOrchestrationProposal,
  orchestrationRepairPrompt,
  orchestrationPlanningPrompt,
  proposalBlock,
  formatEstimate,
  MILESTONE_PARTS_RULE,
  MODULE_RULE,
  planEstimate,
  TALK_MORE_PROMPT,
  researchMoreNote,
  replacedByResearch,
  rolesRule,
  validateOrchestrationSettings,
  validateProposedTasks,
  type OrchestrationProposal,
} from "./orchestrationPlan";

// Gap 6 of orchestration-check.md: never more than 3 workers (the engine's sub-agent maximum), and
// never more than the owner's limit the card carries.
describe("the card's worker settings", () => {
  const choices = [{ harness: "codex", model: "codex:test", name: "Worker" }];
  it("takes 1 to 3 workers, and no more than the owner's limit", () => {
    expect(validateOrchestrationSettings({ maxWorkers: 3, choices }).maxWorkers).toBe(3);
    expect(() => validateOrchestrationSettings({ maxWorkers: 4, choices })).toThrow(/1 to 3/);
    expect(validateOrchestrationSettings({ maxWorkers: 2, workerLimit: 2, choices })).toMatchObject({ maxWorkers: 2, workerLimit: 2 });
    expect(() => validateOrchestrationSettings({ maxWorkers: 3, workerLimit: 2, choices })).toThrow(/1 to 2/);
    expect(() => validateOrchestrationSettings({ maxWorkers: 1, workerLimit: 5, choices })).toThrow(/limit/);
  });
});

// Modules (the owner, 2026-11-17, docs/Watchman Orchestrator design, questions 2, 5 and 7): each task of a new plan says
// how it is tested on its own and may say its model-use estimate; the card shows both before Go.
describe("a plan's modules carry their test and estimate", () => {
  const choices = [{ harness: "codex", model: "codex:test", name: "Worker" }];
  const settings = validateOrchestrationSettings({ maxWorkers: 2, choices });
  const module = { id: "auth", title: "Auth pages", prompt: "Build them", harness: "codex", model: "codex:test", files: ["src/auth"], dependsOn: [] };

  it("refuses a new plan's module that says no test, and says how to fix it", () => {
    expect(() => validateProposedTasks([module], settings, undefined, true)).toThrow(/a test for assignment 1 \(auth\).*split differently/);
    // A card from before (an edit, a restored card) is read as it is.
    expect(validateProposedTasks([module], settings)[0].test).toBeUndefined();
  });

  it("keeps the test and a whole-number estimate, and refuses a nonsense estimate", () => {
    const [kept] = validateProposedTasks([{ ...module, test: "npm test -- auth: green", estimate: 40000 }], settings, undefined, true);
    expect(kept).toMatchObject({ test: "npm test -- auth: green", estimate: 40000 });
    expect(() => validateProposedTasks([{ ...module, test: "t", estimate: 1.5 }], settings)).toThrow(/whole number/);
    expect(() => validateProposedTasks([{ ...module, test: "t", estimate: 0 }], settings)).toThrow(/whole number/);
  });

  it("sums the plan's estimate for the card, counting the modules that gave none apart", () => {
    const tasks = validateProposedTasks(
      [
        { ...module, id: "a", test: "t", estimate: 40000 },
        { ...module, id: "b", test: "t", estimate: 1_250_000 },
        { ...module, id: "c", test: "t" },
      ],
      settings,
    );
    expect(planEstimate(tasks)).toEqual({ total: 1_290_000, missing: 1 });
    expect([formatEstimate(850), formatEstimate(40000), formatEstimate(1_290_000)]).toEqual(["850", "40k", "1.3M"]);
  });

  it("asks the lead for modules with their test and estimate", () => {
    const prompt = orchestrationPlanningPrompt("build the app", settings, "/w/app");
    expect(prompt).toContain(MODULE_RULE);
    expect(prompt).toContain('"test":"The exact commands and the result that proves it done","estimate":40000');
  });
});

// The owner's orchestrator roles (2026-11-17, docs/Watchman Orchestrator design, question 1): the card carries the
// builder's and reader's models, each an exact catalog pair, and the lead is told to use them.
describe("the orchestrator roles on the card and in the lead's rules", () => {
  const choices = [
    { harness: "claude", model: "sonnet", name: "Sonnet" },
    { harness: "claude", model: "haiku", name: "Haiku" },
  ];
  it("keeps a role only when it is one of the choices, and a card without roles is unchanged", () => {
    const settings = validateOrchestrationSettings({
      maxWorkers: 2,
      choices,
      roles: { builder: choices[0], reader: { harness: "claude", model: "not-listed", name: "x" } },
    });
    expect(settings.roles).toEqual({ builder: choices[0] });
    expect(validateOrchestrationSettings({ maxWorkers: 2, choices }).roles).toBeUndefined();
  });

  it("tells the lead the builder and reader pairs, and says nothing without roles", () => {
    const settings = validateOrchestrationSettings({ maxWorkers: 2, choices, roles: { builder: choices[0], reader: choices[1] } });
    const prompt = orchestrationPlanningPrompt("build the login page", settings, "/w/app");
    expect(prompt).toContain("- builder: claude/sonnet (Sonnet)");
    expect(prompt).toContain("- reader: claude/haiku (Haiku)");
    expect(rolesRule(validateOrchestrationSettings({ maxWorkers: 2, choices }))).toEqual([]);
  });
});

// Gap 4 of orchestration-check.md (3.6): the engine's milestone split told the lead to make worktrees
// and start sub-agents itself, the orchestration prompts forbade it. One rule: the parts are the card.
// And the owner's rule (2026-11-17): before the card is confirmed, the lead explains the plan in plain
// words, and the card offers Go, Talk more and Research more.
describe("the lead's rules for a milestone's parts and for explaining the plan", () => {
  it("plans a milestone's parts as the card and never makes worktrees or sub-agents itself", () => {
    const prompt = orchestrationPlanningPrompt(draft.request, draft.settings, draft.cwd);
    expect(prompt).toContain(MILESTONE_PARTS_RULE);
    expect(MILESTONE_PARTS_RULE).toContain("one task per part");
    expect(MILESTONE_PARTS_RULE).toContain('files ["."]');
    expect(MILESTONE_PARTS_RULE).toMatch(/never run `git worktree add`/i);
    expect(MILESTONE_PARTS_RULE).toMatch(/sub-agents/);
  });

  it("asks for the plan in plain words for the owner, and keeps it on the card", () => {
    const prompt = orchestrationPlanningPrompt(draft.request, draft.settings, draft.cwd);
    expect(prompt).toContain('"explanation"');
    expect(prompt).toMatch(/plain words/);
    const card = completeOrchestrationProposal(
      draft,
      `<watchman_proposal>${JSON.stringify({ ...payload, explanation: "First the form, then the saving." })}</watchman_proposal>`,
    );
    expect(card.status).toBe("ready");
    expect(card.explanation).toBe("First the form, then the saving.");
    // An older lead that gives none still makes a card.
    expect(completeOrchestrationProposal(draft, `<watchman_proposal>${JSON.stringify(payload)}</watchman_proposal>`).explanation).toBeUndefined();
  });

  it("plans again after Research more, from the card the owner read", () => {
    const previous = { ...draft, status: "ready" as const, title: "Settings plan", explanation: "Two tasks.", tasks: [] };
    const prompt = orchestrationPlanningPrompt(draft.request, draft.settings, draft.cwd, "", researchMoreNote(previous));
    expect(prompt).toContain("Research more");
    expect(prompt).toContain("Settings plan");
    expect(prompt).toContain("Two tasks.");
    expect(prompt).toContain("<watchman_proposal>");
  });

  it("tells the lead that Talk more is talk, not a start", () => {
    expect(TALK_MORE_PROMPT).toMatch(/plain words/);
    expect(TALK_MORE_PROMPT).toMatch(/Do not start workers/);
    expect(TALK_MORE_PROMPT).toMatch(/Go/);
  });

  // Research more closes the card it was pressed on: only the new card can be started. Fails if a
  // card that is not ready is turned into a replaced one, or a replaced one keeps anything else.
  it("closes the card Research more was pressed on, and only a ready one", () => {
    const ready = { ...draft, status: "ready" as const, title: "Settings plan", tasks: [] };
    expect(replacedByResearch(ready)).toEqual({ ...ready, status: "replaced" });
    for (const status of ["planning", "invalid", "starting", "approved"] as const) {
      expect(replacedByResearch({ ...ready, status })).toBeNull();
    }
  });
});
import { newSession } from "../../sessions/model/session";
import { sanitizeSessionForPersist } from "../../sessions/data/sessionStore";
import { stopStreaming } from "../../../integrations/harness/core/apply";

const draft: OrchestrationProposal = {
  version: 1,
  leadId: "lead",
  cwd: "/repo",
  request: "Build settings",
  author: { harness: "claude", model: "claude:test", name: "Lead" },
  settings: {
    choices: [{ harness: "codex", model: "codex:test", name: "Worker" }],
    maxWorkers: 2,
  },
  status: "planning",
  title: "Planning",
  summary: "",
  tasks: [],
};
const task = {
  id: "ui",
  title: "Settings UI",
  prompt: "Build the view",
  harness: "codex",
  model: "codex:test",
  files: ["src/settings"],
  dependsOn: [],
  // Every module of a new plan says how it is tested on its own (the owner's question 5).
  test: "npm test -- settings: every settings test passes",
};
const payload = {
  title: "Settings",
  summary: "Build the view, then validate",
  tasks: [task],
};

describe("orchestration proposals", () => {
  it("recovers an omitted harness from an exact, unambiguous catalog model without another turn", async () => {
    const repair = vi.fn();
    const result = await completeOrRepairOrchestrationProposal(
      draft,
      JSON.stringify({ ...payload, tasks: [{ ...task, harness: undefined }] }),
      repair,
      () => true,
    );
    expect(result.status).toBe("ready");
    expect(result.tasks[0].harness).toBe("codex");
    expect(repair).not.toHaveBeenCalled();
    expect(result.response).toBeUndefined();
  });

  it("never guesses ambiguous harnesses or replaces an explicit unavailable choice", () => {
    const settings = {
      ...draft.settings,
      choices: [
        { harness: "codex" as const, model: "shared", name: "One" },
        { harness: "opencode" as const, model: "shared", name: "Two" },
      ],
    };
    expect(() =>
      validateProposedTasks(
        [{ ...task, model: "shared", harness: undefined }],
        settings,
      ),
    ).toThrow("a harness for assignment 1 (ui)");
    expect(() =>
      validateProposedTasks([{ ...task, harness: "opencode" }], draft.settings),
    ).toThrow("outside the available catalog");
    expect(() =>
      validateProposedTasks(
        [{ ...task, model: "unknown", harness: undefined }],
        settings,
      ),
    ).toThrow("available catalog");
  });

  it("repairs malformed output once with the failed response, exact error and catalog", async () => {
    const invalid = JSON.stringify({
      ...payload,
      tasks: [{ ...task, model: "unknown" }],
    });
    const repair = vi.fn(async () => JSON.stringify(payload));
    const result = await completeOrRepairOrchestrationProposal(
      draft,
      invalid,
      repair,
      () => true,
    );
    expect(result.status).toBe("ready");
    expect(repair).toHaveBeenCalledOnce();
    const prompt = repair.mock.calls[0][0];
    expect(prompt).toContain("assignment 1 (ui)");
    expect(prompt).toContain(invalid);
    expect(prompt).toContain("Do not inspect the project, read or write memory, or run any tool.");
    expect(prompt).toContain('"model":"codex:test"');
  });

  it("stops after one unsuccessful repair and retains its response for manual retry", async () => {
    const repair = vi.fn(async () => "Still invalid");
    const result = await completeOrRepairOrchestrationProposal(
      draft,
      "Invalid",
      repair,
      () => true,
    );
    expect(repair).toHaveBeenCalledOnce();
    expect(result.status).toBe("invalid");
    expect(result.tasks).toEqual([]);
    expect(result.response).toBe("Still invalid");
    expect(orchestrationRepairPrompt(result)).toContain("Still invalid");
  });

  it("does not spend a repair turn after cancellation or retry a failed provider", async () => {
    const repair = vi.fn(async () => {
      throw new Error("Provider unavailable");
    });
    const result = await completeOrRepairOrchestrationProposal(
      draft,
      "Invalid",
      repair,
      () => false,
    );
    expect(result.status).toBe("invalid");
    expect(repair).not.toHaveBeenCalled();
    await expect(
      completeOrRepairOrchestrationProposal(
        draft,
        "Invalid",
        repair,
        () => true,
      ),
    ).rejects.toThrow("Provider unavailable");
    expect(repair).toHaveBeenCalledOnce();
  });

  it("prompts the current lead with the available model catalog and no execution authority", () => {
    const prompt = orchestrationPlanningPrompt(
      draft.request,
      draft.settings,
      draft.cwd,
    );
    expect(prompt).toContain("do not edit files, start workers");
    expect(prompt).toContain('"model":"codex:test"');
    expect(prompt).toContain("until the user confirms");
    expect(prompt).toContain("<watchman_proposal>");
    expect(prompt).toContain("fewest useful tasks");
    expect(prompt).toContain("Do not ask the user to assemble a team");
    expect(prompt).toContain("disjoint files");
    expect(prompt).toContain("acceptance checks");
    expect(prompt).toContain('exact checkout root is "/repo"');
    expect(prompt).toContain("returned without the root prefix");
  });
  it("turns the lead's structured response into a ready card without changing the discovered catalog", () => {
    const result = completeOrchestrationProposal(
      draft,
      `Commentary\n<watchman_proposal>${JSON.stringify({ ...payload, settings: { choices: [] } })}</watchman_proposal>`,
    );
    expect(result.status).toBe("ready");
    expect(result.tasks).toEqual(payload.tasks);
    expect(result.settings).toEqual(draft.settings);
    expect(result.author).toEqual(draft.author);
  });
  it("validates discovered paths against the proposal's concrete worktree", () => {
    const worktreeDraft = {
      ...draft,
      checkoutCwd: "/repo-worktrees/feature",
    };
    const result = completeOrchestrationProposal(
      worktreeDraft,
      JSON.stringify({
        ...payload,
        tasks: [
          {
            ...task,
            files: ["/repo-worktrees/feature/src/settings"],
          },
        ],
      }),
    );
    expect(result.status).toBe("ready");
    expect(result.tasks[0].files).toEqual(["src/settings"]);
    expect(orchestrationRepairPrompt(worktreeDraft)).toContain(
      'exact checkout root is "/repo-worktrees/feature"',
    );
  });
  it("asks a repair for the corrected JSON only, without telling it to use tools or memory", () => {
    const prompt = orchestrationRepairPrompt({
      ...draft,
      status: "invalid",
      error: "Could not prepare the assignment card: missing title",
      response: "<watchman_proposal>{}</watchman_proposal>",
    });
    expect(prompt).toContain("Do not inspect the project, read or write memory, or run any tool.");
    // None of the planning turn's tool and memory steps, which contradicted it.
    expect(prompt).not.toContain("use the memory tools");
    expect(prompt).not.toContain("lesson_write");
    expect(prompt).not.toContain("Incord returned nothing");
    expect(prompt).not.toContain("inspect only what is needed");
    // What a proposal must be is the same as when it was planned.
    expect(prompt).toContain("<user_request>\nBuild settings\n</user_request>");
    expect(prompt).toContain('exact checkout root is "/repo"');
    expect(prompt).toContain("Validation error: Could not prepare the assignment card: missing title");
    expect(prompt).toContain("<previous_response>\n<watchman_proposal>{}</watchman_proposal>\n</previous_response>");
  });

  it("accepts fenced JSON and rejects prose or a model outside the available catalog", () => {
    expect(
      completeOrchestrationProposal(
        draft,
        "```json\n" + JSON.stringify(payload) + "\n```",
      ).status,
    ).toBe("ready");
    expect(
      completeOrchestrationProposal(draft, "I will implement it now").status,
    ).toBe("invalid");
    const invalid = completeOrchestrationProposal(
      draft,
      JSON.stringify({
        ...payload,
        tasks: [{ ...task, model: "codex:unselected" }],
      }),
    );
    expect(invalid.status).toBe("invalid");
    expect(invalid.error).toContain("available catalog");
    expect(invalid.tasks).toEqual([]);
  });
  it("validates cycles, unknown dependencies and path escapes before execution", () => {
    const settings = draft.settings;
    expect(() =>
      validateProposedTasks([{ ...task, dependsOn: ["ui"] }], settings),
    ).toThrow("cycle");
    expect(() =>
      validateProposedTasks([{ ...task, dependsOn: ["missing"] }], settings),
    ).toThrow("unknown assignment");
    expect(() =>
      validateProposedTasks([{ ...task, files: ["../outside"] }], settings),
    ).toThrow('Assignment "ui" has invalid file scope "../outside"');
    expect(() => validateProposedTasks([task, task], settings)).toThrow(
      "unique",
    );
    expect(
      validateProposedTasks(
        [
          { ...task, dependsOn: ["data"] },
          { ...task, id: "data" },
        ],
        settings,
      ),
    ).toHaveLength(2);
  });
  it("rebases absolute scopes inside the checkout and identifies outside scopes", () => {
    expect(
      validateProposedTasks(
        [
          {
            ...task,
            files: [
              "/repo/src/settings",
              "src/settings",
              "/repo",
              "./src/shared",
            ],
          },
        ],
        draft.settings,
        draft.cwd,
      )[0].files,
    ).toEqual(["src/settings", ".", "src/shared"]);
    expect(() =>
      validateProposedTasks(
        [{ ...task, files: ["/repo-other/src"] }],
        draft.settings,
        draft.cwd,
      ),
    ).toThrow(
      'Assignment "ui" uses file scope "/repo-other/src" outside the selected checkout "/repo"',
    );
  });
  it("rebases Windows scopes case-insensitively with portable separators", () => {
    expect(
      validateProposedTasks(
        [
          {
            ...task,
            files: ["c:\\work\\repo\\src\\settings", "C:\\Work\\Repo"],
          },
        ],
        draft.settings,
        "C:\\Work\\Repo",
      )[0].files,
    ).toEqual(["src/settings", "."]);
    expect(() =>
      validateProposedTasks(
        [{ ...task, files: ["C:src\\settings"] }],
        draft.settings,
        "C:\\Work\\Repo",
      ),
    ).toThrow('Assignment "ui" has invalid file scope "C:src\\settings"');
  });
  it("keeps an explicitly selected worker effort and rejects malformed settings", () => {
    expect(
      validateProposedTasks(
        [
          {
            ...task,
            modelSettings: { reasoningEffort: "xhigh" },
          },
        ],
        draft.settings,
      )[0].modelSettings,
    ).toEqual({ reasoningEffort: "xhigh" });
    expect(() =>
      validateProposedTasks(
        [{ ...task, modelSettings: { reasoningEffort: 42 } }],
        draft.settings,
      ),
    ).toThrow("model settings");
  });
  it("keeps model edits and assignments through persistence", () => {
    const proposal = completeOrchestrationProposal(
      draft,
      JSON.stringify(payload),
    );
    proposal.tasks[0].prompt = "User edited the instructions";
    const session = {
      ...newSession("claude", "/repo"),
      blocks: [proposalBlock("proposal", proposal)],
    };
    expect(sanitizeSessionForPersist(session).blocks[0].orchestration).toEqual(
      proposal,
    );
  });
  it("makes interrupted planning non-executable on stop and reload", () => {
    const session = {
      ...newSession("claude", "/repo"),
      busy: true,
      blocks: [proposalBlock("proposal", draft)],
    };
    expect(stopStreaming(session).blocks[0].orchestration?.status).toBe(
      "invalid",
    );
    expect(
      sanitizeSessionForPersist(session).blocks[0].orchestration?.status,
    ).toBe("invalid");
  });
});
