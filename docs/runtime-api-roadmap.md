# Watchman runtime API: CLI, WebSocket and cloud server

Status: **steps 1–4 built and tested** (2026-10-01). `watchman serve` ran
as a real server on macOS and Linux (Xvfb); on Windows only its unit tests
and usage handling ran, since a real server there would share the owner's
app data. Step 5 (web client) started: the app runs in a browser against
`watchman serve`, area by area.

Agent output is not a topic yet: the app emits it raw (`harness-stdout`,
the agent's own protocol lines) and the window turns it into turns and
messages. It becomes a topic once that parsing leaves the window (step 6),
so remote clients get turns, not protocol lines. Owner
decisions were taken on 2026-09-30 (see "Decisions").

## Goal

One API that the desktop app, a command-line client and a cloud server all
speak, so Watchman can run on a server and be driven from a terminal, a
browser or a phone, with the same code as the desktop app.

## Where we start (measured 2026-09-30)

- The React front end calls Tauri directly in **286** places across 60 files;
  only about 22% go through `src/platform/tauri/`. There is no transport
  interface yet.
- The Rust side registers **272** commands (`lib.rs` `invoke_handler`). Most
  are logic behind `State<…>`; the process hosts (`pty.rs`, `harness.rs`)
  push output to the window with `app.emit`.
- The agent engine (agent drivers in `src/integrations/harness`, the
  Orchestrator, Research, the automation scheduler) is TypeScript running in
  the window, reading its settings from `localStorage`.
- `watchman control` / `watchman app` already exist (`control_cli.rs`) but
  only reach a running window: the request is executed by the webview
  (`control.rs` → `watchman-control-request` → `App.tsx`).
- There is no headless or server mode.

## Design (copied from Orca where it is sound)

Orca (an Electron app with the same goals) keeps **one method registry, one
dispatcher and thin transports**: in-app IPC, a local socket for its CLI and
a WebSocket for remote clients all call the same methods. A method is added
once and is reachable everywhere. Watchman does the same, in Rust.

### Methods

- A method has a dotted name (`notes.list`, `sessions.get`), a one-line
  summary, and typed params; unknown fields are refused, never ignored.
- Registry construction refuses a duplicate name.
- `runtime.methods` lists every method, so clients discover rather than
  guess.

### Envelope

Request (one JSON object):

```json
{"id": "…", "token": "…", "method": "notes.list", "params": {}}
```

Response:

```json
{"id": "…", "ok": true, "result": …, "meta": {"runtimeId": "…"}}
{"id": "…", "ok": false, "error": {"code": "invalid_params", "message": "…"}, "meta": {"runtimeId": "…"}}
```

Error codes are a closed list a client can branch on: `unauthorized`,
`invalid_request`, `method_not_found`, `invalid_params`, `too_large`,
`busy`, `unavailable`, `not_found`, `internal`.

Every response carries the runtime id. The CLI aborts if it changes between
discovery and reply, so it never talks to a restarted or different Watchman
without knowing.

### Local transport and discovery (step 1)

- The app listens on loopback only, on a random port.
- It writes `runtime.json` in its app-data folder:
  `{schema, runtimeId, pid, endpoint, token, startedAt, version}`. The file
  is written to a temp file and renamed, readable by the owner only
  (`0600` on Unix; on Windows the per-user app-data folder's ACL).
- On exit it removes the file only if the file is still its own (same
  `runtimeId`), so a second instance's file is never deleted.
- The token is checked in constant time. (Orca compares with `!==`.)
- Limits: 1 MiB per request, socket timeouts, a bounded worker pool. When
  the pool is full the client gets `busy` — the connection is never dropped
  silently. (Watchman's `control.rs` drops on a full queue today.)

### CLI (step 2)

`watchman-cli <command>` — a second, console binary built from the same
crate. The app is a windowed program on Windows, so a terminal would neither
wait for it nor show its output or exit code; a console binary does both.
Packaging it next to the app in the installers is still to do.

- `watchman status` — `running` / `not_running` / `stale` (file left by a
  process that is gone). Exit code: 0 running, 3 not running or stale, 1 error.
  The code is the same with or without `--json`. (Orca's `status --json`
  exits 0 when the app is not running.)
- `watchman methods` — what this Watchman serves.
- `watchman call <method> [--params JSON | --params-file FILE | --params-file -]`.
- Output is one JSON line (the envelope). Exit code 0 only when `ok`.
- The CLI never starts the app. A later `watchman open` will.
- The existing `watchman control …` and `watchman app …` stay as they are
  until their actions are methods here.

### WebSocket (step 3)

- The same dispatcher behind a WebSocket, so remote clients, the web UI and
  later the phone call the same methods.
- Streaming methods (subscriptions) for terminal output, agent output and
  run state; a client re-subscribes after reconnecting and gets a fresh
  snapshot.
- Loopback by default; reachable from the network only through
  `watchman serve`.
- Each device gets its own revocable token. Remote access goes through TLS
  at a reverse proxy (Caddy or similar).
- A pairing credential is never written to stdout or a log.

### `watchman serve` (step 4)

- The same binary started with no visible window; the hidden window still
  runs the TypeScript engine, so every feature works on day one. On a Linux
  server it runs under Xvfb (Orca's server needs a display too).
- `watchman serve [--listen HOST:PORT]`; the WebSocket listens there, default
  `127.0.0.1:6768`. The CLI's line transport stays on a loopback port.
- Prints one `{"event":"watchman_server_ready", "schemaVersion":1, …}` line
  on stdout when it is listening: runtime id, pid, version, listen address,
  whether it is reachable off this machine. Never a token.
- The owner token (in `runtime.json`) is accepted only from this machine:
  a connection from another address, or one carrying `X-Forwarded-For`,
  `Forwarded` or `X-Real-IP`, must use a device token. A reverse proxy on
  the same machine must therefore add one of those headers (Caddy does by
  default; nginx needs `proxy_set_header X-Forwarded-For …`), or every
  connection through it counts as the owner's.
- Exit codes: 0 stopped, 1 the API couldn't start (port taken, damaged
  `devices.json`), 2 bad usage, 3 another Watchman already runs with this
  app data.
- systemd: `KillMode=mixed`. A killed server leaves `runtime.json` behind;
  the CLI reports it as stale and the next `serve` starts normally.
- In a container, run with an init (`docker run --init`, `init: true`).
  Without one, PID 1 never reaps, every agent that exits stays a zombie, and
  a zombie still counts as running, so the reaper's checks and the stale
  check both see it alive (measured: 312 zombies after one test run).
- macOS gives a process 256 open files by default (`ulimit -n`, and launchd's
  limit for apps). The app raises its own soft limit at startup
  (`open_files.rs`); the test suite, which doesn't start the app, still
  needs `ulimit -Sn 4096` on macOS.
- The window is created from the app config and then hidden, so on a
  desktop it may appear for a moment. Step 6 removes the window.

### Web client (step 5)

- The same React app, one build for both: `watchman serve` hands out the
  app's own bundled files at `http://HOST:PORT/` (`runtime/web.rs`), beside
  its WebSocket on the same port.
- How (built 2026-10-01): `@tauri-apps/api` sends every command and event
  listener through `window.__TAURI_INTERNALS__` (api 2.11.1, `core.js:201`,
  `event.js:76`). In the window Tauri sets that up; in a browser
  `src/platform/web/install.ts`, imported first by `main.tsx`, puts the
  WebSocket bridge there (`bridge.ts`). So the 243 commands in 85 files need
  no change: each area becomes available by adding its command to the
  bridge's table (`ROUTES`) once the API has a method for it. Events map to
  `events.subscribe` topics.
- A command the bridge can't carry fails with "isn't available in the web
  client yet" and is listed on a card. No silent fallback that returns empty
  data (Orca's web client has one; its own notes call it a pitfall).
- Sign-in: the page asks for a device token once and keeps it in that
  browser (`localStorage`); a refused token is forgotten and asked again.
- Browser checks on the server: a WebSocket with an `Origin` is let in only
  from the page this port served, and only by an IP, `localhost` or an
  `--allow-host` name (DNS rebinding uses names nobody allowed). Files: GET
  and HEAD only, paths of plain characters with no `..`, a strict CSP that
  lets the page's own inline script run only by its hash, `X-Frame-Options:
  DENY`. Every request still needs a token.
- Mapped so far: notes, sessions (list by project, get), terminals (not agent
  tabs), worktrees (list, create, remove).
- Checked in a real browser (headless Edge over the DevTools protocol)
  against a throwaway runtime serving the built app: the connect form, a
  wrong token refused and asked again, the right one kept, notes listed and
  saved over the WebSocket, a missing note null as in the window, an
  unmapped command refused and carded, the app rendered, no script blocked.
  Then on Linux (Debian 13 under Xvfb) against the real `watchman serve`, its
  own data in the container, with headless Chromium 154: 14/14, adding a
  shell opened from the browser that ran a typed command and sent its output
  back as events, and an agent tab refused rather than half-opened; the
  earlier 22 `serve` checks still pass; Rust 618 twice, strict clippy clean.
  macOS not yet run for this step.
  At startup the app calls 37 commands the bridge doesn't carry yet (window
  effects, `home_dir`, workspace snapshot, in-flight sessions, …); those are
  the next areas.
- Not yet: reconnecting after the connection drops (the page says to
  reload); the app's own calls to the memory engine at `127.0.0.1:9180`,
  which the page's policy refuses (from another device that would be the
  viewer's own machine).

### Engine out of the window (step 6)

- Settings move from `localStorage` to the backend.
- The automation scheduler (`App.tsx` effect) and the Orchestrator host
  (React closures) move out of `App.tsx`.
- The TypeScript engine then runs in Node on the server, and `serve` no
  longer needs a hidden window or Xvfb.
- Deferred (owner, 2026-10-02) until the memory engine's per-project
  database and topic alignment land (another session is building them).
  The direction agreed then: the Orchestrator's judgement (plan approval,
  accepting a worker, merging) is the proxy's, as Merge already is; its runs
  are stored per project in the engine; running the agents stays in
  Watchman, moving from TypeScript to Rust rather than Node. Measured
  2026-10-02: the turn engine is TypeScript in the window (`submitSession`
  about 1,190 lines of `App.tsx`; provider parsers about 31,000 lines; Rust
  only pipes raw lines, `harness.rs`); the Orchestrator host has 11 methods
  bound in `App.tsx`; 104 settings live in `localStorage`, about 10 of them
  read by engine logic.

#### Pending in the memory engine (owner, 2026-10-02)

Waiting on the same work as the Orchestrator and Research above. Once the
memory engine ships with Watchman they are linked, so these belong in the
engine rather than in two copies. Engine paths are under
`D:\Projects\Chat\incord-memory-service\src`.

- **Compaction rules move to the engine.** What a compaction keeps (the
  user's intent, decisions and why, files changed, state, what was and was
  not verified, what is left) and drops (tool calls and their output, files
  already read, logs, superseded attempts) lives in Watchman today:
  `src/integrations/harness/core/compactPrompt.ts`. Claude gets it as
  `/compact <instructions>`; Codex as `compact_prompt` on `thread/start`,
  which replaces its built-in prompt outright. Measured on Claude
  (2026-10-02): 49.4k → 6.6k tokens plain, 49.1k → 6.5k instructed. Its own
  summary already sheds most tool output; the instructed run still knew the
  task. The engine should own the text and Watchman read it from there.
- **The post-compaction handoff can take the place of an answer.** The
  pre-compact hook arms `HANDOFF_DUE` (`cli/hook_precompact.rs`); the next
  SessionStart, prompt or Stop delivers "CONTEXT WAS JUST COMPACTED — WRITE
  THE HANDOFF NOW … WRITE IT, THEN STOP" (`hooks_session.rs:2256-2289`,
  delivered at :271 and :896, and `hook_capture.rs:494`). Cause: "then stop"
  arrives with the user's next message. Seen once in two test runs: the agent
  saved the handoff and never answered the question it was sent. Fix: save
  the handoff, then answer in the same turn.
- **Optional: the handoff before Watchman's own compactions.** The handoff is
  written after the compaction, from the summary. When Watchman starts a
  compaction it could ask for the handoff first, while the agent still has
  the whole conversation.
- **Rule text repeated on every tool call.** The PreToolUse hook injects the
  full text of its rules before each call, the largest repeated item in a
  long session. UserPromptSubmit already sends titles once the full text has
  gone out; PreToolUse should do the same.
- **Grok, OpenCode and Pi compaction.** Not yet checked for a way to steer
  what their compaction keeps.
- **One session store, in memory.** Watchman keeps its own `sessions` table
  in `watchman.db` (`src-tauri/src/session_store.rs`); the engine keeps text
  turns (`project_stores/memory.rs:156-176`, `memory.redb`), a session record
  (`session_store.rs:279-294`, `sessions.redb`) and tool calls as spans
  (`watchman.rs:133-156`, `watchman.redb`). Owner decision (2026-10-02):
  one store, in memory; what memory lacks gets added there. Checked against
  both sources, memory needs:
  - **A session's order, not a second copy.** Memory already keeps every
    part of a session, separated by kind and joined by topic id:
    - text turns in `memory.redb`, embedded;
    - code as AST chunks in `checkouts/<id>/code.redb`, not embedded and
      rebuildable (`code_index/store.rs:1-6`), with each chunk's edit
      history in `edits.redb` (`code_index/edit_store.rs:1-4`). That is why a
      turn shows `[code omitted]`: the code lives in its own store;
    - tool calls with their input and output as spans in `watchman.redb`;
    - beliefs and topics.

    To redraw a session, Watchman needs only an ordered index per session
    that points at those pieces (turn idx, span id, chunk slot id), plus the
    few block kinds stored nowhere today: thinking, plans, task lists,
    approvals and attachments.
  - **Session details.** The record needs agent, model, model settings, run
    mode, provider account and session id, and created time. It also needs
    pinned, archived and draft flags, and the branch, worktree folder and
    worktree-removed flag. Plus the linked work item, automation and
    orchestration lead, and context used and window. Today the conversation
    list returns title as always null (`project_memory.rs:455`).
  - **Resume after restart** (Watchman's `in_flight_sessions`). The engine's
    `inflight` table is a different thing: background-task heartbeats with a
    15-minute stale time (`session_store.rs:337`).
  - **Session reminders** (`session_reminders`): not in the engine.
  - **Temporary storage for terminal history.** There is no expiring store
    in the engine. Terminal scrollback can hold secrets typed into it, so
    this store must stay on the device: never synced, never embedded, and
    deleted after a set time.
  - **Chat** is already in memory. Watchman's `watchman.chat.*` local cache
    goes once the installed engine has the `user_chat` routes (see
    "Matching the memory engine" below).
  - **Voice is chat.** Dictation turns speech into text in the composer
    (`voice/model/dictation.ts:76`), so a spoken message is stored as the
    chat or session message it becomes: no separate voice store is needed.
    Watchman keeps no audio; only three device preferences
    (`voicePreferences.ts:28-36`), which stay local. The engine still has to
    serve the transcription routes (`/v1/memory/voice/*`, table below).

The engine's own saving is already clean: `capture_session` keeps only text,
and drops thinking, tool calls and tool results (`hooks.rs:56-87`).

#### Voice: replies spoken now, spoken answers next (owner, 2026-10-02)

Built: Settings › Voice › Replies reads the open session's finished reply
(summarized past 60 words), its approval requests, the requests the memory
proxy hands back (with the proxy's reason), and Incord's decision cards,
with the system's voices (`src/features/voice/model/`). The voices can be
replaced by a TTS model behind `speak`/`stopSpeaking` (`speech.ts`) if they
are not good enough.

**Better voices: TTS in the engine (owner, 2026-10-02).** The owner is
building a pure-Rust TTS into the memory engine, in the same binary as its
pure-Rust STT. Watchman only calls it; the system voices stay as the
fallback. What Watchman will expect, next to the STT routes
(`voice/model/voiceEngine.ts:13-18`):

- `GET /v1/memory/voice/status` also reports TTS: available, installed, and
  the voices by name, so Settings › Voice › Replies can list them.
- `POST /v1/memory/voice/speak {text, voice?, language?}` returns the audio
  for one chunk (WAV, or 16-bit mono PCM with its sample rate).
- Watchman already splits a reply into sentence chunks (`speech.ts`
  `speechChunks`). It asks for the first, plays it, and fetches the next
  while it plays, so speech starts after one chunk rather than the whole
  reply. Stopping drops the queue.
- Only `speech.ts` changes: `speak`/`stopSpeaking` use the engine when it
  has TTS, else the system voices.

Next, answering by voice. The calls already exist:

- An agent's approval request: `respondHarnessApproval(harness, sessionId,
  requestId, decision)` (`integrations/harness/core/registry.ts:323`).
- An Incord card, including the proxy's escalations: `decideCard(token,
  "approve" | "dismiss")` (`features/memory/model/ownerConsole.ts:116`).
- A card the session raised itself, answered by the owner first:
  `settleProxyCard` (`features/memory/model/proxyReview.ts:133`).

Rules for when it is built:

- The words ("approve", "deny") act only on the one request just read
  aloud, and Watchman repeats what it did.
- A PIN card is never answered by voice.
- In hands-free, the word must not also be typed and sent as a message;
  today `spokenSend` (`voice/model/dictation.ts:166`) is the only spoken
  command.

### Mobile and computer use (step 7)

- The phone uses the web client with a method allowlist (`forbidden` for the
  rest).
- A relay only if the phone must reach a server it cannot connect to.
- Computer use is incord-code's, built and tested there; Watchman writes none
  of it and only hands it to the agents it starts (owner, 2026-10-02). What
  Watchman calls (checked against incord-code `6f1ecdf`, 2026-10-02):
  - An MCP server over stdio: `incode --desktop-mcp [--desktop-journal <path>]
    -p <mode>`. Sixteen tools: five that look (`screen_info`, `list_windows`,
    `screenshot`, `ui_tree`, `cursor_position`) and eleven that act (`click`,
    `type_text`, `key`, `scroll`, `drag`, …). `-p read-only` allows only the
    five; `workspace-write` all sixteen. Always pass `-p`: the server cannot
    see the session's own mode (`src/desktop/mcp.rs` `client_config`).
  - Claude: `--mcp-config '{"mcpServers":{"desktop":{"command":"<incode>",
    "args":["--desktop-mcp","-p","<mode>"]}}}'` and
    `--allowedTools mcp__desktop`, merged into any `mcpServers` Watchman
    already passes. Codex: `-c mcp_servers.desktop.command="<incode>"` and
    `-c mcp_servers.desktop.args=[...]` as TOML, Windows backslashes doubled,
    on both the exec and the resume paths (`codex_config_overrides`).
    Antigravity: no MCP registration exists.
  - Stop: `incode --desktop-stop -w <workspace>` (or close the server's stdin).
    The journal (`--desktop-journal`) records each action, typed text by
    length only.
  - Displays: Windows and macOS drive the signed-in user's own screen (macOS
    needs Accessibility and Screen Recording granted to the `incode` binary).
    Linux is X11 only and needs `desktop_display` in `~/.incode/admin.json`:
    `":N"` for a running X server, or `"xvfb"` / `"xvfb:WxH"` for a private
    screen the server starts and stops. Without it the server refuses to
    start. A screen nobody sits at exists only on Linux; on Windows and macOS
    that needs a VM.
  - Before relying on it: the installed `incode` (Sep 29) is older than the
    source (`list_windows`, `focus_window`, `set_value`, `element_action` and
    Linux/macOS landed Oct 1), so it must be rebuilt; macOS input is not yet
    confirmed live; the screenshot's MCP image block is not yet confirmed
    against a live client (`mcp.rs` notes it).
  - Watchman's part: a per-session "Computer use" choice (off by default,
    read-only or full, following the session's permission mode), the path
    to `incode`, the registration above for Claude and Codex, the journal
    shown in the session, and Stop wired to `--desktop-stop`.

### Cloud mode: desktop when open, cloud when closed (steps 8–10)

The goal (owner, 2026-10-01): one command deploys Watchman to a server with
the memory engine, the agent CLIs (Claude, Cursor, Incode, Antigravity) and
computer use. While the desktop is open it does the work and the server sits
idle; when the desktop closes the server takes over; the phone works against
either, through one address.

- **One leader at a time (step 8).** The desktop holds a lease while open,
  renewed by heartbeat over an outgoing connection to the server (works
  behind any home router). With no heartbeat for about a minute the server
  takes the lease and starts work; a reopened desktop asks for it back and
  gets it once the server's running turns finish. Only the leader runs
  agents or writes, so the two never edit the same work at once. The phone
  always talks to the server, which answers itself or forwards to the
  desktop, whichever leads.
- **Sync (step 9).** Memory: the memory engine's own cloud sync (owned by
  that engine; Watchman uses it). Watchman's data (sessions, notes,
  automations, settings): the leader streams its changes to the other side;
  with a single writer, conflicts are rare. Needs step 6 first (settings out
  of `localStorage`). A running agent turn can't move between machines; a
  session continues on the other side from Watchman's saved conversation.
- **Code goes through GitHub (decided, owner 2026-10-01).**
  - A project can run in the cloud only if a GitHub repository is attached
    to it in the desktop app. Others stay desktop-only.
  - Watchman pushes after every successful change: when an agent's turn
    succeeds, its changes are committed and pushed, so GitHub always holds
    the latest work and a handover is the other side fetching the branch.
  - Pushes go to the session's own branch (its worktree branch), never to
    the default branch; work reaches `main` only through a pull request.
  - Pull requests are created freely (owner, 2026-10-01): a session's
    branch gets its pull request with its first push, and later pushes
    update it. Every agent, on the desktop or the server, can read all the
    open pull requests, so each sees what is in flight.
  - Merging is the gated step: a pull request goes into `main` only once it
    is confirmed correct (approved by the owner, checks passing). Watchman
    never merges an unconfirmed pull request.
  - Never a force-push; a rejected push stops and is reported.
  - Checked before pushing: no secrets, `.gitignore` respected; a push that
    fails the check is held and shown to the owner.
  - Offline pushes queue and retry; the server does not take over a project
    that still has unpushed work.
  - Only the agent's changes in its worktree are committed, never edits the
    owner is making by hand.
  - On the server, work starts from GitHub: clone, branch, agent, push, pull
    request, deploy. The same flow on the desktop for cloud projects.
- **The server package (step 10).** One container image: `watchman serve`,
  Xvfb, the memory engine, the agent CLIs, `git`/`gh`, computer use. One
  command (`docker compose up` or an install script). Secrets (API keys, a
  GitHub token scoped to the chosen repositories, device tokens) are given
  at start, never built into the image. Agent sign-in on a headless server
  (subscription logins, device codes) and each provider's terms for server
  use are still to check.

### Matching the memory engine (checked against its code, 2026-10-01)

Watchman's cloud mode has to fit what the memory engine already does, so
the two work as one product. What the engine does today, and what that
means for steps 8–10:

- **Memory sync is driven from the desktop.** The local engine runs
  pull-then-push against the cloud every `MEMORY_SYNC_INTERVAL_SECS`
  (default 60) once the store is linked to an account (`sync.rs`, push at
  591–658); the cloud engine is passive (`/v1/memory/sync`, `/sync/push`).
  It is a full mirror per account and per project, idempotent, with no
  notion of a leader. Watchman's lease (step 8) therefore governs only
  Watchman's own work (agents, writes to its data); memory needs no
  handover, and server agents simply write to the cloud engine, which the
  desktop pulls on reopening.
- **Projects travel by registry path, not by id or folder**
  (`cloud_sync.rs:7-10`): a page names each project by its path of names,
  and the receiving engine files rows under its own project at that path.
  A cloud project's checkout lives at a different folder on the server
  than on the desktop. A write with a `cwd` lands in the project that
  folder was added to, else in `personal`, and a write never creates a
  project (`api/project_memory.rs:31-49`). So on the server Watchman must
  either add the checkout folder to the mirrored project or name the
  project (`space`: its id, name or a folder in it); with neither, server
  agents' memory lands in `personal`.
- **The cloud deploy already exists**: systemd units under `/opt/incord`
  (`incord-memory.service`, and `incord-server.service`, the gateway on
  :8080), behind Caddy (`.deploy/Caddyfile`). `api.incord.ai` goes to
  the gateway; `watchman.incord.ai` is already taken by the owner console
  (the phone PWA) with `/v1/owner/*` sent to the gateway. Step 10 should
  therefore install Watchman beside that engine, as its own service and
  its own Caddy site or path, and not bundle a second memory engine in a
  container. A container stays possible for servers without the engine.
- **One sign-in.** The engine's accounts (OAuth bearer, then API key;
  keyless only on loopback) and the gateway's injected keys are how the
  phone already reaches memory. Watchman's device tokens (step 3c) work
  for a self-hosted server; on the shared deploy the gateway should carry
  Watchman's WebSocket too, so the phone signs in once. Not decided.
- **Approvals go through the owner console.** The memory guard asks the
  owner through `/v1/owner/enqueue`, `/decide`, `/wait`, `/stream` and
  Web Push (`/v1/owner/subscribe`), shown in the PWA. Watchman already
  keeps `/v1/owner/stream` open so the engine counts it as a console
  (`src/features/memory/model/proxyReview.ts`). Merging a pull request
  into `main` (step 9) should be asked through the same queue, so the
  owner has one place to approve from. The payload `enqueue` accepts for
  a non-memory request is to check.
- **The desktop engine.** The old desktop app ships the engine as a
  sidecar (`incord-dashboard/src-tauri/tauri.conf.json` `externalBin`,
  started by `lib.rs`): it runs `setup`, `install` when there is no admin
  token, then `serve`, reuses an engine already on 127.0.0.1:9180, and
  leaves it to the OS supervisor (Task Scheduler, a systemd user unit, a
  LaunchAgent). Watchman ships no engine and expects one on :9180
  (`src/config/engineApi.ts:13`). Whether Watchman bundles the sidecar the
  same way is to decide before step 10.

Watchman's calls checked against the engine's source (2026-10-01). Fixed in
Watchman:

- **Chat window → the user's own chat.** Turns go to `messages/batch` with
  `user_chat: true` and nothing naming a project; recall, listing, opening
  and forgetting use `/v1/memory/user_chat*` (`chatMemory.ts`). It sent
  `space: "chat"`, which the engine now files in `personal` project memory
  (`project_memory.rs:44-48`) and refuses as a search scope. Owner rule
  (2026-09-30): user chat is never project memory. Agents, companies and
  departments still save and search with `space` (their project id).
- **Research and Orchestrator recall → the session's project.** Search sends
  `folder: <cwd>` (`researchMemory.ts` `recallKnown`); the engine reads no
  `cwd` there (`search_api.rs:306-319`), so it searched every project.

The installed engine (2026-10-01) is older than its source: it has no
`user_chat` routes (404) and still answers `space: "chat"`. These fixes need
the new engine, and Watchman must ship with it.

Still missing in the engine (Watchman calls them; nothing serves them):

| Watchman | Route | Engine |
|---|---|---|
| Graph → move a conversation to a project (`memoryEngine.ts` `moveConversation`) | `/v1/memory/restamp` | removed; a re-file route (planned name `projects/refile`) is not built |
| Old Chat window history | — | nothing moves chats saved under the `chat` space into the user chat |
| Orchestrator runs (`orchestration.ts:93`, `control_save` → local SQLite) | — | no per-project store, so runs never reach memory or the cloud mirror |
| Background agents page (`backgroundAgents.ts`) | `/v1/memory/settings/jobs` | removed |
| Team sync merges (`teamEngine.ts:466-516`) | `/v1/memory/p2p/teams/{team}/candidates`, `versions`, `merges`, `merge/propose`, `merge/approve` | retired (engine C12a); the team is now a roster (`roster`, `roster/remove`, `roster/admit`) |
| Connectors (`connectors.ts`) | `/v1/memory/connectors*`, `/v1/memory/connector-uses*` | contract written in Watchman; not built |
| Voice (`voiceEngine.ts`) | `/v1/memory/voice/*` | contract written in Watchman; not built |

Everything else Watchman calls is served: search, `messages/batch`,
`lesson_write`, `handoff`, topics, conversations, graph export, settings
(projects, audit, embed), enforcement, rules, audit findings, owner console,
teams (forwarded to the cloud), p2p bindings and peers, the Watchman
recorder, health, sync status and the account link.

## Decisions (owner, 2026-09-30)

1. The cloud server starts as the hidden-window `serve` (step 4) while step 6
   moves the engine out underneath it.
2. Remote access: TLS at a reverse proxy plus per-device tokens. Orca-style
   end-to-end encryption with QR pairing waits until a relay exists.
3. Everything is built and committed locally; nothing goes to GitHub unless
   the owner says so. (This is how Watchman itself is developed; it is not
   the product rule below.)
4. (2026-10-01) Cloud projects need GitHub attached, and Watchman pushes
   after every successful change, to the session's branch, never `main`
   (see "Cloud mode"). Pull requests are opened freely and every agent can
   read them; merging into `main` happens only after a pull request is
   confirmed (owner approval, checks passing).

## Steps and tests

| Step | What | Tests | Status |
|---|---|---|---|
| 1 | Method registry, dispatcher, loopback server, discovery file | Registry (duplicates, unknown method, unknown fields), dispatcher envelopes, server (bad token, oversize, busy, silent client, runtime id), discovery (atomic write, owner-only removal, stale pid) | **done** — `src-tauri/src/runtime/` |
| 2 | `watchman-cli status / methods / call` | Not running, stale, running, runtime id change, wrong token, non-loopback refusal, exit codes, end-to-end against a live server, and the real binary run as a process | **done** — `src-tauri/src/bin/watchman-cli.rs` |
| 3a | WebSocket transport (request/response) | Same methods over WS, many requests per connection, refused requests leave it usable, Origin refused (403), oversize dropped, connection cap (503) and flood closed without a thread | **done** — `src-tauri/src/runtime/ws.rs`, `tungstenite` 0.30.0 |
| 3b | Subscriptions: `events.subscribe` / `events.unsubscribe` over the WebSocket, topics `terminal` (pty-data, pty-exit), `automations`, `reminders`, forwarded from what the app already emits | App event reaches a subscriber end to end; only subscribed topics; requests answered between events; wrong token / bad topic / extra field refused; 8 subscriptions per connection; a client that falls 1024 events behind is told its subscription ended; closing the connection releases them | **done** — `src-tauri/src/runtime/events.rs` |
| 3c | Per-device tokens: `devices.add` (token shown once, only its SHA-256 kept in `devices.json`, owner-only file), `devices.list`, `devices.revoke`; device tokens reach every method except device management (`forbidden`) | Owner adds a device from the CLI, the device uses it over the WebSocket, revocation refuses its next request and closes its open connection (close code 4001) while the owner's stays open; damaged file is an error, never an empty list; names and the 32-device cap checked | **done** — `src-tauri/src/runtime/devices.rs` |
| 3d | Agent events, once the engine leaves the window (step 6) | Turns and messages as a topic | planned |
| 4 | `watchman serve [--listen HOST:PORT]`: hidden window, WebSocket on a fixed address, ready line, owner token local-only | Option parsing (default, IPv6, no host names, no port 0, no repeats); listens where told and names a taken port without touching the running server's file; refuses a second instance, ignores a stale file; ready line carries no token; owner token refused through each forwarding header while a device token works; real binary's usage exits | **done** — `src-tauri/src/runtime/serve.rs`. Run as a real server on macOS 26.6 (arm64) and on Debian 13 under Xvfb, each with fresh app data: ready line, CLI, second instance (exit 3), owner token local-only, device token through a proxy, revocation, Origin 403, hidden window (macOS: 5 windows, none on screen; X11: 2, none visible), SIGTERM, restart over a stale file. From another machine on the LAN the owner token was refused and a device token served |
| 5 | Web client: `serve` hands out the app; a browser bridge carries Tauri commands over the WebSocket | Server: files, `..` refused, rebinding hosts refused (421), only its own page may open the socket, CSP script hashes as the browser computes them (CRLF). Bridge: mapping, queued until connected, null for missing, refusal and card, events by topic, token refused, connection closed. Real browser: 12/12 | **started** — notes, sessions, terminals, worktrees carried (2026-10-02: plus `worktrees.stamp`, `worktrees.mergeReview` and `worktrees.merge`, so the live worktree list and a review-bound merge work in a browser); more areas as the API gains methods |
| 6 | Engine out of the window | Settings store; scheduler and Orchestrator outside React | planned |
| 7 | Mobile; agents get incode's computer use (incode's code, called as an MCP server) | Allowlist; Claude and Codex launched with the desktop registered and `-p` matching the session; read-only sessions see only the five looking tools; Stop halts it; Antigravity is offered none | planned |
| 8 | Leader lease and the desktop–server link | One leader under heartbeat loss, reconnects, both sides starting at once; handover waits for running turns and unpushed work | planned |
| 9 | Sync of Watchman's data; push after every successful change for GitHub-attached projects, with a pull request per session | Changes stream to the standby; push goes to the session branch, never the default branch, never forced; secrets and `.gitignore` checked; offline queue; the pull request opened on first push and updated after; agents list and read open pull requests; no merge without approval and passing checks | planned |
| 10 | Server package: one command, agents, memory engine, computer use | Fresh server to working Watchman in one command; no secret in the image | planned |

## First methods (step 1)

Read-only to start, each backed by the Rust stores the app already uses:

- `runtime.status`, `runtime.methods`
- `notes.list`, `notes.get`
- `sessions.list` (by project folder), `sessions.get`

Then (2026-10-01, `runtime/actions.rs`), each calling the code the window's
own command calls:

- `notes.upsert`, `notes.delete`
- `terminals.list`, `terminals.open`, `terminals.write`, `terminals.resize`,
  `terminals.close`; output arrives as `pty-data` events on the `terminal`
  topic. `terminals.open` never reopens an id that is running, so a device
  can't replace a terminal someone else has open.
- `worktrees.list`, `worktrees.create`, `worktrees.remove`

Access (owner decision 2026-10-01): each device is added `read` or `full`
(`devices.add {name, access}`, required). Methods that change something are
marked `writes` in `runtime.methods`; a `read` device is refused them
(`forbidden`). A device saved before access levels existed reads only.

The Orchestrator still lives in the window's React code; it becomes methods
once step 6 moves it out.

## Open items found while building steps 1–2

- `watchman-cli` is in the installers already: `tauri build` compiles with
  `--bins` and bundles every `src/bin/` binary (tauri-cli 2.11.4
  `get_binaries`). Checked in a local NSIS build: `installer.nsi` copies
  `watchman-cli.exe` beside `watchman.exe` and removes it on uninstall, and
  the setup archive lists both. On `PATH` (2026-10-02): the NSIS installer's
  hooks (`src-tauri/windows/hooks.nsh`) run `watchman-cli path add` after
  installing and `path remove` before uninstalling. The CLI edits the user's
  own PATH through the registry API (`runtime/user_path.rs`), keeping the
  value's type and every other entry, and broadcasts the change; `setx` and
  NSIS string handling would cut a long PATH off. Not yet checked in a built
  installer. macOS and Linux: not done (the command says where the binary is).
- The app-data folder the CLI works out matches the app's on Windows
  (`%APPDATA%\ai.incord.watchman`, checked against the real `watchman.db`),
  macOS (`~/Library/Application Support/ai.incord.watchman`) and Linux
  (`~/.local/share/ai.incord.watchman`), each checked by running the real app
  and the real CLI (2026-10-01).

## Found by the macOS and Linux runs (2026-10-01)

- Fixed: `discovery::pid_alive` (Unix only) did not compile; Windows never
  builds it. Now covered by the macOS and Linux runs.
- Fixed: on macOS, `ps -E` shows no environment for Apple's own binaries
  (`/bin/sleep`, `/bin/sh`, `/usr/bin/tail`), so the reaper's marker sweep
  missed an agent's detached tool started through one of them. Now, on
  macOS, agents are watched with `reaper::watch_agent` and their descendants
  followed by pid (`reaper.rs` `follow`): the process table is read every 2 s
  while an agent runs (pid, parent and start time only, no environments),
  and the reaper stops each one only if its start time still matches, so a
  reused pid is never signalled. Something started and detached within one
  interval, its parent already gone, is still missed. The marker sweep's
  test now uses a non-Apple binary, as an agent's own tools are. Verified
  on macOS 26.6: an agent's detached `/bin/sleep` was followed and dropped
  once it exited, 5 runs of 5; full suite 642 passed twice; strict clippy
  clean; `serve` 22/22 and the write methods 21/21 against the real app.
- Fixed: the harness binary-check cache (`harness.rs`
  `configured_binary_settled`) could keep the result for a binary rewritten
  within one filesystem clock tick (180 of 200 back-to-back writes on Linux
  kept their mtime). As git does, a result is cached only once the binary is
  2 s older than its check.
- Fixed: `terminal_agents.rs` `raw_args` warned on macOS and Linux, where
  only Windows reads it (`pty.rs:401`).
- Fixed: macOS starts an app with 256 open files. Watchman now raises its
  soft limit to 10 240 (or the hard limit) at startup (`open_files.rs`).
- Fixed: tests left `watchman-*` folders in the temp folder (291 after one
  day on the Mac). They use `test_dir::TestDir`, removed on drop; the
  session-store test closes its database first (the mock app never frees
  its state, and Windows won't delete an open file); the git-cancel test's
  slow command leaves the folder before sleeping. A full Windows run now
  leaves none.
- `sessions.list` returns only sessions with a user message, as the sidebar
  does (`session_store.rs` `list_by_project`); `sessions.get` reaches any.
