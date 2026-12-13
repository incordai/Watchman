# `llama.cpp` Local Backend + Predictive MoE Expert Memory Manager — Architecture & Placement Plan

**Date:** 2026-12-08  
**Owner:** Ravi (Incord AI)  
**Status:** Architecture & Implementation Design (Ready for Review)

---

## 1. Executive Decision: Where Does This Belong?

**Short answer: Build the core in `Inmem` (as a reusable Rust crate `crates/incord-moe-cache` + `llama.cpp` backend), expose UI/lifecycle controls in `Watchman`, consume it automatically from `Inagent` / `Incode` / `Insi` with zero duplication, and optionally reuse the same crate on `Manthan` cloud GPU nodes later.**

| Repository | Role in Ecosystem | Put Inference + MoE Cache Here? | Exact Responsibility |
|---|---|---|---|
| **`Inmem`** (`D:\Projects\Inmem`) | Local AI runtime, GPU/RAM memory manager, `redb` persistence, `/v1/memory/llm/*` | **YES — Primary Home (Best Place)** | Hosts `crates/incord-moe-cache` (Rust Predictive Expert Memory Manager) + `llama.cpp` integration (`llama-moe-cache.h`/`.cpp` C-ABI bridge), coordinates VRAM/RAM with `incord-gpu-mem` + `gpu_proof.rs` + `local_llm_fits()`, persists cross-session & per-project expert stats in `redb`, and serves `/v1/memory/llm/chat/completions` for all local tools. |
| **`Watchman`** (`D:\Projects\watchman`) | Desktop UI, Tauri app shell, Settings, Chat, Sessions | **UI & Packaging Only** | Ships/updates the `llama.cpp` backend library with `inmem`, renders **Settings › Local Models › GGUF & MoE Cache** (model picker, live HOT/WARM/COLD telemetry, auto-tune trigger, VRAM/RAM caps), and surfaces loaded GGUF models in Chat & Sessions model pickers. |
| **`Inagent`** (`D:\Projects\inagent`) | Autonomous Personal Assistant daemon (`:9186`) | **NO — Consumer Only** | Already routes through `Inmem` (`/v1/memory/llm/chat/completions`) and configured CLI/API models. Once `Inmem` adds `llama.cpp` + MoE support, `Inagent` (WhatsApp/Email/Social drafts, triage, research, reply-judge) gets local GGUF + MoE models **automatically with zero duplicate runtime or VRAM conflicts**. |
| **`Manthan`** (`D:\Projects\Manthan`) | Cloud API gateway, routing, billing, metering (`api.incord.ai`) | **NO for desktop · Optional Phase 4 for Cloud GPUs** | `Manthan` is the cloud API router, not a desktop local runtime. Putting desktop `llama.cpp` in `Manthan` breaks offline local use and duplicates `Inmem`. In Phase 4, if Incord hosts large MoE models on dedicated cloud GPU nodes behind `Manthan`, those nodes can link the **same `incord-moe-cache` Rust crate**. |

### Why `Inmem` Wins Over Every Alternative
1. **Single GPU/VRAM Arbiter (`incord-gpu-mem` + `gpu_proof.rs` + `gpu_return.rs`):** `Inmem` already manages VRAM for `incord-rag` (embedder + reranker), `incord-stt`, `incord-tts`, `incord-ocr`, and `incord-llm`. Running a second separate `llama.cpp` process inside `Inagent` or `Watchman` would fight `Inmem` for VRAM and cause random OOM crashes. Inside `Inmem`, the MoE HOT/WARM pools dynamically resize around live STT/TTS/RAG allocations.
2. **One Endpoint, Every Consumer:** `Watchman Chat`, `Inagent`, `Incode`, `Insi`, and background jobs all share `http://127.0.0.1:9180/v1/memory/llm/chat/completions`. No duplicate model weights in RAM.
3. **Project-Aware Cross-Session Pre-Warming (Watchman's Unique Edge):** Standard `llama.cpp` starts every session cold. Because `Inmem` already knows the active `project_id`, language/domain, and topic (`rust`, `typescript`, `hindi-news`, `personal-chat`), `incord-moe-cache` can persist **project-scoped expert heatmaps and layer-to-layer Markov transition matrices** in `redb`. Switching into a project pre-stages that project's HOT/WARM experts **before the first token decodes**.
4. **Honors the Existing `< 10 GB` RAM Rule (`models::local_llm_fits()`):** Never auto-downloads large local LLMs on `< 10 GB` systems; user-chosen GGUFs respect real measured RAM/VRAM and fall back cleanly to configured CLI/API models when memory is tight.

---

## 2. System Architecture

```mermaid
flowchart LR
  subgraph Consumers["Local Consumers (Zero Duplication)"]
    W["Watchman Chat & Sessions"]
    IA["Inagent (:9186)\nDrafts / Triage / Judge"]
    IC["Incode / Insi"]
  end

  subgraph Inmem["Inmem (:9180) — Single Local AI Authority"]
    API["/v1/memory/llm/chat/completions\n/v1/memory/llm/moe/status\n/v1/memory/llm/moe/tune"]
    Router["Model Router\nConfigured Default / GGUF / incord-mini\n(respects local_llm_fits)"]
    PEMM["incord-moe-cache (Rust)\nPredictive Expert Memory Manager\n• Markov L->L+1 Predictor\n• Decay Frequency + Recency Scorer\n• Native Rust Auto-Tuner\n• redb Project/Session Persistence"]
    GPU["incord-gpu-mem + gpu_proof\nLive Free VRAM / RAM Budgets"]
    Bridge["C-ABI FFI Bridge\nllama-moe-cache.h / llama-moe-cache.cpp"]
  end

  subgraph Tiers["3-Tier MoE Expert Storage"]
    HOT["HOT — GPU VRAM\nPinned / Frequently Accessed Experts\nZero-Copy Compute Ready"]
    WARM["WARM — Pinned Host RAM\nLikely Upcoming Experts\nAsync PCIe DMA or CPU Fallback"]
    COLD["COLD — NVMe / SSD (GGUF mmap)\nInactive Experts\nDemand-Paged Only When Needed"]
  end

  W & IA & IC --> API --> Router --> Bridge
  PEMM <--> Bridge
  GPU --> PEMM
  PEMM --> HOT
  PEMM --> WARM
  PEMM --> COLD
```

---

## 3. Three-Tier Predictive Expert Memory Manager (`crates/incord-moe-cache`)

### 3.1 Expert States & Placement Policy
Every MoE layer $l \in [0, L)$ has $E$ experts (e.g., Qwen3-MoE, Mixtral, DeepSeek-V3/R1, Llama-4-Scout/Maverick, GPT-OSS MoE). Each expert $(l, e)$ lives in exactly one state:

| State | Memory Tier | Execution Path | Promotion Trigger | Eviction Target |
|---|---|---|---|---|
| **HOT** | GPU VRAM (CUDA / Metal / Vulkan) | Direct GPU matmul (0 transfer stall) | High score OR predicted with $P \ge \tau_{\text{hot}}$ for next layer/step | Demote to **WARM** (async D2H only if dirty? Weights are read-only → **drop GPU slot in 0 ms**, already backed in WARM/COLD!) |
| **WARM** | Page-locked Host RAM (`mlock` / pinned staging buffer) | Async H2D DMA prefetch to HOT **or** direct CPU/AVX/NEON execution if PCIe is saturated | Co-activated with recent HOT experts OR in project's persisted profile | Drop RAM page (read-only weights → **0 ms writeback**) |
| **COLD** | SSD / NVMe (GGUF file offset via `mmap` / direct `pread` aligned 4KB) | Demand load into WARM staging → execute on CPU or promote to HOT | Never eagerly read unless predicted or missed | Backing store (immutable GGUF) |

> **Key Insight (Weights Are Immutable):** Expert weights are strictly read-only. Evicting from **HOT → WARM** or **WARM → COLD** requires **zero copy-out** — only dropping the slot metadata and reusing the VRAM/RAM buffer! All real transfer cost is strictly **COLD → WARM (NVMe read)** and **WARM → HOT (PCIe H2D)**.

> **Apple Silicon Unified Memory Fast-Path:** On macOS Apple Silicon (Metal), GPU and CPU share unified physical memory (`MTLStorageModeShared`). Therefore **HOT and WARM collapse into a single zero-copy unified pool**, eliminating the PCIe H2D bottleneck completely; the manager focuses purely on **UNIFIED (HOT+WARM) ↔ COLD (SSD)** with strict `incord-gpu-mem` headroom so an 8–16 GB Mac never swaps.

### 3.2 Reducing Unnecessary Transfers (Where the Real Speedup Comes From)
1. **Cross-Layer Lookahead Prefetch ($L \to L+k$):** While layer $l$ computes on GPU, the router logits of layer $l$ (and historical transition matrix $T[l, e_i \to l+1, e_j]$) predict top-$K$ experts for layers $l+1$ and $l+2$. An async DMA stream prefetches predicted **WARM → HOT** experts overlapped with GPU compute, and an async I/O thread prefetches predicted **COLD → WARM** experts from NVMe.
2. **Hysteresis & Anti-Thrashing (Transfer Cost Accounting):** Never promote a one-off expert to HOT if its expected reuse savings are smaller than the transfer stall (`promote_threshold > evict_threshold` with minimum residency window of $N$ tokens). For a cold miss with low reuse score, **execute directly on CPU in WARM** instead of evicting a hotter GPU expert!
3. **Cost-Aware Scoring Function:**
   $$\text{Score}(l, e) = \alpha \cdot \text{EMA\_Freq}(l, e) + \beta \cdot \text{Recency}(l, e) + \gamma \cdot P_{\text{Markov}}(l, e \mid \text{prev\_layer}) + \delta \cdot \text{ProjectPrior}(l, e, \text{project\_id})$$
4. **Cross-Session Persistence in `Inmem` (`redb`):**
   - Store compact binary stats in `~/.incord/data/global/moe_expert_stats.redb` keyed by `(model_sha256, project_id_or_global)`:
     - Decayed per-expert activation counts (`f32` vector of length $L \times E$, ~16 KB per model!)
     - Sparse top-8 layer-to-layer transition pairs (`(layer, from_expert, to_expert, weight)`)
     - Measured hardware profile `(pcie_h2d_gbps, nvme_read_gbps, cpu_moe_tok_s, gpu_moe_tok_s)`
   - On model open or project switch, **pre-populate HOT (GPU) and WARM (RAM)** from persisted stats in one sequential pass (~1–2s), avoiding 50–200 tokens of cold-start thrashing.

---

## 4. Mapping Your 4 Components Cleanly into Incord

| Original Component | Incord Implementation | Why This Shape Is Better |
|---|---|---|
| **Expert cache (`llama-moe-cache.cpp`)** | `D:\Projects\Inmem\crates\incord-moe-cache\cpp\llama-moe-cache.cpp` (thin C++ hook into `llama.cpp` `ggml_backend` tensor buffer / MoE graph callback) | Keeps C++ minimal (~300–500 LOC): intercepts MoE expert tensor resolution & router top-$K$ events, delegates ALL eviction/prediction/persistence decisions to Rust over a C ABI. Easy to rebase on upstream `llama.cpp`. |
| **Cache interface (`llama-moe-cache.h`)** | `D:\Projects\Inmem\crates\incord-moe-cache\include\llama-moe-cache.h` (`extern "C"` header generated/checked via `cbindgen`) | Clean, stable C ABI: `moe_cache_create`, `moe_cache_on_router_select`, `moe_cache_acquire_expert` (returns HOT GPU ptr or WARM RAM ptr + execution hint `GPU|CPU`), `moe_cache_prefetch_layer`, `moe_cache_flush_stats`, `moe_cache_destroy`. |
| **Configuration (`moe-cache.md` + TOML/API)** | `D:\Projects\Inmem\docs\moe-cache.md` + `Inmem` settings (`POST /v1/memory/settings/local-models` + `memory-config.toml` `[moe_cache]` section) | Configurable via Watchman UI (Settings › Local Models) AND `memory-config.toml` (`hot_vram_mb`, `warm_ram_mb`, `prefetch_depth`, `cpu_fallback_on_cold_miss`, `persist_per_project`). |
| **Automatic tuning (`moe-cache-tune.py` → Native Rust)** | Native Rust auto-tuner inside `incord-moe-cache/src/tuner.rs` (`POST /v1/memory/llm/moe/tune`) + optional standalone benchmark script `watchman-benchmarks/scripts/moe-cache-tune.py` for offline sweeps | **No Python dependency required in Watchman.app!** On first GGUF load (or on button click), Rust runs a 3-second micro-benchmark measuring real PCIe H2D, NVMe sequential/random read, and GPU vs CPU expert latency, then writes optimal `hot_slots`, `warm_slots`, `prefetch_depth`, and `cpu_miss_threshold` into `moe_expert_stats.redb`. |

---

## 5. Phased Implementation Roadmap

### Phase 1 — `llama.cpp` Native Backend in `Inmem` (Unlocks Any GGUF for Watchman + Inagent + Incode)
- Add `crates/incord-llamacpp` (or feature `llamacpp` in `Inmem`) supporting GGUF discovery in `~/.incord/models/gguf/` (plus user-added folder paths).
- Integrate with `local_model.rs` router (`/v1/memory/llm/chat/completions`, `/v1/memory/llm/status`) alongside existing `incord-mini` and configured CLI/API fallback.
- Enforce `incord-gpu-mem` live VRAM check + `gpu_proof.rs` health check + `local_llm_fits()` RAM guard.
- **Result:** Users can immediately run Qwen3, Llama 4, DeepSeek, Gemma, Mistral GGUFs in Watchman Chat, `Inagent`, `Incode`, and `Insi`.

### Phase 2 — Predictive Expert Memory Manager (`crates/incord-moe-cache`) + `llama-moe-cache.{h,cpp}`
- Implement Rust 3-tier manager (**HOT / WARM / COLD**), ring-buffer slot allocator (zero fragmentation), cross-layer Markov predictor, hysteresis anti-thrashing, and `redb` cross-session/project persistence.
- Wire `llama-moe-cache.h` / `llama-moe-cache.cpp` hooks into the `llama.cpp` MoE expert dispatch path (with Apple Silicon Unified Memory zero-copy fast path).
- Add native Rust auto-tuner (`tuner.rs`) + `GET /v1/memory/llm/moe/status` telemetry (hit rates per tier, MB/s saved, cold-miss CPU fallback count).

### Phase 3 — Watchman UI Integration (`Settings › Local Models`)
- Add **Local GGUF & MoE Models** section in Watchman Settings:
  - Add/scan local `.gguf` files (never auto-downloaded on `< 10 GB` RAM machines).
  - Live **HOT (GPU) / WARM (RAM) / COLD (SSD)** bar & cache hit-rate badge.
  - One-click **Auto-Tune Cache** button & **Reset Learned Expert Stats** button.
  - Select GGUF models directly in Watchman Chat, Sessions, and `Inagent` Personal Assistant settings.

### Phase 4 — Optional Cloud Reuse (`Manthan`)
- If Incord deploys self-hosted MoE models on dedicated GPU servers behind `Manthan`, link the exact same `incord-moe-cache` Rust crate on the inference worker nodes (with tenant-isolated or domain-scoped expert profiles).

---

## 6. Verification & Benchmark Plan
1. **Correctness:** Bit-exact / logit-equivalent output against stock `llama.cpp` (greedy decode cosine/token match ≥ 99.9%) across 100 prompts.
2. **Transfer Reduction Metric:** Measure total bytes moved `SSD → RAM` and `RAM → GPU` per 1,000 generated tokens:
   - Stock `llama.cpp` `--cpu-moe` / mmap baseline vs. `incord-moe-cache` Cold Session vs. `incord-moe-cache` Warm Project Session (persisted `redb` priors).
   - Target: **≥ 40–65% fewer PCIe/SSD expert transfers** and **1.4×–2.5× faster decode tok/s** on VRAM-constrained MoE models (e.g. Qwen3-30B-A3B or Mixtral-8x7B on 8–12 GB VRAM GPUs).
3. **Safety & Memory Stability:** Verify concurrent `Inmem` RAG embedder + Kokoro TTS + Whisper STT + MoE inference never OOMs or triggers OS swap thrashing on both Windows NVIDIA and macOS Apple Silicon.

---

## 7. Case Study: Running `ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF` on Our Hardware

**Verdict:** **YES — this model is an ideal flagship target for our 3-Tier Predictive Expert Memory Manager**, and with HOT/WARM/COLD caching it can run even on a **6 GB VRAM + 16 GB RAM Windows PC** (where stock `llama.cpp` `-ngl 99` OOMs immediately).

### 7.1 Why Qwen4-35B-A3B Fits MoE Expert Caching Unusually Well
- **Architecture:** 35B total / **3B active per token**, 40 layers (**30 Gated DeltaNet linear-attention** + **10 Qwen Sparse Attention** → very small KV cache even at long contexts), **256 routed experts per layer** (8 active + 1 shared), 1M context, Apache 2.0, vision (`mmproj` 0.90 GB) + MTP speculative decoding (`0.49 GB`).
- **93.2% of weights are routed experts:** `32.2B` of `34.53B` quantized weights are routed experts (`~11.1 GB` in `IQ2_S`, `~13.1 GB` in `IQ3_XXS`). Only `~0.9–1.0 GB` are always-active attention/shared weights!
- **Zero-VRAM embeddings & n-gram table:** `token_embd.weight` (`1.02 GB` BF16) stays in CPU RAM; the 20.5B n-gram table (`21.76 GB` Q8_0 or `40.96 GB` BF16) stays **memory-mapped on SSD** (`--ple`, one row lookup per token, 0 VRAM).
- **Quality:** `IQ3_XXS` (14.03 GB GPU, 3.25 bpw) retains **100.2%** of base BF16 across AIME25, GPQA-Diamond, LiveCodeBench v6, Terminal-Bench 2.1, and DeepSWE 1.1; `IQ2_S` (11.88 GB GPU, 2.75 bpw) retains **95.3%**.

### 7.2 Exact Memory Budget by Machine Class

| Machine | Stock `llama.cpp` | With `incord-moe-cache` (HOT / WARM / COLD) | Recommended Quant & Disk |
|---|---|---|---|
| **Windows · GTX 1660 SUPER (6 GB VRAM) + 16 GB RAM + NVMe** *(Ravi's dev PC)* | `-ngl 99` OOMs (needs 11.88 GB VRAM); `--cpu-moe` exceeds 16 GB RAM and thrashes pagefile | **Runnable (~8–18 tok/s expected):** Pin always-active weights + KV (~1.2 GB) + **HOT top ~28% experts (~3.2 GB)** in GPU VRAM; **WARM next ~55% experts (~6.5 GB)** + token embd (1.0 GB) in RAM; **COLD ~15% rarest experts + 21.8 GB Q8_0 n-gram** on NVMe SSD | **`IQ2_S`** (13.39 GB) + `ngram-Q8_0` (21.76 GB) = **~35 GB disk** |
| **Windows / Linux · 12–16 GB VRAM GPU + 32 GB RAM** | Fits `IQ2_S` / `IQ3_XXS` mostly or fully in VRAM | **Full speed (40–90+ tok/s):** Entire `IQ3_XXS` in HOT GPU + MTP speculative decoding (`--spec-type draft-mtp --spec-draft-n-max 3`) | **`IQ3_XXS`** (15.54 GB) + `ngram-BF16` (40.96 GB) = **~56 GB disk** |
| **macOS · 8 GB Apple Silicon M1** *(Ravi's test Mac)* | Swaps heavily (<1 tok/s) | **Not recommended for interactive use** (~4–5 GB usable unified RAM forces ~70% SSD streaming → ~1–3 tok/s). Enforced by `Inmem`'s `< 10 GB` rule (`local_llm_fits()`): stays on fast configured CLI/API models automatically | Skip auto-download |
| **macOS · 16–24+ GB Apple Silicon (M1–M4 Pro/Max)** | Fits `IQ2_S` / `IQ3_XXS` cleanly | **Fast (25–50+ tok/s):** Unified Memory collapses HOT+WARM into one zero-copy Metal pool + SSD `--ple` n-gram table | **`IQ2_S`** (16 GB) or **`IQ3_XXS`** (24 GB+) |

### 7.3 Required `llama.cpp` Runtime Features to Bundle in `Inmem`
1. Upstream **`llama.cpp` PR `#33626`** (Qwen4 architecture: Gated DeltaNet + Qwen Sparse Attention + `--ple` SSD-mapped n-gram table).
2. Automatic 2-file split / `--ple` wiring in `Inmem`: store ONE shared `ngram/Qwen4-35B-A3B-ngram-Q8_0.gguf` (or `BF16`) under `~/.incord/models/gguf/qwen4-35b-a3b/` and pass `--ple` automatically (no manual symlinks for users!).
3. Optional `--spec-type draft-mtp --spec-draft-n-max 3` toggle (only `0.49 GB` extra, up to `1.5×` speed boost on 12 GB+ VRAM GPUs) and `--mmproj mmproj-Qwen4-35B-A3B-BF16.gguf` for vision.
4. **One-Click Watchman Setup:** In **Settings › Local Models › GGUF & MoE**, pick Qwen4-35B-A3B (`IQ2_S` for 6–12 GB VRAM / 16 GB RAM, `IQ3_XXS` for 16 GB+ VRAM / 24 GB+ RAM); `Inmem` downloads both files with SHA-256 verification, runs the 3s native Rust cache tuner, and serves it on `/v1/memory/llm/chat/completions` for Chat, `Inagent`, `Incode`, and `Insi`.

