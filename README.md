<div align="center">
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/watchman-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/watchman-logo-light.svg">
    <img alt="Watchman" src="assets/watchman-logo-light.svg" width="840">
  </picture>
</p>
</div>

<h1 align="center">Watchman</h1>

<p align="center">
  <strong>The intelligence layer for AI engineering.</strong>
</p>

<p align="center">
  <a href="https://github.com/incordai"><img src="https://img.shields.io/badge/GitHub-incordai-181717?logo=github&logoColor=white" alt="Incord on GitHub" /></a>
  <a href="https://x.com/incordai"><img src="https://img.shields.io/badge/X-@incordai-000000?logo=x&logoColor=white" alt="Incord on X" /></a>
  <a href="https://www.linkedin.com/company/incordai"><img src="https://img.shields.io/badge/LinkedIn-incordai-0A66C2?logo=linkedin&logoColor=white" alt="Incord on LinkedIn" /></a>
  <a href="https://www.youtube.com/@incordai"><img src="https://img.shields.io/badge/YouTube-@incordai-FF0000?logo=youtube&logoColor=white" alt="Incord on YouTube" /></a>
</p>

<p align="center"><strong>Different agents. One memory. Your rules.</strong></p>
<p align="center">
  <a href="https://incord.ai">Website</a> · <a href="https://incord.ai/download">Download</a> · <a href="#benchmarks">Benchmarks</a> · <a href="#quick-start">Quick start</a> · <a href="#how-watchman-works">Architecture</a> · <a href="#autonomous-personal-assistant">Personal Assistant</a> · <a href="#supported-agents">Supported agents</a> · <a href="#roadmap">Roadmap</a> · <a href="#license">License</a>
</p>
<p align="center">
  <img alt="Windows, macOS, Linux" src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-444444" />
  <img alt="Local-first" src="https://img.shields.io/badge/Architecture-Local--first-E78F72" />
  <img alt="Zero-MCP Local API" src="https://img.shields.io/badge/Zero--MCP-Direct%20Local%20HTTP%20API-2EA043" />
  <a href="https://incord.ai/benchmarks/"><img alt="Watchman Benchmarks" src="https://img.shields.io/badge/Benchmarks-Watchman%20Suite-38BDF8" /></a>
  <a href="https://huggingface.co/incordai"><img alt="Hugging Face" src="https://img.shields.io/badge/HuggingFace-incordai-FFD21E" /></a>
  <img alt="Apache 2.0" src="https://img.shields.io/badge/License-Apache--2.0-E78F72" />
  <img alt="Early preview" src="https://img.shields.io/badge/Status-Early%20preview-888888" />
</p>

**AI models have intelligence. Watchman gives them engineering experience.**

Watchman is a local-first engineering workspace and agent harness by Incord AI. It connects the coding agents you already use to persistent, structured project memory, cross-provider orchestration, intelligent governance and a verification pipeline.

**Zero MCP overhead + structured memory — massive token savings on every turn.** Unlike MCP-heavy setups that dump dozens of bloated JSON tool schemas into the system prompt on every request, Watchman talks directly to its local engines (`Inmem`, `Inagent`, `Insi`, `Incode`) over fast local HTTP APIs and retrieves only the exact symbol-level code, project facts, past lessons, and RAG cards needed for the current turn.

| Where tokens normally burn | How Watchman cuts them | Typical savings |
| --- | --- | --- |
| 30–50 MCP tool JSON schemas injected on every turn | **Zero-MCP direct local HTTP APIs** across every CLI & direct model API | **5,000–15,000 tokens / turn** |
| Grepping across repos and reading full 1,000+ line files | **Symbol-level code retrieval (`Inmem`)** returns the exact functions + decisions in one ~2K-token pack | **15,000–30,000 tokens / lookup** |
| Re-discovering build, deploy, and folder setup each session | **Saved project facts & compact session handoffs** start new sessions & model switches warm | **5,000–15,000 tokens / session** |
| Repeating dead-end approaches and old mistakes | **Topic-linked mistakes & lessons** stop agents before they repeat failed paths | **20,000–50,000+ tokens / avoided loop** |
| Giant static persona & instruction prompts in chat | **Hybrid conversational & domain RAG** pulls only the top 3–5 matching cards (~400–800 tokens) out of **11,785** pre-embedded cards | **Thousands of tokens / turn** |

Combined across multi-session engineering and personal workflows, Watchman typically eliminates **50–70% of exploratory and boilerplate prompt tokens** compared to stateless agents with MCP — cutting API bills, speeding up responses, and working identically across **every** coding CLI and direct model API without requiring MCP support. See our reproducible **Successful Tasks per Dollar** benchmark suite (measuring **-97.73% tool schema overhead vs Eager MCP**, **-95.06% vs Deferred MCP**, and **100% Recall@1 / Recall@3 / Temporal Supersede** on live production `Inmem` HTTP retrieval, with transparent `measured_component` / `simulation` / `pending` status labels and Terminal-Bench [`tbench.ai/run`](https://www.tbench.ai/run), SWE-bench Live, and [Hugging Face](https://huggingface.co/incordai) adapters) at **[incord.ai/benchmarks](https://incord.ai/benchmarks/)**, **[incordai/watchman-benchmarks](https://github.com/incordai/watchman-benchmarks)**, and the [live interactive dashboard](https://incordai.github.io/watchman-benchmarks/).

Start with an idea. Research it, design the architecture, assemble a team of agents, implement in parallel, review the changes, run tests and approve the result — from one workspace. Switch models without abandoning the knowledge your project has accumulated.

Use your existing supported subscriptions or configure your own model APIs. Watchman does not sell tokens or charge per request for its local models. External providers and optional cloud services have their own costs and terms.

> **Download Watchman (All-in-One Installer):** Get the latest desktop installer for **macOS**, **Windows**, and **Linux** (bundling Watchman, `Inmem`, `Inagent`, `Insi`, `Incode`, and the local sandbox with GPU & Web Push support) at **[incord.ai/download](https://incord.ai/download)** or **[GitHub Releases](https://github.com/incordai/Watchman/releases/latest)**, or open the Mobile Web App at **[watchman.incord.ai](https://watchman.incord.ai/)**. Report issues through [GitHub Issues](https://github.com/incordai/Watchman/issues).

## Watchman in action

<p align="center">
  <a href="https://incord.ai/dl/watchman.mp4">
    <img src="assets/watchman-demo-poster.jpg" alt="Watchman v1.0.5 live orchestration & 3D voice walkthrough" width="840" />
  </a>
</p>
<p align="center">
  <a href="https://incord.ai/dl/watchman.mp4"><strong>▶ Play full HD demo video (1080p MP4) →</strong></a> · <a href="assets/watchman.mp4">Repo video (<code>assets/watchman.mp4</code>)</a> · <a href="https://www.youtube.com/watch?v=nPksrR6Lo_U">YouTube overview</a>
</p>

<p align="center"><img src="/assets/readme-watchman-system.svg" alt="Watchman system architecture" width="100%"></p>

## Benchmarks

Watchman is evaluated end-to-end on **Terminal-Bench 4.1** (resolution rate vs. average cost per rollout), **Zero-MCP tool schema overhead**, and **Inmem progressive memory retrieval** against top frontier baselines.

<p align="center">
  <a href="https://incord.ai/benchmarks/">
    <img src="assets/terminal-bench-4-1.png" alt="Terminal-Bench 4.1 — Resolution Rate vs. Cost per Rollout (Watchman vs. top tbench.ai leaderboard systems)" width="880" />
  </a>
</p>

<p align="center">
  <a href="https://incord.ai/benchmarks/"><strong>Live Benchmarks Dashboard (incord.ai/benchmarks) →</strong></a> ·
  <a href="https://github.com/incordai/watchman-benchmarks">Reproducible Benchmark Suite (<code>incordai/watchman-benchmarks</code>)</a> ·
  <a href="https://www.tbench.ai/">Official Terminal-Bench 4.1 Leaderboard (<code>tbench.ai</code>)</a> ·
  <a href="https://huggingface.co/incordai">Hugging Face Datasets</a>
</p>

| Benchmark Track | What Is Measured | Key Result / Links |
| --- | --- | --- |
| **Terminal-Bench 4.1 (Accuracy vs. Cost)** | End-to-end resolution rate & average cost per rollout against top `tbench.ai` frontier baselines | Live Pareto frontier & tasks-per-dollar chart at **[incord.ai/benchmarks](https://incord.ai/benchmarks/)** (synced live from [`data/charts.json`](https://github.com/incordai/watchman-benchmarks/blob/main/data/charts.json)) |
| **Zero-MCP Schema Overhead** | Per-turn prompt tokens injected for tool definitions (Eager MCP vs. Deferred MCP vs. Watchman Direct Local HTTP) | **-97.73%** vs. Eager MCP · **-95.06%** vs. Deferred MCP ([reproducible runner](https://github.com/incordai/watchman-benchmarks)) |
| **Inmem Memory Retrieval** | Live production `Inmem` HTTP Recall@1, Recall@3, and temporal supersede accuracy | **100%** Recall@1 / Recall@3 / Temporal Supersede ([LoCoMo & LongMemEval track](https://incord.ai/benchmarks/)) |

## Why Watchman?

Most coding agents are optimized for an individual conversation. Real engineering projects need continuity, coordination, verification and accountability across many conversations, models and contributors.

| Engineering problem | Watchman's approach |
| --- | --- |
| MCP tool schemas burn thousands of context tokens every turn | Zero-MCP direct local HTTP APIs — huge token savings and universal support across every CLI and direct API model |
| Context disappears when a session ends | Persistent project memory and compact session handoffs |
| Agents repeat previous mistakes | Topic-linked mistakes, lessons and project knowledge |
| Agents start coding before understanding the task | Research, architecture, design and implementation planning before coding |
| One model must do every job | Cross-provider teams with independently selected models and roles |
| Parallel edits collide | Separate Git worktrees and coordinated heavy-job queues |
| AI changes need supervision | Guards, an intelligent permission proxy and independent code auditing |
| Code looks correct but fails in practice | Insi verification, builds, tests and pre-commit checks |
| Work stops when you leave your desk | Paired mobile access, notifications and hands-free voice workflows |

## How Watchman works

```mermaid
flowchart TD
    U[Desktop / Mobile / Voice] --> O[Orchestrator]
    O --> P[Research / Architecture / Design / Code tree / Roadmap]
    P --> A[Cross-provider coding agents]
    A --> R[Auditor: review and feedback]
    R -->|Corrections| A
    R --> V[Insi: build, test and verify]
    V -->|Failures| A
    V --> G[Proxy and project policies]
    G -->|Approved changes| C[Git workflow]
    G -->|Needs approval| U
    M[(Inmem: project knowledge)]
    M <-->|Relevant context| O
    M <-->|Code, sessions, lessons| A
    M <-->|Rules and findings| R
    M <-->|Project beliefs| G
    C --> M
```

The diagram illustrates the engineering workflow; it is not a strict runtime call graph. Guards and permission checks also operate during agent execution, not just at merge time.

## Inmem — engineering memory, not just chat history

Inmem is Incord AI's underlying local-first memory and AI engine (licensed separately from Watchman). It captures sessions and code edits automatically and organizes knowledge by project and topic, combining semantic retrieval with structured relationships.

A topic can connect a function or engineering concept to its code, previous discussions, decisions, rules, mistakes, lessons and outstanding work. An agent can retrieve the relevant context instead of rereading an entire repository or replaying every conversation.

| Memory type | Purpose |
| --- | --- |
| Topics | Connect related engineering knowledge |
| Code chunks | Function-level source and implementation context |
| Conversations | Prior discussions and decisions |
| Facts | Established project information and documentation |
| Beliefs and rules | Standing decisions, preferences and constraints |
| Mistakes | Previous failures and incorrect approaches |
| Lessons | Reusable findings from prior work |
| TODOs | Outstanding work and unresolved items |
| Session handoffs | Compact state for continuing work with another agent |

Personal chats, projects, agents and company knowledge have distinct scopes. Project memory is isolated so unrelated projects do not become a single shared knowledge pool.

```mermaid
flowchart LR
    Q[Agent request] --> T[Topic and semantic retrieval]
    T --> M((Project memory))
    M --- C[Code chunks]
    M --- F[Facts and documents]
    M --- B[Beliefs and rules]
    M --- L[Mistakes and lessons]
    M --- H[Chats and handoffs]
    M --- D[TODOs]
```

### Context continuity

Watchman monitors the prompt cache, supports background context compaction and creates handoffs through Inmem. When you switch models or agents, the next session starts with relevant project facts, topics and open items rather than an empty conversation. The code index supports 11 languages.

## Plan before you code — Engine Orchestrator

The engine-driven orchestrator prepares the engineering foundation before implementation: research, requirements, architecture, code tree, design direction, documentation and a roadmap. Work is allocated on the Task Board and delegated to specialized sub-agents in isolated Git worktrees with the exact project context.

- **Cross-provider teams & price-aware routing:** Combine a strong planner, parallel coding workers, an independent reviewer and lightweight background models across Claude Code, Codex, Antigravity, Cursor, OpenCode, Hermes, Incord Code, and direct APIs (OpenAI, Anthropic, Z.ai, OpenRouter, Moonshot, xAI, Fal, Ollama, and Local Mini) with automatic fallback and a multi-key pool.
- **Worktree isolation & global auto-cleanup:** Every parallel worker runs in its own isolated Git worktree (`mc/orch-*`). Completed changes integrate cleanly via checkpoint patches; failed, cancelled, or stale subagent worktrees and temporary branches are automatically cleaned up globally across every project so worktrees never pile up.
- **Quality & verification gates:** Every worker receives acceptance rules, baseline commit scoping (judging only changed code), secret scanning, independent code auditing, and Insi test verification before a task closes.

## Autonomous Personal Assistant

Beyond coding sessions, Watchman includes a local-first **Autonomous Personal Assistant** right inside its single-stream conversational Chat window:

- **Single-stream conversational experience:** Greetings, research updates, inbox digests, and replies flow in one clean conversation stream — no rigid split partitions or cramped boxes on small screens.
- **Four daily dotted-art briefings:** Fixed `Morning`, `Afternoon`, `Evening`, and `Night` greetings rendered with Watchman's animated dot-matrix art and rotating daily developer/motivational sparks, summarizing overnight emails, WhatsApp messages, drafts awaiting approval, calendar updates, and research highlights.
- **Auto-evolving Research Radar:** Automatically builds a personalized watchlist from your User DNA interests, developer focus, websites, and chat community signals (`r/...`), fetching fresh live headlines via Google News RSS, Hacker News, Reddit, and live website SEO checks on a configurable heartbeat (default every 4 hours).
- **Email, Calendar & WhatsApp watchers with Owner Approval Gate:** Monitors Gmail, Google Calendar, and WhatsApp in the background, filters out promotional/bank notification spam, and prepares reply drafts that always wait for your explicit approval before anything is sent.
- **Privacy Shield (zero-knowledge local PII vault):** Masks your name, location, email, phone, contacts, payment cards, and custom vault secrets into opaque `{{...}}` tokens before cloud LLM requests — and detokenizes streaming replies synchronously on-device before rendering in Chat or sending to TTS so cloud models never see your private details and you always see/hear real names.
- **Approval-gated Web3 payments:** Supports preparing unsigned EVM transactions (BNB, ETH, Polygon, Base) pushed via WalletConnect to your mobile wallet so you always approve and sign on your own phone.
- **User DNA, Permanent AI Soul & 11,785-Card Hybrid Conversational + Business RAG (powered by Inmem):** Combines your scoped User DNA, a locked Permanent AI Soul with calm-decaying emotional posture, and a bundled **11,785-card 100% pre-embedded hybrid RAG knowledge base** (`redb` + Tantivy BM25 + 256-dim Matryoshka `int8` vectors) spanning Life Coach, Medical Psychology, JokeGPT, ESConv, VentSet, Everyday Psychology, OpenStax (Business, Marketing, Finance, Organizational Behavior), Finance Q&A, Goal-Step WikiHow, and Social Reasoning — wired into both Personal Chat and autonomous business/orchestration agents with zero runtime embedding lag.

## Governance, Workload Identity (WAG), auditing and Insi

Watchman separates implementation from supervision — and gives every agent its own verifiable cryptographic identity backed by deterministic enforcement:

### Workload Authorization Grants (WAG) — Free, Local-First Agent Identity
Watchman implements the open **Workload Authorization Grants (WAG)** standard (`typ: "wag+jwt"`, Ed25519 `EdDSA`, RFC 7638 JWK thumbprints, `/.well-known/jwks.json`, `/.well-known/openid-configuration`, RFC 8693 Token Exchange, and RFC 7523 JWT-Bearer) directly inside your local engine — **100% free, zero cloud lock-in, and not tied to a single model vendor**:

| Capability | Cloud-Locked WAG (Single Vendor) | Watchman WAG (Free, Local-First) |
| --- | --- | --- |
| **Supported agents** | One vendor's cloud agents | **Every agent:** Claude Code, Codex, Antigravity (Gemini), Copilot, Incode, OpenRouter/Z.ai & local models |
| **Signing keys & issuer** | Hosted on vendor cloud | **Sovereign local Ed25519 issuer** (`auth.redb`) with zero-downtime key rotation + 24h JWKS grace window |
| **Worker lifecycle** | Session-managed | **Auto-mint per worker on spawn → instant `jti` revocation on stop/cleanup**, strict scope narrowing (`act` + `workload` claims) |
| **Sandbox isolation** | Managed runtime | **Explicit token stripping in `Insi` eval/test sandboxes** (`WATCHMAN_WAG_TOKEN` + control tokens scrubbed) so test code can never steal the worker's grant |
| **Federation & UI** | Cloud console | **Built-in Okta, Auth0, Entra ID, Keycloak, Cloudflare & custom IdP presets**, live Mint & Exchange tester, and 500-row audit trail in **Settings › Agents › Identity (WAG)** |
| **Behavior enforcement** | Auth layer only | **Identity + Runtime Security Stack:** Pre-Tool/Pre-Commit Secret Guards, Read-Before-Edit, Privacy Vault, Cross-Family Code Auditor & Proxy Auto-Commit |

### Guards, Proxy, Auditor & Insi
- **Guards + Project-Scoped Approval Memory:** Enforce rules at action time and stop prohibited operations before they execute. Approved non-security file edits are remembered per project (`.incord/approved_edits.json`, manageable in **Settings › Guards**) to cut redundant prompts — while **read-before-edit**, **secret/credential blocks (Rule 4/5)**, and **commit/auditor gates** stay 100% enforced.
- **Proxy + Auto-Commit Guarantee:** Evaluates permission requests using project documents, standing beliefs, rules, and previous decisions. If an orchestrator or idle coding agent finishes work without committing, the Proxy automatically stages and commits safe project files (excluding `.incord/`, `.env`, keys, and DBs) after running the full in-process secret + open Code Auditor commit gate.
- **Cross-Family Code Auditor:** Independently reviews code changes and feeds findings back to the coding agent for correction, inspecting both primary outputs and structured metadata/embedded fields with a built-in self-contradiction guard so reproduced leaks or failures are never rationalized away.
- **Insi (Verification + Proactive Evolution Research):** Runs project checks, builds, tests, and multi-scanner security gates (`gitleaks`, `cargo audit`, `npm audit`, `zizmor`, `trivy`, `bandit`) in isolated clones with baseline-aware comparison so pre-existing findings in one subsystem never deadlock fixes in another. When **Research** is enabled, Insi proactively scans new developments in similar projects (GitHub, Hacker News, Hugging Face, ecosystem), evaluates fit against your codebase and docs, writes a new experimental design doc (`docs/experiments/<slug>.md`), implements and verifies the change against frozen `.insi-bench/` tests, and opens a draft PR with the full research brief.
- **Git worktrees:** Isolate parallel changes and provide a reviewable merge workflow.

These mechanisms support engineering oversight; they do not guarantee bug-free code or replace security review. Worktrees isolate Git changes, not operating-system privileges.

## Inmetric Local Insights & Live Model Benchmarks

Measure real engineering performance locally with zero cloud telemetry required:

- **Inmetric Insights (`inmetric` crate + Insights dashboard):** Tracks local token usage, cache hit rates, real vs. estimated compaction savings, Inmem recall latency, guard latency, auditor outcomes, and verified tasks per dollar — stored locally with optional opt-in Ed25519-signed, zero-PII community manifests for [incord.ai/benchmarks](https://incord.ai/benchmarks/).
- **Live User Model Benchmarks (`Settings › Model Table › Benchmark`):** Run live side-by-side benchmarks across your own connected CLIs and API models (TTFT, latency, tokens/sec, cost, and answer quality) so you pick the best model for your real workload instead of guessing from marketing charts.

## Work from anywhere

Use Watchman on Windows, macOS or Linux. Pair your phone to access your desktop workflow through the local network or relay, including when you are away from your computer, provided the desktop and connection remain available.

Agents can use Watchman's integrated browser, terminals and email capabilities for authorized workflows such as research and application testing. Voice mode lets you dictate tasks, hear responses and issue commands without typing. Rin, the animated 3D character, visualizes agent activity; customizable characters and pets are optional interface features.

## Supported agents

Watchman runs installed, authenticated coding agents, including:

| | | |
| --- | --- | --- |
| Claude Code | Codex | Cursor |
| Grok Build | OpenCode | Antigravity |
| Pi | omp | fx |
| Incord Code | Hermes | |

For API-based workflows, configure your own supported endpoints and credentials, including OpenAI, Anthropic, OpenRouter, Z.ai, Moonshot, xAI, Fal, and local Ollama. Model availability, authentication and usage limits depend on the selected integration and provider. Agent roles can use different providers and models within the same team.

## Quick start

> Install and log in to at least one agent first:
>
> - [Claude Code](https://claude.com/product/claude-code) - `claude auth login`
> - [Codex](https://developers.openai.com/codex/cli) - `codex login`
> - [Cursor CLI](https://cursor.com/cli) - `agent login`
> - [Grok Build](https://docs.x.ai/build/overview) - `curl -fsSL https://x.ai/cli/install.sh | bash` then `grok login`
> - [OpenCode](https://opencode.ai) - `opencode auth login`
> - [Antigravity](https://antigravity.google/docs/cli-install) (macOS/Linux) - `curl -fsSL https://antigravity.google/cli/install.sh | bash`, then run `agy` once to sign in
> - [Pi](https://pi.dev/) - `npm install -g @earendil-works/pi-coding-agent`
> - [omp](https://omp.sh) - `curl -fsSL https://omp.sh/install | sh`
> - [fx](https://fx.sh) - `curl -fsSL https://fx.sh/setup.sh | bash` then `fx login`
> - [Hermes Agent](https://github.com/NousResearch/hermes-agent) - macOS/Linux: `curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash`; Windows PowerShell: `iex (irm https://hermes-agent.nousresearch.com/install.ps1)`; then run `hermes model`

Download the all-in-one desktop installer from **[incord.ai/download](https://incord.ai/download)** or **[GitHub Releases](https://github.com/incordai/Watchman/releases/latest)** — or install in one line:

```bash
# macOS / Linux
curl -fsSL https://incord.ai/service/watchman.sh | bash
```

```powershell
# Windows (PowerShell)
irm https://incord.ai/service/watchman.ps1 | iex
```

Phone: open [watchman.incord.ai](https://watchman.incord.ai) and pair it from Watchman's **Settings › Phones & devices**, with a QR code or a code, on the same network or through the relay.

### First start

The first start downloads the local models (about 3.1 GB) and sets up Inmem. A small terminal under the progress ring shows each step: the engine, each model (search, speech, voice, text recognition, the local language model) and then every memory API answering before the app opens. It needs the internet for the downloads; without it, it says so and goes on by itself when the connection is back. A download that stops part-way offers **Restart installation**. Later starts only check that everything answers.

## Voice mode

Talk to your agents hands-free.

- **Speak, it types.** Your words go into the composer as you speak, transcribed on your computer. Turn on **Send after a pause** (off by default; 1, 2, 3 or 5 seconds) to send on its own, or say "send". It never sends while you are still talking, while your words are still being transcribed, or while the voice is speaking; anything you say meanwhile is kept and sent after.
- **Voice commands**, each with several phrasings: stop or start listening, quiet, sleep and wake, end voice mode, goodbye, chat mode (to the `/btw` side thread) and work mode. Approve and deny take exact phrases only. Other commands also match close pronunciations, for accents; **Teach your voice** records three takes of a command so it learns how you say it.
- **Clean input.** A voice detector cuts at your pauses, the character's own voice is never picked up again, and noise and filler words are dropped.
- **Read aloud & zero-token voice polish.** Full-sentence streaming replies, notifications and approval cards in the engine's Kokoro voice (or system voice fallback) without mid-sentence comma breaks, with natural pronunciation for numbers and financial shorthand (e.g., `$1.5 billion`, `$2.3M`, `1.5`), and on-device privacy detokenization before synthesis. Contextual follow-up acknowledgements avoid repeating `"On it, let me look into that"` mid-conversation, and saying `"come again"`, `"can you repeat that"`, `"say that again"`, or `"phir se bolo"` replays the last spoken reply locally with **zero LLM tokens**. Dictation in 12 languages via fast local STT with idle-gated background jobs so voice is never starved.
- **A character that works with you.** Rin, a 3D character, greets you ("Hi", or "Welcome back"), then acts out what the agent is doing: thinking at a desk while it reads, typing at a laptop while it edits, a laptop on her lap while tests run, a phone while it browses, waiting on the floor while it queues, a cheer when tests pass, a nod when you approve. Four sizes, extra large by default. Add your own `.vrm` characters and `.vrma` animations, or download more characters from the gallery; each download is checked against the gallery's list before use.

Pets (Ravi, and more from the pet gallery) keep you company in the terminal and the floating bar.

## Session continuity and cache management

- **The cache, watched.** Each session shows whether its prompt cache is warm or cold and how long it has left. A cold cache on a long context warns before sending; sending anyway starts a fresh session that carries the work over.
- **Compaction that pays for itself.** Between turns Watchman compacts only when the context is nearly full, or when compacting saves more than it costs within a few requests (cache pricing depends on the provider). Compaction runs in the background; a message you send meanwhile waits its turn.
- **Before the cache goes cold** (Settings › General): hand off and clear, compact, or do nothing.
- **Handoffs through Inmem.** Switching agent or model, starting a new session from a turn, or clearing the cache: the outgoing agent writes a handoff, and the next one starts from Inmem's session record, with the project's facts, topics and open items.

## Inmem service and retrieval

Watchman bundles Inmem and runs it on `127.0.0.1:9180`. On first start it installs it as a service of your OS (a scheduled task on Windows, a LaunchAgent on macOS, a systemd unit on Linux), and wires every agent it finds so they share one memory:

- **Memory that fills itself.** Every session and every code edit is captured as it happens, filed by project, and handed back when it is needed. No "remember this".
- **Guards and review.** Rules stop an agent mid-action before a bad call runs; the auditor reviews what an agent edited; the proxy answers permission requests the way you would, or asks you.
- **Resource-aware heavy-job queue & live CPU/GPU/RAM meter:** Builds and test runs from every agent wait in one queue capped to 60% of CPU cores and automatically queue additional heavy jobs whenever CPU exceeds 50% or memory runs low. Watchman's footer bar displays live 5-bar CPU, GPU, and RAM utilization (green `≤50%`, yellow `51–80%`, red `>80%`) with exact available headroom on hover.
- **Idle-gated embedding:** Live interactive Chat turns use instant Tantivy BM25 + topic recall and pause background embedding automatically, draining queued vectors after chat settles so live chat, voice, and active agents never contend with the embedder.
- **Code understanding.** A code index for 11 languages that agents query instead of reading whole folders.

Inmem is Incord AI's core memory, RAG, orchestration, and local model engine, licensed separately under Incord AI's Business Source License 1.1 / commercial terms. Watchman, `incode`, and `insi` are published separately.

## Local AI models

The bundled models below run on your computer. They download once from Incord, and Watchman does not charge per use for these local models. Connected coding agents may use external services and incur provider charges.

| Model | What for | Download |
|---|---|---|
| Search (Incord-RAG: embedder and reranker) | Finding memories and code by meaning | 692 MB |
| Speech, Fast (Incord-STT-Fast) | Speech to text in voice mode | 434 MB |
| Speech, Small (Incord-STT-Small), optional | More languages | 249 MB |
| Voice (Incord-TTS) | Reading replies aloud | 332 MB |
| Text recognition (Incord-OCR) | Reading text in images | 27 MB |
| Mini (Incord-Mini) | Background jobs such as session titles | 1.64 GB |

The Mini model needs at least 10 GB of memory. On a smaller computer it is not downloaded or shown, and background jobs are written by the agent you already use, on its cheapest model at low effort. Choose the speech model (Fast, Small or both) in **Settings › Local models**.

Optional and outside this: cloud memory sync and cloud boxes need a memory plan, and Chat research can use a paid search provider with your own key (it searches locally by default).

## Agents and background jobs

- Permission modes: Supervised, Auto-accept edits, Auto, Full access. Proxy modes: Off, Recommend, Decide.
- Sub-agents per agent, with their own model; `/btw` side questions on a cheap model at low effort.
- Background jobs: session titles, the code auditor and the proxy, each in **Settings › Background jobs**, showing what runs them.
- Terminals, a browser, notes, an Inbox for GitHub, GitLab, Linear and Jira, skills and plugins, companies, and team sync.

## Parallel development and agent tools

### Worktrees

Several agents can work on the same project at once without touching each other's files. An agent working alone edits the project folder directly. When you start another agent while one is already working (or waiting on you) in the project folder, the new one gets its own worktree when you send its first message: a separate checkout in `<project>-worktrees/` on its own `mc/…` branch, so the two never edit the same files. To keep it in the project folder anyway, pick "Current checkout" in the composer before sending, or turn off **Settings → Worktrees → A second agent gets its own worktree**.

You can watch the work as it happens. While an agent is working or waiting on you, its worktree appears as a card under the project in the left rail. Every worktree also has a card in the Worktrees section of the Sessions tab and the Changes panel. A card shows the branch, the lines changed, and each agent working there: its provider, what it is doing, how long it has been at it, and the files it has edited. A pulsing cursor marks the file it is writing now. Click an agent to open its conversation.

When an agent is done, finish its worktree from its card:

- **Merge** commits any uncommitted work, titled after the conversations that did it. Your Incord proxy then decides whether it should go in, the same way it answers permission requests in Auto mode. It judges from this project's brief, your standing rules, and how you decided before. Watchman hands it the evidence:
  - what the conversations asked for;
  - a dry-run merge that touches nothing;
  - the files changed;
  - which of those files other agents are changing right now;
  - the diff.
- **When the proxy decides:**
  - If it approves, the branch is merged into the branch your main checkout has out and the worktree is removed. Only the exact commit it reviewed is merged.
  - If it says not yet, its reason shows on the card, and **Merge anyway** lets you overrule it.
  - If it isn't sure, it passes the decision to you with its explanation.
  - If no proxy can answer (the memory engine isn't running), Watchman asks you in the app. Nothing merges on its own.
  - If the dry run finds both sides changed the same file, nothing is merged and Watchman names the files so you can resolve them in the worktree first.
- **Discard** asks first, then removes the worktree and its uncommitted changes. Work already committed stays on its branch.

Both keep the branch and the conversations, and are off while an agent there is still working. Git needs your name and email (`git config --global user.name` and `user.email`) before Merge can commit.

Finished and stale worktrees also clean themselves up automatically across every project: Watchman removes finished agent worktrees once merged/clean, removes failed or cancelled orchestrator subagent worktrees (`mc/orch-*`) immediately on failure or stop, and globally sweeps any abandoned `mc/orch-*` worktrees that are no longer owned by an active run or busy session. Worktrees another agent tool left in `.claude/worktrees/` are swept after two hours idle. Before removing a worktree, Watchman unlinks any untracked junction or symlink so shared `node_modules` are never emptied. Turn automatic sweeps off with **Settings → Worktrees → Remove finished worktrees**.

### Agent access to Watchman

Every agent Watchman runs can use its terminals (open, send, key, read, list) and its browser (open, read, click, type, snapshot, pick) during its turn.

Type `/operator` at the start of a composer message to give that thread access to the rest of Watchman. For example, `/operator start two Codex sessions: one to inspect the API and one to review the UI`, or `/operator list my notes`. The slash picker also offers this command. The transcript shows only the request text in a translucent amber bubble; Watchman removes the command from the request sent to the agent and supplies the local `app` CLI path and instructions on that turn. Later turns in the same thread can use the CLI without repeating `/operator`; other threads get only the terminal and browser tools. The CLI can act only during an active agent turn. The agent can run the shown `app --help` command for the exact JSON input fields.

- `models.list` shows available providers, models, settings, and permission modes.
- `sessions.start` opens a tab in the current project with a prompt. Set `placement: "right"` or `placement: "down"` to split the calling session's pane instead; `besideSessionId` selects another visible session pane in the project. Reuse the returned session ID as the next `besideSessionId` to build nested layouts. By default it submits the prompt; set `draft: true` to save it unsent without starting an agent turn. It accepts a provider, model, effort or other model settings, permission mode, and current checkout or new worktree choice. Omit `runtimeMode` to inherit the calling session's permission mode, or set it explicitly to override. It returns the new session ID as soon as the pane and prompt are accepted, so the agent can move it into a folder immediately.
- `worktrees.list` and `worktrees.create` list the project's checkouts and create a worktree on a named new or existing local branch; pass its path to `sessions.start` as `worktreeCwd`.
- `sessions.list` shows project sessions. `sessions.read` returns up to three recent user/assistant exchanges, with a cursor for older exchanges and a per-message character cap. `sessions.send` submits a follow-up to an idle session, while `sessions.draft` saves an unsent message for the user to review. `folders.list` and `folders.move` organize project sessions in sidebar folders, including a new folder.
- `notes.list` returns titles and short previews; `notes.read` returns one full note by ID; `notes.write` saves one.

Orchestration workers keep their existing scoped `control` workflow and do not receive this app access.

## Roadmap

Watchman is building toward one unified, local-first + cloud platform that gives solo builders, creators, and teams the capabilities big enterprise SaaS suites charge hundreds or thousands per month for — under your own rules, with zero forced subscriptions for local workflows. See [docs/ROADMAP.md](docs/ROADMAP.md) for detailed milestone tracking.

### 1. Autonomous Personal & Business Assistant Suite
- **Full Email & Inbox Automation:** Context-aware email response drafting, thread summarization, priority triage, automatic spam & promotional clutter removal, smart unsubscribe workflows, follow-up nudges, and approval-gated auto-replies matched to your personal & business tone.
- **Social Media & Community Management:** Multi-platform publishing, reply drafting, brand-voice consistency, spam/bot comment moderation, DM triage, audience sentiment tracking, and scheduled content calendars across X, LinkedIn, YouTube, Instagram, and Reddit.
- **Autonomous Deep Research & Market Intelligence:** Scheduled and on-demand multi-source research agents (web, news, social, academic, GitHub, competitor & pricing monitors) turning raw signals into executive briefings, SEO audits, and actionable strategy memos backed by our embedded Business, Marketing, Finance & Leadership KB.
- **Operations, CRM & Meeting Automation:** Contact/relationship memory, calendar negotiation & booking, invoice/proposal drafting, and owner-approved workflow execution across business departments (`CEO`, `Marketing`, `Finance`, `HR`, `IR`, `Operations`).

### 2. Next-Gen Coding, Quality, Identity & Multi-Agent Orchestration
- **Open-Standard Workload Identity (WAG) — Shipped:** Local-first Ed25519 `wag+jwt` issuer, JWKS/OIDC discovery, RFC 8693/7523 exchange, IdP federation presets, per-worker auto-mint/revoke, and sandbox token isolation across all connected agents.
- **Local Telemetry & User Model Benchmarks (`Inmetric`) — Shipped:** Local Insights dashboard, live user-runnable model benchmarking in Settings, and reproducible Harbor / Terminal-Bench / SWE-bench Live adapters ([incordai/watchman-benchmarks](https://github.com/incordai/watchman-benchmarks)).
- **Cross-Provider Quota & Smart Model Routing:** Automatic rotation across every connected subscription and API bucket (Claude Opus/Sonnet, Gemini, Codex/GPT, OpenRouter, local models) so strong models handle architecture/review while lean models execute scoped tasks.
- **Automated Quality, Evolution & Delivery Pipelines:** End-to-end verification loops combining Cross-Family Code Auditing, **Insi** proactive evolution research (`docs/experiments/` + frozen tests + rich draft PRs), Proxy Auto-Commit guarantees, visual UI diffing, accessibility & performance audits, and security/secret scanning.
- **Zero-Config Onboarding & Continuous Maintenance:** Instant repository mapping, automated tech-debt/dependency/security sweeps, scheduled background auditors, and full rollback-safe worktree isolation across any language stack.

### 3. Mobile: From PWA to Native iOS & Android Apps
- **Native iOS (App Store) & Android (Google Play) Apps:** Evolving the live [watchman.incord.ai](https://watchman.incord.ai) PWA into dedicated native mobile apps with instant push approval cards, biometric confirmation, offline-resilient sync, and ultra-low-latency streaming.
- **Full Mobile Command Center:** Hands-free voice conversations, live multi-agent mission control, diff & design review, terminal peeking, inbox/social approvals, and instant desktop or Cloud Box switching from anywhere.

### 4. Creative, Design, Promotional Video & Full 3D / Game Development Studio
- **AI Image, Video & Promotional Ad Studio:** Built-in creative pipelines inspired by modern cinema/ad studios (Higgsfield-style camera & motion control, product commercials, promotional reels, brand kits, thumbnails, lip-synced voiceovers, and storyboard-to-render automation).
- **UI/UX & Product Design Automation:** Interactive whiteboard, multi-screen design-system synthesis, responsive component generation, brand governance, and automated visual QA.
- **Full 3D & Game Development Pipelines (`Blender` · `Unity` · `Unreal Engine`):** Dedicated agent bridges and asset pipelines for **Blender** (procedural modeling, PBR texturing, rigging, animation, glTF optimization), **Unity**, and **Unreal Engine** — automating concept-to-3D assets, shaders, level assembly, gameplay scripting, lighting passes, and automated playtesting.

### 5. Incord Cloud Boxes — Run Everything Without a Computer
- **One-Click Always-On Cloud Workspaces:** Spin up dedicated, isolated **Incord Cloud Boxes** with Watchman, `Inmem`, `Inagent`, `Incode`, and GPU acceleration pre-wired — so you can code, run business assistants, manage socials/email, and render media 24/7 straight from a phone, tablet, or browser with **no local computer needed**.
- **Seamless Local ↔ Cloud Hybrid Sync:** Encrypted peer-to-peer memory sync between your laptop, desktop, phone, and Cloud Box so you can start on a phone, continue on desktop, and let the Cloud Box finish overnight.

### 6. Zero-Cost Local AI & Big-Models-on-Small-Devices R&D
- **More $0/Month Local Models:** Expanding one-click local open-weight model support across reasoning LLMs, code models, embeddings, rerankers, multilingual STT/TTS, vision/OCR, and local image/video generation — enabling **$0 recurring token cost** and complete privacy offline.
- **Frontier Models on Everyday Hardware (Active Research):** Pushing heavy model efficiency through sub-4-bit & ternary quantization, Matryoshka vector compression, speculative decoding, dynamic layer/KV-cache offloading, and hardware-aware GPU/NPU duty-cycle scheduling so larger, higher-intelligence models run smoothly on everyday laptops, Apple Silicon, mid-range GPUs, and smaller edge devices.

## Contributing and feedback

Watchman is an early-stage project. We welcome reproducible bug reports, compatibility feedback and small, focused pull requests. For larger changes, open an issue first — see [CONTRIBUTING.md](CONTRIBUTING.md).

When reporting a problem, include your OS, Watchman version, agent/provider, reproduction steps and relevant sanitized logs. Do not include API keys, private code or personal information.

## Privacy and control

Inmem and the bundled utility models run locally by default. Connected coding agents can send prompts, retrieved context and code to their respective providers according to their configuration. Optional cloud sync, relay access and paid search introduce additional network flows. Review your provider terms and Watchman settings before using sensitive repositories.

Watchman is designed to preserve project knowledge while letting you choose your models and govern their actions. It is not a claim that every connected service runs offline or that all data always stays on your device.

## Build from source

Supports macOS, Linux, and Windows.

Need Node.js 20+ and a current stable Rust toolchain. On Linux, ensure standard Tauri prerequisites are installed (e.g. `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libsoup-3.0-dev`, `libjavascriptcoregtk-4.1-dev`). On Windows, the installer bootstraps the [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) runtime when it is missing.

```bash
npm install
npm run tauri dev
```

### macOS packages

```bash
npm ci
npm run build:macos
```

The macOS build emits the app and a disk image under `target/release/bundle/`.

### Ubuntu / Debian packages

On an Ubuntu/Debian workstation, the repository can install the native Tauri prerequisites and build distributable Linux packages directly:

```bash
npm run setup:linux:deb
npm ci
npm run build:linux
```

The Linux build emits `.deb` and AppImage bundles under `target/release/bundle/`.
Tauri loads `src-tauri/tauri.linux.conf.json` automatically for Linux development and builds.

### Fedora / Enterprise Linux packages

On Fedora, or on an Enterprise Linux 10 system (registered RHEL, Rocky, Alma, CentOS Stream, Oracle), install an `.rpm` you built (see below). Enterprise Linux needs EPEL first, because `webkit2gtk4.1` is an EPEL package there — CRB is not needed to run Watchman. On Oracle Linux 10, `epel-release` does not enable `ol10_developer_EPEL`, which is the repository that provides that package. Enable it before installing the rpm:

```bash
# Enterprise Linux 10 only; skip on Fedora.
sudo dnf install -y epel-release   # RHEL: sudo dnf install -y https://dl.fedoraproject.org/pub/epel/epel-release-latest-10.noarch.rpm
# Oracle Linux 10, instead of epel-release:
# sudo dnf install -y oracle-epel-release-el10 dnf-plugins-core
# sudo dnf config-manager --set-enabled ol10_developer_EPEL
sudo dnf install ./Watchman-*.rpm
```

The `.rpm` declares its own runtime dependencies, so `dnf` pulls the WebKitGTK stack for you. Build it on Enterprise Linux 10 so it loads on both Fedora and EL 10. Building natively links the system WebKitGTK instead of the Ubuntu-built libraries shipped in the AppImage, which avoids graphics issues (e.g. `Could not create default EGL display`) on newer Mesa/Wayland systems.

To build it yourself instead — which also enables EPEL 10 and CRB automatically, since the -devel packages need CRB:

```bash
npm run setup:linux:fedora
npm ci
npm run build:fedora
```

That emits a `.rpm` under `target/release/bundle/rpm/`, installable with `sudo dnf install ./target/release/bundle/rpm/Watchman-*.rpm`. EL 9 and older are unsupported (`webkit2gtk4.1-devel` only exists in EPEL 10).

### Troubleshooting on Fedora / Wayland

The portable AppImage bundles Ubuntu-built Wayland libraries that can fail against newer Mesa drivers: the app aborts at startup with `Could not create default EGL display: EGL_BAD_PARAMETER`, or opens a blank window. The native `.rpm` above links the system WebKitGTK stack and does not have this problem — prefer it on Fedora.

### Windows packages

```bash
npm ci
npm run build:windows
```

The Windows build emits an NSIS installer under `target/release/bundle/nsis/`.
Tauri loads `src-tauri/tauri.windows.conf.json` automatically for Windows development and builds.

## Contributors

<a href="https://github.com/incordai/Watchman/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=incordai/Watchman" />
</a>


## Star History

<a href="https://www.star-history.com/?repos=incordai%2Finbrowse%2Cincordai%2Fwatchman&type=timeline&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=incordai/inbrowse%2Cincordai/watchman&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=incordai/inbrowse%2Cincordai/watchman&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=incordai/inbrowse%2Cincordai/watchman&type=date&legend=top-left" />
 </picture>
</a>

## Credits

Watchman stands on the work of these people and teams. Thank you, all of you.

| Project | By | In Watchman | Licence |
|---|---|---|---|
| [MonoCode](https://github.com/hardbeat920/monocode) | Nick and [its contributors](https://github.com/hardbeat920/monocode/graphs/contributors) | Where Watchman began: its design, and the code Watchman forked from MonoCode v0.4.2, whose history is kept in this repository | MIT |
| [SenseVoice-small](https://github.com/FunAudioLLM/SenseVoice) | FunAudioLLM, Tongyi Lab, Alibaba Group | Incord-STT-Fast: speech to text | [FunASR Model Licence v1.1](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE) |
| [Whisper small](https://github.com/openai/whisper) | OpenAI | Incord-STT-Small: speech to text in many languages | MIT |
| [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) and [misaki](https://github.com/hexgrad/misaki) | hexgrad | Incord-TTS: the voice, and its English pronunciation rules | Apache 2.0 |
| [PP-OCRv6 small](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_safetensors) | PaddlePaddle | Incord-OCR: reading text in images | Apache 2.0 |
| [Qwen3-Embedding-0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B) and [Qwen3-Reranker-0.6B](https://huggingface.co/Qwen/Qwen3-Reranker-0.6B) | The Qwen team, Alibaba Group | Incord-RAG: memory search | Apache 2.0 |
| [MiniCPM5-2B](https://huggingface.co/openbmb/MiniCPM5-2B) | OpenBMB | Incord-Mini: the local language model | Apache 2.0 |

Watchman and Inmem also use many open-source libraries, each under its own licence, listed in their `Cargo.toml` and `package.json`. The full notices, with the exact model versions, are in [NOTICE](NOTICE).

## License

Watchman is free and open source under the [Apache License 2.0](LICENSE), © 2026 Incord AI — free for personal, corporate, and commercial use with no Commons Clause restriction. The parts that come from MonoCode keep their original MIT notice in [LICENSE](LICENSE).

The core engine that powers Watchman's memory, hybrid RAG, voice, and orchestration backend — **Inmem** (`incord-memory-service`) — is **not** covered by Watchman's Apache-2.0 license and is licensed separately by Incord AI under Business Source License 1.1 / commercial terms. Public Incord open/source-available tools include **Watchman**, **incode** (Apache-2.0), and **Insi**. Provider names and logos are trademarks of their owners — see [NOTICE](NOTICE).
