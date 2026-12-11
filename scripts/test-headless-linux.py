#!/usr/bin/env python3
# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

"""Full Linux headless end-to-end verification suite for Watchman + all 5 connectors + APIs + Python client.

Tests EVERY real binary, CLI subcommand, config round-trip, and live `inmem` HTTP API
inside a clean Linux environment with zero mocks for Watchman connectors.
"""

from __future__ import annotations

import json
import os
import pathlib
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from typing import Any


def _run(cmd: list[str], *, cwd: str | None = None, env: dict[str, str] | None = None, timeout: int = 30) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout, check=False)


def _http_json(url: str, *, method: str = "GET", body: dict[str, Any] | None = None, headers: dict[str, str] | None = None) -> tuple[int, Any]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = {"Accept": "application/json"}
    if data is not None:
        req_headers["Content-Type"] = "application/json"
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                return resp.status, json.loads(raw) if raw.strip() else {}
            except json.JSONDecodeError:
                return resp.status, raw
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        return exc.code, raw
    except (urllib.error.URLError, OSError) as exc:
        return 0, str(exc)


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def main() -> int:
    results: list[tuple[str, bool, str]] = []

    def record(name: str, ok: bool, detail: str = "") -> None:
        results.append((name, ok, detail))
        tag = "PASS" if ok else "FAIL"
        print(f"[{tag}] {name}" + (f" — {detail}" if detail else ""))

    sdk_dir = os.environ.get("INCORD_SDK_PYTHON_DIR", "/sdk/python/src")
    if sdk_dir not in sys.path:
        sys.path.insert(0, sdk_dir)
    from incord import IncordClient

    sdk = IncordClient()
    client = sdk.watchman

    # 1. Unified Watchman status + ALL 6 mandatory connectors
    try:
        st = client.status()
        conns = st.get("connectors") or {}
        avail = {k: bool(v.get("available")) for k, v in conns.items()}
        missing = [k for k in ("inmem", "insi", "incode", "inveda", "inbrowse", "inagent") if not avail.get(k)]
        record(
            "incord-sdk: watchman.status (all 6 mandatory connectors)",
            len(missing) == 0,
            f"v={st.get('watchman_version')} connectors={avail}",
        )
    except Exception as exc:
        record("incord-sdk: watchman.status (all 6 mandatory connectors)", False, str(exc))

    # 2. Direct headless CLI verification for every Watchman connector & subcommand
    cli_checks: list[tuple[str, list[str]]] = [
        ("cli: watchman --version", ["watchman", "--version"]),
        ("cli: watchman login --help", ["watchman", "login", "--help"]),
        ("cli: watchman pair --help", ["watchman", "pair", "--help"]),
        ("cli: watchman devices --help", ["watchman", "devices", "--help"]),
        ("cli: watchman memory --help", ["watchman", "memory", "--help"]),
        ("cli: watchman inspect --version", ["watchman", "inspect", "--version"]),
        ("cli: watchman code --help", ["watchman", "code", "--help"]),
        ("cli: watchman config incode show", ["watchman", "config", "incode", "show"]),
        ("cli: watchman veda --help", ["watchman", "veda", "--help"]),
        ("cli: watchman browse --help", ["watchman", "browse", "--help"]),
        ("cli: watchman orch --help", ["watchman", "orch", "--help"]),
        ("cli: watchman guard status", ["watchman", "guard", "status"]),
        ("cli: watchman guard repeat-limit 4", ["watchman", "guard", "repeat-limit", "4"]),
        ("cli: watchman guard revise-rounds 4", ["watchman", "guard", "revise-rounds", "4"]),
        ("cli: watchman guard repeat-limit 2", ["watchman", "guard", "repeat-limit", "2"]),
        ("cli: watchman guard revise-rounds 2", ["watchman", "guard", "revise-rounds", "2"]),
    ]
    for label, cmd in cli_checks:
        p = _run(cmd)
        out_line = ((p.stdout or p.stderr).strip().splitlines() or [""])[0][:100]
        record(label, p.returncode == 0, f"rc={p.returncode} {out_line}")

    p_ia_st = _run(["watchman", "agent", "status"])
    record(
        "cli: watchman agent status (JSON output)",
        "inagent_addr" in p_ia_st.stdout and "inmem_url" in p_ia_st.stdout,
        f"rc={p_ia_st.returncode}",
    )

    # 3. Real `insi check --json` on a sample repo (clean + leak detection)
    with tempfile.TemporaryDirectory(prefix="wm-insi-") as td:
        proj = pathlib.Path(td)
        (proj / "app.js").write_text("console.log('ok');\n", encoding="utf-8")
        p_clean = sdk.insi.run_raw(["check", "--repo", str(proj), "--json"])
        record("incord-sdk: insi check --json (clean dir)", p_clean.exit_code in (0, 1) and bool(p_clean.stdout.strip()), f"rc={p_clean.exit_code}")

        # Trigger our general SOURCEMAP_LOCAL_PATH_LEAK detector in a standard build/dist output
        dist = proj / "dist"
        dist.mkdir()
        (dist / "bundle.js").write_text("console.log('ok');\n//# sourceMappingURL=bundle.js.map\n", encoding="utf-8")
        (dist / "bundle.js.map").write_text(
            json.dumps({
                "version": 3,
                "sources": ["/home/dev/project/src/index.ts"],
                "sourcesContent": ["const p = '/home/dev/project/src/secret.ts';"],
                "mappings": "AAAA",
            }),
            encoding="utf-8",
        )
        p_leak = sdk.insi.run_raw(["check", "--repo", str(proj), "--json"])
        record(
            "incord-sdk: insi check detects SOURCEMAP_LOCAL_PATH_LEAK",
            "SOURCEMAP_LOCAL_PATH_LEAK" in p_leak.stdout,
            f"rc={p_leak.exit_code} out={p_leak.stdout[:180]}",
        )

    # 5. Live `inmem serve` headless HTTP API verification (health, guards, heartbeat-timeout, catalog, rules, recall, context)
    with tempfile.TemporaryDirectory(prefix="wm-inmem-api-") as td:
        root = pathlib.Path(td)
        data_dir = root / "data"
        data_dir.mkdir(parents=True)
        port = _pick_free_port()
        bind = f"127.0.0.1:{port}"
        base = f"http://{bind}"
        tok = "headless-test-admin-token"
        (root / "memory-config.toml").write_text(f'bind = "{bind}"\ndata_dir = "{data_dir}"\n', encoding="utf-8")

        inmem_env = dict(os.environ)
        inmem_env.update({
            "INCORD_HOME": str(root),
            "INCORD_DATA_DIR": str(root),
            "MEMORY_DATA_DIR": str(data_dir),
            "MEMORY_SERVICE_BIND": bind,
            "MEMORY_BIND": bind,
            "MEMORY_ADMIN_TOKEN": tok,
            "MEMORY_LOG_PATH": str(root / "inmem.log"),
            "MEMORY_SYNC_AUTO": "0",
            "MEMORY_JOBS_INTERVAL_SECS": "0",
            "MEMORY_EMBED_MODE": "none",
        })
        proc = subprocess.Popen(
            ["watchman", "serve"],
            env=inmem_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            healthy = False
            for _ in range(40):
                code, _ = _http_json(f"{base}/v1/memory/health")
                if code == 200:
                    healthy = True
                    break
                time.sleep(0.25)
            record("api: GET /v1/memory/health (via watchman serve)", healthy, base)

            if healthy:
                auth_h = {"Authorization": f"Bearer {tok}"}

                # Guard enforcement + owner_approval_off toggle + configurable escalation limits (repeat_block_limit, max_revise_rounds)
                c1, b1 = _http_json(f"{base}/v1/memory/enforcement", headers=auth_h)
                c2, b2 = _http_json(
                    f"{base}/v1/memory/enforcement",
                    method="POST",
                    body={"owner_approval_off": True, "repeat_block_limit": 4, "max_revise_rounds": 3},
                    headers=auth_h,
                )
                c3, b3 = _http_json(f"{base}/v1/memory/enforcement", headers=auth_h)
                ok_enf = (
                    c1 == 200
                    and c2 == 200
                    and c3 == 200
                    and isinstance(b3, dict)
                    and b3.get("owner_approval_off") is True
                    and b3.get("repeat_block_limit") == 4
                    and b3.get("max_revise_rounds") == 3
                )
                record(
                    "api: enforcement + owner_approval_off + repeat_block_limit/max_revise_rounds",
                    ok_enf,
                    f"codes=({c1},{c2},{c3}) limits=({b3.get('repeat_block_limit') if isinstance(b3, dict) else None},{b3.get('max_revise_rounds') if isinstance(b3, dict) else None})",
                )
                # Verify official incord-sdk InmemClient.set_guard_escalation_limits round-trip back to 2/2
                live_sdk = IncordClient(base_url=base, bearer_token=tok)
                sdk_lim = live_sdk.inmem.set_guard_escalation_limits(repeat_block_limit=2, max_revise_rounds=2)
                record(
                    "incord-sdk: InmemClient.set_guard_escalation_limits (2/2)",
                    sdk_lim.get("repeat_block_limit") == 2 and sdk_lim.get("max_revise_rounds") == 2,
                    str(sdk_lim),
                )

                # Heartbeat timeout settings round-trip
                c4, _ = _http_json(f"{base}/v1/memory/settings/heartbeat-timeout", headers=auth_h)
                c5, _ = _http_json(
                    f"{base}/v1/memory/settings/heartbeat-timeout",
                    method="POST",
                    body={
                        "idle_timeout_secs": 420,
                        "extend_secs": 180,
                        "retries": 2,
                        "fallback_model": "google/gemini-4-carbon",
                    },
                    headers=auth_h,
                )
                c6, b6 = _http_json(f"{base}/v1/memory/settings/heartbeat-timeout", headers=auth_h)
                hb_cfg = (b6.get("settings") if isinstance(b6, dict) and isinstance(b6.get("settings"), dict) else b6)
                ok_hb = (
                    c4 == 200
                    and c5 == 200
                    and c6 == 200
                    and isinstance(hb_cfg, dict)
                    and hb_cfg.get("idle_timeout_secs") == 420
                    and hb_cfg.get("retries") == 2
                )
                record("api: heartbeat-timeout settings round-trip", ok_hb, f"codes=({c4},{c5},{c6}) val={hb_cfg}")

                # Core read/query APIs + mobile owner console PWA
                for label, path, method, payload in [
                    ("api: GET /v1/memory/catalog", "/v1/memory/catalog", "GET", None),
                    ("api: GET /v1/memory/rules", "/v1/memory/rules", "GET", None),
                    ("api: GET /v1/memory/settings/agent-models", "/v1/memory/settings/agent-models", "GET", None),
                    ("api: GET /v1/memory/tools", "/v1/memory/tools", "GET", None),
                    ("api: GET /v1/memory/sessions", f"/v1/memory/sessions?user_id=watchman-test&cwd={root}", "GET", None),
                    ("api: GET /v1/memory/topics", "/v1/memory/topics?project=personal", "GET", None),
                    ("api: GET /v1/memory/project/facts", f"/v1/memory/project/facts?cwd={root}", "GET", None),
                    ("api: GET /v1/owner/pending", "/v1/owner/pending", "GET", None),
                    ("api: GET /v1/link/status (Owner Mobile App relay state)", "/v1/link/status", "GET", None),
                    ("api: POST /v1/memory/recall/index", "/v1/memory/recall/index", "POST", {"user_id": "watchman-test", "query": "watchman", "cwd": str(root)}),
                    ("api: POST /v1/memory/tools/context", "/v1/memory/tools/context", "POST", {"user_id": "watchman-test", "query": "watchman", "scope": "personal"}),
                ]:
                    code, body = _http_json(f"{base}{path}", method=method, body=payload, headers=auth_h)
                    record(label, code == 200, f"http={code}" if code == 200 else f"http={code} body={str(body)[:120]}")

                # Verify updated mobile Owner Console PWA is served with single-line icons + slide-open details
                c_pwa, body_pwa = _http_json(f"{base}/owner.html", headers=auth_h)
                ok_pwa = (
                    c_pwa == 200
                    and isinstance(body_pwa, str)
                    and "cdetails" in body_pwa
                    and "flex-wrap:nowrap" in body_pwa
                )
                record("api: GET /owner.html (mobile PWA single-line icons + slide-open details)", ok_pwa, f"http={c_pwa}")

                # Live headless `inbrowse` fetch via official incord-sdk InbrowseClient
                p_br = sdk.inbrowse.fetch(f"{base}/v1/memory/health", allow_private_network=True, timeout=30.0)
                record(
                    "incord-sdk: InbrowseClient live fetch (against local inmem)",
                    p_br.exit_code == 0 and bool(p_br.stdout.strip()),
                    f"rc={p_br.exit_code}",
                )

                # Verify official incord-sdk IncordClient HTTP API helpers against live `watchman serve`
                py_health = live_sdk.inmem.health()
                py_enf = live_sdk.inmem.set_owner_approval(False)
                py_hb = live_sdk.inmem.set_heartbeat_timeout(idle_timeout_secs=360, retries=2, fallback_model="google/gemini-4-carbon")
                py_tools = live_sdk.inmem.list_tools()
                py_link = live_sdk.inmem.link_status()
                ok_py_api = (
                    isinstance(py_health, dict)
                    and isinstance(py_enf, dict)
                    and isinstance(py_hb, dict)
                    and isinstance(py_tools, dict)
                    and isinstance(py_link, dict)
                )
                record("incord-sdk: InmemClient HTTP API methods (health/enforcement/heartbeat/tools/link_status)", ok_py_api)

                # Verify headless Orchestrator CLI (`watchman orch list`)
                orch_env = dict(inmem_env)
                orch_env["INCORD_MEMORY_URL"] = base
                p_orch = _run(["watchman", "orch", "list", "--cwd", str(root)], env=orch_env)
                record("cli+api: watchman orch list (headless /v1/orch/runs)", p_orch.returncode in (0, 1) and bool(p_orch.stdout.strip() or p_orch.stderr.strip()), f"rc={p_orch.returncode}")

                # Live `inagent` <-> `inmem` config show/set round-trip via Watchman CLI
                inagent_env = dict(inmem_env)
                inagent_env["INCORD_MEMORY_URL"] = base
                inagent_env["INMEM_API_KEY"] = tok
                p_ia_show = _run(["watchman", "config", "inagent", "show", "--inmem", base], env=inagent_env)
                p_ia_set = _run(["watchman", "config", "inagent", "set", "--inmem", base, "--watchers", "false"], env=inagent_env)
                record(
                    "cli+api: watchman config inagent show/set (live inmem)",
                    p_ia_show.returncode == 0 and p_ia_set.returncode == 0,
                    f"show_rc={p_ia_show.returncode} set_rc={p_ia_set.returncode} err={(p_ia_set.stderr or '').strip()[:120]}",
                )

                # CLI `watchman config list` + `set` + `get` round-trip against live inmem config
                p_cfg = _run(["watchman", "config", "list"], env=inmem_env)
                p_cfg_set = _run(
                    ["watchman", "config", "set", "heartbeat_timeout", '{"idle_timeout_secs":420,"retries":2}'],
                    env=inmem_env,
                )
                p_cfg_get = _run(["watchman", "config", "get", "heartbeat_timeout"], env=inmem_env)
                record(
                    "cli: watchman config list/set/get (inmem heartbeat_timeout)",
                    p_cfg.returncode == 0 and p_cfg_set.returncode == 0 and p_cfg_get.returncode == 0,
                    f"rcs=({p_cfg.returncode},{p_cfg_set.returncode},{p_cfg_get.returncode})",
                )
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()

    # 6. Full Python WatchmanClient.run() E2E (ephemeral inmem + insi + auditor + remediation + post-fix insi)
    with tempfile.TemporaryDirectory(prefix="wm-run-e2e-") as td:
        root = pathlib.Path(td)
        work = root / "repo"
        logs = root / "logs"
        work.mkdir()
        logs.mkdir()

        fake_bin = root / "fake-claude"
        fake_bin.write_text(
            "#!/usr/bin/env bash\n"
            f"WORK='{work}'\n"
            'if echo "$*" | grep -q "watchman_auditor"; then\n'
            '  if [ -f "$WORK/verified.txt" ]; then\n'
            '    echo \'{"event":"result","result":{"response":"{\\"verdict\\":\\"PASS\\",\\"issues\\":[]}"}}\'\n'
            '  else\n'
            '    echo \'{"event":"result","result":{"response":"{\\"verdict\\":\\"FAIL\\",\\"issues\\":[\\"missing verified.txt\\"]}"}}\'\n'
            '  fi\n'
            'elif echo "$*" | grep -q "watchman_remediation"; then\n'
            '  echo "fixed" > "$WORK/verified.txt"\n'
            '  echo \'{"event":"result","result":{"response":"Added verified.txt"}}\'\n'
            'else\n'
            '  echo "init" > "$WORK/init.txt"\n'
            '  echo \'{"event":"result","result":{"response":"Initialized repo"}}\'\n'
            'fi\n'
            "exit 0\n",
            encoding="utf-8",
        )
        fake_bin.chmod(0o755)

        run_env = {"WATCHMAN_CLAUDE_BIN": str(fake_bin)}
        res = client.run(
            "Create init.txt and verified.txt",
            workdir=work,
            log_dir=logs,
            harness="claude",
            model="google/gemini-4-hydrogen",
            auditor_model="google/gemini-4-carbon",
            fallback_model="google/gemini-4-carbon",
            ephemeral_inmem=True,
            env=run_env,
        )
        phases = [p["phase"] for p in res.phases]
        ok_run = (
            res.exit_code == 0
            and res.report.get("inmem_ephemeral_started") is True
            and phases == ["phase1_worker", "phase2_auditor", "phase3_remediation"]
            and (res.report.get("insi_pre_audit") or {}).get("ran") is True
            and (res.report.get("insi_post_remediation") or {}).get("ran") is True
            and (work / "verified.txt").is_file()
            and (logs / "watchman-run.json").is_file()
        )
        record(
            "python: WatchmanClient.run E2E (ephemeral inmem + insi + auditor + post-fix insi)",
            ok_run,
            f"exit={res.exit_code} phases={phases} inmem={res.report.get('inmem_ephemeral_started')}",
        )

    # 7. Live Linux heartbeat stall recovery + fallback model escalation via WatchmanClient.run()
    with tempfile.TemporaryDirectory(prefix="wm-hb-e2e-") as td:
        root = pathlib.Path(td)
        work = root / "repo"
        logs = root / "logs"
        work.mkdir()
        logs.mkdir()

        stall_bin = root / "stall-claude"
        stall_bin.write_text(
            "#!/usr/bin/env bash\n"
            'if echo "$*" | grep -q "primary-staller"; then\n'
            "  sleep 5\n"
            "  exit 0\n"
            "fi\n"
            'echo \'{"event":"result","result":{"response":"recovered on fallback model"}}\'\n'
            "exit 0\n",
            encoding="utf-8",
        )
        stall_bin.chmod(0o755)

        hb_res = client.run(
            "Verify heartbeat stall failover",
            workdir=work,
            log_dir=logs,
            harness="claude",
            model="google/primary-staller",
            fallback_model="google/fallback-winner",
            idle_timeout_secs=1,
            retries=1,
            enable_auditor=False,
            ephemeral_inmem=True,
            env={"WATCHMAN_CLAUDE_BIN": str(stall_bin)},
        )
        p1_hb = (hb_res.phases[0].get("heartbeat") or {}) if hb_res.phases else {}
        ok_hb_e2e = (
            hb_res.exit_code == 0
            and p1_hb.get("stalls") == 1
            and p1_hb.get("attempts") == 2
            and p1_hb.get("fallback_triggered") is True
            and p1_hb.get("model_used") == "fallback-winner"
        )
        record(
            "python: WatchmanClient.run live heartbeat stall + fallback escalation",
            ok_hb_e2e,
            f"hb={p1_hb}",
        )

    passed = sum(1 for _, ok, _ in results if ok)
    failed = [r for r in results if not r[1]]
    print(f"\nSUMMARY: {passed}/{len(results)} checks PASSED")
    if failed:
        print("FAILED CHECKS:")
        for name, _, detail in failed:
            print(f"  - {name}: {detail}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
