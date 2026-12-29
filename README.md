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
  <strong>The intelligence layer for AI engineering — 100% Pure Rust, Native Rune GPU Desktop.</strong>
</p>

<p align="center">
  <a href="https://github.com/incordai"><img src="https://img.shields.io/badge/GitHub-incordai-181717?logo=github&logoColor=white" alt="Incord on GitHub" /></a>
  <a href="https://x.com/incordai"><img src="https://img.shields.io/badge/X-@incordai-000000?logo=x&logoColor=white" alt="Incord on X" /></a>
  <a href="https://www.linkedin.com/company/incordai"><img src="https://img.shields.io/badge/LinkedIn-incordai-0A66C2?logo=linkedin&logoColor=white" alt="Incord on LinkedIn" /></a>
  <a href="https://www.youtube.com/@incordai"><img src="https://img.shields.io/badge/YouTube-@incordai-FF0000?logo=youtube&logoColor=white" alt="Incord on YouTube" /></a>
</p>

<p align="center"><strong>Different agents. One memory. Your rules. Zero WebView. Zero MCP.</strong></p>
<p align="center">
  <a href="https://incord.ai">Website</a> · <a href="https://incord.ai/download">Download</a> · <a href="#benchmarks">Benchmarks</a> · <a href="#quick-start">Quick start</a> · <a href="#how-watchman-works">Architecture</a> · <a href="#autonomous-personal-assistant">Personal Assistant</a> · <a href="#supported-agents">Supported agents</a> · <a href="#workspace-structure">Workspace</a> · <a href="#roadmap">Roadmap</a> · <a href="#license">License</a>
</p>
<p align="center">
  <img alt="100% Pure Rust" src="https://img.shields.io/badge/Runtime-100%25%20Pure%20Rust%20%2B%20Rune%20GPU-DEA584?logo=rust&logoColor=white" />
  <img alt="Windows, macOS, Linux" src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-444444" />
  <img alt="Local-first" src="https://img.shields.io/badge/Architecture-Local--first-E78F72" />
  <img alt="Zero-MCP Local API" src="https://img.shields.io/badge/Zero--MCP-Direct%20Local%20HTTP%20API-2EA043" />
  <a href="https://incord.ai/benchmarks/"><img alt="Watchman Benchmarks" src="https://img.shields.io/badge/Benchmarks-Watchman%20Suite-38BDF8" /></a>
  <a href="https://huggingface.co/incordai"><img alt="Hugging Face" src="https://img.shields.io/badge/HuggingFace-incordai-FFD21E" /></a>
  <img alt="Apache 2.0" src="https://img.shields.io/badge/License-Apache--2.0-E78F72" />
</p>

**AI models have intelligence. Watchman gives them engineering experience — and cuts 60–95%+ of wasted prompt & tool tokens.**

Watchman is a **100% pure-Rust, Rune GPU-rendered**, local-first engineering workspace and agent harness by Incord AI — with **zero WebView, zero Electron, zero Node.js runtime, and zero MCP (`0 MCP`)**. It connects the coding agents you already use to persistent, structured project memory, transparent CLI output trimming, cross-provider orchestration, intelligent governance, and an automated zero-AI verification pipeline.

### Real Measured Token & Latency Savings (Top Highlights)

Every number below is measured directly against live local `Inmem` and `watchman-cli` release binaries (`watchman_adaptive_perf_v1` in [`incordai/watchman-benchmarks`](https://github.com/incordai/watchman-benchmarks) + **46/46 real end-to-end API & hook proofs** in [`scripts/checks/verify_real_api_proofs.ps1`](scripts/checks/verify_real_api_proofs.ps1)):

| Where tokens & time normally burn | How Watchman eliminates it | Measured savings / speed |
| --- | --- | --- |
| **Noisy CLI build, test, git, container & lint walls** | **Transparent `PreToolUse` auto-trim (`inmem trim`) across 45+ CLI families** (`cargo`, `git`, `npm`/`pnpm`/`yarn`, `pytest`, `jest`, `docker`, `kubectl`, `tsc`, `eslint`, etc.) — compresses on **call #1**, preserves exact exit codes, skips pipes/redirects/mutating commands, tracks live `saved Xk tok` in the footer | **97.95% CLI output token reduction** (benchmarked) |
| **30–50 MCP tool JSON schemas sent on every turn** | **Zero-MCP direct local HTTP APIs** across `Inmem`, `Inagent`, `Inveda`, `Insi`, `Inbrowse`, `Incu`, and `Incode` | **-97.73% vs. Eager MCP** · **-95.06% vs. Deferred MCP** (**5K–15K tokens/turn**) |
| **Repeatedly grepping repos & reading 1,000+ line files** | **One-shot AST `code_trace` + symbol-level recall (`Inmem`)** returns ranked call paths, symbol bodies, and decisions in one ~2K-token pack + `code_claim`/`code_release` lock coordination | **15K–30K tokens/lookup** · **`97 ms` `code_trace`** · **`14 ms` recall** |
| **Re-running tool calls & losing raw outputs** | **Adaptive Tool Records + lossless Zstd `RAW_BLOBS`** with background **0-LLM filter promotion** (`watchman_filter_promotion`) and deterministic read replay | **`19 ms` Zstd roundtrip** · **0 AI tokens** for filter learning |
| **Re-explaining repo setup & losing context on switch/limit** | **Compact `session/packet` handoffs, prefix-stability cache guard & proactive 98% failover** across accounts and providers (60s per-account quota heartbeat + cold-cache handoff divider) | **5K–15K tokens/session** · **0 wasted retries on exhausted accounts** |
| **Repeating failed commands & dead-end loops** | **Cross-provider Mistake Gate + topic-linked lessons** holds after 2 consecutive failures until root cause is logged | **20K–50K+ tokens / avoided loop** |
| **Background checks, docs edits & browser DOM bloat** | **0-AI Static Checks + 0-AI Insi tests** (AI Auditor & Research opt-in OFF by default), zero-token `.md`/docs guard fast path, and compact `[id]` annotated DOM extraction | **0 AI tokens** for default checks · **`40 ms` `browser-host` stdio** |
| **Giant static chat persona & instruction prompts** | **Hybrid conversational & business RAG** retrieves only the top 3–5 cards (~400–800 tokens) out of **11,785** pre-embedded cards | **Thousands of tokens/turn** |
| **Heavy Electron / WebView2 desktop overhead** | **100% Pure Rust + Rune GPU** (`#![forbid(unsafe_code)]` across UI, kit, terminal, browser & desktop) + `--single-panel` quick launch + native GPU Mermaid diagrams | **1 native process** (~153–200 MB RAM vs. 5–8 WebView processes / 350–650 MB) |

Combined across multi-session engineering and personal workflows, Watchman cuts **60–95%+ of exploratory, schema, and CLI-output token waste** compared to stateless agents with MCP — lowering API bills, keeping prompt caches warm, and working identically across **all 12 supported coding CLIs** and direct model APIs with zero MCP required. See our reproducible **Successful Tasks per Dollar** benchmark suite (with Terminal-Bench [`tbench.ai/run`](https://www.tbench.ai/run), SWE-bench Live, and [Hugging Face](https://huggingface.co/incordai) adapters) at **[incord.ai/benchmarks](https://incord.ai/benchmarks/)**, **[incordai/watchman-benchmarks](https://github.com/incordai/watchman-benchmarks)**, and the [live interactive dashboard](https://incordai.github.io/watchman-benchmarks/).

Start with an idea. Research it, design the architecture, assemble a team of agents, implement in parallel, review the changes, run tests and approve the result — from one workspace. Switch models without abandoning the knowledge your project has accumulated.

Use your existing supported subscriptions or configure your own model APIs. Watchman does not sell tokens or charge per request for its local models. External providers and optional cloud services have their own costs and terms.

> **Download Watchman (All-in-One Installer):** Get the latest desktop installer for **macOS**, **Windows**, and **Linux** (bundling Watchman, `Inmem`, `Inagent`, `Insi`, `Incode`, and the local sandbox with GPU & Web Push support) at **[incord.ai/download](https://incord.ai/download)** or **[GitHub Releases](https://github.com/incordai/Watchman/releases/latest)**, or open the Mobile Web App at **[watchman.incord.ai](https://watchman.incord.ai/)**. Report issues through [GitHub Issues](https://github.com/incordai/Watchman/issues).

## Watchman in action

<p align="center">
  <a href="https://incord.ai/dl/watchman.mp4">
    <img src="assets/watchman-demo-poster.jpg" alt="Watchman live orchestration & 3D voice walkthrough" width="840" />
  </a>
</p>
<p align="center">
  <a href="https://incord.ai/dl/watchman.mp4"><strong>▶ Play full HD demo video (1080p MP4) →</strong></a> · <a href="assets/watchman.mp4">Repo video (<code>assets/watchman.mp4</code>)</a> · <a href="https://www.youtube.com/watch?v=nPksrR6Lo_U">YouTube overview</a>
</p>

<p align="center"><img src="assets/readme-watchman-system.svg" alt="Watchman system architecture" width="100%"></p>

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
| **Adaptive CLI Trimming & Tool Records (`watchman_adaptive_perf_v1`)** | Real `inmem trim` savings, lossless Zstd `RAW_BLOBS` roundtrip, AST `code_trace`, recall, and `browser-host` stdio latency | **97.95%** CLI trim savings · **`19 ms`** Zstd roundtrip · **`97 ms`** `code_trace` · **`14 ms`** recall · **`40 ms`** `browser-host` · **46/46** real pre-deploy API & hook proofs |
| **Native Rust vs. WebView Desktop** | Idle RAM, UI process count, and headless render speed | **1 native process**, ~153–200 MB Working Set (vs. 5–8 WebView2 processes / 350–650 MB), 0 Node.js/JS runtime ([PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md)) |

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
| AI changes need supervision | Guards, an intelligent permission proxy, isolated per-project Agent Board, and independent code auditing |
| Code looks correct but fails in practice | Insi verification, builds, tests and pre-commit checks |
| Work stops when you leave your desk | Paired mobile access, notifications, floating MiniBar, and hands-free voice workflows |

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

Watchman monitors the prompt cache (with dual 5-minute / 1-hour dome telemetry), supports background context compaction, and creates handoffs through Inmem. When you switch models or agents, the next session starts with relevant project facts, topics and open items rather than an empty conversation. The code index supports 11 languages.

## Plan before you code — Engine Orchestrator

The engine-driven orchestrator prepares the engineering foundation before implementation: research, requirements, architecture, code tree, design direction, documentation and a dynamic per-milestone + per-part roadmap. Work is allocated on the Task Board & isolated per-project Agent Board and delegated to specialized sub-agents in isolated Git worktrees with the exact project context.

- **Cross-provider teams & price-aware routing:** Combine a strong planner, parallel coding workers, an independent reviewer and lightweight background models across Claude Code, Codex, Antigravity, Cursor, OpenCode, Hermes, Incord Code, and direct APIs (OpenAI, Anthropic, Z.ai, OpenRouter, Moonshot, xAI, Fal, Ollama, and Local Mini) with automatic fallback and a multi-key pool.
- **Worktree isolation & global auto-cleanup:** Every parallel worker runs in its own isolated Git worktree (`mc/orch-*`). Completed changes integrate cleanly via checkpoint patches; failed, cancelled, or stale subagent worktrees and temporary branches are automatically cleaned up globally across every project so worktrees never pile up.
- **Quality & verification gates:** Every worker receives acceptance rules, baseline commit scoping (judging only changed code), secret scanning, independent code auditing, and Insi test verification before a task closes.

## Autonomous Personal Assistant

Beyond coding sessions, Watchman includes a local-first **Autonomous Personal Assistant** right inside its single-stream conversational Chat window:

- **Single-stream conversational experience:** Greetings, research updates, inbox digests, and replies flow in one clean conversation stream — no rigid split partitions or cramped boxes on small screens.
- **Four daily dotted-art briefings:** Fixed `Morning`, `Afternoon`, `Evening`, and `Night` greetings rendered with Watchman's animated dot-matrix art, live weather, Health & Personal DNA tips, summarizing overnight emails, WhatsApp messages, drafts awaiting approval, calendar updates, and research highlights.
- **Auto-evolving Research Radar:** Automatically builds a personalized watchlist from your User DNA interests, developer focus, websites, and chat community signals (`r/...`), fetching fresh live headlines via Google News RSS, Hacker News, Reddit, and live website SEO checks on a configurable heartbeat (default every 4 hours).
- **Email, Calendar & WhatsApp watchers with Owner Approval Gate:** Monitors Gmail, Google Calendar, and WhatsApp in the background, filters out promotional/bank notification spam, and prepares reply drafts that always wait for your explicit approval before anything is sent.
- **Privacy Shield (zero-knowledge local PII vault):** Masks your name, location, email, phone, contacts, payment cards, and custom vault secrets into opaque `{{...}}` tokens before cloud LLM requests — and detokenizes streaming replies synchronously on-device before rendering in Chat or sending to TTS so cloud models never see your private details and you always see/hear real names.
- **Approval-gated Web3 payments:** Supports preparing unsigned EVM transactions (BNB, ETH, Polygon, Base) pushed via WalletConnect to your mobile wallet so you always approve and sign on your own phone.
- **User DNA, Uma Project Memory, Outreach Lead Graph & Social Growth Copilot:** Full live `dna.redb` User / Agent / Company / Policy DNA (3D Helix, identity, WhatsApp/Email contacts with E.164 fixer, voice fingerprints, watchlist holdings & learning map), live workspace project & `inmem` memory tools inside Uma Chat, **Outreach & Leads** targeting by active project, audience (`Users`, `Developers`, `Investors / VCs`, `Design Partners`, `Community`), research platforms (`LinkedIn`, `X`, `GitHub`, `HN`, `Reddit`) with a GPU **Lead Network Graph**, and a **Social Growth Copilot** that researches live niche trends across platforms and prepares ready-to-edit / ready-to-schedule drafts — backed by a locked Permanent AI Soul and bundled **11,785-card 100% pre-embedded hybrid RAG knowledge base** (`redb` + Tantivy BM25 + 256-dim Matryoshka `int8` vectors).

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

### Guards, Proxy, Auditor, Project Board & Insi
- **Guards + Project-Scoped Approval Memory:** Enforce rules at action time and stop prohibited operations before they execute. Approved non-security file edits are remembered per project (`.incord/approved_edits.json`, manageable in **Settings › Guards**) to cut redundant prompts — while **read-before-edit**, **secret/credential blocks (Rule 4/5)**, and **commit/auditor gates** stay 100% enforced.
- **Centralized Per-Project Agent Board:** Isolated per project via cryptographic SHA-256 `board:<16-hex>` IDs with `@proxy`, `@auditor`, `@insi`, `@coder`, and subagent `Pending → Heartbeat Ping → Completed` hook chains so every inter-agent conversation and review stays transparent and never leaks across projects.
- **Proxy + Auto-Commit Guarantee:** Evaluates permission requests using project documents, standing beliefs, rules, and previous decisions. Dynamic `docs/ROADMAP.md` milestones & per-milestone sub-parts sync directly into Proxy briefs and clear automatically on completion.
- **Cross-Family Code Auditor:** Independently reviews code changes and feeds findings back to the coding agent for correction, inspecting both primary outputs and structured metadata/embedded fields with a built-in self-contradiction guard so reproduced leaks or failures are never rationalized away.
- **Insi (Verification + Proactive Evolution Research):** Runs project checks, builds, tests, and multi-scanner security gates (`gitleaks`, `cargo audit`, `npm audit`, `zizmor`, `trivy`, `bandit`) in isolated clones with baseline-aware comparison so pre-existing findings in one subsystem never deadlock fixes in another.
- **Git worktrees:** Isolate parallel changes and provide a reviewable merge workflow.

These mechanisms support engineering oversight; they do not guarantee bug-free code or replace security review. Worktrees isolate Git changes, not operating-system privileges.

## Inmetric Local Insights & Live Model Benchmarks

Measure real engineering performance locally with zero cloud telemetry required:

- **Inmetric Insights:** Tracks local token usage, cache hit rates, real vs. estimated compaction savings, Inmem recall latency, guard latency, auditor outcomes, and verified tasks per dollar — stored locally with optional opt-in Ed25519-signed, zero-PII community manifests for [incord.ai/benchmarks](https://incord.ai/benchmarks/).
- **Live User Model Benchmarks (`Settings › Model Table › Benchmark`):** Run live side-by-side benchmarks across your own connected CLIs and API models (TTFT, latency, tokens/sec, cost, and answer quality) so you pick the best model for your real workload instead of guessing from marketing charts.

## Work from anywhere

Use Watchman on Windows, macOS or Linux. Pair your phone to access your desktop workflow through the local network or relay, including when you are away from your computer, provided the desktop and connection remain available.

Agents can use Watchman's integrated zero-WebView Chromium CDP browser, native GPU terminals, and native `rustls` SMTP/IMAP email capabilities for authorized workflows such as research and application testing. Voice mode lets you dictate tasks, hear responses, and issue commands without typing, paired with the native `wgpu` 3D Expressive Uma Bust and optional pets.

## Supported agents

Watchman runs installed, authenticated coding agents, including:

| | | |
| --- | --- | --- |
| Claude Code | Codex | Cursor |
| Grok Build | OpenCode | Antigravity |
| GitHub Copilot | Pi | omp |
| fx | Incord Code | Hermes |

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
- **Read aloud & zero-token voice polish.** Full-sentence streaming replies, notifications and approval cards in the engine's Kokoro voice (or system voice fallback) without mid-sentence comma breaks, with natural pronunciation for numbers and financial shorthand (e.g., `$1.5 billion`, `$2.3M`, `1.5`), and on-device privacy detokenization before synthesis. Saying `"come again"`, `"can you repeat that"`, `"say that again"`, or `"phir se bolo"` replays the last spoken reply locally with **zero LLM tokens**. Dictation in 12 languages via fast local STT with idle-gated background jobs so voice is never starved.
- **3D Expressive Uma Bust & Pets:** Native `wgpu` 3D Expressive Uma Bust reacts live to agent activity, voice state, and Desktop Air HUD; pets (Ravi and more from the pet gallery) keep you company in the composer runner and floating MiniBar.

## Session continuity and cache management

- **The cache, watched.** Each active session shows whether its prompt cache is warm or cold with dual 5-minute and 1-hour dome telemetry and exact model context window (`used / limit`). A cold cache on a long context warns before sending; sending anyway starts a fresh session that carries the work over.
- **Compaction that pays for itself.** Between turns Watchman compacts only when the context is nearly full, or when compacting saves more than it costs within a few requests. Compaction runs in the background; a message you send meanwhile waits its turn.
- **Before the cache goes cold** (Settings › General): hand off and clear, compact, or do nothing.
- **Handoffs through Inmem.** Switching agent or model, starting a new session from a turn, or clearing the cache: the outgoing agent writes a handoff, and the next one starts from Inmem's session record, with the project's facts, topics and open items.

## Inmem service and retrieval

Watchman bundles Inmem and runs it on `127.0.0.1:9180`. On first start it installs it as a service of your OS (a scheduled task on Windows, a LaunchAgent on macOS, a systemd unit on Linux), and wires every agent it finds so they share one memory:

- **Memory that fills itself.** Every session and every code edit is captured as it happens, filed by project, and handed back when it is needed. No "remember this".
- **Guards and review.** Rules stop an agent mid-action before a bad call runs; the auditor reviews what an agent edited; the proxy answers permission requests the way you would, or asks you.
- **GPU-first policy & resource-aware heavy-job queue:** Machines with a GPU run embeddings/reranking strictly on GPU (waiting for GPU availability instead of silently degrading to CPU), while CPU-only machines default cleanly to CPU. Watchman's footer bar displays live 5-bar CPU, GPU, and RAM utilization (green `≤50%`, yellow `51–80%`, red `>80%`) with exact available headroom on hover.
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
- Native GPU terminals, zero-WebView Chromium CDP browser, notes, Inbox for GitHub/GitLab/Linear/Jira/Azure DevOps, skills and Claude plugins marketplace, companies, and P2P team sync.

## Parallel development and agent tools

### Worktrees

Several agents can work on the same project at once without touching each other's files. An agent working alone edits the project folder directly. When you start another agent while one is already working (or waiting on you) in the project folder, the new one gets its own worktree when you send its first message: a separate checkout in `<project>-worktrees/` on its own `mc/…` branch, so the two never edit the same files. To keep it in the project folder anyway, pick "Current checkout" in the composer before sending, or turn off **Settings → Worktrees → A second agent gets its own worktree**.

When an agent is done, finish its worktree from its card:
- **Merge** commits uncommitted work, passes the diff + dry-run merge to your Proxy, and merges only the exact reviewed commit when approved.
- **Discard** asks first, then removes the worktree and uncommitted changes while preserving committed work on its branch.
- Finished and stale worktrees (`mc/orch-*` and `.claude/worktrees/*`) clean themselves up automatically while unlinking junctions/symlinks safely so shared `node_modules` are never emptied.

### Agent access to Watchman

Every agent Watchman runs can use its terminals (`open`, `send`, `key`, `read`, `list`) and its browser (`open`, `read`, `click`, `type`, `snapshot`, `pick`) during its turn. Type `/operator` at the start of a composer message to give that thread full access to Watchman's local CLI (`models.list`, `sessions.*`, `worktrees.*`, `folders.*`, `notes.*`).

## Workspace Structure

The pure-Rust Cargo workspace (`Cargo.toml`, Rust 2024 edition) is split cleanly into 7 library crates and 2 native binaries:

- `crates/watchman-theme` — Dark/Light liquid-glass color tokens, bundled Geist & Zen Dots fonts, typography, global responsive viewport metrics, and pet sprites.
- `crates/watchman-icons` — Bundled SVG vector icon packs (Lucide, Hugeicons, Material, Provider glyphs).
- `crates/watchman-kit` — Glass/neumorphic UI primitives, WGSL liquid-water & dome shaders, and automated workspace layout/line-count invariant tests.
- `crates/watchman-term` — Pure-Rust ConPTY/PTY terminal emulator (`alacritty_terminal`) with dirty-row `rune::grid()` rendering and smart `Ctrl+C`/`Ctrl+V` clipboard support.
- `crates/watchman-browser` — Native zero-WebView Chromium CDP browser host, URL validator, viewport presets, and screenshot capture bridge.
- `crates/watchman-engine` — Canonical service configuration (`memory_engine/config.rs`), centralized endpoint registry (`engine_api.rs`), 5-repo companion bridges, orchestrator parity engine, native `rustls` SMTP/IMAP wire, `quinn` QUIC `moq-lite-07` live transport, AES-256-GCM `WMV1`/`WMK1` vault, Haru intake/voice pipeline, and local/mobile RPC server.
- `crates/watchman-ui` — Rune desktop shell, floating MiniBar, standalone Quick Composer & GameWindow, pages (Workspace, Project Board, Chat, Memory, Network, Design Studio, Automations, Settings), and non-blocking reactive state.
- `apps/watchman-desktop` — Native desktop binary (`watchman.exe` / `watchman`).
- `apps/watchman-cli` — Headless CLI binary (`watchman-cli`).

## Scratchpad & `.incord/` Integrations

Watchman uses `.incord/` for agent orchestration, verification, and session continuity:
- `.incord/watch.toml` — Shared `inmem` + `insi` automated background watch checks (every subsystem + Insi security catalog).
- `.incord/layout.toml` — Machine-enforced engineering folder layout rendered into [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- `.incord/plans/` — Active milestone & orchestration plans.
- `.incord/handoffs/` — Cross-session handoffs mirrored with `inmem`.
- `.incord/worktrees/` — Isolated Git worktrees for parallel sub-agent workers.
- `.incord/temp/` — Working scratchpad and check logs (gitignored).

## Documentation

Every project document lives under `docs/` and opens with a machine-checked `## Index`:

- [docs/PRD.md](docs/PRD.md) — Users, product scope, core capabilities, success criteria, non-goals, and hard red lines.
- [docs/ROADMAP.md](docs/ROADMAP.md) — Milestone plan with sub-agent-ready parts and explicit acceptance tests.
- [docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md) — Platform, companion service, security, performance, and dependency assumptions.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Multi-crate architecture, 5-repo companion topology, scratchpad integrations, and machine-rendered folder layout.
- [docs/DESIGN.md](docs/DESIGN.md) — Brand identity, liquid-glass tokens, typography, spacing, components, motion, states, accessibility, and app checklist.
- [docs/PROCESS.md](docs/PROCESS.md) — Engineering workflow, orchestrator/worktree lifecycle, scratchpad conventions, and release process.
- [docs/VERIFICATION.md](docs/VERIFICATION.md) — Static invariants, unit suites, live 77-endpoint checks, watch loop, and desktop smoke checklist.
- [docs/SECURITY.md](docs/SECURITY.md) — Loopback isolation, `#![forbid(unsafe_code)]`, Risk Guard fail-closed gating, secrets redaction vault, and scanners.
- [docs/CONVENTIONS.md](docs/CONVENTIONS.md) — Rust crate boundaries, `<2,000`-line limit, zero-hardcode config/API discipline, and Rune UI rules.
- [docs/RUNBOOK.md](docs/RUNBOOK.md) — Service ports, build/stage commands, troubleshooting, log locations, and rollback steps.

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
- **Automated Quality, Evolution & Delivery Pipelines:** End-to-end verification loops combining Cross-Family Code Auditing, **Insi** proactive evolution research, Proxy Auto-Commit guarantees, visual UI diffing, accessibility & performance audits, and security/secret scanning.

### 3. Mobile: From PWA to Native iOS & Android Apps
- **Native iOS (App Store) & Android (Google Play) Apps:** Evolving the live [watchman.incord.ai](https://watchman.incord.ai) PWA into dedicated native mobile apps with instant push approval cards, biometric confirmation, offline-resilient sync, and ultra-low-latency streaming.
- **Full Mobile Command Center:** Hands-free voice conversations, live multi-agent mission control, diff & design review, terminal peeking, inbox/social approvals, and instant desktop or Cloud Box switching from anywhere.

### 4. Creative, Design, Promotional Video & Full 3D / Game Development Studio
- **AI Image, Video & Promotional Ad Studio:** Built-in creative pipelines for product commercials, promotional reels, brand kits, thumbnails, lip-synced voiceovers, and storyboard-to-render automation.
- **UI/UX & Product Design Automation:** Interactive GPU whiteboard, multi-screen design-system synthesis, responsive component generation, brand governance, and automated visual QA.
- **Full 3D & Game Development Pipelines (`Blender` · `Unity` · `Unreal Engine`):** Dedicated agent bridges and asset pipelines for Blender, Unity, and Unreal Engine.

### 5. Incord Cloud Boxes — Run Everything Without a Computer
- **One-Click Always-On Cloud Workspaces:** Spin up dedicated, isolated **Incord Cloud Boxes** with Watchman, `Inmem`, `Inagent`, `Incode`, and GPU acceleration pre-wired — accessible straight from a phone, tablet, or browser.
- **Seamless Local ↔ Cloud Hybrid Sync:** Encrypted peer-to-peer memory sync between your laptop, desktop, phone, and Cloud Box.

### 6. Zero-Cost Local AI & Big-Models-on-Small-Devices R&D
- **More $0/Month Local Models:** Expanding one-click local open-weight model support across reasoning LLMs, code models, embeddings, rerankers, multilingual STT/TTS, vision/OCR, and local image/video generation.
- **Frontier Models on Everyday Hardware (Active Research):** Sub-4-bit & ternary quantization, Matryoshka vector compression, speculative decoding, dynamic layer/KV-cache offloading, and hardware-aware GPU/NPU duty-cycle scheduling.

## Build from source

Requires only a current stable **Rust toolchain** (zero Node.js, zero npm, zero WebView2, zero WebKitGTK). Supports Windows, macOS, and Linux.

```powershell
# Type-check & strict lint (0 errors, 0 warnings)
cargo check --workspace --all-targets
cargo clippy --workspace --all-targets --locked -- -D warnings

# Run full workspace test suite
cargo test --workspace

# Verify docs, layout, watch.toml, scratchpad folders, and code invariants
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/checks/scratchpad_and_docs.ps1

# Verify all 77 live local companion endpoints
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify_live_apis.ps1

# Build native release binaries (watchman desktop + watchman-cli)
cargo build --release -p watchman-desktop --bin watchman
cargo build --release -p watchman-cli --bin watchman-cli
```

### Platform packages

```powershell
# Windows (.zip + SHA-256 + NSIS installer in installer/watchman-installer.nsi)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package-windows.ps1
```

```bash
# macOS (.app bundle + DMG)
bash scripts/package-macos.sh

# Linux (AppImage / bundle)
bash scripts/package-linux.sh
```

> Looking for the archived Tauri v2 + React codebase? It is preserved on the [`legacy-tauri`](https://github.com/incordai/Watchman/tree/legacy-tauri) branch.

## Contributing and feedback

Watchman is an early-stage project. We welcome reproducible bug reports, compatibility feedback and small, focused pull requests — see [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [SECURITY.md](SECURITY.md), and [CHANGELOG.md](CHANGELOG.md). When reporting a problem, include your OS, Watchman version, agent/provider, reproduction steps and relevant sanitized logs. Do not include API keys, private code or personal information.

## Privacy and control

Inmem and the bundled utility models run locally by default. Connected coding agents can send prompts, retrieved context and code to their respective providers according to their configuration. Optional cloud sync, relay access and paid search introduce additional network flows. Review your provider terms and Watchman settings before using sensitive repositories.

## Contributors

<a href="https://github.com/incordai/Watchman/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=incordai/Watchman" />
</a>

## Star History

<a href="https://www.star-history.com/?repos=incordai%2Finbrowse%2Cincordai%2Fwatchman&type=timeline&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=incordai/inbrowse%2Cincordai/watchman&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=incordai/inbrowse%2Cincordai/watchman&type=date&theme=light&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=incordai/inbrowse%2Cincordai/watchman&type=date&legend=top-left" />
 </picture>
</a>

## Credits

Watchman stands on the work of these people and teams. Thank you, all of you.

| Project | By | In Watchman | Licence |
|---|---|---|---|
| [MonoCode](https://github.com/hardbeat920/monocode) | Nick and [its contributors](https://github.com/hardbeat920/monocode/graphs/contributors) | Where Watchman began: its design, and the code Watchman originally forked from MonoCode v0.4.2 (preserved on `legacy-tauri`) | MIT |
| [SenseVoice-small](https://github.com/FunAudioLLM/SenseVoice) | FunAudioLLM, Tongyi Lab, Alibaba Group | Incord-STT-Fast: speech to text | [FunASR Model Licence v1.1](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE) |
| [Whisper small](https://github.com/openai/whisper) | OpenAI | Incord-STT-Small: speech to text in many languages | MIT |
| [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) and [misaki](https://github.com/hexgrad/misaki) | hexgrad | Incord-TTS: the voice, and its English pronunciation rules | Apache 2.0 |
| [PP-OCRv6 small](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_safetensors) | PaddlePaddle | Incord-OCR: reading text in images | Apache 2.0 |
| [Qwen3-Embedding-0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B) and [Qwen3-Reranker-0.6B](https://huggingface.co/Qwen/Qwen3-Reranker-0.6B) | The Qwen team, Alibaba Group | Incord-RAG: memory search | Apache 2.0 |
| [MiniCPM5-2B](https://huggingface.co/openbmb/MiniCPM5-2B) | OpenBMB | Incord-Mini: the local language model | Apache 2.0 |

## License

Watchman is free and open source under the [Apache License 2.0](LICENSE), © 2026 Incord AI — free for personal, corporate, and commercial use with no Commons Clause restriction.

The core engine that powers Watchman's memory, hybrid RAG, voice, and orchestration backend — **Inmem** (`incord-memory-service`) — is **not** covered by Watchman's Apache-2.0 license and is licensed separately by Incord AI under Business Source License 1.1 / commercial terms. Public Incord open/source-available tools include **Watchman**, **incode** (Apache-2.0), and **Insi**. Provider names and logos are trademarks of their owners — see [NOTICE](NOTICE).
