# Insi — Self-Improving Agent Harness (PRD)

Oct 1, 2026 · @Ravikash Gupat

## Overview

Insi is a standalone Rust engine that makes coding agents measurably better at working on any codebase over time, under human control. The name blends Incord and **Self-Improving**; it does not mean superintelligence.

The problem: models are frozen at training time, so agents repeat the same mistakes, and nothing they learn on one task survives to the next. Fine-tuning frontier models is out of reach for a small team.

The approach: improve everything *around* the model instead of its weights. Insi turns verified fixes into topic-scoped lessons loaded before each task, enforces guards in code, and runs an improvement loop that proposes harness changes as pull requests backed by eval evidence. Agents can investigate across code, GitHub, memory and email, but their only write action is opening a PR. A human always merges.

**Pitch:** Self-improving coding agents, governed by humans.

**Constraint:** the whole system is written in Rust. It builds on the existing Watchman engine (`incord-memory-service`), the Rust permission decider, and incord-code.

## Goals and non-goals

**Goals**

1. Cut repeat mistakes: the same failure signature should rarely happen twice in the same topic.
2. Make every lesson verifiable: stored with evidence (test pass, human approval), scope, and history.
3. Improve the harness itself through a measured loop, with changes landing only as reviewed PRs.
4. Work on any repo through a per-repo config file, with no code changes inside the repo.
5. Prove results with an eval benchmark before making any public claims.

**Non-goals**

- Training or fine-tuning frontier models. LoRA on small local models (via Cortex) is a later, optional phase.
- Autonomous merging or deploying. Agents never write to main.
- Claiming AGI or ASI. Marketing says "Self-Improving" in full wherever "SI" appears.
- Replacing Claude Code, Codex or agy. They remain the worker agents; Insi sits around them.

## Background: the AIDE² paper

Weco AI's AIDE² (arXiv 2609.26457, Sept 2026) showed that an agent can improve its own harness without touching model weights, and that the gains generalize. This is the closest published evidence for the Insi approach.

**What they did**

- Two loops: an inner research agent solves tasks; an outer agent rewrites the inner agent's code (search policy, context handling, prompts).
- The model stayed fixed: Claude Opus 4.7 drove the outer loop, Gemini 3 Flash ran the inner agents.
- A rewrite was kept only if it beat the current best on private held-out data the inner agent never saw, under a fixed dollar budget.

**Results**

- An 8-day run tried 99 rewrites and accepted 7; the selection grade rose from 0.703 to 0.778.
- The final agent matched or beat a production agent built over two years of human R&D on four external benchmarks, including an out-of-distribution weather-forecasting task.
- Reward hacking fell from 55% to 32% without being optimized for. One rewrite repaired a broken scoring script instead of exploiting it.

**Limits they report**

- The "ignition test" (is the improved agent a better self-improver?) was inconclusive with three seeds.
- Noise compounds across both loops; one false acceptance can derail the search.
- Evolved agents are complex and hard to interpret, and runs are expensive.
- No governance: accepted rewrites go live with no audit or human gate.

**What Insi takes from it**

- Separate the score the agent sees (public) from the score that accepts changes (private).
- Fixed per-task budget, so gains come from method, not spend.
- Multi-seed evaluation and accept-only-if-better selection.
- Failure memory (their version: inject up to three recent error signatures once the bug rate passes 15%).
- A strategy bandit with periodic forking to escape plateaus.
- Bounded, compact context instead of full history.

**What Insi adds**

- Human-gated PRs and a Watchman audit trail for every self-modification.
- Protected paths the loop can never edit (evals, guards, CI).
- Structured, topic-scoped lessons with evidence, beyond raw error lines.
- Connectors across code, GitHub, memory and email with trust levels.

## Users and use cases

The first user is a solo founder or small team running several repos with coding agents; later, teams buying the Incord stack.

| Use case | Trigger | Output |
| --- | --- | --- |
| Fix a labelled GitHub issue | Issue gets the trusted label | PR with fix, tests, and lessons used |
| Avoid a known mistake | Task starts in a topic with prior lessons | Briefing loaded before the agent acts |
| Learn from a fix | A failure is fixed and verified | New scoped lesson with evidence |
| Improve the harness | Scheduled improvement run | PR to `harness-config/` with before/after eval numbers |
| Trace a reported bug | Support email in the read-only inbox | Linked issue and investigation notes; no outbound reply without approval |
| Prove it works | Benchmark run, with and without memory | Report on repeat-failure rate, retries, cost |

## System architecture

Insi is a standalone Rust service, not code inside any one repo, so it can link to every repo through a config file.

&#91;embedded content: Insi architecture · engine, interfaces, outputs\]

Workers and sources enter only through the four interfaces; enforcement lives in the hooks, not in MCP, because MCP is called at the agent's discretion. The engine's only outputs are audit records in Watchman and pull requests you review.

## Functional requirements

### F1. Topic memory

- Every memory item (fact, edit, belief, lesson, policy) has a topic ID. Topics are hierarchical (`rust` → `incord` → `incord/memory-service`); children inherit parent items.
- A task's topic is resolved by rules first: repo, working directory, touched paths, command. A small model is a fallback only when rules cannot decide.
- Retrieval is deterministic. No model is needed to load a topic.

### F2. Lessons from failures

- A lesson is written only after its fix is verified, never at the moment of failure.
- Fields: topic, `use`, `avoid`, normalized error signature, evidence (task ID), `verified_by`, count, last seen.
- Trust order for `verified_by`: human > objective check (tests, build) > agent claim. Agent-claim lessons cannot become hard rules until confirmed or repeated.
- Error signatures are normalized: no line numbers, timestamps, temp paths or hashes.
- A lesson seen 2–3 times is promoted to a belief. Contradictions supersede the old item and keep its history.
- Lessons are saved on the narrowest topic and promoted to a parent only when they recur in several children.

### F3. Briefing and injection

- Pre-task: load the topic's items in fixed order: policies, beliefs, recent lessons, facts; capped by a token budget.
- Lessons are injected as positive actions ("use X", or "use X, not Y"). Raw logs and failed commands stay in the audit store.
- Just-in-time: the permission hook re-injects a matching lesson right before a related tool call.
- In-task: on error, normalize the signature, look it up, inject the known fix.
- Re-fetch when the agent's scope moves to a different topic.

### F4. Guards

- Hard rules are enforced by the permission decider and hooks, not by prompt text.
- Every tool call passes the decider: allow, ask, or block.

### F5. Eval benchmark

- 20–30 real tasks per starting repo, each with starting state, prompt, public check, private check, and a fixed budget (tokens, dollars, wall time).
- Private checks are never visible to agents and live under protected paths.
- Runs use several seeds per task; results store success, retries, tokens, cost, time, and repeat-failure count.

### F6. Improvement loop

- Editable surface is `harness-config/` only: prompts, routing between Claude Code, Codex and agy, retry limits, injection rules, briefing format.
- The proposer reads eval results and lessons, then proposes ONE change per candidate.
- Each candidate runs in its own git worktree against the benchmark, under the same budget as the incumbent.
- Accept only if it beats the incumbent on private checks by a set margin across seeds.
- Strategy selection uses a UCB1 bandit over named strategies, with a fork from the best every N steps.
- Winners become PRs; losers are logged with their scores.

### F7. Issue and PR workflow

- Agents act only on issues with a trusted label applied by a maintainer, or from allowlisted authors.
- Work happens on a branch in a sandbox. The only write action is opening a PR.
- A PR includes: diff, rationale, lessons used, test results, and for harness changes, before/after eval numbers.
- CI re-runs tests and evals independently. A human merges.

### F8. Connectors

- One trait for every source; each item carries its source and trust level (Trusted, Internal, Untrusted).
- Untrusted content (email, outside issues, web) is data, never instructions.
- Connectors return only items linked to the current topic.
- Build order: memory, code, GitHub; then CI logs and error tracking; then docs; then email (read-only first).

### F9. Per-repo config

Each repo adds one `.incord.toml`:

```toml
topic = "incord/memory-service"
test_cmd = "cargo test --workspace"
protected = [".github/workflows/**", "evals/**"]
eval_tasks = "evals/tasks"
trusted_issue_label = "agent-ok"
```

## Security and governance

The rule: agents may read broadly, but their only write is a PR, and every guard that matters is enforced in Rust code, not in a prompt.

| Risk | Requirement |
| --- | --- |
| Agent pushes or merges | GitHub App with short-lived tokens, scoped repos, PR-create only; branch protection on main |
| Loop edits its own judge | Protected paths: `evals/**`, private checks, guards, policies, permission decider, `.github/workflows/**`; enforced by decider and CODEOWNERS |
| CI runs PR code with secrets | Agent PRs run CI without secrets, or only after maintainer approval |
| Prompt injection via issues or email | Untrusted trust level; act only on trusted-label issues; risky actions (network, secrets, dependency changes) blocked during issue work |
| Sensitive data leaks into a PR | Redaction on connector input; secret and PII scan on diff, commit message and PR body before the PR is opened |
| Supply chain | Any dependency change is flagged for extra review |
| Sensitive data in memory | Watchman store-time guards, already in place |
| Untraceable self-modification | Watchman logs proposal, evidence, CI result, approval and merge for every change |
| Code runs on the host | Candidates and issue work run in containers with no production credentials |

Outbound actions other than PRs (sending email, external comments) are proposals that wait for approval.

## Rust implementation plan

One Cargo workspace, `insi`, running as its own binary next to `incord-memory-service` and reaching it over MCP or HTTP. Lessons and topics live in Watchman; this workspace owns the loop, evals, sandbox and GitHub side.

### Workspace layout

| Crate | Responsibility | Candidate dependencies |
| --- | --- | --- |
| `si-core` | Shared types: Topic, Lesson, Task, EvalResult, Candidate, Trust | `serde`, `thiserror` |
| `si-config` | Parse `.incord.toml` and `harness-config/` | `toml`, `serde` |
| `si-memory` | Client for Watchman: topic load, lesson write, audit events | `reqwest` or MCP client |
| `si-connectors` | `Connector` trait + GitHub, code, CI logs, email | `octocrab`, `git2` or `gix` |
| `si-sandbox` | Worktree create/cleanup, container run, resource limits | `git2`, `bollard` |
| `si-eval` | Task runner, budgets, public/private checks, multi-seed stats | `tokio` |
| `si-loop` | Proposer, bandit, compare, accept/reject | `tokio`, `rand` (seeded) |
| `si-guard` | Path policy, secret/PII scan, dependency-change detector | `globset`, `regex` |
| `si-pr` | Branch, commit, PR body with evidence | `octocrab` |
| `si-server` | GitHub App webhooks, MCP server, scheduler | `axum`, `rmcp` |
| `si-cli` | `si eval`, `si run`, `si audit`, `si propose` | `clap` |

Dependency names are starting candidates; pick per crate after a spike.

### Key types and traits

```rust
pub enum Trust { Trusted, Internal, Untrusted }

pub struct Lesson {
    pub topic: TopicId,
    pub use_: String,
    pub avoid: Option<String>,
    pub error_sig: String,          // normalized
    pub evidence: TaskId,
    pub verified_by: Verification,  // Human | Check | AgentClaim
    pub count: u32,
    pub last_seen: DateTime<Utc>,
}

pub trait Connector: Send + Sync {
    fn id(&self) -> &str;
    fn trust(&self) -> Trust;
    async fn read(&self, topic: &TopicId, q: Query) -> Result<Vec<Item>>;
    async fn propose(&self, a: Action) -> Result<Proposal>; // never acts directly
}

pub struct EvalTask {
    pub id: TaskId,
    pub repo_state: GitRef,
    pub prompt: String,
    pub public_check: Check,
    pub private_check: Check,       // protected path, never shown to agents
    pub budget: Budget,             // tokens, usd, wall time
}

pub trait Proposer {
    async fn propose(&self, incumbent: &HarnessConfig, history: &[Scored]) -> Result<ConfigPatch>;
}

pub fn accept(cand: &[EvalResult], inc: &[EvalResult], margin: f64) -> bool;
```

### Engineering rules

- Async on `tokio`; no blocking calls inside the loop.
- Seeded randomness only, so runs are reproducible.
- Every state change emits a Watchman audit event.
- The guard crate is a dependency of the PR crate: a PR cannot be opened without passing `si-guard`.

## Success metrics

Every metric is measured on the benchmark with and without Insi, same budget, several seeds. Targets are set after the first baseline run.

| Metric | Definition | Direction |
| --- | --- | --- |
| Repeat-failure rate | Share of failures whose signature already has a lesson in the topic | Down |
| Task success | Private check passes within budget | Up |
| Retries per task | Failed attempts before success | Down |
| Cost per solved task | Tokens and dollars per private-check pass | Down |
| PR acceptance rate | Agent PRs merged without changes | Up |
| Held-out generalization | Gain on tasks and repos never used for selection | Up |
| Reward-hacking rate | Public check passes but private check fails | Down |
| Backfire rate | Tasks where an injected lesson caused a wrong action | Down |

## Milestones and build order

The benchmark comes first because every later claim depends on it; each phase ends at a measurable gate.

&#91;embedded content: Build order · 4 phases, each closed by a gate\]

Each phase is useful on its own: phase 1 alone shows whether topic memory reduces mistakes. No dates are set yet.

## Risks and open questions

**Risks**

| Risk | Mitigation |
| --- | --- |
| Eval noise accepts a bad change | Multi-seed runs, acceptance margin, CI re-run, human review |
| Eval cost grows fast | Small cheap tasks first; cheap models for inner runs, as AIDE² did |
| Weak tests in target repos | Agent writes tests first, or every PR needs full review |
| Lessons confuse the model in long context | Positive phrasing, small top-k, just-in-time injection, enforce in code |
| Stale or wrong lessons | Trust levels, freshness, supersede with history |
| Harness config grows hard to read | One change per PR; periodic human cleanup |
| Overclaiming in marketing | "Self-Improving" spelled out; claims tied to benchmark numbers |

**Open questions**

- [ ] Which repo provides the first 20–30 benchmark tasks?
- [ ] Acceptance margin and seed count: start at 3 seeds?
- [ ] Container runtime for sandboxes: Docker via `bollard`, or lighter isolation?
- [ ] Does the loop live inside incord-code or as a separate `insi` binary?
- [ ] Which small model handles topic fallback: a Haiku-class API model or a local compressed model?
- [ ] Should private checks live in a separate repo the agent cannot clone?

## References

1. Srikanth, Zhao, Xu, Wu, Jiang (Weco AI). [Recursive self-improvement of AI research agents](https://arxiv.org/html/2609.26457v1). arXiv 2609.26457, 22 Sept 2026. Primary reference: two-loop design, public/private grading, fixed budgets, failure memory, strategy bandit, reward-hacking results, ignition test.
2. [ICLR 2026 Workshop on Recursive Self-Improvement, accepted papers](https://recursive-workshop.github.io/papers.html), including work on reward hacking in self-improving code agents and meta-learned agentic memory.
3. [Continual Learning in Transition](https://arxiv.org/pdf/2608.06216), survey with references on memory-driven agent self-evolution and experience graphs.
4. [Continual learning roundup, Aug 2026](https://scipapermill.com/2026/08/15/continual-learning-navigating-the-shifting-sands-of-ai-knowledge/): Self-Distillation Fine-Tuning and Mixture-of-LoRA continual learning, relevant to the later Cortex/LoRA phase.
