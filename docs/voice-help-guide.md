# Watchman Voice Help Blob — Architecture & Complete Voice Generation Script Guide

> **Worktree:** `D:\Projects\watchman-worktrees\voice-help-blob` (branch `voice-help-blob`)
> **Reference implementation:** `D:\Projects\incord-website` (`src/app/globals.css`, `src/components/voice-guide.tsx`, `src/lib/voice-guide.ts`, `scripts/gen-voice-guide.mjs`)

---

## Part 1: How the Voice Blob Works on `incord-website`

### 1.1 Visual Anatomy & CSS (`D:\Projects\incord-website\src\app\globals.css`, lines 391–565)

The website voice guide is a floating drop of **liquid glass** with **cursor-tracking eyes** and a **Play/Pause mouth button**, plus a translucent glass speech bubble that opens next to it.

| Element / Class | Purpose & Styling Mechanics |
|---|---|
| `.vg-orb` | `62px × 62px` grid container holding three CSS custom properties: `--vg-l: 0` (live voice level `0..1`), `--vg-ex: 0px`, `--vg-ey: 0px` (pupil offsets). Floats vertically via `@keyframes vg-bob` (`3.6s ease-in-out infinite`, `-6px` lift). |
| `.vg-blob` | `58px × 58px` `<button>` (clicking the body outside the mouth toggles the help panel). Organic morphing shape via asymmetric `border-radius: 42% 58% 55% 45% / 48% 42% 58% 52%` animated by `@keyframes vg-morph` (`7s` idle, speeds up to `1.8s` when `.vg-speaking`). Uses `radial-gradient` tinted with `--accent-rgb`, `backdrop-filter: blur(10px) saturate(180%)`, subtle white specular border (`rgba(255,255,255,0.22)`), and layered inner/outer glow shadows. Scales with live audio via `transform: scale(calc(1 + var(--vg-l) * 0.32))` (`80ms linear`). |
| `.vg-blob::before` | Top-left specular highlight sheen (`34% × 22%` rotated `-28deg`, blurred white ellipse) so the orb reads as a drop of glass. |
| `.vg-blob::after` | Inner radial core glow in `--accent-rgb` whose opacity brightens directly with speech volume: `opacity: calc(0.45 + var(--vg-l) * 1.4)`. |
| `.vg-face` | Sibling overlay (`inset: 0`, `pointer-events: none`) stacked above `.vg-blob` so the mouth button is NOT nested inside the blob button. Gently swells with voice (`scale(calc(1 + var(--vg-l) * 0.14))`). |
| `.vg-eyes` / `.vg-eye` / `.vg-pupil` | Two `11px × 12px` bright white rounded sclerae (`gap: 7px`) with `overflow: hidden` and inner shadow. Each holds a `5.5px` dark `.vg-pupil` moved by `transform: translate(var(--vg-ex), var(--vg-ey))` (`60ms linear`), plus a `2px` white catchlight dot (`.vg-pupil::after`). |
| `.vg-mouth` | Interactive `24px × 15px` `<button>` (`pointer-events: auto`) shaped like a small smile (`border-radius: 6px 6px 12px 12px`), dark translucent glass fill, rendering an inline SVG **Play** triangle or **Pause** bars. Clicking plays/pauses/resumes without opening the text drawer. While `.vg-speaking`, its border and background tint to `--accent-rgb`. |
| `.vg-bubble` / `.vg-text` | Frosted glass speech bubble (`backdrop-filter: blur(20px) saturate(180%)`, soft text-shadow, `border-radius: 22px 22px 6px 22px` — tighter corner leaning toward the orb) that animates in (`vg-in`, `280ms ease-out`). |
| Reduced Motion | `@media (prefers-reduced-motion: reduce)` disables bobbing, morphing, entrance animation, and transitions, and skips pointer tracking. |

### 1.2 Runtime Behavior & Audio Reactivity (`src/components/voice-guide.tsx`)

1. **Zero-LLM, Offline-First Playback**: Every explanation is hand-written in per-page JSON files and pre-recorded as local `.mp3` clips (or spoken on demand by Watchman's local TTS engine). Nothing typed into the help box leaves the machine.
2. **Real-Time Voice Reactivity (No React Re-renders)**:
   - On the first click gesture, an `AudioContext` + `AnalyserNode` (`fftSize = 256`) attaches to the hidden `<audio>` element.
   - A `requestAnimationFrame` loop reads `getByteTimeDomainData`, computes the peak amplitude `0..1`, and writes it straight to `orb.style.setProperty("--vg-l", ...)`.
3. **Cursor-Tracking Eyes (No React Re-renders)**:
   - A passive `window` `pointermove` listener calculates the angle and distance from the orb center to the cursor (`travel = 2.6 * min(1, dist / 140)`) and writes `--vg-ex` and `--vg-ey` directly on the orb element. Resets to `0px` on `blur` or `mouseleave`.
4. **Synced Sentence Captions**: `sentenceAt(say, audio.currentTime / audio.duration)` highlights the active sentence proportionally by character length on `timeupdate`.
5. **Context Awareness & Offers**:
   - Detects the current route (`path`) and scans visible `[data-voice="<anchor>"]` elements.
   - Offers to explain a section after dwelling (`DWELL_MS = 2500ms`) or offers the whole page (`PAGE_WAIT_MS = 5000ms`), with "Yes, play", "Not now", and "Stop offering" (`quiet` flag in `localStorage`).
   - Clicking a topic with an `anchor` smoothly scrolls that element into view.
   - Clicking a topic with `choices` opens a clickable follow-up menu (`Pick a question`).
6. **Offline Keyword Matcher (`src/lib/voice-guide.ts`)**:
   - Strips stop words, applies lightweight stemming, folds synonyms (`SAME`), allows edit distance 1 (`nearly`) for typos/STT slips, and scores every topic's `title` + `asks[]` with TF-IDF weighting (`MATCH_FLOOR = 0.34`), giving a `1.05x` tie-break boost to topics on the current page.
   - `"explain this page"` / `"summarize this page"` always triggers the current page's `page: true` summary.
7. **Mutual Exclusion & Auto-Close**:
   - Dispatches `voice-guide:speaking` and pauses any other unmuted `<audio>`/`<video>` on the page so two voices never talk at once; stops itself if another media element starts playing.
   - `Escape` stops audio -> closes menu -> closes panel -> dismisses offer. Idle open panels close after `8000ms`.

### 1.3 Voice Generation Pipeline (`scripts/gen-voice-guide.mjs`)

- **Local TTS Engine**: Calls Watchman's own local memory/voice engine at `http://127.0.0.1:9180/v1/memory/tts/speak` with `{ text, voice: "af_heart", speed: 0.92 }`.
- **Encoding**: Pipes returned WAV into `ffmpeg` (`-ac 1 -b:a 48k`) to produce tiny mono MP3 files (~180 KB per 30s).
- **Incremental Content Hashing**: Uses FNV-1a (`sayHash(say, voice, speed)`). Editing one script re-records only that clip.
- **Automated Quality Verification (`--check`)**: Decodes each generated MP3 to 16 kHz mono PCM, splits at quietest pauses under 25s, transcribes via `http://127.0.0.1:9180/v1/memory/stt/transcribe`, and flags any clip where word recall is under 80%.
- **Script Rules Enforced by `problems()`**:
  - `id`: lowercase kebab-case, globally unique.
  - `say`: non-empty, **<= 900 characters** (~45 seconds spoken), **no URLs (`http://`/`https://`), no backticks, no `{` or `}`** so TTS reads cleanly aloud.
  - `asks`: at least 2 natural phrasings per topic.
  - Every page has exactly one `page: true` summary topic; every anchored part has a unique `anchor` on that page.

---

## Part 2: Watchman Adaptation & Placement Design

### 2.1 Chat Input Box (`src/features/sessions/ui/Composer.tsx`)
- **Top-Right Corner Layout** (`Composer.tsx` lines 2378–2389):
  - Currently `<div className="ml-auto flex shrink-0 items-center">` holds `CacheMeter` (red warm / blue cold dot) and `ContextMeter` (context fullness / compact ring).
  - **New order (left to right in the top-right slot)**:
    1. `CacheMeter` (red/blue prompt cache dot)
    2. `ContextMeter` (circular context window & compact indicator)
    3. **Voice Help Blob** (compact liquid-glass orb with cursor-tracking eyes and Play/Pause mouth in the top-right corner of the chat input box)
  - **Help Window Position**: Opens **above (`side="top"`, `align="end"`)** the blob so it floats cleanly on top of the composer without covering the text input or bottom toolbar.
  - **Context Scope**: Clicking the blob in the Chat Input Box defaults to the **Chat Input Box (Composer)** help page — letting the user immediately hear explanations of message types (Orchestrator, Plan, Operator, Draft, Research, Whiteboard, `/btw`, `/compact`), the cache dot, context meter, follow-up Steer vs Queue, models, access modes, and voice controls — OR ask about any Watchman page or setting.

### 2.2 Every Settings Page & Main App Page
- **Settings (`SettingsView.tsx`)**: Renders the Voice Help Blob anchored in the bottom-right corner of the Settings pane (or top-right header beside Search), automatically bound to the active `SettingsSectionId` (all 27 settings sections) and linking each setting row's `data-setting-id` (and `data-voice` anchors for rows without `data-setting-id`) so clicking a topic scrolls to and highlights that exact setting while speaking its explanation.
- **Every Main App Page** (`App.tsx` shell — Sessions, Chat, Spaces/Agents/Companies, Inbox, Automations, Memory, Network, Notes, Search, Files/Editor, Source Control, Watchman Browser, Terminal, Whiteboard): Context-aware binding to the active page/view so "Explain this page" always speaks the guide for the exact screen the user is looking at.
- **Audio Coordination**: Integrates with Watchman's existing voice layer (`stopSpeaking` in `src/features/voice/model/speech.ts` and `isVoiceModeOpen` in `notificationSpeech.ts`) so the help blob never talks over hands-free voice mode, reply read-aloud, or Explain decks.

### 2.3 Voice Generation Rules Used Below
Every topic below is written **ready for direct conversion to JSON and TTS generation**:
- Every `say` script is plain spoken English (under 900 characters, zero URLs, zero backticks, zero curly braces, natural contractions and pauses).
- Every page has a `page: true` summary plus anchored topics for each major section, message type, workflow, and setting option.
- Recommended default voice: `af_heart` at speed `0.92` (same as `incord-website` and Watchman's default engine voice).

---

## Part 3: Shared Helper Lines (`_shared.json`)

- **`shared-offer`**
  - **Say:** Want me to explain how this part works?
- **`shared-hello`**
  - **Say:** Hi, I'm your Watchman voice guide. Tap Explain this page for a quick tour, pick any control or setting below, or ask me what anything in Watchman does.
- **`shared-noMatch`**
  - **Say:** I don't have a recording for that exact question yet. Here are the closest Watchman topics I can explain right now.

---

## Part 4: Chat Input Box (Composer) — Message Types, Processes & Every Control (`composer`)

> **Priority entry point:** Embedded in the top-right corner of the chat input box, immediately after the cache dot and context ring, with the help window opening above it.

### `composer-summary` (Whole Composer Tour · `page: true`)
- **Title:** How the chat input box works
- **Asks:** explain this page, how does the chat box work, explain the composer, what is in the chat input box, how do I send a message, composer tour
- **Say:** This is the Watchman chat input box, where you steer every agent session. Along the top bar, you choose the project folder, whether to work in the current checkout or a separate Git worktree, and which branch to use. On the top right sit the prompt cache dot, the context fullness ring, and me, your voice guide. In the middle, you type your prompt, drop or paste files, use slash for commands and skills, or type at to mention project files and notes. Along the bottom, the plus button lets you pick your message type, including Orchestrator, Plan mode, Operator, Draft, Research, and Whiteboard. Beside it you choose your AI model, effort level, access permissions, microphone or hands-free voice, and the send, steer, queue, or stop button.

### Message Types & Modes (The `+` Menu, Slash Commands & Workflow Processes)

#### `composer-message-types` (`anchor: "plus-menu"`)
- **Title:** Message types and the plus menu
- **Asks:** what are the message types, what does the plus button do, explain modes in the chat box, what is inside the plus menu, how do I pick a mode
- **Say:** Click the plus button at the bottom left of the chat box to attach files or choose how Watchman runs your next message. By default, every coding session starts in Orchestrator mode, which plans, coordinates workers, and verifies the result. Inside the plus menu you can also pick Plan mode to review a plan before building, Operator to let the agent control Watchman itself, Draft to save a message without sending it, Research to search the web before answering, or Whiteboard to have the agent draw diagrams and charts while explaining them. Active modes appear as removable pills beside the plus button, or you can type their slash commands right at the start of your message.
- **Choices:** `composer-orchestrator`, `composer-orchestrator-stages`, `composer-plan-mode`, `composer-operator-mode`, `composer-draft-mode`, `composer-research-mode`, `composer-whiteboard-mode`, `composer-btw-command`

#### `composer-orchestrator` (`anchor: "mode-orchestrator"`)
- **Title:** Orchestrator mode and how the process works
- **Asks:** what is orchestrator mode, how does the orchestrator work, explain the orchestrator process, why is orchestrator on by default, how do I turn off orchestrator
- **Say:** Orchestrator is Watchman's default mode for coding sessions. Instead of one agent guessing and editing everything in a single cluttered chat, the Orchestrator runs a structured process. First, the planner model reads your project memory, investigates the code, and proposes a clear plan or roadmap. Nothing gets built until you review it and press Go. Then the Orchestrator assigns each module to a builder worker, often in its own sandbox or worktree, clears context between tasks, and checks the finished code and tests before handing it back. You can close the Orchestrator pill anytime to talk directly to a single agent, and it stays off for that session until you turn it back on.

#### `composer-orchestrator-stages` (`anchor: "mode-orchestrator-stages"`)
- **Title:** Orchestrator stages: Planning, Drafting, and Research
- **Asks:** what are orchestrator stages, orchestrator planning vs drafting vs research, what does plan do when orchestrator is on, orchestrator draft stage, orchestrator research stage
- **Say:** When Orchestrator is active, the Plan, Draft, and Research rows in the plus menu run one-message Orchestrator stages, then automatically return to Full Orchestrator afterward. Orchestrator Planning researches real sources with proof and builds a product requirements document with you one question at a time, then stops before writing code. Orchestrator Drafting creates or edits documents and markdown only, with no code changes, tests, or builds. Orchestrator Research compares sources by quality with proof and files the findings into memory, then stops. Clicking the X on a stage pill returns to Full Orchestrator, and clicking the X on Orchestrator turns it off.

#### `composer-plan-mode` (`anchor: "mode-plan"`)
- **Title:** Plan mode
- **Asks:** what is plan mode, how does slash plan work, review a plan before building, difference between plan and normal message
- **Say:** Plan mode lets an agent inspect your codebase and project memory in read-only mode without modifying any files. When you turn on Plan mode from the plus menu or type slash plan at the start of your message, the agent investigates the problem and writes a structured markdown plan card in the transcript. You can read it, edit any part of the plan inline, and only when you are happy with it, click Build to start implementing. Plan mode applies to one message and turns itself off automatically after you send.

#### `composer-operator-mode` (`anchor: "mode-operator"`)
- **Title:** Operator mode
- **Asks:** what is operator mode, how does slash operator work, give this thread access to watchman, what can operator do
- **Say:** Operator mode gives the current conversation direct access to Watchman's own controls. Turn it on from the plus menu or start your message with slash operator. Once enabled, the agent can manage Watchman sessions, organize session folders, create or read your Watchman notes, and drive Watchman app commands on your behalf. After you use Operator in a thread, Watchman remembers that access for follow-up turns in the same conversation.

#### `composer-draft-mode` (`anchor: "mode-draft"`)
- **Title:** Draft mode
- **Asks:** what is draft mode, how does slash draft work, save message without sending, what does save draft do
- **Say:** Draft mode saves your message and any attached files directly into the conversation transcript as an unsent draft card without waking up the agent or spending any tokens. Pick Draft from the plus menu or type slash draft when Orchestrator is off, and the Send button changes to Save draft. It is handy for jotting down follow-up ideas, staging prompts to send later, or capturing notes mid-thought. Each saved draft card has its own Send and Remove buttons whenever you are ready.

#### `composer-research-mode` (`anchor: "mode-research"`)
- **Title:** Research mode
- **Asks:** what is research mode, how does web research work in chat, small models search the web before the turn
- **Say:** Research mode runs a live web and community research pass before your main model writes its answer. Small, fast models split your question into targeted searches across the web and the community sources you enabled in Research settings, such as Reddit, Hacker News, YouTube, GitHub, and Polymarket. They gather fresh evidence and hand a clean brief to your chosen model so it can answer with up-to-date facts. Research can be combined with other modes, and you can tune its model, sources, time window, and depth in Settings under Research.

#### `composer-whiteboard-mode` (`anchor: "mode-whiteboard"`)
- **Title:** Whiteboard mode
- **Asks:** what is whiteboard mode, how does the whiteboard work, draw diagrams while explaining, whiteboard toggle
- **Say:** Whiteboard mode tells the agent to explain its answer visually on Watchman's interactive Whiteboard instead of dumping a long wall of text. When you toggle Whiteboard on in the plus menu, the agent opens a Whiteboard tab and draws charts, math steps, geometry, architecture diagrams, timelines, tables, circuits, or maps piece by piece, with voice narration for each part, while keeping the chat reply to a brief one to three sentence summary. Whiteboard stays on for that conversation until you clear its pill.

#### `composer-btw-command` (`anchor: "command-btw"`)
- **Title:** Side questions with slash btw
- **Asks:** what is slash btw, how do side questions work, ask a side question without interrupting, what is the btw sheet
- **Say:** Slash btw opens a read-only side question sheet right above the chat box, anchored to the latest completed turn. Just type slash btw followed by a space and Watchman immediately opens the side sheet so you can ask a quick clarification, check how a function works, or explore a tangent without polluting the main session's context or interrupting a running agent. You can keep multiple side tabs per session, choose a faster cheap model for them in Settings under Agents, and even use hands-free voice chat mode to speak directly into a side thread.

#### `composer-slash-and-mentions` (`anchor: "composer-input"`)
- **Title:** Slash commands, skills, at mentions, and editing your last turn
- **Asks:** what does slash do, what does at do in chat, how do I mention a file or note, how do I edit my last message, what is slash compact, what is slash add to folder
- **Say:** Inside the text box, typing slash opens the command and skill picker. You can trigger built-in commands like slash plan, slash operator, slash orchestrator, slash draft, slash btw, slash compact to summarize and shrink conversation context right away, and slash add to folder to file the session into a sidebar folder. You can also run any project or personal skill, or create a brand new skill right from the picker. Typing at opens the mention picker to reference project files and Watchman Notes, boosting files you opened recently. And if the box is empty, pressing the Up arrow recalls your last sent message so you can edit and resend it.

### Top Bar of the Chat Input Box

#### `composer-top-project` (`anchor: "cwd-picker"`)
- **Title:** Project folder picker
- **Asks:** how do I change the project folder, what is the folder button on top of the chat box, cwd picker
- **Say:** The folder picker at the top left of the chat box shows which project directory this session runs in. Click it to switch between your current project, recent projects, or open a new terminal straight in that folder. Once a session is scoped inside a project sidebar, Watchman hides this button automatically unless you are in a projectless session.

#### `composer-top-workspace` (`anchor: "workspace-picker"`)
- **Title:** Current checkout versus Git worktree picker
- **Asks:** what is current checkout vs new worktree, how do worktrees work in the chat box, toggle workspace shortcut, why did it pick a worktree
- **Say:** Beside the project folder, the workspace picker lets you decide where a new session edits files. Current checkout works directly in your main project folder. New worktree creates an isolated Git branch and separate folder from the base branch you choose, so two agents can edit code at the same time without overwriting each other. You can also attach to an existing worktree or press the Toggle Workspace shortcut to flip between them. If another agent is already active in your main folder, Watchman automatically selects a new worktree for your second agent.

#### `composer-top-branch` (`anchor: "branch-picker"`)
- **Title:** Git branch picker
- **Asks:** how do I switch branches in the chat box, create a new branch from composer, what happens if I have uncommitted changes when switching branches
- **Say:** The branch picker shows the active Git branch for this session's folder. Click it to search and switch between local or remote branches, or type a brand new name to create and check out a new branch on the spot. If you have uncommitted edits that would block the switch, Watchman offers to either stash your changes and switch, or stage and commit everything before switching.

#### `composer-cache-dot` (`anchor: "cache-meter"`)
- **Title:** Prompt cache dot: red warm and blue cold
- **Asks:** what is the red dot, what is the blue dot, what does the cache dot mean, cache warm vs cache cold, how does cache guard save money
- **Say:** The small colored dot near the top right of the chat box is your prompt cache indicator. A red dot means the provider's prompt cache is warm, so sending your next message reuses cached tokens at a steep discount. A blue dot means the cache has gone cold and the next turn will pay full price to rebuild it. Hover over the dot to see how many minutes are left, which model is active, and what Watchman's cache guard plans to do before expiry. By default, if a large session sits idle and is about to expire, Watchman saves a handoff to memory and clears or compacts the context so your next message stays fast and cheap.

#### `composer-context-meter` (`anchor: "context-meter"`)
- **Title:** Context fullness ring and Compact now
- **Asks:** what is the circle icon next to the cache dot, what is the context meter, how do I compact context, why did the ring turn amber or red
- **Say:** Right beside the cache dot sits the circular context meter. It shows how full the model's context window is. The ring stays neutral below seventy five percent, turns amber at seventy five percent, and turns red at ninety percent. Hover over it to see exact token counts and percentage used. Whenever the active agent supports compaction and is not busy, click the ring and choose Compact now to summarize older conversation history and free up room.

#### `composer-help-blob` (`anchor: "voice-help-blob"`)
- **Title:** Voice help blob
- **Asks:** what is this blob in the corner, how do I use the voice helper, how does the help blob work
- **Say:** That's me, your Watchman voice guide! Click my mouth button anytime to play or pause an explanation of the page you are on. Click anywhere else on my glass body to open the help panel above me, where you can tap any feature or setting to hear what it does, or type a question in plain English. My eyes follow your cursor, I swell with my voice as I speak, and everything runs locally on your machine with no language model needed.

### Attachments, Cards, Follow-Up Queue & Bottom Controls

#### `composer-attachments` (`anchor: "attachments"`)
- **Title:** Attaching files, screenshots, and local reading
- **Asks:** how do I attach files, can I paste screenshots, drag and drop files into chat, what does reading attachment mean
- **Say:** You can attach files and images by clicking Upload file in the plus menu, pasting screenshots or copied files directly from your clipboard, or dragging files from your computer or from Watchman's File Explorer straight onto the chat box. When Read attachments on this computer is turned on in Chat settings, Watchman extracts text from documents, screenshots, audio, and video locally before sending, which saves huge amounts of model tokens. Pure images with no text still go through as pictures.

#### `composer-cards-and-limits` (`anchor: "composer-cards"`)
- **Title:** Context cards, agent question forms, and usage limit strip
- **Asks:** what are the cards above the chat box, how do agent questions work, what is the usage limit bar, how do I switch accounts on rate limit
- **Say:** Special cards dock right above the chat box when needed. If you start a session from an Inbox issue, a Watchman Note, or a session Handoff, a dismissible mini-card attaches that context to your first message. When an agent needs input, a Question form rises above the box with numbered multiple choice options, visual previews, and an Other field so you can answer every question in one send. If a provider hits its rate limit, an amber Usage limit strip appears with a reset countdown, a toggle to auto-resume at reset, and a picker to switch to another account on the same provider.

#### `composer-steer-and-queue` (`anchor: "follow-up-queue"`)
- **Title:** Sending while busy: Steer, Queue, and the message queue
- **Asks:** what happens if I send while the agent is working, difference between steer and queue, how do I edit a queued message, what does ctrl enter do, queue paused
- **Say:** You do not have to wait for an agent to finish before typing your next thought. While a turn is running, Watchman either steers the active turn immediately so the agent reads your note mid-flight, or queues it to run as soon as the current turn ends, based on your Follow-up behavior setting. Hold Control on Windows and Linux, or Command on Mac, while pressing Enter or clicking send to do the opposite for one message. Queued messages sit in a tidy strip above the chat box where you can steer one immediately, edit it inline, remove it, or click Resume if you interrupted the turn and paused the queue.

#### `composer-model-picker` (`anchor: "model-picker"`)
- **Title:** Model picker, effort controls, and favorites
- **Asks:** how do I switch models, how do I change effort or thinking, what is right click on model picker, how do I favorite a model, switch model shortcut
- **Say:** Click the model button along the bottom bar to switch AI providers, pick a model, and adjust model options like Effort, Reasoning, Thinking, or Fast mode. You can star your favorite models so they stay in the Favorites tab at the top of the provider rail, and picking a provider here also tells Watchman which CLI to use for background jobs. Right-click the model button, or press Command or Control with period, to jump straight to your six most recently used models. If you prefer Effort pills directly on the toolbar instead of inside the menu, change Model controls to Beside in Chat settings.

#### `composer-access-picker` (`anchor: "access-picker"`)
- **Title:** Access modes: Supervised, Auto-accept edits, Auto, and Full access
- **Asks:** what are the access modes, difference between supervised auto and full access, what does auto mode do, how do permissions work in chat
- **Say:** The access picker next to the model controls how much autonomy the agent has in this session. Supervised asks your approval before running commands or editing files. Auto-accept edits lets the agent edit files freely while still asking before shell commands and other actions. Auto sends actions to the Incord Proxy AI reviewer, which automatically approves safe routine work and blocks or escalates risky ones. Full access allows commands, edits, and supported tool confirmations in non-plan turns without prompting. Note that Watchman's hard safety guards always stay active.

#### `composer-voice-controls` (`anchor: "voice-button"`)
- **Title:** Microphone dictation and hands-free voice mode
- **Asks:** how does the microphone button work, what is the waves icon, how does hands-free voice mode work, what voice commands can I say, what is the green or red dot on the mic
- **Say:** Beside the send button sit your voice controls. Click the microphone to dictate text straight into the chat box; you can say send or go to submit without touching the keyboard. Click the waves button to launch full hands-free voice mode, where Watchman listens continuously, speaks concise summaries of replies aloud, suppresses echo, and responds to spoken commands like stop, quiet, sleep, wake, approve, deny, chat for a quick side question, work to return to the main thread, and bye to end. Click the small arrow beside it to toggle auto-send after a silence pause and view the full list of voice commands.

#### `composer-stop-and-mascot` (`anchor: "composer-action"`)
- **Title:** Stopping agents and the Composer mascot game
- **Asks:** how do I stop an agent, how do I stop just one subagent, what is the little pet running on the chat box, how do I play the jump game
- **Say:** While an agent is working and your input box is empty, the Send arrow becomes a white Stop square, or you can press Escape. If only one agent is running, Watchman asks to confirm and stops it. If two or more agents or Orchestrator workers are running together, clicking Stop opens a checklist so you can stop specific workers while letting the others finish. Above the box, your project pet runs along the ledge while you wait; press Space in an empty chat box, or tap the pet on a phone, to jump over bugs and cacti for a high score.

---

## Part 5: Every Main Watchman Page & Workspace Tool

### 5.1 App Shell & Navigation (`shell`)

#### `shell-summary` (`page: true`)
- **Title:** Navigating Watchman
- **Asks:** explain watchman layout, how is watchman organized, what are the sidebars, how do I get around watchman
- **Say:** Watchman is organized from left to right. On the far left is the Project Rail, holding the page menu for Search, Inbox, Automations, Memory, Network, and Chat, plus your draggable lists of Projects, Agents, and Companies, and Settings at the bottom. Next to it sits the Workspace Sidebar with tabs for Sessions, Explorer files, and Git Changes. Along the top runs the multi-project tab strip where you can drag tabs to split panes side by side. At the bottom sits the usage footer showing live provider rate limits, feedback, minimized decision cards, and your terminal dock toggle.

#### `shell-project-rail` (`anchor: "project-rail"`)
- **Title:** Project rail, sections, and groups
- **Asks:** how does the left rail work, how do I reorder projects agents and companies, fold the menu, create a project group, open or start a project
- **Say:** The left Project Rail is your home base. At the top you can switch light and dark themes or fold the page menu into a compact icon strip. Below it sit three sections: Projects, Agents, and Companies. You can drag any section header up or down to reorder them, drag the bottom edge of a list to show more rows, pin favorite projects, organize projects into collapsible groups, and click New project to start building from scratch or the plus button to open an existing folder.

#### `shell-titlebar-footer` (`anchor: "titlebar-footer"`)
- **Title:** Multi-pane tabs and the usage footer
- **Asks:** how do split panes work, what is the bottom bar, what are the provider usage chips, how do I switch accounts from the footer
- **Say:** The top tab bar holds tabs across all your open projects. Drag any tab onto a pane edge to split the workspace horizontally or vertically with sessions, code editors, diffs, Watchman Browser, or terminals side by side. Along the bottom footer, live provider chips show your current rate-limit usage for Claude, Codex, OpenCode, Antigravity, and Pi; click a chip to refresh usage or switch provider accounts. You will also find minimized decision cards and the terminal dock toggle here.

---

### 5.2 Project Sessions & Transcript View (`sessions`)

#### `sessions-summary` (`page: true`)
- **Title:** Project sessions and transcript
- **Asks:** explain this page, how do project sessions work, explain the session view, what can I do in a coding session
- **Say:** A project session is where you collaborate with coding agents inside a repository. The Sessions sidebar on the left lets you filter chats, group them into colored folders, track active worktrees, link GitHub issues, and set reminders. In the main pane, the transcript streams replies, reasoning, tool diffs, subagent runs, plans, and explain decks. After an agent edits files, a review card lets you inspect diffs, undo to a checkpoint, or keep the changes. You can also ask another model for a Second Opinion, hand off the session to another agent with memory intact, or press Slash btw for a quick side question.

#### `sessions-sidebar-folders` (`anchor: "sessions-sidebar"`)
- **Title:** Session list, folders, reminders, and worktrees
- **Asks:** how do session folders work, how do I set a reminder on a session, what is the worktrees section in sidebar, filter sessions
- **Say:** In the Sessions tab of the workspace sidebar, use the search bar and filter menu to narrow conversations by agent, status, or time. Active Git worktrees and running agents appear in the Worktrees section at the top. You can drag sessions into colored Session Folders, rename sessions with F2, pin important ones, link a GitHub issue or pull request, or right-click to set a reminder so Watchman notifies you when it is time to come back.

#### `sessions-review-diffs` (`anchor: "session-review"`)
- **Title:** Review card, Undo checkpoint, and Keep
- **Asks:** what is the review card after a turn, how does undo work, what does keep do, how do I review changes
- **Say:** Whenever an agent finishes editing files, a Session Review card appears above the chat box showing how many files changed along with added and removed line counts. Click any file to inspect its diff, or click Review to open all changes together. Click Keep to accept the changes and clear the card, or click Undo to roll back the files to the checkpoint taken before the turn, as long as no other session or external editor has modified them since.

#### `sessions-second-opinion-handoff` (`anchor: "session-handoff"`)
- **Title:** Second Opinion and Handoff to another agent
- **Asks:** what is second opinion, how does handoff work, switch agent mid session, ask another model to review
- **Say:** Every completed turn offers two powerful transfer tools. Second Opinion sends the current context to a different provider, model, and effort level for an independent review without changing your main agent. Handoff transfers the entire conversation to another AI harness, packing a clean Incord memory summary so the new agent picks up right where the previous one stopped without re-reading the whole history.

#### `sessions-outline-arcade` (`anchor: "session-extras"`)
- **Title:** Prompt Outline, reminders, and empty session games
- **Asks:** what are the bars on the right side of the transcript, what are the games on an empty session, pop out game window
- **Say:** On wide panes with two or more prompts, a vertical Prompt Outline minimap appears along the right edge; hover any bar to preview that prompt and reply, or click to jump straight there. When a session is still empty, Watchman displays five interactive pixel-grid arcade games in the background — Pac-Man, Snake, Chess, Falling Blocks, and Code Puzzle — which you can take over to play, customize with color palettes, pop out into their own game window, or turn off anytime in Chat settings.

---

### 5.3 Chat Page (`chat`)

#### `chat-summary` (`page: true`)
- **Title:** Chat page: AI, Team, Proxy, and group workspaces
- **Asks:** explain this page, how does the chat page work, what are chat workspaces, difference between chat page and project sessions
- **Say:** The Chat page is for conversations outside a single code repository, and it stays alive in the background while you visit other pages. At the top left, switch between Personal and custom Group workspaces like Office or Family — each keeps its own isolated Incord memory. Inside the plus menu, choose who to talk to: an AI Assistant, your peer-to-peer Team chat, or a project's Proxy agent. You can also toggle Research for live web answers, turn on Whiteboard mode, open Chat-scoped Watchman Browser tabs right beside your sidebar, and access past chats recovered from memory.

#### `chat-workspaces` (`anchor: "chat-workspaces"`)
- **Title:** Personal and Group chat workspaces
- **Asks:** what is personal dropdown in chat, how do chat groups work, separate memory for office and family
- **Say:** The workspace picker in the top left of the Chat page lets you create separate spaces such as Personal, Office, or Family. Each group keeps its own isolated Incord memory and chat list, so personal conversations never mix with company or client context. You can switch, rename, add, or remove custom workspaces anytime; Personal is always kept as your default space.

#### `chat-targets` (`anchor: "chat-target"`)
- **Title:** Talking to Assistant, Team, or a project Proxy
- **Asks:** how does team chat work, how do I talk to a proxy, what is talk to in chat, crew chat
- **Say:** Click the plus menu in the Chat composer and choose Talk to. Assistant opens a clean AI chat using your active model and the current workspace's memory. Team opens encrypted peer-to-peer crew chat with teammates connected over Watchman's machine-to-machine link. Proxy lets you pick any project that has a Proxy configured in Automations and chat directly with that project's stand-in decision maker.

---

### 5.4 Spaces — Agents & Companies (`spaces`)

#### `spaces-summary` (`page: true`)
- **Title:** Spaces: custom Agents and Companies
- **Asks:** explain this page, what are agents and companies in the rail, how do spaces work, company departments memory
- **Say:** Agents and Companies in the left rail are dedicated Spaces with their own isolated Incord memory vaults. Custom Agents let you give an AI a specific role, custom instructions, and connected accounts from Connectors, while keeping its memory completely separate from other chats. Companies let you organize work by business and department: chatting inside a Department uses only that department's memory, while chatting at the Company root draws on the company and all of its departments combined.

---

### 5.5 Inbox Page (`inbox`)

#### `inbox-summary` (`page: true`)
- **Title:** Inbox for pull requests, issues, and email
- **Asks:** explain this page, how does inbox work, what sources does inbox support, how do I start a session from an issue
- **Say:** Watchman Inbox pulls your pull requests, merge requests, issues, tasks, and emails into one place across GitHub, Linear, Jira, GitLab, Azure DevOps, and connected Email. Use the tabs across the top to switch sources and the filter menu to narrow by assignee, status, project, or date. Select any item to read its summary and comments, inspect pull request diffs in the Code tab, or check CI results in the Checks tab. From any item, click Start session to launch a coding agent with that issue attached, click Ask to discuss it in a quick thread, or approve, merge, and comment right from Watchman.

#### `inbox-pr-and-ci` (`anchor: "inbox-checks"`)
- **Title:** Pull request diffs, CI checks, and one-click check repair
- **Asks:** how do I fix failing ci checks from inbox, review pull request code in inbox, merge pull request in watchman
- **Say:** On pull requests and merge requests, switch to the Code tab to inspect hunks or full file diffs, and use the action buttons to approve, convert to draft, close, reopen, or merge with your preferred merge method. On GitHub pull requests, open the Checks tab to view failing CI evidence and launch a Check Repair agent session that reads the failure logs and fixes the issue for you.

---

### 5.6 Automations Page (`automations`)

#### `automations-summary` (`page: true`)
- **Title:** Automations: Proxy, Auditor, and Background jobs
- **Asks:** explain this page, how do automations work, what is proxy auditor and background jobs, set up an automation
- **Say:** The Automations page configures Watchman's three built-in autonomous helpers. Click the plus button to set one up, or flip any card's toggle to turn it on or off. Proxy acts as your stand-in on a project, reviewing escalated agent decisions, answering routine ones up to your chosen safety level, and forwarding the rest to you. Auditor periodically scans recently changed files on a project, checks them with a second model, and hands confirmed bugs to your coding agent to fix. Background jobs handles automatic session titling across Watchman between turns.

#### `automations-proxy` (`anchor: "automation-proxy"`)
- **Title:** Proxy automation
- **Asks:** what does proxy do in automations, how do I configure proxy, proxy brief and decision mode
- **Say:** A project Proxy watches escalated agent approval requests and questions so your agents can keep moving hands-free. In the Proxy editor you write your standing brief, choose the decision mode and severity ceiling for automatic answers, and select the AI model and web research model the Proxy uses. Anything above your comfort line still comes straight to you as a decision card.

#### `automations-auditor` (`anchor: "automation-auditor"`)
- **Title:** Auditor automation
- **Asks:** what does auditor do in automations, how does code auditing work, automatic code review
- **Say:** The Auditor runs on your chosen schedule to review files that changed recently in a project. It can run an AI review followed by a second-model verification pass to eliminate false alarms, then raise confirmed findings and hand them off to your coding agent or Insi to repair and test.

---

### 5.7 Memory Page (`memory`)

#### `memory-summary` (`page: true`)
- **Title:** Memory: Overview, Graph, Topics, and Tool records
- **Asks:** explain this page, how does the memory page work, what is in watchman memory, inspect agent memory
- **Say:** The Memory page lets you see and manage everything stored inside your local Incord memory engine. Overview displays live health gauges, memory growth over time, a breakdown by memory kind, biggest spaces, and connection density. Graph opens an interactive visual map of projects, chats, files, topics, and conversations where you can click any node to inspect it or move conversations between spaces. Topics lets you search, browse, rename, and undo automatic topic merges per project. Tool records tracks recent tool runs alongside deterministic Solved calls that Watchman can reuse instead of re-running.

#### `memory-graph` (`anchor: "memory-graph"`)
- **Title:** Interactive Memory Graph
- **Asks:** how does the memory graph work, what do the colors mean in memory graph, move a conversation to another space
- **Say:** The Memory Graph plots up to five thousand memories and their links on an interactive canvas, color-coded by kind: Project, Chat, Company, User, Agent, Conversation, File, Folder, and Topic. Pick a space from the left selector to zoom into one vault, and click any node to inspect its saved messages or move a conversation to a different space.

#### `memory-topics` (`anchor: "memory-topics"`)
- **Title:** Topics and topic merge undo
- **Asks:** how do topics work in memory, undo a topic merge, where are lessons and handoffs stored
- **Say:** Topics organizes each project's knowledge by subject so agents recall only what matters. Filter by Subjects, Sessions, or All, toggle dormant topics, or run semantic search to rank the closest topics. Expand any topic to read its lessons, facts, handoffs, and run records, rename it inline, or click Undo on any recent automatic topic merge listed at the top.

#### `memory-tool-records` (`anchor: "memory-tool-records"`)
- **Title:** Tool records: Recent and Solved
- **Asks:** what are tool records, what does solved mean in memory, deterministic tool calls
- **Say:** Tool records shows how Watchman observes repeated tool executions in each project. The Recent tab lists the latest tool runs, while the Solved tab lists calls proven deterministic so Incord can serve their cached answers directly instead of spending time and tokens running the same command again.

---

### 5.8 Network Page (`network`)

#### `network-summary` (`page: true`)
- **Title:** Network: peer-to-peer team topology
- **Asks:** explain this page, what is the network page, how do I see team devices on the globe, p2p peers map
- **Say:** The Network page visualizes your peer-to-peer Watchman team machines in real time. At the top, the vitals bar counts total machines, how many are live right now, how many countries they span, and how many connect via relay. Pick any team you belong to and switch between three interactive views: a three-D Globe, a flat world Map, and a peer-to-peer Topology graph. If you have not joined a team yet or peer-to-peer sync is turned off, this page guides you to Team settings.

---

### 5.9 Notes Page (`notes`)

#### `notes-summary` (`page: true`)
- **Title:** Notes: markdown notebook for projects and chats
- **Asks:** explain this page, how do notes work, how do I save a note and send it to chat, dictate into a note
- **Say:** Watchman Notes is an auto-saving markdown notebook built right into the workspace and Chat headers. Create notes scoped to a specific project or chat workspace, move them anytime with the place picker, add tags, drop images straight into the body, or click the microphone to dictate directly into a note. When you want an agent to read a note, click Add to chat to attach it as a mini-card, or mention it anywhere in the chat box with at followed by the note name. You can also save any agent reply straight to Notes from the transcript selection menu.

---

### 5.10 Search & Command Palette (`search`)

#### `search-summary` (`page: true`)
- **Title:** Global Search, Go to File, and Command Palette
- **Asks:** explain this page, how does search work, how do I open command palette, search across conversations and files
- **Say:** Global Search, opened with Command or Control K, searches everything at once across four tabs: All, Conversations, Files, and Projects. It matches file names, text inside project files, live and archived conversation messages, and recent projects, and clicking a conversation hit jumps directly to that exact message in the transcript. For fast jumping, press Command or Control P for the fuzzy Go to File picker, or type a greater-than sign or press Command or Control Shift P for the Command Palette to reload Watchman, open the Browser, or launch a new Agent Terminal.

---

### 5.11 Workspace Tools: Files, Git, Browser, Terminal & Whiteboard (`workspace-tools`)

#### `workspace-tools-summary` (`page: true`)
- **Title:** Integrated workspace tools
- **Asks:** what workspace tools are built into watchman, explain explorer git browser terminal and whiteboard
- **Say:** Watchman includes five built-in tools alongside your agent sessions: the File Explorer and Code Editor, Source Control for Git commits and pull requests, the native Watchman Browser, a dockable multi-tab Terminal with an Agent Terminal launcher, and the interactive Whiteboard. All of them open as tabs or split panes right next to your chats.

#### `tool-files-editor` (`anchor: "file-explorer"`)
- **Title:** File Explorer and Code Editor
- **Asks:** how does the file explorer work, drag files from explorer to chat, inline git diff in editor, add code selection to chat
- **Say:** The Explorer tab shows your project file tree with Git status badges and dimmed worktree folders. You can create, rename, move, or search inside files, and drag any file straight from the tree into the chat box to attach it. Opening a file launches Watchman's Code Editor with syntax highlighting, autocomplete, Emmet, live linting, inline Git diff markers, inline review comments, markdown and SVG preview toggles, and a selection menu to send highlighted code straight to chat.

#### `tool-source-control` (`anchor: "source-control"`)
- **Title:** Source Control, AI commits, and Git history
- **Asks:** how does git source control work, generate commit message with ai, commit push and create pr, git history graph
- **Say:** The Changes tab gives you full Git control without leaving Watchman. Stage, unstage, or discard individual files or all changes, switch between tree and list views, and click Open All Changes to review every diff together. In the commit box you can write your own message, click AI Generate to draft one from your diff, toggle Amend, or run Commit, Commit and Push, or Commit, Push, and Create Pull Request in one click. At the bottom, the resizable Git History Graph lets you click any past commit to inspect its diff.

#### `tool-watchman-browser` (`anchor: "watchman-browser"`)
- **Title:** Watchman Browser, device viewports, and Pick element
- **Asks:** how does watchman browser work, how do I screenshot a web page to chat, what is pick element, test mobile layout in browser
- **Say:** Watchman Browser embeds a real native browser tab directly inside your workspace or Chat page, complete with the Incord X glass search home and voice search. Use the toolbar to switch between Desktop, iPad with rotation, and Phone viewports to test responsive designs. Click Attach page screenshot, or press Alt Shift S, to drop a screenshot straight into your active chat, or click Pick element to select any element on the page and send its details to your agent. Whenever Watchman opens a popup over the browser, the page freezes cleanly so dialogs are never hidden behind it.

#### `tool-terminal` (`anchor: "project-terminal"`)
- **Title:** Dockable Terminal and New Agent Terminal
- **Asks:** how does the terminal dock work, move terminal to left right top bottom, what is new agent terminal
- **Say:** Toggle the per-project Terminal dock anytime with Command or Control J, or open a new tab with Command or Control backtick. You can dock the terminal on the bottom, top, left, or right edge, drag its divider to resize, double-click to reset size, or open standalone terminal panes in split view. From the workspace header or Command Palette, New Agent Terminal detects your installed AI command-line tools and launches any of them directly inside a Watchman terminal tab.

#### `tool-minibar-quickcomposer` (`anchor: "minibar-quickcomposer"`)
- **Title:** Floating MiniBar and Quick Composer
- **Asks:** what is the floating minibar, how does minimize to bar work, what is quick composer, approve agents without opening watchman
- **Say:** When Minimize to a floating bar is on, minimizing Watchman shrinks it into a sleek pill floating over your desktop. It shows how many Watchman and external Claude Code agents are working, runs your animated pet or hands-free voice blob on top, and pops up approval requests, agent questions, and proxy replies right above the pill so you can answer them without switching windows. On macOS, Quick Composer adds a Spotlight-style global hotkey so you can float a prompt over any app, pick a project, branch, worktree, model, and attachments, and start a session in the background or bring it straight forward.

---

## Part 6: Every Settings Page & Every Setting Option (All 27 Sections)

> Every Settings section below corresponds 1-to-1 with `SettingsSectionId` in `src/features/settings/model/settings.ts`. Anchors match the real `data-setting-id` attributes rendered in Watchman (or planned `data-voice` anchors where a control has no `data-setting-id` yet).

### GROUP A: APP SETTINGS (7 Pages)

---

### A1. Settings › General (`settings/general`)

#### `settings-general-summary` (`page: true`)
- **Title:** General settings overview
- **Asks:** explain this page, explain general settings, what is in general settings
- **Say:** General settings controls Watchman's core desktop behavior, alerts, and workspace defaults. At the top you can scale text font size. Under Alerts, choose sounds, desktop notifications, spoken voice notifications, and which voice speaks them. Under Workspace, decide where file tabs open, toggle tab animations, Notes, Autosave, Quick Composer on Mac, the Working agents card, starting with your computer, closing to the Windows tray, and minimizing to the floating bar. At the bottom, About checks for updates and opens What's new.

#### `setting-font-size` (`anchor: "font-size"`)
- **Title:** Font size
- **Asks:** how do I change font size, make text bigger or smaller, font size setting
- **Say:** Font size adjusts the text size across conversations, editors, and menus without resizing the entire window frame. Drag the slider or pick your preferred size for comfortable reading.

#### `setting-sounds` (`anchor: "sounds"`)
- **Title:** Sounds
- **Asks:** what does sounds setting do, turn off chime sounds, mute watchman sounds
- **Say:** Sounds plays short subtle audio cues when project activity arrives, an agent finishes a turn, an update is ready, or you flip a switch or copy a finished reply. Turn it off for a silent workspace, or choose per-project sound categories inside Inbox settings.

#### `setting-notifications` (`anchor: "notifications"`)
- **Title:** Notifications
- **Asks:** what does notifications setting do, desktop alerts when agent finishes, notifications blocked
- **Say:** Notifications sends native desktop alerts when a reminder is due, or when an agent finishes or asks for input in another session or while Watchman is in the background. Clicking a notification jumps straight to that session. If your system blocked Watchman notifications, a warning appears right beside the switch.

#### `setting-spoken-notifications` (`anchor: "spoken-notifications"`)
- **Title:** Spoken notifications
- **Asks:** what are spoken notifications, read notifications aloud, voice alerts for approvals
- **Say:** Spoken notifications reads the main line of important alerts out loud, including finished agents in other sessions, approval requests, decisions, proxy replies, inbox and pull request updates, reminders, and app updates. While hands-free voice mode or reply read-aloud is active, Watchman plays only a soft ping so voices never overlap.

#### `setting-notification-voice` (`anchor: "notification-voice"`)
- **Title:** Notification voice
- **Asks:** how do I change notification voice, incord voice vs computer voices for alerts, test notification voice
- **Say:** Notification voice chooses who speaks your alerts, separate from the voice that reads chat replies. Pick between the local Incord engine voice, defaulting to af heart, or your computer's built-in system voices, then click Try to hear a sample decision notification.

#### `setting-file-tabs` (`anchor: "file-tabs"`)
- **Title:** File tabs
- **Asks:** what is beside chat vs top bar for file tabs, where do opened files appear
- **Say:** File tabs controls where code files open when you click them. Beside chat opens files in a split pane right next to your active conversation. Top bar gives each file its own tab in the main top tab strip, where you can still drag tabs to build custom split layouts.

#### `setting-tab-animations` (`anchor: "tab-animations"`)
- **Title:** Tab animations
- **Asks:** what does tab animations do, make tabs open faster, instant tab switching
- **Say:** Tab animations adds smooth transitions as workspace tabs open, close, and resize. Turn it off if you prefer instant tab switches with zero motion.

#### `setting-notes` (`anchor: "notes"`)
- **Title:** Notes toggle
- **Asks:** how do I hide or show notes, turn off watchman notes
- **Say:** The Notes switch turns Watchman's built-in markdown notebook on or off across the workspace header and at-mention picker. When on, you can save finished turns to Notes and reference them anytime with at note.

#### `setting-autosave` (`anchor: "autosave"`)
- **Title:** Autosave
- **Asks:** does watchman autosave files, turn on autosave in editor
- **Say:** Autosave automatically writes your file edits in the workspace code editor after a brief pause, so you never have to remember to press Save manually.

#### `setting-quick-composer` (`anchor: "quick-composer"`)
- **Title:** Quick composer (macOS)
- **Asks:** what is quick composer setting, global shortcut floating prompt on mac
- **Say:** On macOS, Quick composer enables a global keyboard shortcut that floats a compact prompt box over any app so you can start a Watchman session without switching windows. Press Return to start it in the background, or Command Return to start and bring the session forward. You can customize the hotkey in Keybindings.

#### `setting-working-agents` (`anchor: "working-agents"`)
- **Title:** Working agents card
- **Asks:** what is working agents setting, card showing running sessions on rail
- **Say:** Working agents shows a live status card on the Project Rail whenever two or more chats are running at once, letting you jump between active projects in a click. Finished turns stay listed there until you open that session.

#### `setting-autostart` (`anchor: "autostart"`)
- **Title:** Start with your computer
- **Asks:** launch watchman at login, start watchman automatically on boot
- **Say:** Start with your computer launches Watchman quietly when you sign in to your machine, so your background agents, scheduled reminders, and phone link come online automatically after a restart.

#### `setting-close-to-tray` (`anchor: "close-to-tray"`)
- **Title:** Close to tray (Windows)
- **Asks:** what does close to tray do, keep agents running when closing window on windows
- **Say:** On Windows, Close to tray hides Watchman to the system tray when you click the close button instead of quitting, so running agents keep working in the background. Reopen from the tray icon or choose Quit from its menu to exit completely. Turn this off if you want closing the window to quit Watchman.

#### `setting-minimize-to-bar` (`anchor: "minimize-to-bar"`)
- **Title:** Minimize to a floating bar
- **Asks:** what does minimize to a floating bar do, floating widget when minimizing watchman
- **Say:** Minimize to a floating bar turns Watchman into a compact floating bar on your screen whenever you minimize the main window. It shows how many agents are busy, lights a dot when one needs your approval, and lets you click back in anytime or drag its grip to move it.

#### `setting-update-about` (`anchor: "update"`)
- **Title:** Version, updates, What's new, and Incord links
- **Asks:** how do I update watchman, what version am I running, open what's new changelog
- **Say:** Under About, Version shows the exact Watchman build you are running. Click Check for updates to pull the latest release and download it in place, click What's new to read the release notes for your version, and use the Incord links below to follow news and updates from the team.

---

### A2. Settings › Profile (`settings/profile`)

#### `settings-profile-summary` (`page: true`)
- **Title:** Profile settings overview
- **Asks:** explain this page, explain profile settings, what does profile do, why should I fill out my profile
- **Say:** Your Profile tells every Watchman chat, coding agent, and voice turn who they are talking to. Saved in your local Incord memory engine, it injects a short one-line personal context before each turn so agents know your name, location, role, and interests without you repeating yourself. You can fill in your name, city, country, date of birth, work or role, and comma-separated interests manually, or click Tell me about yourself to speak your details and have Watchman fill the fields for you before you click Save.

#### `setting-profile-voice-fill` (`anchor: "profile-voice-fill"`)
- **Title:** Tell me about yourself voice fill
- **Asks:** what does tell me about yourself button do, dictate my profile
- **Say:** Clicking Tell me about yourself opens a quick voice dictation sheet where you simply introduce yourself out loud. Watchman transcribes what you said and pre-fills your profile fields automatically so you can review them and click Save.

---

### A3. Settings › DNA (`settings/dna`)

#### `settings-dna-summary` (`page: true`)
- **Title:** DNA: User DNA and Agent DNA helix
- **Asks:** explain this page, what is dna in settings, explain user dna and agent dna, what is the 3d helix
- **Say:** DNA is a visual map of everything Watchman knows about you and about each of your custom agents, field by field, along with where each fact came from and when it was recorded. Beside the field list spins a three-D double helix with one base pair per field — lit in your accent color when known, and dim when not yet learned. Hover any strand or field to highlight its match. Switch tabs at the top between User DNA and Agent DNA. DNA is a Pro feature on desktop.

#### `setting-dna-user` (`anchor: "dna-user-tab"`)
- **Title:** User DNA groups and fields
- **Asks:** what fields are in user dna, how does user dna get filled, 29 fields in user dna
- **Say:** User DNA organizes twenty nine personal fields into eleven collapsible groups: About you, People such as family and friends, Communication style, Food and drink, Travel, Hobbies and gear, Driving, Places and nightlife, Plans and goals, Routines and schedule, and Work style, skills, and tools. Each group shows how many fields are known so far and updates as Watchman learns from your Profile and conversations.

#### `setting-dna-agent` (`anchor: "dna-agent-tab"`)
- **Title:** Agent DNA
- **Asks:** what is agent dna, how do I view an agent's strengths and mistakes
- **Say:** Switch to the Agent DNA tab and pick any custom agent from the dropdown to inspect its six core traits: its Base type, Instructions, Strengths, Mistakes to avoid, Your rules for it, and How it works best. Lit base pairs on the helix show what Watchman has already learned about that agent.

---

### A4. Settings › Appearance (`settings/appearance`)

#### `settings-appearance-summary` (`page: true`)
- **Title:** Appearance settings overview
- **Asks:** explain this page, explain appearance settings, how do I customize watchman look and theme, restore default appearance
- **Say:** Appearance lets you style every surface of Watchman. Under Theme, pick System, Dark, or Light mode, choose an Accent color, select your companion Pet, and configure interactive Background dots. Under Color, tune Hue, Saturation, and Dark-mode lightness. Under Translucency, control desktop window glass opacity, blur radius, and main pane glass. Below that you can set a custom Chat background wallpaper and adjust Layout options like the collapsed project rail, interface zoom scale, and excluded files in Explorer. Click Restore defaults in the top bar anytime to reset everything back to factory settings.

#### `setting-theme-accent-pet-dots` (`anchor: "theme"`)
- **Title:** Theme, Accent color, Pet, and Background dots
- **Asks:** change dark or light theme, change accent color, choose a pet mascot, what are background dots
- **Say:** Theme switches between System, Dark, and Light appearance. Accent color sets the highlight tint used for the composer send button, message bubbles, and active accents. Pet chooses the animated companion that runs along the chat box while agents work, sits on the minimized bar, and joins you in breaks. Background dots adds a faint accent-colored dot grid over the window, which you can set to Off, Still, or Moving so dots spring away from your pointer.

#### `setting-color-tint` (`anchor: "hue"`)
- **Title:** Hue, Saturation, and Dark-mode lightness
- **Asks:** what do hue and saturation do, make dark mode true black, dark mode lightness slider
- **Say:** Hue picks the base tint angle applied across both dark and light surfaces, while Saturation controls how strong that tint is — drag Saturation to zero for a pure neutral gray interface. Dark-mode lightness adjusts the base brightness of Dark theme only, letting you dial it all the way down to true black without changing Light mode.

#### `setting-translucency` (`anchor: "translucency"`)
- **Title:** Translucency: Sidebar opacity, Blur radius, and Main pane glass
- **Asks:** how does window glass work, change sidebar opacity, blur radius setting, what is main pane glass
- **Say:** Translucency controls how much of your desktop shows through Watchman's liquid-glass panes. Sidebar opacity sets how see-through the project rail and glass sidebars are. Blur radius adjusts the frostiness behind the window, noting that higher blur uses a bit more graphics power. Turn on Main pane glass to extend the translucent glass treatment behind sessions and editors as well.

#### `setting-chat-background` (`anchor: "chat-background"`)
- **Title:** Chat background wallpaper, effect, scope, and visibility
- **Asks:** how do I add a chat background image, background effect gradient blur, empty chat visibility vs session visibility
- **Say:** Chat background lets you pick a local image to sit behind your chat panes; the image stays private on your computer. Once chosen, you can pick a Background effect such as standard image or gradient blur, choose whether to Show on Empty sessions only or All sessions, and independently dial Empty chat visibility and Session visibility opacity sliders so text stays crisp while chatting.

#### `setting-appearance-layout` (`anchor: "collapsed-project-rail"`)
- **Title:** Collapsed project rail, Interface scale, and Show excluded files
- **Asks:** what is collapsed project rail icon rail vs hidden, zoom watchman interface scale, show gitignored files in explorer
- **Say:** Under Layout, Collapsed project rail decides whether collapsing the left rail shrinks it to a compact Icon rail or hides it completely. Interface scale zooms the entire Watchman user interface cleanly, matching Control or Command plus, minus, and zero. Show excluded files controls whether folders ignored by Git, such as dependencies and build output, appear in the File Explorer tree.

---

### A5. Settings › Keybindings (`settings/keybindings`)

#### `settings-keybindings-summary` (`page: true`)
- **Title:** Keybindings and custom shortcuts
- **Asks:** explain this page, how do I change keyboard shortcuts, disable a shortcut, reset keybindings, filter shortcuts
- **Say:** Keybindings lists every keyboard shortcut Watchman handles across apps, tabs, panes, sessions, projects, the composer, terminals, and the editor, along with the When condition showing where each shortcut applies. Use the Filter box to search by command, key, or context. Click any editable shortcut to record a new key combination — Watchman checks for conflicts automatically so two commands never collide. Press Delete or Backspace while recording to disable a shortcut, press Escape to cancel, or click the reset arrow to restore its default. Fixed shortcuts like Escape to stop a running session are shown for reference.

---

### A6. Settings › Phones & devices (`settings/phones`)

#### `settings-phones-summary` (`page: true`)
- **Title:** Phones and devices: remote pairing, Cloud box, and LAN access
- **Asks:** explain this page, how do I connect my phone to watchman, away from home vs wifi lan, what is cloud box, revoke a phone
- **Say:** Phones and devices lets you drive Watchman from your phone or tablet. Away from home pairs your phone over an end-to-end encrypted Incord relay so you can control this computer from anywhere; choose Full or Read only default access, click Pair a phone to scan a one-time QR code, and approve or remove paired phones below. Cloud box creates and pairs your own remote Incord cloud machine so your agents and memory stay online even when your laptop is off. Phone access and Devices below let phones on the same Wi-Fi connect directly over local HTTP using a custom port and one-time device tokens that you can revoke anytime.

#### `setting-phones-away-and-cloud` (`anchor: "phones-away"`)
- **Title:** Away from home relay and Cloud box
- **Asks:** how does away from home work, pair phone with qr code, full access vs read only phone, create my cloud box
- **Say:** Sign in to Incord under Away from home to link this desktop through the encrypted relay. Pick whether newly paired phones start with Full access or Read only, then tap Pair a phone to display a timed QR code and copyable link. Under Cloud box, you can provision a dedicated cloud Watchman instance and pair phones directly to it so you can run tasks while your home computer is asleep.

#### `setting-phones-lan` (`anchor: "phones-lan"`)
- **Title:** Local Wi-Fi Phone access and LAN Devices
- **Asks:** connect phone on local wifi, change phone access port, add device token, revoke a device
- **Say:** Toggle Let phones on this network connect to start a local network listener on your chosen port between 1024 and 65535, and copy the local address shown while listening. Note that local LAN links are unencrypted HTTP. Under Devices, type a name, choose Full access to edit notes and run terminals or Read only to view sessions, and click Add device to generate a one-time token. Click Revoke on any device to sign it out immediately.

---

### A7. Settings › Permissions (`settings/permissions`)

#### `settings-permissions-summary` (`page: true`)
- **Title:** System Permissions
- **Asks:** explain this page, what permissions does watchman need, enable microphone accessibility screen recording automation, why relaunch after screen recording
- **Say:** Permissions checks the operating system privacy switches Watchman needs on this computer and updates live every second. Click Enable all at the top right to walk through every missing permission in order, or click Allow or Open Settings on any row. Watchman asks for four permissions: Microphone so you can dictate and talk by voice, Accessibility so agents can read and click controls in other apps, Screen Recording so agents can see what is on your screen, and Automation for System Events so agents can drive apps like Finder. After granting Screen Recording, click the Relaunch Watchman banner so it takes effect.

---

### GROUP B: AGENTS SETTINGS (10 Pages)

---

### B1. Settings › Agents (`settings/agents`)

#### `settings-agents-summary` (`page: true`)
- **Title:** Agents settings overview
- **Asks:** explain this page, explain agents settings, what is in agents settings
- **Say:** Agents settings controls how Watchman keeps your agents moving, protects your machine memory, and assigns models to every specialized job. Here you set the Heartbeat nudge interval, check live agent RAM usage, cap how many Sub-agents run at once, choose what happens before a prompt cache expires, toggle Roadmap continuation and popup question cards, configure Orchestrator roles for Planner, Builder, and Code reader, inspect the Model prices and scores table, assign models for Background jobs, Titles, Auditor, Proxy, Subagents, and Slash btw side questions, and toggle automatic worktrees for parallel agents.

#### `setting-agent-heartbeat` (`anchor: "agent-heartbeat"`)
- **Title:** Heartbeat
- **Asks:** what is heartbeat in agents settings, how often does watchman nudge idle agents, turn off heartbeat
- **Say:** Heartbeat sets how often Watchman checks on idle agents — from five minutes up to one hour, defaulting to ten minutes, or Off. When an idle agent has a finished background job, an open roadmap step, or an answered decision card, Watchman nudges it once to keep going. If an agent stays stuck across two checks, Watchman raises a blocker card for you.

#### `setting-agent-memory` (`anchor: "agent-memory"`)
- **Title:** Agents running now and machine free memory
- **Asks:** how much ram are my agents using, check machine free memory in settings
- **Say:** The Memory card updates live to show how many agents are running in this window, their combined memory including helpers and tool servers, and how much free RAM your computer currently has so you know before launching more parallel workers.

#### `setting-subagent-limit` (`anchor: "subagent-limit"`)
- **Title:** Sub-agents at once
- **Asks:** limit parallel subagents, how many subagents can run at once, subagent limit setting
- **Say:** Sub-agents at once caps how many parallel worker sub-agents a single lead agent may spawn simultaneously, defaulting to two. The local memory engine enforces this cap on every spawn so heavy parallel builds do not starve your computer's RAM.

#### `setting-cache-expiry` (`anchor: "cache-expiry"`)
- **Title:** Before the cache expires
- **Asks:** what is before the cache expires setting, handoff and clear vs compact vs off, prompt cache expiry action
- **Say:** Five minutes before an idle session's provider prompt cache expires, Watchman runs the action you pick here. Handoff plus clear, the default, saves a crisp handoff packet to Incord memory and clears context so your next message starts light and cheap. Compact summarizes the conversation in place. Off leaves the session untouched.

#### `setting-roadmap-and-questions` (`anchor: "roadmap-continuation"`)
- **Title:** Roadmap continuation and Agent questions as popup cards
- **Asks:** what is roadmap continuation, what are agent questions as popup cards, keep agent questions inline
- **Say:** Roadmap continuation, on by default, automatically advances an agent in a project with a roadmap to the next milestone until the roadmap is finished; turning it off pauses automatic continuation in both Watchman and CLI stop hooks. Agent questions as popup cards, also on by default, floats multiple-choice agent questions as popup cards anywhere in Watchman; turn it off to keep questions inline inside the chat pane.

#### `setting-orchestrator-roles` (`anchor: "orchestrator-lead"`)
- **Title:** Orchestrator roles: Lead, Planner, Builder, and Code reader
- **Asks:** how do orchestrator roles work, set planner builder and code reader models, mix claude and codex in orchestrator
- **Say:** Under Orchestrator, pick a Lead CLI tab — such as Claude Code, Codex, Antigravity, GitHub Copilot, or Incord Code — to configure the three roles for sessions led by that agent. Planner and checker writes project documents, splits roadmaps into modules, and checks finished work. Builder builds one module end to end before clearing. Code reader is a fast, low-cost agent that reads code for the planner and adds topic comments. You can even mix companies, like planning on one provider and building on another.

#### `setting-model-table` (`anchor: "model-table"`)
- **Title:** Model prices and scores
- **Asks:** what is model prices and scores, how does orchestrator pick the cheapest model, override model price or score
- **Say:** Model prices and scores shows the live benchmark index and per-million-token pricing table the Orchestrator uses to route simple, standard, and hard tasks to the cheapest model proven to pass. Click Read now to refresh from the sources, click Correct on any model to override its benchmark score or input and output prices, or click Use the sources to clear your override.

#### `setting-job-models` (`anchor: "job-models-cli"`)
- **Title:** Job models: Background jobs, Titles, Auditor, and Proxy
- **Asks:** what are job models, change model for commit messages and titles, change model for auditor insi and proxy
- **Say:** Job models picks the model and effort level for Watchman's automatic background work on each CLI tab, following whichever CLI you last used in chat. Background jobs writes session titles, branch names, commit messages, and pull request descriptions. Titles and prompt reader reads each prompt's topic before the agent sees it. Auditor and Insi powers code auditing and issue loops. Proxy powers automatic card reviews and fact-checks.

#### `setting-subagents-and-btw` (`anchor: "subagents-cli"`)
- **Title:** Subagents and Side questions per CLI
- **Asks:** turn off subagents on claude or codex, change subagent model and effort, change model for slash btw side questions
- **Say:** Under Subagents, choose a CLI tab to toggle whether new sessions on Claude Code, Codex, or Antigravity may spawn sub-agents, and on Claude and Codex pick their exact model and effort level. Right below, Side questions configures the starting model and effort used whenever you open a Slash btw side sheet — defaulting to fast, low-effort models like Haiku, Luna, or Flash so quick side questions stay instant and inexpensive.

#### `setting-auto-worktree-and-coverage` (`anchor: "auto-worktree"`)
- **Title:** Automatic second-agent worktrees and provider coverage
- **Asks:** what does a second agent gets its own worktree do, what is every agent coverage section
- **Say:** A second agent gets its own worktree, on by default, automatically puts a second agent into its own fresh Git worktree and branch whenever another agent is already active in your project folder so they never collide on files. Below it, the Every agent card transparently documents which installed providers support Watchman's terminal, browser, and research tools, per-agent RAM counting, and known prompt cache lifetimes.

---

### B2. Settings › Chat (`settings/chat`)

#### `settings-chat-summary` (`page: true`)
- **Title:** Chat settings overview
- **Asks:** explain this page, explain chat settings, what is in chat settings
- **Say:** Chat settings customizes how conversations read, how the composer sends follow-ups, how files save and diff, and how Watchman captures browser screenshots and session logs. You can tune Transcript layout, prompt anchoring, smooth streaming, local attachment reading, link opening, Chat agent tools, Steer versus Queue follow-up behavior, Model controls placement, Format on save, Editor versus Unified diff view, pet and arcade extras, automatic UI snapshots in Watchman Browser, and full session log retention in memory.

#### `setting-transcript-prefs` (`anchor: "transcript-layout"`)
- **Title:** Transcript layout, Anchor prompts to top, and Smooth text reveal
- **Asks:** change transcript layout full width vs chat bubbles, what is anchor prompts to top, what is smooth text reveal
- **Say:** Transcript layout switches user prompts between Full width spanning cards and right-aligned Chat bubbles like a messaging app. Anchor prompts to top scrolls your newly sent prompt to the top of the pane so the reply grows cleanly into open space below; turn it off for the classic bottom-anchored chat flow. Smooth text reveal paces incoming text bursts smoothly on screen without changing how fast the model responds.

#### `setting-attachments-and-links` (`anchor: "read-attachments"`)
- **Title:** Read attachments on this computer and Open links in
- **Asks:** what does read attachments on this computer do, save tokens on pdf and screenshots, open links in watchman browser vs system browser
- **Say:** Read attachments on this computer, on by default, extracts text from attached PDFs, documents, screenshots, audio, and video locally before handing text to the AI, drastically cutting token costs while still sending textless pictures as images. Open links in decides whether links clicked in chats, sessions, and terminals open inside Watchman Browser or your default system browser — sign-in and email links always use your system browser.

#### `setting-chat-tools` (`anchor: "chat-agent-tools"`)
- **Title:** Chat tools: agent's own tools and Incord tools
- **Asks:** what does let the agent use its own tools do, what is use incord tools
- **Say:** Let the agent use its own tools, on by default, allows Claude, Codex, and Antigravity in the Chat window to run their built-in web search and page fetch tools directly. Turn it off if you want Watchman to search locally on your computer and pass the results to the agent instead. Use Incord tools is reserved for the upcoming Incord agent toolset and stays off for now.

#### `setting-composer-prefs` (`anchor: "follow-up"`)
- **Title:** Follow-up behavior and Model controls
- **Asks:** change follow up behavior queue vs steer, what is model controls menu vs beside
- **Say:** Follow-up behavior chooses what pressing Enter does while an agent is busy: Steer sends your note straight into the active turn, while Queue lines it up to run right after the turn finishes. You can always hold Control or Command with Enter to do the opposite once. Model controls chooses whether options like Effort and Fast sit neatly inside the model Menu or appear as standalone pills Beside the picker.

#### `setting-editor-and-diff` (`anchor: "format-on-save"`)
- **Title:** Format on save and Diff view
- **Asks:** turn off prettier format on save, editor vs unified diff view
- **Say:** Format on save runs Prettier on supported files when you save in Watchman's editor; turn it off to preserve your exact formatting and quote style. Diff view chooses how working-tree changes open: Editor shows inline diffs right inside each file, while Unified stacks every changed file into one continuous review sheet with sticky file headers and collapsed unchanged lines.

#### `setting-chat-extras` (`anchor: "composer-mascot"`)
- **Title:** Extras: Composer mascot, MiniBar pet controls, and Empty session games
- **Asks:** turn off composer mascot, hide pet on minimized bar, hide minibar eye button or drag handle, turn off pacman and snake games
- **Say:** Under Extras, you control Watchman's playful idle touches independently. Composer mascot toggles the pet running along the chat box while a turn runs. Pet on the minimized bar toggles the pet sitting on top of the floating bar. Pet show-hide button and Drag handle show or hide those two small buttons on the minimized bar. Empty session games toggles the interactive Pac-Man, Snake, Chess, Falling Blocks, and Code Puzzle arcade on blank sessions. Turn them all off for a completely still workspace.

#### `setting-browser-auto-snapshot` (`anchor: "browser-auto-snapshot"`)
- **Title:** Browser auto snapshot after UI changes
- **Asks:** what is auto snapshot after ui changes, ui file kinds setting, dev server address for browser eval
- **Say:** Auto snapshot after UI changes, configured per project and on by default, watches for turns that edit UI files while a Watchman Browser tab is open on your dev server. It automatically captures desktop and mobile screenshots plus console errors and passes their paths and notes to the agent's next turn without wasting image tokens. Below it you can customize which file extensions count as UI file kinds and enter a custom non-localhost Dev server address such as Docker or a LAN box.

#### `setting-session-capture` (`anchor: "session-capture"`)
- **Title:** Session log: sending to memory and retention days
- **Asks:** what is send the full session log to memory, keep the log in watchman for days, session capture retention
- **Say:** Under Session log, Send the full session log to memory streams every conversation's complete log into the local memory engine as it grows so nothing is lost even if no window is open. Keep the log in Watchman for chooses how many days — from one to ninety, defaulting to seven — an idle chat's capture log stays in Watchman after memory has safely embedded it. Closing a chat removes its capture copy right away while leaving your readable transcript untouched.

---

### B3. Settings › Research (`settings/research`)

#### `settings-research-summary` (`page: true`)
- **Title:** Research settings overview
- **Asks:** explain this page, explain research settings, how do I configure web and community research
- **Say:** Research settings controls how Watchman's Research mode gathers fresh evidence before your main model answers. Pick the Research model and effort per CLI tab, toggle which Recent community sources to search — Web, Reddit, Hacker News, YouTube, Polymarket, GitHub, and X — connect optional site accounts, choose between Built-in free web search or a paid search API with quota protection, add free academic paper keys for Semantic Scholar and OpenAlex, and set the Time window and search Depth.

#### `setting-research-model` (`anchor: "research-model-cli"`)
- **Title:** Research model and effort
- **Asks:** change research model, which model plans research searches
- **Say:** Under Research model, select a CLI tab to pick which fast model and effort level splits your question into web searches and reads pages when Research mode is on. Leaving it on automatic uses each agent's quick default model, while your main chat model still writes the final reply.

#### `setting-research-sources-accounts` (`anchor: "research-source-web"`)
- **Title:** Recent community sources and Accounts
- **Asks:** turn off reddit or youtube in research, enable x in research, research accounts connectors
- **Say:** Recent community sources lets you turn individual sources on or off: Web, Reddit, Hacker News, YouTube captions, Polymarket odds, and GitHub issues and pull requests are on by default, while X starts off because it requires an X connector. Under Accounts, choose whether Reddit, X, and GitHub use public pages or a signed-in connector from Connectors settings for higher rate limits.

#### `setting-research-web-search-and-keys` (`anchor: "research-web-search"`)
- **Title:** Web search provider, free quota protection, and academic Research keys
- **Asks:** use perplexity exa brave tavily google search in research, allow paid use beyond free quota, semantic scholar and openalex api keys
- **Say:** Under Web search, choose Built-in for Watchman's free local search, or switch to Perplexity, Exa, Google Programmable Search, Brave Search, Tavily, SerpApi, or Jina by pasting your API key into your system's credential store. Allow paid use beyond the free quota starts off so Watchman stops calling a paid provider once its free tier runs out. Under Research keys, add free Semantic Scholar and OpenAlex keys so coding agents can look up academic papers.

#### `setting-research-reach` (`anchor: "research-window"`)
- **Title:** Research Time window and Depth
- **Asks:** change research time window days, quick vs standard vs deep research depth
- **Say:** Under Reach, Time window sets how far back Research looks for recent posts, videos, issues, and markets — seven, fourteen, thirty by default, or ninety days. Depth controls thoroughness: Quick runs one fast pass with fewer threads, Standard balances speed and coverage, and Deep runs follow-up searches while reading deeper into comments and transcripts.

---

### B4. Settings › Voice (`settings/voice`)

#### `settings-voice-summary` (`page: true`)
- **Title:** Voice settings overview
- **Asks:** explain this page, explain voice settings, configure dictation read aloud and voice avatar
- **Say:** Voice settings manages everything related to speaking and listening in Watchman. Models shows live download and readiness status for your local microphone and engine speech models. Dictation sets your spoken language, saying send or go to submit, and hands-free auto-send after silence. Voice commands lets you teach Watchman your accent. Replies toggles reading answers aloud and picks your speaker and voice. Voice mode chooses between an animated VRoid character or the abstract Blob, its size, custom VRM files, downloadable gallery characters, and animation sounds.

#### `setting-voice-dictation-and-teach` (`anchor: "voice-dictation"`)
- **Title:** Dictation language, spoken send, pause auto-send, and Teach your voice
- **Asks:** change dictation language, turn off say send or go, auto send after pause seconds, teach watchman my accent
- **Say:** Under Dictation, pick your spoken Language or leave it on System language. Say send or go to send, on by default, lets you finish dictating by saying send, go, go ahead, or submit. Hands-free send after a pause automatically submits after one, two, three, or five seconds of silence whenever you are not talking or listening. Under Voice commands, click Teach to record three quick samples of any command like sleep or stop so Watchman recognizes your accent locally.

#### `setting-voice-replies` (`anchor: "voice-replies"`)
- **Title:** Read replies aloud, Speaker, and Voice
- **Asks:** make watchman read replies aloud, change incord voice vs system voice, test reply voice
- **Say:** Under Replies, turn on Read replies aloud to hear concise spoken summaries of answers in the open conversation while code and file paths stay neatly on screen. Under Speaker, choose between Incord's local voice engine or your computer's system voices, pick your favorite voice from the list — defaulting to af heart — and press Try to preview how it sounds.

#### `setting-voice-avatar` (`anchor: "voice-mode-avatar"`)
- **Title:** Voice avatar: Blob versus VRoid character, size, and gallery
- **Asks:** change voice avatar from vroid to blob, resize voice character, load custom vrm file, download more characters, sounds with animations
- **Say:** Under Voice mode, pick whether hands-free voice displays a three-D VRoid character or the abstract Blob, and pick its display Size from Small to Extra large for both the voice panel and the floating bar. In VRoid mode, you can add your own local VRM characters or VRMA animation folders, pick your active character, download hash-verified characters from the built-in gallery, and toggle Sounds with animations for short expressive character cues.

---

### B5. Settings › Local models (`settings/local-models`)

#### `settings-local-models-summary` (`page: true`)
- **Title:** Local models on this computer
- **Asks:** explain this page, explain local models settings, speech to text fast vs small vs both, restart engine after model change
- **Say:** Local models shows every AI model running privately on your computer inside Watchman's engine, with disk sizes and live download progress. It tracks five models: Memory embedder and reranker for local semantic search, Mini LLM for small offline jobs on machines with at least ten gigabytes of RAM, Speech to text for dictation, Voice text-to-speech for reading aloud, and Text recognition OCR for reading text out of screenshots and images. Under Speech to text, you can switch between Fast, Small which benefits from your open project's vocabulary, or Both. If a switched model needs a restart, a Restart the engine button appears right at the top.

---

### B6. Settings › Providers (`settings/providers`)

#### `settings-providers-summary` (`page: true`)
- **Title:** Providers: accounts, Agent CLIs, API keys, and Incord hooks
- **Asks:** explain this page, explain providers settings, add multiple claude or codex accounts, set default model per project, incord mod vs settings hooks
- **Say:** Providers connects Watchman to your AI accounts and command-line agents. Under Accounts, add multiple Claude Code or Codex Subscription and API key profiles, monitor Antigravity sign-in and quotas, and refresh live usage. Under Usage and privacy, flip meters to show remaining quota or mask account emails for screenshots. Under Agent CLIs, set global or per-project default models, custom binary paths, and picker visibility across all twelve supported harnesses. Below that, store API keys for Incord Code, fx, and Grok Build, choose how each agent connects to Incord memory and guards, and toggle Claude Code hooks.

#### `setting-provider-accounts` (`anchor: "provider-accounts"`)
- **Title:** Provider accounts and Usage display
- **Asks:** add a second claude or codex account, switch subscription vs api key account, show remaining usage, mask account emails
- **Say:** Under Accounts, click Add account on Claude Code or Codex to link multiple work or personal accounts using either a browser Subscription sign-in or an API key, rename them, or remove non-default accounts anytime. Antigravity shows its active login and five-hour and weekly model quotas. Under Usage and privacy, Show remaining usage flips quota bars to show how much you have left instead of used, and Mask account emails blurs email addresses until clicked so you can share screenshots safely.

#### `setting-agent-clis-and-keys` (`anchor: "agent-clis"`)
- **Title:** Agent CLIs, default models, binary paths, and API keys
- **Asks:** change default provider or model, set different default model for one project, custom cli binary path, hide a provider from model picker, api keys for incode fx grok
- **Say:** Under Agent CLIs, switch the scope dropdown between Global and any specific project to customize defaults just for that repository. On each provider row, pick its Default model, click Use by default to make it the starting agent for new chats, toggle Show in picker to declutter the composer menu, or click the folder icon beside the name to inspect or override the CLI binary path. Below, API keys securely stores credentials in your OS keychain for Incord Code, fx, and Grok Build without interfering with Claude or Codex subscriptions.

#### `setting-claude-delivery-and-hooks` (`anchor: "claude-delivery"`)
- **Title:** How agents reach Incord and Claude Code hooks
- **Asks:** what is how agents reach incord, difference between incord mod and settings hooks, turn off claude code hooks
- **Say:** How agents reach Incord toggles Watchman's memory, rules, and guard integration on or off for each agent's config files; turning an agent off asks to confirm because it disarms Incord guards for that CLI. For Claude Code, you can also choose between Incord mod, the default that passes full memory directly to the model, or Settings hooks, which works on enterprise-managed Claude setups. Under Advanced, Claude Code hooks lets you temporarily disable settings dot json hooks on the next turn if a custom hook ever misbehaves.

---

### B7. Settings › Skills (`settings/skills`)

#### `settings-skills-summary` (`page: true`)
- **Title:** Skills management and project kinds of work
- **Asks:** explain this page, explain skills settings, how do I create or edit a skill, what is this project's kinds of work
- **Say:** Skills discovers and manages reusable instruction files from your project, personal, and harness folders. Filter by name or path, rescan folders, or click Add skill to generate a starter SKILL markdown file in either your project or personal folder. When a project is open, toggle pills under This project's kinds of work tell Claude Code sessions which skill categories to load in full and which to list by name only, saving context tokens. On every skill row you can reassign its category, flip Use to show or hide it in the slash picker, preview or edit Incord-managed skills in the side drawer, copy its path, or reveal it on disk.

---

### B8. Settings › Plugins (`settings/plugins`)

#### `settings-plugins-summary` (`page: true`)
- **Title:** Plugins: Claude marketplace, Plugin sign-in, and MCP sources
- **Asks:** explain this page, explain plugins settings, install claude code plugins, plugin sign in oauth or api key, what are mcp sources
- **Say:** Plugins has three sections. First, Claude Code plugins lets you search and filter Anthropic's official marketplace by category, install, enable, disable, or uninstall plugins, and check installed plugins for updates and file integrity. Second, Plugin sign-in manages API keys and browser OAuth sign-ins for any installed plugin that exposes an MCP tool server, storing keys write-only in your engine. Third, MCP sources configures hourly news MCP servers — like TrendKia news by default — that feed fresh headlines to Incord Mini in Chat, with Test, Turn on or off, Remove, and Add controls.

---

### B9. Settings › Guards (`settings/guards`)

#### `settings-guards-summary` (`page: true`)
- **Title:** Guards: Autopilot and safety checks
- **Asks:** explain this page, explain guards settings, what is autopilot in guards, strict vs allow always, what is allow next once
- **Say:** Guards inspects every risky action an agent attempts before it runs. Hard safety blocks — like wiping critical folders, leaking secrets, or piping curl into bash — are always blocked and can never be turned off. For confirmable checks, flip Autopilot on at the top to let checked-safe routine calls run without terminal prompts while risky ones still go to your phone or Owner Console. Below, filter checks, switch any check between Strict and Allow always, click a check to inspect what it guards, or use Strict all, Allow all, and Allow next once for a single one-time bypass.

---

### B10. Settings › Rules (`settings/rules`)

#### `settings-rules-summary` (`page: true`)
- **Title:** Rules: working rules, delivery triggers, and rule tester
- **Asks:** explain this page, explain rules settings, add or edit a global rule, always vs pinned vs when relevant, test which rules fire
- **Say:** Rules holds the working rules Incord delivers to every agent across all harnesses, taking effect on the very next turn with no restart. Filter existing rules, click any rule to view, edit, or remove it, or click Add rule to write a new one. For each rule you choose when it applies: check Always to send it on every turn, pin it to any of sixteen specific guard actions like Git commit, Git push, Delete files, Deploy, or Run tests, or leave both blank to deliver it automatically whenever relevant. At the bottom, Test which rules fire lets you type a sample task and action to verify exactly which rules will trigger.

---

### GROUP C: WORKSPACE SETTINGS (10 Pages)

---

### C1. Settings › Account (`settings/account`)

#### `settings-account-summary` (`page: true`)
- **Title:** Account, Cloud sync, API keys, MCP connector, and Memory engine
- **Asks:** explain this page, explain account settings, turn on cloud sync, connect other ai apps mcp url, repair memory engine, embedding model local vs api
- **Say:** Account manages your Incord cloud connection and your local memory engine. Under Memory server, choose between Incord Cloud or My own self-hosted server. Under Incord account, sign in through your browser and turn Cloud sync on or off. Under API keys, create or revoke cloud keys scoped to Memory, LLM, Agents, or Brain. Connect other AI apps gives you the local OAuth MCP Connector URL so other tools can share Watchman's memory. Memory engine checks local engine health and offers one-click Repair. Embedding model switches between Local model and metered Embeddings API, and sets the background embedding pace in rows per minute.

#### `setting-account-cloud-and-keys` (`anchor: "account-cloud"`)
- **Title:** Memory server, Incord account, Cloud sync, and Cloud API keys
- **Asks:** use my own memory server, stop cloud sync, create incord api key
- **Say:** Before turning on Cloud sync, choose either Incord Cloud or My own server with your custom HTTPS server address and optional website origin. Sign in to Incord to link your machine and toggle Cloud sync; if teams are bound when you stop cloud sync, Watchman warns you and writes a recovery copy of your team keys. Once signed in, use API keys to create named cloud keys for Memory, LLM, Agents, or Brain, copy each secret once, or revoke old keys anytime.

#### `setting-account-engine-and-embed` (`anchor: "account-engine"`)
- **Title:** MCP Connector URL, Memory engine repair, and Embedding model
- **Asks:** how do I connect another app to incord memory, repair local memory engine, slow down background embedding pace
- **Say:** Copy the Connector URL under Connect other AI apps to plug external MCP-compatible apps into your local Watchman memory. Under Memory engine, click Check again to verify connection and version, or click Repair on desktop to re-run Watchman's supervised engine setup and view live repair logs. Under Embedding model, choose Local model to embed privately on your machine or Embeddings API to use a metered API, and adjust Background embedding rows per minute — zero means no limit — so backlog indexing never slows down your machine.

---

### C2. Settings › Services (`settings/services`)

#### `settings-services-summary` (`page: true`)
- **Title:** Services: live hub map of Incord services, software, and AI providers
- **Asks:** explain this page, explain services settings, what do the moving lines mean in services, install missing git or claude cli
- **Say:** Services is a live hub-and-spoke diagram of everything Watchman connects to on this machine, rechecking automatically every thirty seconds and whenever the window regains focus. Animated lines flow only when a service is connected or a program is installed. It groups everything into three columns: Software like Git and Blender, all eight Incord services — Inmem, Incode, Inbrowse, Inagent, Insi, Inveda, Inlang, and Manthan — and your installed AI provider CLIs. For any missing software or provider, click Install to run its installer right inside a Watchman terminal, or Open download page to grab it from the web.

---

### C3. Settings › Project sites (`settings/project-sites`)

#### `settings-project-sites-summary` (`page: true`)
- **Title:** Project sites: run local dev servers and open on your phone
- **Asks:** explain this page, explain project sites settings, open local website on my phone wifi qr code, restart it for my phone
- **Say:** Project sites lets you launch any recent project's local website straight from Watchman and preview it on both your computer and your phone over the same Wi-Fi. Watchman automatically detects the project's dev or start command. Customize Its link name and click Save name, then click Start the site. Once running, click Open in the Watchman Browser on your computer, or scan the QR code under On your phone to preview on mobile. If the dev server started on localhost only, click Restart it for my phone to rebind it to your Wi-Fi network automatically.

---

### C4. Settings › Secrets (`settings/project-secrets`)

#### `settings-project-secrets-summary` (`page: true`)
- **Title:** Project Secrets vault
- **Asks:** explain this page, explain secrets settings, how do project secrets work, can agents see my api keys in secrets
- **Say:** Secrets keeps each project's passwords, API keys, and tokens safely inside your operating system's native credential store. Click Add under any recent project, enter the environment variable name and paste its secret value, and click Save. Whenever Watchman starts a command in that project, it injects those secrets as environment variables so agents and scripts can use them without an AI model ever seeing the raw secret values. Secrets are write-only — you can Replace or Remove them anytime, and they are never read back onto the screen.

---

### C5. Settings › Connectors (`settings/connectors`)

#### `settings-connectors-summary` (`page: true`)
- **Title:** Connectors and Email for agents
- **Asks:** explain this page, explain connectors settings, connect database email github x linkedin to watchman, email for agents mail tm and mailpit
- **Say:** Connectors lets you sign in once to external accounts so Companies can ingest their memory and custom Agents can reach them. Click Add connector to connect any of eleven kinds: SQLite, Postgres, or MySQL databases; Gmail, iCloud, Yahoo, or IMAP email; Email for agents via your own SMTP and IMAP server or Resend; GitHub tokens; X and Reddit via browser login or paid API; or LinkedIn, YouTube, Instagram, Facebook, and TikTok via Watchman's login window. Every connector supports Test, Log in again, and Remove. Below, Email for agents includes built-in mail dot tm internet test inboxes and your local machine's Mailpit server with zero setup.

#### `setting-connectors-agent-mail` (`anchor: "connectors-agent-mail"`)
- **Title:** Agent mail addresses and per-role permissions
- **Asks:** how does email for agents work, set agent mail addresses and permissions, can agents reply to my emails
- **Say:** On any custom Email for agents connector, click Use for agents to make it the default test inbox service, or click Addresses to configure up to twenty domain addresses such as info or support. For each address, a per-role permission grid lets you control Can read and Can reply as a draft — all starting off for safety — across five roles: Orchestrator, Session agents, Proxy, Auditor, and Insi. Agents can only save drafts when permitted, never send unapproved email silently.

---

### C6. Settings › Companies (`settings/companies`)

#### `settings-companies-summary` (`page: true`)
- **Title:** Companies, Departments, and memory connectors
- **Asks:** explain this page, explain companies settings, create a company and department, sync connectors to a department
- **Say:** Companies lets you organize business memory by company and department. Click New company to enter a unique name, optional comma-separated departments like Sales, Engineering, and Support, and an optional starting connector. Each company gets its own detail card where you can rename or delete the company, add, rename, or delete departments, and attach signed-in connectors from Connectors settings. For each active connector, choose whether it saves to the Whole company or one specific department, pick Live continuous sync or One-time snapshot, trigger Sync now manually, or toggle Memory ingestion on and off.

---

### C7. Settings › Team (`settings/team`)

#### `settings-team-summary` (`page: true`)
- **Title:** Team: peer-to-peer sharing, keys, merge rules, and Owner key
- **Asks:** explain this page, explain team settings, create or join a team, how does p2p team sync work, what is my owner key
- **Say:** Team manages encrypted peer-to-peer memory and code sharing across your teammates and your own devices. At the top, click Create team to bind a shared folder and generate a team key, or click Join a team with a Team ID, Team key, optional Owner key, or cloud invitation code. Device sync shows how many teams are actively syncing on this machine. Click any team under Your teams to invite members, pair your own devices, manage read-only or write roles, toggle Team memory and Crew chat, resolve code version merges, and remove peer devices. Below, Your owner key seals approval requests and proxy notes across your devices, and This device displays your copyable Device ID and Member ID.

#### `setting-team-detail-and-merge` (`anchor: "team-detail"`)
- **Title:** Inside a Team: invites, key scopes, code merges, and devices
- **Asks:** invite teammate to team, toggle team memory vs crew chat, merge approval just me vs all members, remove a team device
- **Say:** Clicking a team opens its full control modal. Owners can create seven-day Invitation codes, one-hour owner device pairing codes, or add teammates by email, and switch members between write and read-only. Under Sync on this device, reveal the Team ID, Team key, and Owner key to share with a teammate, replace the team key, or stop syncing. Under What this key carries, independently toggle Team memory and Crew chat. Under Code versions and merge, choose whether Just me or All members must approve conflicting symbol merges, and review or approve pending proposals. Under Devices, remove or re-allow any peer machine, or delete the team by typing its exact name.

---

### C8. Settings › Inbox (`settings/inbox`)

#### `settings-inbox-summary` (`page: true`)
- **Title:** Inbox settings: project notifications and issue tracker connections
- **Asks:** explain this page, explain inbox settings, mute notifications for a project, connect github gitlab ado jira linear
- **Say:** Inbox settings has two jobs: controlling per-project notifications, and connecting your issue and pull request services. Under Project notifications, mute one or multiple projects for one, four, or eight hours, until resumed, or until a custom date and time, and expand any project to toggle its five notification categories: Pull requests, Issues and Linear tasks, Agent finished, Agent approvals and questions, and Reminders. Below that, connect GitHub through the GitHub CLI, GitLab or Azure DevOps with a URL and personal access token, Jira Cloud with your site, email, API token, and project checkboxes, and Linear with your API key and team checkboxes.

#### `setting-inbox-notifications` (`anchor: "project-notifications"`)
- **Title:** Project notifications and mute controls
- **Asks:** mute one project notifications, choose which notifications a project plays, bulk mute projects
- **Say:** Under Project notifications, click Select projects to bulk-mute or resume multiple projects at once, or use the Mute button on any single project to pause sounds, banners, and sidebar dots for one, four, or eight hours, indefinitely, or until a picked date and time without losing your category switches. Click a project row to expand its five category switches — Pull requests, Issues, Agent finished, Agent approvals and questions, and Reminders — all enabled by default.

#### `setting-inbox-connections` (`anchor: "github"`)
- **Title:** GitHub, GitLab, Azure DevOps, Jira, and Linear connections
- **Asks:** connect github cli, connect gitlab token, connect azure devops pat, connect jira cloud projects, connect linear teams
- **Say:** Each integration card stores tokens privately in your OS credential store and clears it on Disconnect. GitHub reads pull requests and issues through the local gh CLI and offers a Check again button and install guide. GitLab and Azure DevOps accept your instance or organization URL plus a personal access token. Jira takes your Jira Cloud site, Atlassian email, and API token, then lets you check or uncheck which Jira projects appear in Inbox. Linear takes a personal API key and lets you toggle which Linear teams show up in Inbox.

---

### C9. Settings › Worktrees (`settings/worktrees`)

#### `settings-worktrees-summary` (`page: true`)
- **Title:** Worktrees settings and automatic cleanup
- **Asks:** explain this page, explain worktrees settings, remove finished worktrees toggle, create or delete a worktree
- **Say:** Worktrees manages extra Git working copies so multiple agents and branches can run in parallel without stepping on each other. At the top, Remove finished worktrees, on by default, automatically cleans up agent-created worktrees once their changes are merged into your main branch, clean, and closed — it never touches worktrees you created yourself. Below, pick any project to list its extra worktrees with branch, session count, dirty state, and unpushed commit counts, click Create worktree to spin up a new branch folder, click Refresh, reveal any folder in your file manager, or delete a worktree while choosing whether to keep or delete its sessions.

---

### C10. Settings › Archive (`settings/archive`)

#### `settings-archive-summary` (`page: true`)
- **Title:** Archive: archived projects and conversations
- **Asks:** explain this page, explain archive settings, restore an archived project, show archived in sidebar, unarchive or delete old chats
- **Say:** Archive keeps projects and conversations you have tucked out of sight. Under Archived projects, click Restore to bring a project back to your Project Rail, or click Delete to permanently remove it after confirmation. Under Archived conversations, toggle Show archived in the sidebar if you want archived chats visible alongside active ones. For the open project, every archived session is listed newest first so you can click its title to read it, click Unarchive to make it active again, or click Delete to remove it permanently.

---

## Part 7: Topic Count & Validation Checklist for Voice Generation

- **Total Pages Covered:**
  - `1` Shared lines file (`_shared.json`: `offer`, `hello`, `noMatch`)
  - `1` Chat Input Box / Composer guide (`composer` — **24 topics** covering every message type, mode, Orchestrator stage, slash command, top bar control, cache dot, context ring, attachments, cards, queue/steer, models, access modes, voice controls, stop & mascot)
  - `11` Main App Pages & Workspace Tools (`shell`, `sessions`, `chat`, `spaces`, `inbox`, `automations`, `memory`, `network`, `notes`, `search`, `workspace-tools` — **30 topics**)
  - `27` Settings Pages covering **100% of `SETTINGS_SECTIONS` across App, Agents, and Workspace groups** (**86 topics** covering every single setting group and option)
  - **Grand Total:** **140 voice topics + 3 shared lines = 143 audio clips** (max spoken length verified at 743 characters, 0 validation errors)
- **TTS Validation Compliance (matching `incord-website/src/lib/voice-guide.ts`):**
  - Every `say` script is plain spoken English under `900` characters (~15–45 seconds at `0.92` speed with `af_heart`).
  - Zero raw URLs, zero backticks, zero `{`/`}` characters inside spoken text.
  - Every page has exactly one `page: true` summary topic for "Explain this page".
  - Every topic has `id`, `title`, `asks` (≥ 2 natural phrasings), and `anchor` (mapped to Watchman `data-setting-id` / `data-voice` anchors).

### Next Implementation Steps (in `D:\Projects\watchman-worktrees\voice-help-blob`)
1. Convert the 114 scripts in this doc into structured JSON script files (`src/features/voice-help/content/*.json`) + TypeScript matcher/validator (`src/features/voice-help/model/voiceHelp.ts`, adapted from `incord-website/src/lib/voice-guide.ts`).
2. Add the local TTS generator script (`scripts/gen-voice-help.mjs`) calling `127.0.0.1:9180/v1/memory/tts/speak` (`af_heart`, `0.92`) with FNV-1a incremental hashing + `--check` STT verification (and optional runtime local-TTS fallback so Watchman works even before static clips are bundled).
3. Port the liquid-glass voice blob CSS (`src/features/voice-help/ui/voiceHelpBlob.css`) with cursor-tracking eyes, Play/Pause mouth, voice-level `--vg-l` reactivity, and compact + standard sizes for both dark and light Watchman themes.
4. Build `<VoiceHelpBlob />` (`src/features/voice-help/ui/VoiceHelpBlob.tsx`) and mount it in:
   - **`Composer.tsx` top-right corner** (moving `CacheMeter` and `ContextMeter` to the left of the blob, opening the glass help window **on top of** the blob via `side="top"`).
   - **`SettingsView.tsx`** (bound to active `SettingsSectionId` and scrolling to matching `data-setting-id` / `data-voice` rows).
   - **`App.tsx` main pages** (bound to active page: Sessions, Chat, Spaces, Inbox, Automations, Memory, Network, Notes, Search).
5. Run typecheck, unit tests, and visual verification in the `voice-help-blob` worktree.
