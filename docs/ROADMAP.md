# Watchman Roadmap

## Index
- now: what is being finished
- next: what comes straight after
- later: agreed and not started
- done lately: what landed, so it is not redone

## now
- A memory save rule for all agents: temp log per conversation, filtered at turn end, what changed read from disk with no git. It runs in shadow until a search score test on real transcripts compares it with the old route.
- Project docs gate, style guard, automatic lint and tests with our own coverage, for every language in the table. Tested on Windows; the clean reinstall test on the Mac is running.
- A clean reinstall on Windows and the Mac with no hand steps, which is what counts as done.

## next
- Claude sub-agent effort: Watchman sets `CLAUDE_CODE_SUBAGENT_EFFORT` (`subagentPrefs.ts`), which Claude Code does not read, so the chosen effort never applies; set it through the agent file's effort field or the per-call parameter instead.
- The voice says what is happening (waiting in the queue, a background job, a compaction), and the daily temp sweep cleans instead of only reporting.
- Codex's `misalignment_policy_violation` turn error: check how it is handled today, offer to continue in a new session, and word the late-approval prompt so it is not in the owner's voice.
- The voice agent's three modes, switched by voice ("work mode", "chat mode", "teach me") and shown on screen (the owner, 2026-11-12). Work mode, the default: words go to the coding agent. Chat mode, built: words go to the `/btw` side thread on the agent's cheapest model at low effort, for talk that is not coding. Education mode, to build: a small fast model explains each step the agent finished in plain words, spoken and written, answers the owner's questions about it, and saves each explanation against the code symbol it is about, so the next explanation of that symbol starts from it.
- Full access rule: the guard in every mode for every agent, the proxy in every mode at the set level, and at level 5 for a run in full access.
- Docs and beliefs in their own store: each section embedded, an update with its time replacing the old one, ranked below other answers, with a call of its own. The agent reads the same belief as the proxy.
- Tell the owner plainly when a provider blocks a conversation, and offer to continue in a new one. A late approval must not read as the owner's words.
- Research for coding agents: `watchman research`, with a code mode for repositories, registries, advisories and versioned docs. Free sources only.

## later
- A `watchman research <topic>` command for agents, running the existing research pipeline, with a code mode over free sources (GitHub, package registries, security advisories, docs).
- Smart routing: the main agent plans and cross-checks while cheaper workers code and test, with lean worker start-up, a task packet per worker, and a hook that stops the main agent editing in this mode.
- A Help menu with curated topics.
- Smart routing: the lead plans and checks, a cheaper worker does one exact task with only the files named, then is cleared. On by default only if the same real tasks cost less both ways.
- A page for coverage history.
- Coverage for the languages whose tools need project setup first: Java, .NET, Swift, Ruby, Elixir.

## done lately
- The newest Codex wins over an old installer copy, and the model list is read again after an hour.
- Heavy jobs wait for 30% of memory free. Setup keeps Claude Code from killing background jobs.
- Comment guard, on every agent's edit tools.
