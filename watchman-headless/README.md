# Watchman Headless CLI (Linux / macOS / Windows)

Single pure-Rust headless CLI (`watchman`) that runs the full Watchman stack without GTK/WebKit/GUI dependencies — for everyday headless Linux servers, SSH workflows, Python automation, CI, and benchmarks.

## Commands

```bash
# Check Watchman + all connectors (inmem, insi, incode, inagent, inbrowse) & harnesses
watchman status
watchman status --json

# Run any task end-to-end with Watchman (inmem + insi + auditor + activity heartbeat)
watchman run --prompt "Fix failing tests and verify build" --workdir . --model google/gemini-4-hydrogen

# Isolated per-run ephemeral inmem (for CI / containers)
watchman run --prompt-file task.txt --workdir /app --ephemeral-inmem --json

# Direct access to every Watchman connector in headless mode
watchman serve                          # Start persistent inmem daemon
watchman memory <args...>               # inmem CLI (recall, context, config, ...)
watchman code <args...>                 # incode CLI (index, search, config, ...)
watchman inspect <args...>              # insi CLI (check, audit, config, ...)
watchman agent <args...>                # inagent CLI (status, config, ...)
watchman browse <args...>               # inbrowse headless browser CLI
watchman config [module] <args...>      # Configure inmem (default) or incode|insi|inagent
```

## Python Client

Use [`../python/watchman_client.py`](../python/watchman_client.py) with zero third-party dependencies:

```python
from watchman_client import WatchmanClient

wm = WatchmanClient()
print(wm.status())

result = wm.run(
    "Audit and fix the build",
    workdir="/path/to/repo",
    model="google/gemini-4-hydrogen",
    auditor_model="google/gemini-4-carbon",
)
print(result.exit_code, result.audit_verdict)
```

## Build

```bash
cd watchman-headless
cargo test
cargo build --release
```
