# Watchman Roadmap

## Index
- now: what is being finished
- next: what comes straight after
- later: agreed and not started
- done lately: what landed, so it is not redone

## now
- Public GitHub readiness for **Watchman** (Apache-2.0, free for personal & corporate use), **incode** (Apache-2.0), and **Insi** — while keeping the core **Inmem** engine separately distributed & commercially licensed.
- Public release installers & auto-updater for macOS (`.dmg`), Windows (NSIS `.exe`), and Linux (`.deb` / `.rpm` / AppImage) with zero-hand-step clean reinstall verification.
- Autonomous Personal Assistant polish: OAuth loopback flows for Gmail/Calendar, WhatsApp native connector reliability, and user-editable Research Radar topics/intervals directly from Settings & Chat.
- Orchestrator reliability: cross-project stale worktree & branch hygiene, conflict-aware multi-worker integration, and clearer recovery UX when a lead branch advances mid-run.
- Email for agents' login and auth tests (`email.new`, `email.wait`, `email.delete`): local Mailpit for owner apps and mail.tm for real internet addresses with untrusted-content isolation.

## next
- Claude sub-agent effort forwarding via agent file effort field / per-call parameter instead of unread env var.
- Voice Education mode ("teach me") alongside Work mode and Chat mode (`/btw`), saving plain-language code explanations against code symbols.
- Full access governance consistency: guards active in every mode for every agent, proxy enforced at configured level.
- Dedicated `watchman research <topic>` CLI/agent command with code mode over free sources (GitHub, package registries, advisories, versioned docs).
- Per-project Git author (`user.name` / `user.email`) in Settings and per-project secret store usable by agents without exposing raw values.
- Search models routed through optional cloud Manthan API with instant fallback to local quantized models when slow, busy, or offline.
- Incord X real web-reader + social search integration and Project Links Phase 2 (named tunnels through Incord relay).
- Code auditor complexity cleanup across large UI views (`BrowserTabView`, `SettingsView`, search views).

## later
- **Autonomous Personal & Business Assistant Suite:** Full email response automation, inbox triage & spam/newsletter removal, multi-platform social media management & bot/spam filtering, scheduled multi-source research & competitor intelligence, CRM/follow-up tracking, and business department workflows (`CEO`, `Marketing`, `Finance`, `HR`, `IR`, `Operations`).
- **Next-Gen Coding, Quality & Orchestration Automation:** Automatic cross-provider quota routing across Gemini/Claude/Codex/local buckets, visual regression & performance gates, self-healing CI/PR pipelines, coverage history dashboards across Java/.NET/Swift/Ruby/Elixir, and scheduled autonomous maintenance jobs.
- **Mobile PWA → Native iOS & Android Apps:** Shipping dedicated App Store & Google Play native apps with push approval cards, biometric confirmation, hands-free voice control, live agent telemetry, and mobile design/diff review.
- **Creative Studio, Promotional Video & Full 3D / Game Development:** Built-in image/video/promotional ad studio (Higgsfield-style motion & camera control, reels, voiceovers, storyboards), UI/UX design-system automation, and deep **Blender**, **Unity**, and **Unreal Engine** 3D & game-development pipelines (modeling, PBR texturing, rigging, shaders, level assembly, gameplay scripting, automated playtesting).
- **Incord Cloud Boxes (No Computer Needed):** One-click always-on cloud workspaces running Watchman, `Inmem`, `Inagent`, and GPU pipelines 24/7 straight from any phone or browser, with encrypted Local ↔ Cloud sync and always-on Project Links Phase 3 preview deployments.
- **Zero-Cost Local AI & Big-Models-on-Small-Devices R&D:** Expanding $0/month local open-weight models (LLM, coding, vision, STT/TTS, image/video) and experimenting with sub-4-bit/ternary quantization, Matryoshka compression, speculative decoding, layer/KV-cache offloading, and adaptive GPU/NPU scheduling so larger frontier models run cleanly on smaller everyday hardware.
- Curated interactive Help center inside Watchman.

## done lately
- **2026-12-04 (Autonomous Personal Assistant, Permanent AI Soul, Pre-Embedded 5-Dataset Hybrid RAG & Voice/Worktree Overhaul):**
  - **Single-stream conversational Chat UI:** Removed split top partitions and card boxes so onboarding, dotted-art greetings, activity updates, and messages scroll in one clean conversation stream; fixed macOS WebKit provider icons (Z.ai, OpenRouter, OpenAI, Anthropic, Fal, xAI, Ollama, Moonshot) via inline SVG vectors.
  - **Autonomous Personal Assistant & Research Radar (`inagent` + Watchman):** 4 fixed daily dotted-art greetings (`Morning`, `Afternoon`, `Evening`, `Night`) with rotating sparks and real owner name (`basic.name`), Gmail/Calendar/WhatsApp watchers with bank/promo spam filtering and Owner Approval Gate, and auto-evolving Research Radar fetching live headlines from Google News RSS, Hacker News, Reddit, and live website SEO checks.
  - **Permanent AI Soul & Pre-Embedded 5-Dataset Hybrid RAG KB (powered by Inmem):** Bundled 9,113 curated, cross-dataset topic-linked cards (`infinia-life-coach-dataset` 2,842, `medical_psychology` 2,498, `JokeGPT-Dataset` 2,000, `ESConv` 1,589, `ventset` 184) with pre-computed 256-dim Matryoshka int8 vectors (`100%` instant coverage on first launch in `<150ms`, zero device CPU backfill) plus `embed_gate` protection so background jobs never starve STT/TTS.
  - **Privacy Shield streaming detokenization:** Synchronous on-device detokenization of `{{OWNER_NAME}}`, `{{OWNER_EMAIL}}`, `{{EMAIL_1}}`, and vault tokens during streaming Chat rendering and inside TTS before synthesis — raw tags never appear in chat or get read aloud.
  - **Full-sentence streaming TTS & natural number speech:** Raised `incord-tts` `STREAM_PIECE_TOKENS` from `96` to `420` so sentences never break on commas, added natural financial/decimal G2P (`$1.5 billion`, `$1.5B`, `$2.3M`, `500K`, `$1.5`), and hardened abbreviation/decimal handling in `speakable.ts` and `sentenceStream.ts`.
  - **Global Orchestrator worktree auto-cleanup:** Failed/cancelled/stopped subagent tasks clean up their own `mc/orch-*` worktrees and temporary branches immediately, backed by a global sweep across all projects for any abandoned `mc/orch-*` worktrees.
  - **Watchman open licensing update:** Removed the Commons Clause restriction so Watchman is free Apache-2.0 for personal, corporate, and commercial use (matching `incode`), while keeping the core `Inmem` engine separately licensed under BUSL-1.1 / commercial terms.
- **2026-11-23 (main 2f6d27a1):** Price-aware orchestration, per-CLI proxy models, DNA User & Agent tabs (step 1), lead idle-watch & baseline commit at Go, hands-free voice approval & speech queue serialization.
- **2026-11-22 (f11cbe0f):** Single bottom-right notification stack, automatic multi-CLI/model fallback, `.incord` plans/handoffs, project sites phase 1, worker worktree dependency linking, comment guard, and memory-gated heavy job queue.
