# Watchman Roadmap

## Index
- now: what is being finished
- next: what comes straight after
- later: agreed and not started
- done lately: what landed, so it is not redone

## now
- Release 2026-11-23 on the Mac (branch release-1123, full suites then install): confined background jobs moved to an agent that can be confined; topic naming and practices on the background jobs' model with one shared hourly cap; Watchman's scratch kept out of git; the orchestrator intro on a new session's empty screen; the start packet naming the owner only when a profile is saved; the lead's review rules. Then the owner's retest of the stalled run in incord-website, the same folder reset to its imported state.
- Commit gates judge only code changed since the work began (the baseline at Go, or the session's start), never pre-existing or imported code; the secret scan judges every added line; a commit command that stages its own files is scanned (the independent review of 2026-11-23 replaced the per-write line ledger with this baseline rule).
- The orchestrator's quality standard: QUALITY.md given to every worker before it starts, a numbered acceptance checklist and rules per task from the planner, a real test with its command and output, and review refusing open issues, missing evidence or a noted improvement.
- The proxy on its own cheaper model on every CLI, never the auditor's (Claude Sonnet, Codex Terra or Luna, Copilot MAI fast, Gemini Hydrogen or Flash); Gemini's model list kept between reads; guard cards held for the proxy; the proxy's own searches ahead of other agents'.
- A memory save rule for all agents: temp log per conversation, filtered at turn end, what changed read from disk with no git. It runs in shadow until a search score test on real transcripts compares it with the old route.
- Project docs gate, style guard, automatic lint and tests with our own coverage, for every language in the table. Tested on Windows; the clean reinstall test on the Mac is running.
- A clean reinstall on Windows and the Mac with no hand steps, which is what counts as done.
- Live test on the Mac of the 2026-11-22 work (engine f869fa1, Watchman f11cbe0f, clean reinstall), in a real project: the orchestrator lead on Opus that never stops on open work; notifications bottom-right, shown once, no repeats until a restart; importing from GitHub into an empty project; fallback to the next model and CLI on any failure; background jobs following the active CLI; a paused run never blocking its lead's composer; the Incord X page in a new browser tab.
- Mac clean-up after that test: the old test project and test logs, the leftover orchestration worker branches and worktrees (incord-website, table-pool); table-pool's unfinished worker change merged if its tests pass, else kept as a patch.
- Email for agents' login and auth tests (`email.new`, `email.wait`, `email.delete`): a local Mailpit for the owner's own apps and mail.tm for a real internet address; email text is untrusted data, the mailbox password never reaches the agent.

## next
- Claude sub-agent effort: Watchman sets `CLAUDE_CODE_SUBAGENT_EFFORT` (`subagentPrefs.ts`), which Claude Code does not read, so the chosen effort never applies; set it through the agent file's effort field or the per-call parameter instead.
- The voice says what is happening (waiting in the queue, a background job, a compaction), and the daily temp sweep cleans instead of only reporting.
- Codex's `misalignment_policy_violation` turn error: check how it is handled today, offer to continue in a new session, and word the late-approval prompt so it is not in the owner's voice.
- The voice agent's three modes, switched by voice ("work mode", "chat mode", "teach me") and shown on screen (the owner, 2026-11-12). Work mode, the default: words go to the coding agent. Chat mode, built: words go to the `/btw` side thread on the agent's cheapest model at low effort, for talk that is not coding. Education mode, to build: a small fast model explains each step the agent finished in plain words, spoken and written, answers the owner's questions about it, and saves each explanation against the code symbol it is about, so the next explanation of that symbol starts from it.
- Full access rule: the guard in every mode for every agent, the proxy in every mode at the set level, and at level 5 for a run in full access.
- Docs and beliefs in their own store: each section embedded, an update with its time replacing the old one, ranked below other answers, with a call of its own. The agent reads the same belief as the proxy.
- Tell the owner plainly when a provider blocks a conversation, and offer to continue in a new one. A late approval must not read as the owner's words.
- Research for coding agents: `watchman research`, with a code mode for repositories, registries, advisories and versioned docs. Free sources only.
- An existing or imported project at Go: the baseline commit, then one list of every existing issue (build, tests, lint, undocumented code, auditor findings, real secrets) turned into fix tasks before the owner's own work; a per-project secret store whose secrets agents can use but never see.
- A per-project git user in Settings that every agent's commits use (the owner's 2026-10-27 to-do).
- DNA page, steps 2 to 7: User DNA from the owner's own words only (never the agents' work), built in the background from connectors and exports; the agent's best-friend watcher on a heartbeat; the Pro gate read from the server's plan store.
- Search models through the Manthan API on the server by default, the same q4 models asleep on the computer and woken at once when the API is slow, busy, over the user's limit or offline.

- Incord X search on real results: the home and results pages show a demo answer today; wire them to the web reader's search and page text and to the social search, and make Enter on the home page open the results page instead of the configured search site.
- Project links, phase 2: a tunnel through Incord's server so a project's site opens from anywhere while the computer is on; the link named after the folder or a name the owner picks, checked not to be taken.
- The code auditor's open findings, most of them functions over 100 lines or too complex (BrowserTabView, SettingsView, the search pages): split them and answer each one.

## later
- Project links, phase 3: an always-on cloud copy of a project's site, on the owner's Dokploy fork.
- A `watchman research <topic>` command for agents, running the existing research pipeline, with a code mode over free sources (GitHub, package registries, security advisories, docs).
- Smart routing: the main agent plans and cross-checks while cheaper workers code and test, with lean worker start-up, a task packet per worker, and a hook that stops the main agent editing in this mode.
- A Help menu with curated topics.
- Smart routing: the lead plans and checks, a cheaper worker does one exact task with only the files named, then is cleared. On by default only if the same real tasks cost less both ways.
- A page for coverage history.
- Coverage for the languages whose tools need project setup first: Java, .NET, Swift, Ruby, Elixir.

## done lately
- 2026-11-23 (main 2f6d27a1): price-aware orchestration (the cheapest model that meets each task's bar, a model table from free public sources, Copilot's named models before Auto); the proxy's own model per CLI in the settings file; the DNA page with its User and Agent tabs (step 1); a lead never left idle with finished tasks waiting (engine reminder, heartbeat and idle watch), and Watchman's own baseline commit at Go; hands-free voice speaks the run's approvals, cards and proxy lines, one speech request at a time with a stalled holder freed, a log line for every item played, and a reply that could not be spoken said once.
- 2026-11-22 (f11cbe0f): notifications in one bottom-right stack, plain words with the code under Show details, shown once, dismissed ones gone until a restart; a paused or failed orchestration never blocks its lead's composer; every project folder gets git and a scanned first commit; the CLI the owner picks last is followed by the background jobs, and a session that cannot go on falls back to the next model and CLI (Claude, Codex, Copilot, Antigravity, wrapping round); plans and handoffs kept in the project's `.incord`; agents' terminal and browser instructions made exact, terminal calls can wait for the command; project sites phase 1 (a site link and a phone QR code); the Incord X search home and results pages (demo data); worker worktrees link installed packages.
- The newest Codex wins over an old installer copy, and the model list is read again after an hour.
- Heavy jobs wait for 30% of memory free. Setup keeps Claude Code from killing background jobs.
- Comment guard, on every agent's edit tools.
