Counts (merged items from 359 open entries): still open 22, unclear 31, done but never closed 56, replaced 13.

Checked 2026-11-11 against Watchman main (0a5147c4), Inmem main (9046214) and the old Chat history. Entry ids are the first 6 characters of the memory entry id. Read only: nothing was added to a roadmap or doc, no entry was changed.

## Still open

### Memory engine (Inmem)
- Restructure the engine: group the 185 files in src/ into domain folders (phase 1), then a Cargo workspace (phase 2). Already on the Inmem roadmap (next/later). (784b9c)
- Memory gates must not block a new project: stand down when the project is under 24 h old, when memory holds nothing from an earlier session, or nothing beyond the current code. On the roadmap (next). (ca717b)
- Code project groups: a group project kind, a group API (create, rename, list, add or remove a project, delete) over HTTP, MCP and CLI, search scope per project or group, and the Watchman rail using it. Group part is on the roadmap (next); the scope-per-group part is not. (c701a8 aad085)
- A read-only route that lists a project's memory items by kind and status (open todos), so every saved todo can be listed; also add it to the roadmap. (abd211)
- Switch the run-record memory route from shadow to live after a side-by-side with the transcript route; Watchman-run agents then skip transcript capture (src/run_log.rs still writes only run/shadow/*.md). (b3774f d82e0d 97058c)
- Context per subject: strip tool output after every turn, early compaction, a subject record on every subject switch, and a topics section in the one context call. (bfa8ec)
- Memory search and recall add the code connected to a memory row (not built). (995977)
- Rename the engine program incord-memory-service to inmem with an icon, and migrate the task, hooks, installer and release scripts (Cargo package is still incord-memory-service). (787f88 acfc97)
- Write the engine RUNBOOK '## checks' per crate and make auto_checks run each line only when a file in its folder changed (docs/RUNBOOK.md has no checks section; plan_for runs RUNBOOK commands at the root unscoped). (50d004 dc32c9)
- Remove the last 5 #[allow] in engine non-test code (was 46; Watchman src-tauri is at 0). (bf3f14)

### Watchman app
- Edu tab in the terminal session: a small fast model explains each finished step, answers questions, and saves the explanation against the symbol. (1fe455)
- Support/Help menu with curated topics, copied from the old dashboard Help design (no Help menu code found in src). (b1288e)

### Voice
- The voice agent knows and says what is happening (queue wait, background jobs, compaction). The daily temp sweep also still only reports (apply is off by default). (b57bb9)
- Remove the leftover laugh code (laughFiles, nextLaugh, hasWrittenLaugh) and the stale tests and doc comment in clipSounds.ts and gestures.ts. (d1951c)
- Pilot Chatterbox-Nano as an expressive English voice beside Incord-TTS: native Rust port, then measure speed, first-audio latency and quality. (7d4f3c)

### Models
- Test the 1B Mini LLM on the background title job: only model_f16.incord exists; quantize, score and the 2B-vs-1B title test are not done. (7e16e8 a42a0f)
- Compare PaddleOCR-VL-1.6 against PP-OCRv6 on about 10 of the owner's documents before any port (no mention anywhere in code or docs). (3bb584)

### Install and start screen
- (none found)

### Agents and harnesses
- Claude sub-agent effort never applies: Watchman still sets CLAUDE_CODE_SUBAGENT_EFFORT (subagentPrefs.ts:180), which Claude Code does not read; use the agent file effort field or the per-call parameter. (573e85)
- Research for coding agents: one command (watchman research topic) that runs the existing pipeline, plus a code mode with free sources (GitHub, registries, OSV, docs); control_cli.rs has no research command. (59af31 777a83)
- Smart routing: the main agent plans and cross-checks, cheaper workers code and test (needs lean worker start-up, task packets, a hook refusing main-agent edits in this mode). (8d7a5d)
- Detect the Codex 'misalignment_policy_violation' turn error and offer to continue in a new session; reword the late-approval prompt so it is not in the owner's voice. (5dd25d)

### Guards and proxy
- Credentials file is still tracked in the old Chat repo (incord-llm-service/data/claude-home/.claude/.credentials.json): remove it from git and rotate the credential. The new Inmem repo does not track it. (700fd1)

### Sync and phone
- (none found)

### Docs and process
- (none found)

### Other
- (none found)

## Unclear

- STT: confidence cut-off is built (FAST_MIN_CONFIDENCE in src/stt.rs); missing: the q8-pack versus original-model cross-check on noise and short speech, and the hands-free short-phrase meaning check. (49daab 9f2067 58b435)
- Mac memory budget across all models and the OCR Metal NaN: missing a result from the final Mac run (the roadmap hides the Mini LLM under 10 GB but says nothing on OCR). (d35231 3e33bd)
- Voice proof warm-up is fixed (PROOF_WARM_RUNS); missing evidence for the Q4 Mini LLM GPU kernel tuning, the finish=loop reply and the memory plan counting working memory. (fae714 df8cf1)
- Mac-pass leftovers (rename web-reader.exe to inbrowse.exe, Models memory-plan UI, no-console build warnings, process-wide GPU error count, macOS linker warning): needs a no-console build and a look at the bundle. (cb9073 b2d2d7 e1fdf2)
- Rule 9 orientation gate holding sub-agents that have no memory tools (TTS GPU work itself is done): missing a test or code that exempts them. (62c1a6)
- cubecl kernel cache persisting on Windows and the cortex branch push: missing a run that shows a second run reusing the cache. (78421e 546fab)
- Default sub-agent models: Claude and Codex defaults are in; missing the agy session default model wiring and a refreshed fallback catalog. (9446e8)
- Run the real memory score on the new engine: no scores recorded after the 2026-11-06 request. (8502e4)
- UI style rules (Spec Kit ideas: NEEDS CLARIFICATION marker, max 5 questions, converge step): style_gate.rs and DESIGN.md exist but the owner's pick was never recorded. (40dfc6)
- Worktree card counts every agent incl. sub-agents, and rows show the provider icon and own mascot: missing a code or test check. (2b983d)
- The 22 code review findings: no record of which are fixed. (6b208c)
- Store repairs after unclean shutdown, watchman.redb regrowth, relay reconnect churn, and the unnamed store holder at shutdown: root causes written, no fix or test found. (66a5eb ac8536 8eb109 b3e1d3 da432e)
- Phone keeps approval popups already answered on the desktop (sound is fixed, c9246781), and on Windows minimize error 'not a WebviewWindow' plus chat or popups going behind the browser tab (macOS minimize fixed, ae29f39c). (dfed01 3e555b)
- Owner to confirm the Docker Hub login placed in the Inbrowse repo secrets and replace it with a scoped token. (f54252)
- incord-rag ceiling test and the gpu-return commits were never built or run one by one: missing a recorded run. (a40eb3)
- Engine private memory of 4.7 to 5.7 GB: memory logging and a /health report were written, but no result shows it is fixed. (5e90d6 f9d341 3bbbeb abe9b0 7ef339)
- Monitor to cover every part (proxy, auditor, every action): engine_checks.py and watch_checks.rs exist, but nothing shows the full list is covered. (62bc30 370b8a 6d6503)
- Proxy reading code files when it reviews a card: no code or test found. (dd9605)
- One system: Watchman's own copies of engine data (session list, chats, handoff) against the engine: duplicate audit without a recorded end state. (99ac52 15c7f3)
- Answering an agent question in the popup still reopening it in the terminal: fix commits named, no live check recorded. (65934a)
- Proxy card showing the whole proxy to agent conversation per thread: no check found. (494e11)
- Project/Agent/Company rail lists showing 5 items with drag-resize, and the compact rail header: rail resize exists (5e3fdbb9), the rest is not checked. (510697 f6fa0a)
- Chat + upload button, and evidence that a chat sends the AI the top-5 related old memory: no recorded check. (56511e)
- Android looking like the iPhone (new phone has no remembered start panel): cause measured, fix not found. (2d6142)
- Auditor listing which approved findings the coder actually applied, and removing them from the list: no code found. (443d82)
- Per-prompt 'Known about this request' block carrying raw chat turns and task envelopes: no fix recorded. (f0911c)
- Damaged Claude known_marketplaces.json (555 zero bytes) that broke the Claude mod switch: no repair code found. (6c15ef)
- Title job waiting a full interval after every engine start: run_title_loop uses effective_interval, no test shows the first run is immediate. (c0f3b7)
- Compact before the one-hour prompt-cache expiry in the idle watch (the idle watch itself acts, c3a6506f): the compaction timing is not found. (ff0724 c30f0e)
- Repeated owner cards from the proxy (mode recommend, severity limit): per-project settings exist, no check that the repeats stopped. (c25026)
- Three new gallery pets (dario, mark, sundar) blocked on a sheet problem: outcome not recorded. (c4bbf0)

## Done but never closed

- Q8 removal: Precision enum gone from src/models.rs, Bits has only Q4 (crates/incord-rag/src/embed.rs); speech and voice untouched as asked. (1 entries: 7972c5)
- Voice streams: POST /v1/memory/tts/speak/stream (src/tts.rs speak_stream) and the GPU voice with a warmed proof (crates/incord-tts accel.rs, gpu.rs, PROOF_WARM_RUNS). (5 entries: 4eaafb 642a96 5c5a26 e1ae6c f7c572)
- Voice greeting with first name and welcome back, contractions said in full: src/features/voice/model/voiceGreeting.ts, compromise 14.19.0 pinned in package.json. (1 entries: a3e1bb)
- Removed the hardcoded emotion sounds of the voice character: clips now say a plain short sentence (clipSounds.ts); cleanup left is in Still open. (1 entries: 8757c0)
- Build/test queue instead of a refusing heavy-job gate: src/cli/run_queue.rs, listed in the Inmem roadmap as done. (1 entries: 71ff14)
- Re-embed backlog table so new rows embed first: reembed_queue in src/project_stores/memory.rs. (1 entries: c639e1)
- Model resolvers for Claude, Codex and agy and the Models page engine side; default Codex sub-agent model no longer hardcoded (install.rs keeps only EARLIER_MODEL for migration). (2 entries: f32d7a 53f9fc)
- Sub-agent fixes: mistake holder per sub-agent and rules holder (mistake_gate.rs holder, pre_tool_decide.rs rules_holder), reader agents scout haiku and tracer sonnet (claude install.rs). (1 entries: 6abc99)
- Lesson guard false positive: code_marks in src/project_stores/guard.rs. (1 entries: 790085)
- New project gets a planned tree before code: src/cli/project_layout.rs start_notice and layout_tools; docs gate in src/cli/docs_gate.rs with start_notice told at session start (hooks_session.rs). (3 entries: bb84ef f85e69 196156)
- Embedder and reranker at q4 with rotation and GPTQ: crates/incord-rag trunk/q4_recipe.rs, writer.rs, trunk tests; q4-only shipped (embed.rs doc: q4 scores above full precision). (5 entries: d0051f 849a1e 377c32 63c2d3 ef385f)
- GPU priority across models: crates/incord-gpu-mem/src/turn.rs (Foreground), wired to LLM, STT, TTS, OCR and embedder. (1 entries: 93e934)
- Sub-agent defaults in Settings: memory-engine.json watchman.subagent_defaults and subagentPrefs.ts. (1 entries: ecb0d1)
- Code graph: callee resolver keeps the caller's language and package (src/code_index/edges.rs ~400), chunk vectors and ranking fixes (chunk_vectors.rs, context_code.rs), code reading gate (code_gate.rs), hooks each topic once per session (hooks_session.rs). (7 entries: 96f17e bb3b0e 95715c 2ee6b6 a2764b 1c65a7 ae813d)
- Checks run without the AI: src/auto_checks.rs and src/watch_checks.rs with the report. (1 entries: 8d6064)
- Guard temp and proxy plan: scratch rules and Rule 2 with the proxy (src/cli/guard_temp_tests.rs, guard_scripts.rs, guard_match.rs). (3 entries: 4056a4 bb5f9a 41f4b1)
- Agent access to the element picker and device views (commit e7a23c49), picker minimised and restorable (35cad637). (2 entries: 97c616 b78dee)
- Silent video sent as key frames, local attachment decoding at attach time: src-tauri/src/attachment_read.rs (frames), a98dee, 91392d, 50c0a3. (5 entries: 18e6c0 91392d 50c0a3 a98dee 41aeca)
- Mistake records and gate: src/cli/mistake_gate.rs. (1 entries: a74497)
- Codex and agy agent files: src/providers/agent_roles.rs. (2 entries: 60cd29 780e2d)
- Inbrowse as a Claude plugin and in the tool index: src-tauri/src/inbrowse_plugin.rs, bundled marketplace; OCR env to the web reader (web_reader.rs INBROWSE_OCR_URL/KEY). (4 entries: bdef3b 690903 92e13d bedc77)
- Sub-agent on/off and model per provider: SubagentSettings and subagentPrefs.ts. (2 entries: b40b98 469d28)
- Cold data compressed with zstd: src/cold_rows.rs. (1 entries: 975b38)
- Social API keys and cookies in Watchman Settings: src/features/settings/ui/ResearchConnectors.tsx. (1 entries: 61652e)
- Engine OCR (PP-OCRv6 small in Rust, crates/incord-ocr) and GPU return (src/gpu_return.rs). (2 entries: e751d4 66da41)
- Agent tools for every agent with the pkexec path checked (src-tauri/src/agent_tools.rs, root-owned pkexec only) and no fail-open parse. (5 entries: 3ed913 678632 5862d7 4f7320 686163)
- Chat window groups own memory: layout registry_spaces_tests a_chat_group_is_its_own_project. (1 entries: b0aa1a)
- Notes with dictation and personal memory (commit b6b59446). (2 entries: d1a08b 52b8e8)
- Upstream features 1 to 8 merged (steer/queue, branch name, background-jobs model, pasted files): commits e6c01258, 326a0900. (2 entries: 664e22 53c817)
- Agents start minimal with a skill and tool index; ToolSearch limited to Incord tools (src/skill index, tool_finder). (2 entries: b1244f 4dd137)
- MCP sources for all agents and news source (mcp_source_latest, commit 68f76525). (3 entries: a99ea0 4f1f0e ce57a6)
- Incord Mini instructions as plain lines (commit 5e3fdbb9) and per-project temp auto-setup (src/cli/project_temp.rs). (2 entries: 8996a5 25ba29)
- One-call memory bundle: context include list (commit d462c343). (1 entries: efbdfb)
- App.tsx split to about 3,965 lines, owner accepted 3,900. (9 entries: 8f0974 55cf15 449351 aa50dc babb59 9fbae1 536bfa 3bde99 8dbd05)
- Pet Kai to Ravi, pet sizes, runner game pets, minibar pet actions. (7 entries: 380b0f d632ae 9fd0bb 4bcc2a 49c4c3 dcc5f3 f35169)
- Shared tab bar across projects and the Chat page browser tab (commits 4203dec9 and a7890a8b). (2 entries: 831fbc f57782)
- Question-tool popup and answered-question Error fix (stop_channel.rs is_question_tool). (4 entries: 4815a7 ee585a f0edbc 1f3266)
- Plugins: automatic repair and one Check for updates (commits 772dfea3, c8dc4167). (4 entries: 38ed37 225eb9 5baf56 215e60)
- Shutdown popups from taskkill: engine stops process trees without taskkill (c7fa2c8b); Watchman autostart at boot (d9bcf557). (2 entries: 6e0bd7 39a209)
- Window opened before engine ready: boot-progress start screen follows engine steps (commits f6eaa8ac, c53bcb33). (1 entries: 68de5e)
- Engine crash 0xc0000409 and abort root cause: src/console_file.rs; restart-after-update fix 31499fae. (5 entries: b36336 fffc05 5f7b14 ecc4e1 ea142f)
- Phone live feed: Rust command session_stream_push (1e96d20b) and phone sounds (c9246781); relay disconnect reasons logged. (7 entries: 9bebc0 f4fe49 bb2ccb 488e3a e2c7ed 37856c 3c0972)
- Heavy guard fix: src/cli/heavy.rs judges each shell part. (4 entries: f42906 bc220b deb38a b6b20a)
- Memory-first gate no longer fires on WebSearch and WebFetch (commit 53444496) and substring topic match fixed. (2 entries: 534444 e67a1f)
- Watch checks and Insi auditor from the engine: src/watch_checks.rs, src/api/insi_api.rs. (2 entries: c0dcc4 782845)
- Menu bar removed: Open Browser and New Agent Terminal in the visible menu (MenuBar.tsx gone); OpenUI removed (InteractiveReply.tsx gone). (3 entries: ec3550 426bc6 a80903)
- Proxy per-project settings (ProjectBrief mode, auto_max_severity), facts guard, approval fixes. (4 entries: 8bf503 2a009e 6d53b2 87defb)
- Topics screen, per-provider hook settings, chats through the engine, minibar phases, startup screen, dot backdrop, game window, sidebar rounds. (24 entries: adb535 36fc47 d27e00 36aa93 6966df 149c4f cfc020 3ad655 13389f 80c7b2 2f38b8 170692 b4a978 f04f93 9804a8 575924 1eab09 8c70cc 274ec2 856c33 99890c cb776b 427c07 61b3af)
- Notifications spoken, auto-start and runner tweaks, pet picker. (4 entries: a02feb af6405 3b1c08 b63e50)
- Cache circle built as cache-tax does it (commit 3bcba143), global tooltip (GlobalTooltip.tsx), cache hover popup. (9 entries: 8431ef 443fe7 870c01 171596 561f29 5b9bdf c60939 659332 d9d432)
- Phone and iPad approvals and notifications fixes, minimized cards strip, phone workers button. (12 entries: 9850a0 a5351c 750443 182b2a ef3802 a36d41 65a3a1 c58d30 d08cbc e0723c 33124b b35708)
- Chat tabs, chat top bar and sidebar bug fixes. (7 entries: 88bb3d 7f4cee 2caac9 2776fa 6ff2fe 9e9a7f de79d9)
- Live hook tests passed for Claude, Codex and sub-agents. (3 entries: 6a3ffc ae85d7 bda494)
- Settings refactor, ThemeSwitch, sidebar logo, agy single account and agy usage. (6 entries: 70a9b5 9d2224 287e49 94798d f750ab 50d379)
- Liquid glass buttons and minibar style, bar, floating bar. (2 entries: 7267f3 caa17e)
- One skill store in the engine (src/skills.rs, skills folder) and the phone Automations API (src-tauri/src/runtime/methods.rs automations.list and runs). (2 entries: 64df43 979755)

## Replaced

- q4/q8 server packs and the Local models page with a q4/q8 choice: the owner decided 2026-11-10 that models ship q4 only (Bits::Q4, model_precision now only read for old settings files). (2 entries: 4b03a4 b039c2)
- Whisper small mishearing and WER plan: the Mac now uses Incord-STT-Fast (SenseVoice) with a confidence cut-off. (1 entries: b05c73)
- Mini q4 not rotated: the shipped 2B q4-v2 mix (GPTQ, attention and head at q8) scores 89.33% top-1, so the rotation question is closed. (1 entries: 361765)
- Title job timeouts on the local Mini model: the engine now sends titles to the user's agent at low effort and the local LLM is not offered under 10 GB (roadmap, 2026-11-11). (3 entries: 507fe5 1a6ff1 48cc53)
- Reranker audit (three rerankers, false 'pure-Rust tract' comments): minilm-rerank dropped from memory-engine.json and the comments are gone. (1 entries: bcf6db)
- Agent roster and test-run status entries of 2026-11-10 and 2026-11-07 (agents retired, tests written but not run): all work is now in the committed main of both repos and the Mac passed its check. (5 entries: 927b7c 581f75 9896e1 7e5638 f0cad7)
- Build and install snapshots (BUILDING / INSTALLED / READY TO TEST localtest48 to localtest74): each superseded by a later build; the latest installed is the 2026-11-11 Mac install. (31 entries: cc128c c6057b 3ca9ce 32afd1 264d3d cfc2ac abd881 7bf4b8 8b01e3 640255 c59f03 af477a bc8207 48df6f 969240 5b457b 4d95ba 29a585 62785f 74ff94 152640 864221 3ed576 aaa0d4 aee111 dd44a2 d09048 ff5240 cf5f55 7919b9 483fdd)
- Checkpoints and queue lists of 2026-10-23 to 2026-11-03 (agent queues, branch states, merges): all branches merged; Watchman has only main, the Chat repo only cortex-v2-migration. (23 entries: ceff26 b264e9 f66f57 751b00 3d98da 48904f 6e5243 c02f45 c86a40 774f26 288569 bc36c8 c07dbc d2f23b cebe7d e291f4 c1dec8 de10fd bc5dfa 6dd533 9b2da9 d11981 f7d770)
- Agent runs and engine-guard fixes written but uncommitted (context-probe, lesson-dedupe, topic-automerge, engine-guard, idle close, session record, one-system handoff, 4 fixes): committed since (Chat history to 2026-11-05). (8 entries: 73edd9 46cf26 d316b8 ee4be5 1a891c 95d53c 88fc6c 972522)
- Engine RAM measurement and log review snapshots (private 1.3 GB to 4.7 GB, false alarm watch check): kept under Unclear for the open memory question. (2 entries: 7f33f9 251d00)
- Phone live and liquid glass deploys and minibar style 'NEXT' (phone app redeploys, pet gallery): the liquid-glass commits shipped; phone deploys are dated and superseded. (1 entries: 9fb0c4)
- Auditor live check 2026-10-23: audit.rs finding loop confirmed active; observation only. (1 entries: 7486a2)
- Engine tests passed run with control reverts: finished (console_file, guard_scripts tests exist). (1 entries: 60b2cb)
