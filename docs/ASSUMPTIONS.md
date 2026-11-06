# Watchman Assumptions

## Index
- how to read this: what this list is for
- security text: how old SECURITY.md is read
- documents: how this set was written
- coverage: what coverage is taken to mean
- platforms: what is taken to be supported

## how to read this
Each entry is a choice made without asking, with why, and what it would cost to undo. The owner has not confirmed these, so the proxy must not approve something risky on one of them alone.

## security text
Decided: SECURITY.md's `watchman issue`, `watchman improve --pr`, `watchman mcp` and `watchman hook` are treated as possibly stale, and no decision rests on them.
Why: nothing else in the README or the code index describes them.
Cost to undo: reading that one file against the code. Cheap.

## documents
Decided: this set was written by the coding agent from README, CONTRIBUTING, the old PRD and the session record, not from a full read of the code.
Why: the docs gate needed them before more code could be written here.
Cost to undo: correct any section by editing it. Cheap, and each section can be changed alone.

## coverage
Decided: the number that matters is how many changed lines a test ran, not the project's whole percent, and no minimum is enforced.
Why: a whole percent can look fine while new code was never touched, and the owner has not asked for a hard limit.
Cost to undo: a limit is one check in `auto_checks.rs`. Cheap.

## platforms
Decided: Windows, macOS and Linux all count; Windows and the Mac are tested for real and Linux is not, because no Linux machine is in use here.
Why: the owner's standing rule asks for all three, and the machines at hand are those two.
Cost to undo: a Linux test run could find real gaps, so a Linux claim stays unproven until one happens.
