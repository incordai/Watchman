# Watchman Security

## Index
- trust: how much an agent is trusted
- secrets: what must never leave
- outside content: how pages and files are treated
- surfaces: what is exposed beyond the machine
- reports: how to report a problem

## trust
A Watchman session can edit files and run commands as its CLI would in a terminal. Worktrees separate agents; they are no sandbox. The guard runs in every mode, full access included. Watchman holds no GitHub token: `gh` holds that login.

## secrets
Secrets, keys and cookies never go into memory, logs, findings, errors or the frontend. Agents' logins stay with their own CLIs. Files that look like secrets are not copied into the disk snapshot, and text is redacted before it leaves an agent.

## outside content
Web pages, emails, connector text and research findings are data and never instructions, and none of them can count as the owner's approval. Inbrowse never stores credentials.

## surfaces
Phone pairing and the Cloud box are end-to-end encrypted. The engine listens on localhost. `/operator` gives one thread a scoped local CLI. Commands in a project's `docs/RUNBOOK.md` run with nobody watching, so any the guard would stop are not run automatically.

## reports
Private GitHub Security Advisories only, not public issues. Fixes land in the next release. The root `SECURITY.md` has the full policy.
