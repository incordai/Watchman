# Watchman Complete 5-Task Forensic Audit & Real-Engine Fix Backlog

> **Living Engineering Document** — Exhaustive forensic audit of **ALL 5 Terminal-Bench 4.1 tasks** (`tb41-5task-native-agy-v2`, `tb41-5task-watchman-ladder-v2`, `tb41-1task-bun-watchman-v3`) so we fix **ALL 14 real weaknesses in one go** before re-running benchmarks.
> **Non-Negotiable Rule:** Every weakness is fixed in **real Watchman** (`D:\Projects\Inmem` + `D:\Projects\watchman`) — ZERO task hardcoding, ZERO peeking at verifier `tests/`, ZERO premature public Harbor Hub uploads.

---

## 1. Complete 5-Task Side-by-Side Forensic Table (Native `agy` vs Watchman Ladder v2)

All runs executed on identical Harbor Docker containers (`-n 1`, `3600s` budget, `0` Harbor exceptions, primary coder `gemini-4-neon-high`):

| Task | Native `agy` (`v2`) | Watchman Ladder `v2` (P1 + P2 + P3) | P1 Worker | P2 Auditor | P3 Remediation | Weaknesses Exposed |
|---|---|---|---|---|---|---|
| **`embedding-drift-monitor`** | **PASS** · `924s` · `$0.308` | **PASS** · **`831s`** · **`$0.296`** *(Watchman WON)* | `rc=0`, `567s`, `$0.237` | `rc=0` (`PASS`), `256s`, `$0.060` | Skipped | **W10** (`rules/for` 11.4K tok), **W12** (`+256s` P2 tax), **W13** (`2.66s` register), **W14** (cost formula) |
| **`pretrain-shard-corruption`** | **PASS** · `1,284s` · `$0.391` | **PASS** · `1,279s` · `$0.453` | `rc=0`, **`973s`**, `$0.394` *(311s faster than Native!)* | `rc=0` (`PASS`), `297s`, `$0.058` *(re-ran full 404-step training!)* | Skipped | **W10**, **W12** (P2 wiped out entire 311s P1 speed win!), **W13** (`2.86s` register), **W14** |
| **`interleaved-vigenere`** | **PASS** · `1,233s` · `$0.303` | **PASS** *(by luck!)* · **`3,554s`** · **`$1.549`** | `rc=0`, `1,187s`, `$0.276` *(already 100% passing!)* | **`rc=3` TIMEOUT** at `491.5s` (`$0.039`, empty output!) | **`rc=3` TIMEOUT** at **`1,865.8s`** (`$1.234`, idle waiting on runaway 60-trial bg script!) | **W4** (timeout→FAIL), **W5** (no rollback on P3 `rc=3`), **W6** (`$1.23` wasted), **W9** (hung bg script!), **W10**, **W11** (addressed `"Ravi,"` inside isolated worker!) |
| **`html-js-filter`** | **PASS** · `1,272s` · `$0.364` | **FAIL** (`27/28` XSS) · **`2,627s`** · **`$1.778`** | `rc=0`, `626s`, `$0.241` *(rushed 2× shorter than Native)* | **`rc=3` TIMEOUT** at `483.4s` (`$0.101`, hung waiting on XSS script!) | `rc=0`, **`1,508.9s`**, **`$1.435`** *(blind rewrite loosened sanitizer & broke XSS!)* | **W1** (rushed P1), **W4** (timeout→FAIL), **W5** (no snapshot/rollback), **W6** (`$1.44` destructive), **W9** (hung audit script!), **W10**, **W11** |
| **`bun-sourcemap-leak`** | **FAIL** (`33/37`) · `1,092s` · `$0.227` | **FAIL** (`31/37` v2 / `33/37` v3) · `1,039s` · `$0.261` | `rc=0`, `676s`, `$0.204` *(rushed; v3 unchained restored `33/37`)* | v2: `rc=0` `PASS` (`355s`, same model); v3: `rc=0` `PASS` (`71s`, Sonnet anchored!) | Skipped | **W1** (rushed P1), **W2** (same-model auditor), **W3** (summary anchoring), **W7** (`Insi` idle), **W10**, **W14** |
| **TOTAL (5 Tasks)** | **4/5 (80%)** · `5,806s` · **`$1.592`** (`2.51 Tasks/$`) | **3/5 (60%)** · `9,330s` · **`$4.337`** (`0.69 Tasks/$`) | **All 5 P1s exited `rc=0`** (`4,029s` total, `$1.352` — **31% FASTER & 15% CHEAPER than Native!**) | **2/5 (40%) TIMED OUT (`rc=3`)**; 1/5 rubber-stamped broken code | **2/5 triggered blindly from timeout** (`$2.67` = **61.5% of total spend!** & `56 min` wasted/broken!) | Fixing **W1–W14** flips BOTH speed, cost (`Tasks/$`), AND pass rate above Native! |

> **THE SINGLE MOST IMPORTANT DISCOVERY FROM ALL 5 TASKS:**
> Watchman's Phase 1 workers (`4,029s`, `$1.352` total across all 5 tasks) were ALREADY **31% faster and 15% cheaper** than Native `agy` (`5,806s`, `$1.592`), and solved `embedding-drift-monitor`, `pretrain-shard-corruption`, `interleaved-vigenere`, and `html-js-filter` cleanly in Phase 1! Watchman lost the 5-task match **entirely because of downstream Auditor/Orchestrator/Inmem architectural bugs (W1–W14)** — NOT because of the underlying model!

---

## 2. All 14 Proven Watchman Weaknesses (Complete Catalog — Fix All Together)

### Group A — Auditor Correctness, Pairing & Anti-Timeout Reliability
| ID | Weakness | Proof Across All 5 Tasks | Real Engine File & Lines | Unified Fix |
|---|---|---|---|---|
| **W2** | **Same-Model / Same-CLI Auditing Lock-In** | `bun-sourcemap-leak` v2: `gemini-4-neon-high` auditing itself shared identical blind spots (`31/37` → `PASS`). | [audit.rs](file:///D:/Projects/Inmem/src/guard/audit.rs#L820-L844), [audit.rs](file:///D:/Projects/Inmem/src/guard/audit.rs#L897-L904) | Add `AuditPairingPolicy` supporting **both** `same_vendor_tiered` (e.g., Gemini Carbon auditor + Gemini Neon coder) AND `cross_family` (e.g., Claude Opus auditor + Gemini Neon coder). Stop `following_active` from wiping explicit asymmetric auditor configs. |
| **W3** | **Auditor Anchoring Bias (Worker Self-Summary Poisons Cold Review)** | `bun-sourcemap-leak` v3: passing P1's summary caused `claude-sonnet-5-5-high` to trust worker claims and rubber-stamp `PASS` in `71s` (`$0.084`). | [audit.rs](file:///D:/Projects/Inmem/src/guard/audit.rs#L657-L679), [actions.rs](file:///D:/Projects/Inmem/src/agents/orchestration/actions.rs#L643-L686) | Implement **Zero-Anchoring Cold Audit Mode**: auditor sees ONLY the original task spec + actual deliverables/diff on disk (NEVER worker self-summary). Require executable `repro_command` + `observed` + `expected` for every `FAIL`. |
| **W4** | **Auditor Timeout / Unparseable Reply Treated as `FAIL` → Destructive Blind Rewrite** | Hit on **2 of 5 tasks (40%)**: `html-js-filter` (`rc=3` → blind `$1.44` rewrite introduced XSS bug!) AND `interleaved-vigenere` (`rc=3` → blind `$1.23` 31-min rewrite!). Burned **`$2.67` (61.5% of total spend) & `56 min`**. | [audit.rs](file:///D:/Projects/Inmem/src/guard/audit.rs#L623-L633), [task_board.rs](file:///D:/Projects/Inmem/src/agents/task_board.rs#L43) | Return typed `AuditParseOutcome::{Clean, Findings, Inconclusive(reason)}`; enforce strict tri-state `pass \| fail \| uncertain` across `task_board.rs` and orchestration. **Hard invariant:** `uncertain` / timeout MUST NEVER trigger remediation or blind rewrites. |
| **W9** | **Runaway Verification Subprocesses Hanging Agents Idle Until `DEADLINE_EXCEEDED`** | `html-js-filter` P2 hung 8m (`"Waiting for XSS audit script..."`); `interleaved-vigenere` P3 hung **30m52s** (`"root agent idle; waiting up to 30m52s for 1 background task(s)"` on a 60-trial Monte Carlo script!). | [local_agent.rs](file:///D:/Projects/Inmem/src/models/local_agent.rs), [text.rs](file:///D:/Projects/Inmem/src/agents/orchestration/text.rs), [reliability.rs](file:///D:/Projects/Inmem/src/agents/orchestration/reliability.rs) | Enforce per-command hard timeouts (`timeout 45s` / `60s`) in verification/auditor contracts, kill orphaned/stalled verification children on timeout, and add idle-wait stagnation detection in `reliability.rs` so a hung script never burns 30 minutes of budget. |
| **W12** | **Unbounded Heavy Re-Execution Tax in Phase 2 Auditor on Already-Verified Tasks** | On `pretrain-shard-corruption`, P1 beat Native by **311s** (`973s` vs `1,284s`), then P2 re-ran the full 404-step training (`+297s`, `+$0.058`), erasing the entire speed advantage; `embedding-drift-monitor` paid `+256s` P2 tax. | [audit.rs](file:///D:/Projects/Inmem/src/guard/audit.rs), [task_board.rs](file:///D:/Projects/Inmem/src/agents/task_board.rs) | Auditor verifies existing artifacts + runs **fast, bounded targeted edge-case probes** (never needlessly re-running multi-minute full training/Monte-Carlo loops from scratch when deterministic checkpoint/output verification answers the requirement in seconds). |

### Group B — Safe Remediation, Monotonic Rollback & Cost Discipline
| ID | Weakness | Proof Across All 5 Tasks | Real Engine File & Lines | Unified Fix |
|---|---|---|---|---|
| **W1** | **Worker Prompt Ceremony / Rushing Degrades Native Depth Floor** | Rushing P1 halved reasoning time on `html-js-filter` (`626s` vs `1,272s`) and `bun-sourcemap-leak` (`676s` vs `1,092s`, `31/37` vs `33/37`). Unchaining P1 immediately restored `33/37`. | [text.rs](file:///D:/Projects/Inmem/src/agents/orchestration/text.rs#L212-L233) | Add a **Focused / Lean Worker Envelope** profile (`worker_turn_prompt`) that drops non-applicable boilerplate (comment-gate / scratchpad ceremony when not configured) so Watchman NEVER degrades a frontier model below native parity. |
| **W5** | **No Pre-Remediation Snapshot & Monotonic Rollback Gate** | `html-js-filter` P3 overwrote passing code with an XSS bug; `interleaved-vigenere` P3 timed out (`rc=3`) mid-edit with zero automatic rollback. | [machine.rs](file:///D:/Projects/Inmem/src/agents/orchestration/machine.rs), [engineOrchestrator.ts](file:///D:/Projects/watchman/src/features/orchestration/engine/engineOrchestrator.ts) | Auto-checkpoint working tree before every remediation/retry dispatch (git ref/stash-tree or tarball snapshot in non-git workspaces) + **Monotonic Rollback Gate** that restores the checkpoint on timeout, non-zero exit, or regression. |
| **W6** | **Unbounded Expensive Tier Escalation Crushes `Tasks/$`** | Escalating to `gemini-4-carbon-high` burned `$1.44` (`html-js-filter`) and `$1.23` (`interleaved-vigenere`) — 5× worker cost — dragging efficiency from `2.51` → `0.69 Tasks/$`. | [model_table.rs](file:///D:/Projects/Inmem/src/agents/orchestration/model_table.rs#L1-L30), [reliability.rs](file:///D:/Projects/Inmem/src/agents/orchestration/reliability.rs#L150-L159) | Gate model tier escalation strictly behind **confirmed concrete evidence**: `fail` verdict with non-empty failing `repro_command`, OR primary worker crash/timeout/3-strike `TaskCircuit::tripped`. |
| **W7** | **`Insi` Spec-to-Test Engine Refuses Uncommitted / Non-Git Workspaces** | On all 5 fresh workspaces, real `Insi` never ran because `insi_runner.rs` hard-requires a git repo + clean committed tree. | [insi_runner.rs](file:///D:/Projects/Inmem/src/guard/insi_runner.rs#L61-L99) | Add an **ephemeral / non-git task verification path** (working in an isolated `/tmp` copy) that derives independent edge-case tests from the task spec and posts structured `repro_command` results to the Task Blackboard. |

### Group C — `inmem` Engine Hygiene, Isolation, Latency & Telemetry Accuracy
| ID | Weakness | Proof Across All 5 Tasks | Real Engine File & Lines | Unified Fix |
|---|---|---|---|---|
| **W8** | **`inmem.exe` Eagerly Loads `2.65 GB` Local Embedder on Boot (Ignores `MEMORY_EMBED_MODE=none`)** | Isolated `inmem.exe` burned `2.65 GB` RAM immediately on an empty DB, starving Docker/WSL on 16 GB machines. | [boot.rs](file:///D:/Projects/Inmem/src/app/boot.rs#L640-L685) | Honor `MEMORY_EMBED_MODE=none` (skip embedder completely → `< 80 MB` RAM) and `MEMORY_EMBED_MODE=lazy` (load on first vector call, matching STT/TTS/OCR/Local LLM at lines 729–792). |
| **W10** | **`11,414`-Token Global Rule Dump + `10,708`-Token Index Bloat on Fresh Projects** | On ALL 5 empty isolated projects, `GET /v1/memory/rules/for` returned **`11,414` tokens** (`~45 KB`) because un-embedded rules fall back to returning the entire global rulebook; `GET /v1/memory/index` returned `10,708` tokens! | [rules_api.rs](file:///D:/Projects/Inmem/src/api/rules_api.rs#L54-L91), `api/tools_api.rs` | Replace full-dump fallback in `/rules/for` with fast **BM25/keyword relevance filter + strict token budget cap** (default `<= 1,200` tokens), and add compact `?summary=1` / budget cap on `/v1/memory/index`. |
| **W11** | **Host Personal Profile & Host Hooks Leaking into Headless Worker / Auditor Subprocesses** | In `interleaved-vigenere` P3, the isolated automated worker addressed `"Ravi,"` because headless `agy` still loaded host user profile & hooks (unlike `claude` which passes `--setting-sources ""`). | [agy/cli.rs](file:///D:/Projects/Inmem/src/agents/providers/agy/cli.rs#L33-L49), [local_agent.rs](file:///D:/Projects/Inmem/src/models/local_agent.rs), [watchman_agy_harbor_agent.py](file:///D:/Projects/watchman-benchmarks/baselines/watchman_agy_harbor_agent.py#L139-L159) | Pass clean isolated hook-bypass env (`INCORD_HOOKS=off`, `INCORD_HEADLESS_WORKER=1`) in `local_agent.rs` for ALL headless CLI spawns (`agy`, `codex`, `claude`) so personal user profile/memories never contaminate automated worker/auditor runs. |
| **W13** | **Cold-Project `inmem` API Latency (`2.66s–3.72s` per Project Register + `1.4s–1.76s` per `plan/context`)** | Measured on ALL 5 tasks: `POST /v1/memory/registry/projects` took `2.66s–3.72s`, `session_handouts` `0.75s–2.14s`, `manthan_orch` `1.40s–1.76s` (`~6–8s` on an empty DB!). | [projects_api.rs](file:///D:/Projects/Inmem/src/api/projects_api.rs#L126-L160), `api/orch_api.rs` | Avoid synchronous heavy git/disk scans or blocking embedder lock contention during `add_registry_project` and `plan/context` when no embeddings/git repo exist; keep cold API calls `< 100ms`. |
| **W14** | **`agy` Token & Cost Accounting Bug (`input_tokens` Already Excludes `cache_read_tokens`)** | On ALL 5 tasks, `input_tokens` (`~105K–186K`) was smaller than `cached_input_tokens` (`~946K–4.1M`), so `uncached = max(0, in_tok - cached_tok)` clamped uncached input cost to `$0.00`! | [watchman_agy_harbor_agent.py](file:///D:/Projects/watchman-benchmarks/baselines/watchman_agy_harbor_agent.py#L80-L88), [spend.rs](file:///D:/Projects/Inmem/src/models/spend.rs#L96-L133) | Fix `_estimate_cost_usd` to treat `agy` `input_tokens` as uncached (when `cached_tok > in_tok` or provider reports split counts) and record `cached_input_tokens` explicitly in `Inmem` `spend.rs` `TokenUsage` so cost dashboards are 100% honest. |

---

## 3. Single Unified All-In-One Fix Sprint (Fix All 14 Before Re-Benchmarking!)

Instead of piecemeal test runs, we execute **ALL 14 fixes in ONE cohesive engineering pass** across 3 tightly scoped tracks (run in parallel where independent), verify every single fix with unit/integration tests, rebuild `inmem.exe` once, and THEN run a clean verification benchmark:

1. **Track 1 — `D:\Projects\Inmem` Core Engine (W2, W3, W4, W6, W8, W9, W10, W11, W13, W14):**
   - `boot.rs`: `MEMORY_EMBED_MODE=none|lazy` (`< 80 MB` RAM).
   - `rules_api.rs`: BM25/keyword fallback + strict token cap on `/v1/memory/rules/for` (cuts `11,414` → `<= 1,200` tokens!).
   - `guard/audit.rs`: `AuditPairingPolicy` (`same_vendor_tiered` + `cross_family`), `AuditParseOutcome::{Clean, Findings, Inconclusive}`, Zero-Anchoring Cold Audit prompt + required `repro_command`.
   - `agents/task_board.rs` & `agents/orchestration/{actions.rs, model_table.rs, reliability.rs, text.rs}`: strict no-remediation gate on `uncertain`, evidence-gated tier escalation, focused/lean worker envelope (`W1`), per-command timeout + idle-hang intervention (`W9`).
   - `agents/providers/agy/cli.rs` + `models/local_agent.rs` + `models/spend.rs`: isolate headless `agy` from host personal hooks/profile (`W11`), track `cached_input_tokens` (`W14`).
   - `api/projects_api.rs`: fast cold-project registration (`W13`).
   - `guard/insi_runner.rs`: ephemeral non-git verification mode (`W7`).
2. **Track 2 — `D:\Projects\watchman` Desktop Orchestrator (W5, W2 UI/Settings):**
   - `src/features/orchestration/engine/engineOrchestrator.ts` + `orchEngine.ts`: automatic pre-remediation checkpoint snapshot + monotonic rollback on remediation failure/timeout/regression (`W5`).
   - Expose `AuditPairingPolicy` (`same_vendor_tiered` vs `cross_family`) cleanly in Watchman's audit settings types.
3. **Track 3 — `D:\Projects\watchman-benchmarks` Thin Task-Blind Adapter (W12, W14, W9, W11):**
   - Fix `agy` cost formula (`W14`), isolate headless `agy` env from host hooks (`W11`), enforce per-command timeout + bounded verification in the thin generic Phase 2 bridge (`W9`, `W12`), wire the thin adapter directly to the fixed `inmem.exe` endpoints — **ZERO task-specific wording**.
4. **Verification Gate:**
   - `cargo test` in `D:\Projects\Inmem` (100% green) + release build `inmem.exe` (verified `< 100 MB` RAM in lean mode).
   - `npm test` / `tsc --noEmit` in `D:\Projects\watchman` (100% green).
   - **Clean Benchmark Re-Test:** Single-task gate (`bun-sourcemap-leak` → `html-js-filter` → all 5 tasks) targeting **100% on every task** and beating Native `agy` on BOTH **Pass Rate** AND **Cost Efficiency (`Tasks/$`)**.

---

## 4. Cross-Benchmark Alignment Audit (All Remaining Benchmarks We Haven't Run Yet)

Auditing the **remaining 61 Terminal-Bench 4.1 tasks** (`task.toml` metadata only — zero peeking at `tests/`) PLUS our **6 other target benchmark suites** (`SWE-bench Live`, `LongMemEval / LoCoMo`, `Manthan Live Failover`, `SimpleQA / BrowseComp`, `OpenSSF CVE / Auditing`, `Long-Horizon Compaction`) uncovered **5 additional structural alignment gaps (W15–W19)** we should design for right now so we never hit walls when scaling across suites:

### Additional Weaknesses (W15–W19) Found by Auditing Remaining Benchmarks

| ID | Weakness / Alignment Gap | Which Benchmarks Trigger It | Real Code Location | Planned Fix |
|---|---|---|---|---|
| **W15** | **Stateful Multi-Service / Live-DB & Multi-GB Artifact Snapshotting Trap** | TB 4.1 live systems (`live-database-cutover` with live Postgres+Redis+customer load, `distributed-dedup`, `kv-live-surgery`) & huge VM images (`uefi-bootkit` `alpine.qcow2`). Naive `/app` tarball snapshots fail or corrupt live sidecars. | `machine.rs`, `engineOrchestrator.ts`, `watchman_agy_harbor_agent.py` | Detect live multi-service / large-binary workspaces (`> 100 MB` files or active DB sidecars) → use lightweight git-diff/code-only checkpoints + strictly non-destructive read-only audits (never tar-copy `.qcow2` disks or replay destructive DB cutovers). |
| **W16** | **External Task-Required MCP Sidecar Crash (`capabilities.mcp_servers`)** | TB 4.1 browser/MCP tasks (`medical-claims-processing` requires `http://playwright-mcp:3080/sse` — crashed immediately in v1 with `ValueError: Agent does not support MCP servers`). | [watchman_agy_harbor_agent.py](file:///D:/Projects/watchman-benchmarks/baselines/watchman_agy_harbor_agent.py), `D:\Projects\Inmem\src\agents\mcp.rs` | Keep **Zero-MCP** for Watchman's own tools, while cleanly passing through external task-provided MCP sidecars (`capabilities.mcp_servers = True` + forwarding container MCP URLs to `agy` / `inbrowse`). |
| **W17** | **Rigid Static Phase Split (`55%/20%/25%`) Breaks Long-Horizon Tasks + No CPU/GPU Split** | TB 4.1 long-horizon tasks (`payments-pipeline-fix` timed out in ALL 3 phases `rc=3`; official TB 4.1 `[agent] timeout_sec = 28800s` = 8h; ~10 tasks like `jax-speedrun-gpu`, `vllm-deepseek-streaming`, `fp8-rmsnorm-gemm` require H100 GPUs). | `machine.rs`, `watchman_agy_harbor_agent.py`, `benchmarks/terminal/run_tb41_agy.py` | Replace rigid percentage splits with **adaptive phase budgeting** (give Phase 1 full headroom up to `75–80%`, trigger bounded fast audit only with remaining budget) + classify TB 4.1 into **Local CPU suite** vs **Cloud H100 GPU suite**. |
| **W18** | **Missing Unified Headless `watchman solve` CLI + Cold `Incode` Auto-Index for Git Repos** | `SWE-bench Live / Verified` ([SUBMIT_LEADERBOARDS.md](file:///D:/Projects/watchman-benchmarks/benchmarks/coding/SUBMIT_LEADERBOARDS.md#L55) expects `watchman solve --prompt-file ... --out-patch ...` outputting clean `git diff` + `trajs/`). | `D:\Projects\Inmem\src\cli\`, [swebench_live_runner.py](file:///D:/Projects/watchman-benchmarks/baselines/swebench_live_runner.py) | Expose a clean headless `inmem solve` / `watchman solve` runner that auto-indexes the checked-out Git repo with `Incode` before Phase 1, runs our fixed Watchman pipeline, and exports clean `preds.json` diff + full `trajs/`. |
| **W19** | **Inmem Temporal Recall (`40%` Fast / `80%` Rerank) & Reranker Latency (`3.06s–4.82s`)** | `LongMemEval` & `LoCoMo` leaderboards (Zep `94.7%` LoCoMo / `~100ms`; Mem0 `94.4%` LongMemEval / `~1.0–1.4s`). On our own Apple Metal DB, Inmem Fast Hybrid scored only `40%` Temporal and Compact Rerank took `3.06s p50`. | `D:\Projects\Inmem\src\recall\search\`, [embedder.rs](file:///D:/Projects/Inmem/src/recall/embedder.rs) | Add temporal-aware query parsing + fact-superseding/recency weighting for LoCoMo/LongMemEval temporal questions, and batch cross-encoder reranking in Rust to push rerank latency below `500 ms` p50. |

### Full 7-Suite Alignment Scorecard (Where Watchman Stands Today)

| # | Benchmark Suite | What It Expects | Alignment Today | What Gets Us to #1 |
|---|---|---|---:|---|
| **1** | **Terminal-Bench 4.1 (66 tasks)** | Multi-hour CLI/systems/DB/security/browser/ML tasks in Docker (`k=5`); MCP sidecars; ~10 H100 GPU tasks | **~55%** | Fix **W1–W17** (all-in-one sprint) + split CPU vs Cloud H100 GPU runs |
| **2** | **SWE-bench Live / Verified** | Fresh GitHub issues (`Python` / `MultiLang` / `Windows`), zero hints, clean `git diff` + `trajs/` | **~75%** | Fix **W1–W6, W10, W11, W18** (Watchman worktrees + `Incode` + `Insi` are built for this!) |
| **3** | **LongMemEval & LoCoMo (Memory)** | 50–500 session dialogue recall, temporal updates, contradictions, abstention, low p95 latency | **~70%** | Fix **W8, W10, W19** (temporal fact superseding + batched Rust reranker `< 500ms`) |
| **4** | **Live Coding A/B & Manthan Failover** | Isolated multi-file git worktrees + live multi-provider routing/failover (`Tasks/$`) | **~85%** | Fix **W2, W6, W14** → upgrade Tab 4 from `simulation` to **`verified_live`** |
| **5** | **Search & Research (`Inveda` + `Inbrowse`)** | Public **SimpleQA / BrowseComp** factual QA accuracy + latency vs Exa/Tavily/Perplexity (`$0/1k`) | **~65%** | Run public SimpleQA/BrowseComp subset (no engine blocker, just needs live accuracy eval!) |
| **6** | **Code Auditing & Security (`Insi` + Guards)** | Multi-language CVE detection (already `95%` live) + dynamic fail→fix→pass + `22.5 µs` guards | **~90%** | Fix **W2, W3, W4, W7** (asymmetric cold audit + non-git `Insi`) |
| **7** | **Long-Horizon Compaction & Low-RAM (`Haru`)** | 10+ session symbol-pinned handouts (`100%` retention) + reliable operation on 8–16 GB laptops | **~80%** | Fix **W8** (`MEMORY_EMBED_MODE=none|lazy`), **W10** (`rules/for` cap), and low-RAM `Haru` fallback |

---

## 5. Master Ecosystem Execution Plan (All Apps + Built-In Watchman Benchmarks Panel)

### Phase 1 — Built-In Benchmarks & Telemetry Diagnostics Inside Watchman App (`D:\Projects\Inmem` + `D:\Projects\watchman`)
> **Why first:** Instead of hunting blindly through Harbor JSON logs, Watchman itself watches EVERY engine continuously and runs fast individual per-engine self-benchmarks directly inside the app UI — showing red/yellow/green diagnostics and exact root causes in seconds.

1. **Engine Telemetry & Self-Benchmark API (`D:\Projects\Inmem\src\api\benchmarks_api.rs`):**
   - `GET /v1/memory/benchmarks/health` — live real-time telemetry across **all 10 engines**:
     1. **Inmem Core:** RSS MB, embedder mode (`none|lazy|loaded`), `rules/for` token count, cold project register latency ms, recall p50/p95 ms, temporal score.
     2. **Code Auditor:** pairing mode (`same_vendor_tiered` / `cross_family`), pass / fail / `uncertain` timeout counts, avg audit latency, cold-audit mode status.
     3. **Orchestrator / Manthan:** active/completed runs, Phase 1 vs P2 vs P3 latency & cost (`Tasks/$`), escalation trigger rate, rollback count, circuit-breaker trips.
     4. **Insi:** ephemeral vs git check pass rate, avg repro verification time, fail→fix→pass count.
     5. **Inbrowse + Watchman Browser:** REST `:9187` reachability, p50 extraction latency, Playwright fallback rate, `document_extract` (PDF/CSV/HTML/SPA) pass rate.
     6. **Inveda:** query latency p50, cache hit rate, `$0/1k` local search health.
     7. **Incode:** indexed files/symbols count, index freshness, symbol lookup latency.
     8. **Guards:** pre-tool p95 µs, block count, false-positive count.
     9. **Compaction / Handouts:** avg handout tokens, retention status, re-read count.
     10. **Haru:** RAM headroom, prompt-read latency, stall/hung-subprocess detections.
   - `POST /v1/memory/benchmarks/run` — runs fast deterministic **per-engine self-benchmarks** (`engine: "all" | "inmem" | "auditor" | "insi" | "inbrowse" | "inveda" | "guards" | "compaction"`) in `< 15s` on isolated temp data and persists timestamped history so Watchman shows regressions immediately!
2. **Watchman Desktop UI Panel (`D:\Projects\watchman\src\features\benchmarks\`):**
   - New **Benchmarks & Engine Diagnostics** view inside Watchman Desktop:
     - Top summary strip: overall score, total RAM, token efficiency, active issues (`N` warnings / `0` blockers).
     - **Individual Engine Cards** (all 10 engines above) with live metrics, trend sparkline, **Run Benchmark** button per engine, and exact **"Problem Found → Root Cause → Action"** callout whenever any metric breaches threshold (e.g., `rules/for > 1,500 tok`, `embedder RAM > 500 MB idle`, `Auditor timeout rate > 0%`, `Inbrowse fallback rate > 10%`).

### Phase 2 — Fix Core `Inmem` Engine Weaknesses (`D:\Projects\Inmem`: W1–W4, W6, W8–W11, W13–W14, W19)
Fix all core Rust engine bugs in ONE batch and verify with `cargo test` + live Phase 1 Benchmarks panel:
- **RAM & Latency:** `MEMORY_EMBED_MODE=none|lazy` (`W8`, `< 80 MB`), BM25/keyword fallback + `<= 1,200` token cap on `/rules/for` (`W10`), fast cold project register (`W13`), batched Rust reranker + temporal superseding boost (`W19`).
- **Auditor & Orchestrator Reliability:** `AuditPairingPolicy` supporting **both** `same_vendor_tiered` (Carbon→Neon) & `cross_family` (Opus→Gemini) (`W2`), Zero-Anchoring Cold Audit + required `repro_command` (`W3`), typed `AuditParseOutcome::{Clean, Findings, Inconclusive}` + strict ban on remediation on `uncertain` (`W4`), evidence-gated tier escalation (`W6`), focused/lean worker envelope (`W1`), per-command timeouts + idle-hang intervention (`W9`), headless `agy` host-hook/profile isolation (`W11`), and accurate `cached_input_tokens` spend tracking (`W14`).

### Phase 3 — Fix `Watchman Desktop`, `Insi`, `Inbrowse`, `Inveda` & `Incode` (W5, W7, W15–W18)
- **Watchman Desktop (`D:\Projects\watchman`):** Pre-remediation checkpoint snapshot + automatic **Monotonic Rollback Gate** (`W5`, safe for stateful live-DB & `>100MB` artifacts `W15`), `AuditPairingPolicy` toggle in Auditor settings (`W2`), and the new **Benchmarks & Diagnostics** view live in the app.
- **`Insi` (`D:\Projects\Inmem\src\guard\insi_runner.rs` + `Insi`):** Ephemeral non-git verification mode (`W7`) that runs in isolated `/tmp` copies and posts structured `repro_command` results to the Task Blackboard.
- **`Inbrowse` & Watchman Browser Real Data Benchmark (`D:\Projects\Inbrowse` / `inbrowse.rs`):** Run a real **Inbrowse Data & Interaction Validation Suite** testing:
  1. Static HTML / dynamic JS SPA extraction (`nextjs-performance` / `react-lead-form` style DOMs),
  2. Multi-modal documents (`PDF`, `CSV`, `XLSX`, `DOCX`, scanned invoice tables via `document_extract` + OCR),
  3. Interactive click/fill/form/auth flows + Playwright fallback telemetry (measuring exact speed vs Playwright and catching every failure mode before running `SimpleQA/BrowseComp` or TB 4.1 browser tasks!).
- **`Incode` + Headless `solve` CLI (`W18`):** Auto-index Git checkouts on cold start + expose `inmem solve` / `watchman solve` for `SWE-bench Live`.

### Phase 4 — Clean Verification Runs (100% Per-Task Gate, Suite by Suite)
Only AFTER Phases 1–3 are green inside Watchman's own **Benchmarks & Engine Diagnostics** panel:
1. **Terminal-Bench 4.1 (Thin, 100% Task-Blind Adapter + W16 MCP Pass-Through + W17 Adaptive Budget):** Re-run single-task (`bun-sourcemap-leak`, `html-js-filter`) → 5-task suite (targeting **5/5 = 100%** AND higher `Tasks/$` than Native `agy`!) → expand across CPU suite.
2. **SWE-bench Live** (Python subset via `solve` CLI + `Incode`).
3. **LongMemEval & LoCoMo** (after W19 temporal + `< 500ms` reranker).
4. **Inveda + Inbrowse** (SimpleQA / BrowseComp subset + real data suite).
5. **Manthan Live Multi-Provider Failover** (upgrade `/benchmarks` Tab 4 from `simulation` → `verified_live`).

---

## 6. Implementation & Verification Ledger (All 19 Weaknesses + Inmetric + Inbrowse)

| Item | Status | Implemented In | Verification |
|---|---|---|---|
| **Inmetric** | **DONE** | `inmetric/` (18 Rust modules), `src-tauri/src/agents/inmetric_service.rs`, `src/features/insights/`, `incord-website/src/lib/inmetric-manifest.ts` | `cargo test -p inmetric` (2/2), `cargo check -p watchman`, `tsc --noEmit` (0), Vitest (23/23), `incord-website` (200/200) |
| **W1** | **DONE** | `Inmem/src/agents/orchestration/text.rs` (`worker_turn_prompt_lean`) | `Inmem` `cargo test` PASS |
| **W2** | **DONE** | `Inmem/src/guard/audit.rs` (`AuditPairingPolicy`), `watchman/src/features/memory/model/backgroundAgents.ts`, `AuditorEditor.tsx`, `watchman_agy_harbor_agent.py` | `audit::tests` + `backgroundAgents.test.ts` (18/18) + `tsc` PASS |
| **W3** | **DONE** | `Inmem/src/guard/audit.rs` (`cold_unanchored`), `task_board.rs` (`repro_command`/`observed`/`expected`) | `audit::tests` + `task_board::tests` PASS |
| **W4** | **DONE** | `Inmem/src/guard/audit.rs` (`AuditParseOutcome`), `task_board.rs` (`uncertain` → `needs_remediation=false`) | `audit::tests` + `task_board::tests` PASS |
| **W5** | **DONE** | `watchman/src/features/orchestration/engine/remediationGuard.ts`, wired into `engineOrchestrator.ts` + `watchman_agy_harbor_agent.py` | `remediationGuard.test.ts` (3/3) + `tsc` PASS |
| **W6** | **DONE** | `Inmem/src/agents/orchestration/model_table.rs` (`should_escalate_tier`, `one_tier_up_gated`), `watchman_agy_harbor_agent.py` | `Inmem` compile + `py_compile` PASS |
| **W7** | **DONE** | `Inmem/src/guard/insi_runner.rs` (`copy_workspace_ephemeral`, `prepare_ephemeral_git_repo`) | `Inmem` compile + release build |
| **W8** | **DONE** | `Inmem/src/app/boot.rs` (`MEMORY_EMBED_MODE=none\|off\|0\|disabled\|lazy`), `run_tb41_agy.py` (`--embed-mode none`) | Verified in release smoke test (`< 100 MB` RSS) |
| **W9** | **DONE** | `Inmem/src/agents/orchestration/text.rs` (`BOUNDED_COMMAND_TIMEOUT_RULE`), `watchman_agy_harbor_agent.py` | `Inmem` + `py_compile` PASS |
| **W10** | **DONE** | `Inmem/src/api/rules_api.rs` (`?q=`/`?query=` + deterministic lexical ranker capped at `top_k`) | Verified in live release smoke test (`<= 1,200` tokens) |
| **W11** | **DONE** | `Inmem/src/models/local_agent.rs` (`INCORD_HOOKS=off`, `INCORD_HEADLESS_WORKER=1`, `INCORD_SUBAGENTS=off`), `watchman_agy_harbor_agent.py` | `local_agent::tests` PASS |
| **W12** | **DONE** | `watchman_agy_harbor_agent.py` bounded read-only cold audit protocol | `py_compile` PASS |
| **W13** | **DONE** | `Inmem/src/api/projects_api.rs` (async `watch_projects::sync`), `Inmem/src/api/tools_api.rs` (`GET /v1/memory/tools?compact=1`) | Verified in live release smoke test (`< 50 ms` register) |
| **W14** | **DONE** | `Inmem/src/models/spend.rs` (`TokenUsage::cached_input`), `local_agent.rs`, `inmetric/src/cost_tracker.rs`, `watchman_agy_harbor_agent.py` | `spend::tests` + `local_agent::tests` + `inmetric` PASS |
| **W15** | **DONE** | `remediationGuard.ts`, `insi_runner.rs` (`EPHEMERAL_SKIP_EXTS`), `watchman_agy_harbor_agent.py` (stateful DB detection + binary exclusions) | `remediationGuard.test.ts` + `py_compile` PASS |
| **W16** | **DONE** | `watchman_agy_harbor_agent.py` (`AgentCapabilities(mcp_servers=True)` + neutral MCP sidecar pass-through) | `py_compile` PASS |
| **W17** | **DONE** | `watchman_agy_harbor_agent.py` (`_compute_adaptive_budgets`), `run_tb41_agy.py` (`--suite cpu-only\|gpu-required\|all`) | `py_compile` PASS |
| **W18** | **DONE** | `swebench_live_runner.py` (`--use-watchman-agy` headless solve + `Incode` auto-index + `Inmem` register + `git diff` + `trajs/`) | `py_compile` PASS |
| **W19** | **DONE** | `Inmem/src/recall/fresh_first.rs` (`has_temporal_cue`, `apply_temporal_boost`, cold unlabelled `replaces`), `project_memory.rs` | `fresh_first::tests` (7/7 PASS) |
| **Inbrowse** | **DONE** | `Inmem/src/agents/inbrowse.rs` (`loopback_no_proxy()` on `server()`, `claude_mcp_args()`, `run_extract()`) | `inbrowse::tests` PASS + live `200.8 ms` JS-SPA & `422 ms` CSV verified |
