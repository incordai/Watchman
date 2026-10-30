<p align="center">
  <img src="public/watchman.png" alt="Watchman" width="88" />
</p>

<h1 align="center">Watchman</h1>

<p align="center">
  <strong>A desktop UI for your coding agents, by Incord AI.</strong>
</p>

<p align="center">
  <a href="https://github.com/incordai"><img src="https://img.shields.io/badge/GitHub-incordai-181717?logo=github&logoColor=white" alt="Incord on GitHub" /></a>
  <a href="https://x.com/incordai"><img src="https://img.shields.io/badge/X-@incordai-000000?logo=x&logoColor=white" alt="Incord on X" /></a>
  <a href="https://www.linkedin.com/company/incordai"><img src="https://img.shields.io/badge/LinkedIn-incordai-0A66C2?logo=linkedin&logoColor=white" alt="Incord on LinkedIn" /></a>
  <a href="https://www.youtube.com/@incordai"><img src="https://img.shields.io/badge/YouTube-@incordai-FF0000?logo=youtube&logoColor=white" alt="Incord on YouTube" /></a>
</p>

Works with your subscriptions on Claude Code, Codex, Cursor, Grok Build, OpenCode, Antigravity, Pi, omp, fx, and Hermes Agent. If they’re installed and logged in, Watchman can run them. Tabs are sessions. The composer is the input. Watchman does not sell tokens.

## Install

> Install and log in to at least one provider first:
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

Windows (x86_64): download [Watchman_x64-setup.exe](https://incord.ai/dl/watchman/Watchman_x64-setup.exe) and run it. Watchman updates itself from then on.

macOS and Linux: no prebuilt packages are published yet. Build from source (below); the Linux build makes a `.deb`, an AppImage or an `.rpm`.

Phone: open [watchman.incord.ai](https://watchman.incord.ai) and pair it from Watchman's Settings › Phones.

## Some notes

This is very early and you should expect bugs.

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

Finished worktrees also clean themselves up: Watchman removes an agent's worktree once its work is in the branch your main checkout has out (merged, squashed or cherry-picked), nothing is uncommitted, and no conversation that isn't archived still uses it. Worktrees another agent tool left in the project's `.claude/worktrees/` folder go the same way once Git has not touched them for two hours, since Watchman cannot see that tool's agents. Before removing a worktree, Watchman unlinks any junction or symlink in it that Git does not track, so a shared `node_modules` it points at is never emptied. Branches are always kept. It checks your recent projects shortly after launch, every ten minutes, and when the window regains focus. Turn this off with **Settings → Worktrees → Remove finished worktrees**.

### Agent access to Watchman

Type `/operator` at the start of a composer message to enable Watchman access in that thread. For example, `/operator start two Codex sessions: one to inspect the API and one to review the UI`, or `/operator list my notes`. The slash picker also offers this command. The transcript shows only the request text in a translucent amber bubble; Watchman removes the command from the request sent to the agent and supplies the local `app` CLI path and instructions on that turn. Later turns in the same thread can use the CLI without repeating `/operator`; other threads receive no CLI instructions or app access. The CLI can act only during an active agent turn. The agent can run the shown `app --help` command for the exact JSON input fields.

- `models.list` shows available providers, models, settings, and permission modes.
- `sessions.start` opens a tab in the current project with a prompt. Set `placement: "right"` or `placement: "down"` to split the calling session's pane instead; `besideSessionId` selects another visible session pane in the project. Reuse the returned session ID as the next `besideSessionId` to build nested layouts. By default it submits the prompt; set `draft: true` to save it unsent without starting an agent turn. It accepts a provider, model, effort or other model settings, permission mode, and current checkout or new worktree choice. Set `worktreeCwd` to a path from `worktrees.list` for a specific existing checkout. Use `worktrees.create` to create a worktree on a named new or existing local branch, then pass its path as `worktreeCwd`. Omit `runtimeMode` to inherit the calling session's permission mode, or set it explicitly to override. It returns the new session ID as soon as the pane and prompt are accepted, so the agent can move it into a folder immediately.
- `sessions.list` shows project sessions. `sessions.read` returns up to three recent user/assistant exchanges, with a cursor for older exchanges and a per-message character cap. `sessions.send` submits a follow-up to an idle session, while `sessions.draft` saves an unsent message for the user to review. `folders.list` and `folders.move` organize project sessions in sidebar folders, including a new folder.
- `notes.list` returns titles and short previews; `notes.read` returns one full note by ID.

Orchestration workers keep their existing scoped `control` workflow and do not receive this app access.

Small, focused pull requests are welcome. Anything large is worth an issue first - see [CONTRIBUTING.md](CONTRIBUTING.md).

## Build from source

Supports macOS, Linux, and Windows.

Need Node.js 20+ and a current stable Rust toolchain. On Linux, ensure standard Tauri prerequisites are installed (e.g. `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libsoup-3.0-dev`, `libjavascriptcoregtk-4.1-dev`). On Windows, the installer bootstraps the [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) runtime when it is missing.

```bash
npm install
npm run tauri dev
```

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

## Credits

Watchman's design was inspired by [MonoCode](https://github.com/hardbeat920/monocode) by Nick. Thank you.

## License

[MIT](LICENSE), © 2026 Incord AI. The parts that come from MonoCode keep their original MIT notice, in [LICENSE](LICENSE). Provider names and logos are trademarks of their owners - see [NOTICE](NOTICE).
