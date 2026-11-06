# Watchman Verification

## Index
- checks: the commands that must pass
- real tests: what counts as proof
- break checks: how a test is shown to mean something
- machines: where it has to pass

## checks
`npm run check` runs Vitest, `tsc --noEmit`, `cargo fmt`, `cargo clippy` and `cargo test`, the same as CI. `npm run check:web` and `npm run check:rust` run each half. After a turn with changes, the engine also runs lint and tests itself and reports at the next prompt.

## real tests
Run the thing for real: real folders, real tools, real transcripts, the real app. A green suite shows nothing else broke, and says little about the change. A check that a file arrived proves it arrived. No mock tests where a real run is possible.

## break checks
A new test must be seen to fail for the right reason. Never change a test to pass after seeing the result; if the spec changed, say so plainly.

## machines
Windows and the owner's 8 GB M1 Mac, each on a clean reinstall. The Mac is reached over SSH, and a reinstall there closes Watchman, so the owner is told first. Anything not run on a machine is reported as not run there.
