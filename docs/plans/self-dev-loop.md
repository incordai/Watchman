# Self-dev loop: an agent that edits, builds, tests and reloads Watchman or the engine

Status: **design only, nothing built.** For the owner to decide (2026-11-15).

## What it is

Today a person (or the lead agent, by hand) does each step: edit on the PC, commit, send the code to
the test Mac, queue a build or a test run there, read the result, fix, send again, and at the end
build and reinstall the app for a live test. The self-dev loop would let one agent run that whole
cycle on its own, for a change to Watchman or to the engine, and stop at a point where the owner
looks.

It is the same loop the fix agents run now, written down as one flow with guards, so it can be
started from one request ("fix this bug in Watchman and show me") instead of a long brief.

## The loop, step by step

| # | Step | Where | What exists now |
|---|------|-------|-----------------|
| 1 | Branch: a git worktree and branch from the current integration head | PC | `git worktree add -b <branch> <path> <head>` |
| 2 | Read the code and the memory first, then write the tests, then the change | PC | the engine's memory-first and tests-first guards |
| 3 | Commit as the project's git user, with a message file | PC | `git commit -F` (the guard refuses `-m` with a double quote on PowerShell) |
| 4 | Send the committed tree to the Mac, into the agent's own folder | PC → Mac | `git -c core.autocrlf=false archive HEAD \| ssh … 'tar -x -C <folder>'`; for a whole send of both repos, `mac-send-code.sh` (stages LF line endings, keeps `target/` and `node_modules/`, moves the old folder to the Trash) |
| 5 | Warm caches without disk cost | Mac | `cp -c` (APFS clone) of `node_modules` and the workspace `target/` from a warm folder |
| 6 | Wait for its turn, then run the checks | Mac | the engine's run queue (`/v1/agents/runs/enqueue`, `/turn`, `/release`, with `holder_pid`); scripts like `mac-full-tests.sh`: `tsc`, the full vitest suite, `cargo test --lib -j 2`, `rustfmt --check` on the touched files; the engine's `cargo test --bin inmem --features owner_push` |
| 7 | Read only the result lines, fix and go back to 3 | PC | the scripts print only `test result`, `FAILED`, warnings and panics |
| 8 | Merge into the integration branch when green | PC | `git merge` (no rebase of shared branches), never `main` |
| 9 | Build and reinstall for a live test | Mac | `mac-live-build.sh` (holds the queue's turn) runs `mac-build-install.sh`: checks the fixes are in the code, builds, moves the old install and its folders to the Trash, installs, runs the install end-to-end check |
| 10 | Reload | Mac | the new app starts; its engine starts with it |
| 11 | Stop for the owner | — | the agent reports what changed and what the owner should try; the owner live-tests |

## What can go wrong, and the guard each needs

1. **The agent breaks the app or engine it is running inside.** A reinstall stops the running engine,
   and with it the agent's own hooks, memory and run queue (the queue loses every waiting ticket:
   seen on 2026-11-15, when two tickets came back `"unknown":true` after a reinstall).
   *Guard:* the loop never reinstalls on the machine its own agent runs on. Build and reinstall only
   on the test Mac, started from the PC; the agent's session lives on the PC. Step 9 is the owner's
   to approve (a card), never automatic.

2. **The owner's live install is replaced while they test it.**
   *Guard:* a lock the owner sets ("live test in progress") that step 9 checks and refuses on. Until
   then, the lead's rule: never touch `/Applications/Watchman.app`, the running engine or `~/.incord`.

3. **Two agents build at once on an 8 GB Mac**, and both fail or swap.
   *Guard:* every heavy step through the run queue, one at a time, `-j 2`; a job that dies leaves its
   ticket, which the queue releases when its `holder_pid` is gone. The agent's waiter must not end
   before its job: it waits on the log's `DONE` line, and the agent says when its job should finish
   before it goes idle (a background waiter's notice does not wake an idle agent).

4. **The disk fills.** The Mac had 16 GB free on 2026-11-15; a cold Tauri build is several GB.
   *Guard:* the agent's own folder, caches cloned with `cp -c`, free space checked before a send (stop
   under 10 GB), old folders moved to the Trash when done, never `rm -rf`.

5. **The wrong code is built.** A send can miss a file, or carry CRLF line endings that break
   `codesign` (2026-11-09).
   *Guard:* send the committed tree only (`git archive`), with LF; `mac-build-install.sh` already greps
   for a text only the fixed code has before it builds, and refuses with `MISSING`.

6. **A test is changed to pass.**
   *Guard:* the existing rule: never change a test after seeing its result; a deliberate spec change
   is marked `SPEC CHANGED` in the test and the commit. The loop's report lists every test file the
   change touched, so the owner sees it.

7. **The loop never ends.** A flaky test or a change it cannot get right keeps it cycling.
   *Guard:* at most 3 runs per change; the third failure stops the loop with the failing lines and
   what was tried. No retry of the same command after a guard or the proxy refused it.

8. **The base moved.** Other agents merge into the integration branch meanwhile.
   *Guard:* before the final run, merge the new head into the branch and run everything again; merge
   only a branch whose last run was on the current head.

9. **Secrets leak.** Commands and logs pass through SSH and the run queue.
   *Guard:* nothing secret in a command line or a script; keys stay in the OS credential store; the
   scripts print result lines, not environment.

10. **Platform blind spots.** The Mac cannot run Windows code, and nothing is built on the PC.
    *Guard:* a cross-compile check (`cargo check --target x86_64-pc-windows-msvc`) where it works, and
    the report says plainly what stayed unchecked on Windows or Linux.

## What would have to be built

- A **loop runner** that carries steps 1 to 8 for one change: the branch, the send, the queued run, the
  result lines, the retry budget, the merge. Today each agent writes these scripts again; one tested
  script set (in the repo, not in `.claude/temp`) would replace them.
- An **owner card** before step 9 (build and reinstall), naming the branch, the commits and the tests
  that passed, with Approve and Not now.
- A **live-test lock** the owner sets and clears, read by step 9.
- A **result reader** that turns a run's log into one short report (counts, failures, warnings, leftovers).

## What it would not do

- Push, or touch `main`.
- Build on the PC, or anywhere but the test Mac.
- Reinstall the app without the owner's yes.
- Run more than one heavy job at a time.

## Open questions for the owner

1. Should the loop stop before every merge into the integration branch, or only before the build and
   reinstall?
2. Is 3 runs per change the right budget?
3. Should the live-test lock be a setting in Watchman, or a file the owner touches on the Mac?
