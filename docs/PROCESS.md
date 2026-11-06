# Watchman Process

## Index
- done: what counts as finished
- changes: how a change is made
- commits: how work is recorded
- decisions: who decides what

## done
A fix counts as done only when it passes on a clean reinstall with no old folders, on the Mac and Windows, with no hand steps. No workarounds, and the same code on both systems.

## changes
Read the code through memory first, and comment every function and block with what it does and why. Write the docs before the code. Test scripts go in `.incord/temp/`. One heavy job at a time, and it waits for 30% of memory free. Never `cargo fmt --all`; format only the files you made.

## commits
Commit as blockmandev, with no co-author line. Read `git diff --staged` first. Nothing is pushed or merged without the owner's approval, and no destructive git without asking.

## decisions
The owner decides product direction and anything outward-facing, such as deploys and public pushes. The proxy decides at the level the owner set for a project. Ask the owner only what the code and research cannot answer, one short question at a time. A guard's or the proxy's refusal is never retried or routed around.
