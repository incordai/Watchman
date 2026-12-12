#!/usr/bin/env python3
# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

"""Receive HMAC-signed GitHub release webhooks and trigger VPS release sync.

Listens on 127.0.0.1 behind Caddy (/ _hook/watchman-release), validates
X-Hub-Signature-256 against the configured webhook secret, and spawns a
single background sync worker (without blocking GitHub's HTTP timeout).
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

MAX_BODY_BYTES = 1024 * 1024
TRIGGER_ACTIONS = frozenset({"published", "released", "edited"})


def verify_github_signature(secret: bytes, payload: bytes, header_value: str | None) -> bool:
    """Return True when X-Hub-Signature-256 matches the HMAC-SHA256 of payload."""
    if not secret or not header_value or not header_value.startswith("sha256="):
        return False
    expected = "sha256=" + hmac.new(secret, payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header_value.strip())


def should_trigger_release(event: str | None, data: dict[str, Any]) -> tuple[bool, str]:
    """Decide whether a verified GitHub webhook payload represents a live release update."""
    if event != "release":
        return False, f"ignored event: {event or 'unknown'}"
    action = str(data.get("action") or "")
    if action not in TRIGGER_ACTIONS:
        return False, f"ignored action: {action or 'unknown'}"
    release = data.get("release")
    if not isinstance(release, dict):
        return False, "missing release object"
    if release.get("draft") or release.get("prerelease"):
        return False, "ignored draft or prerelease"
    tag = str(release.get("tag_name") or "")
    return True, tag or "unknown"


def make_handler(secret: bytes, route_path: str, trigger_cmd: list[str], lock: threading.Lock):
    """Build a request handler bound to the shared secret and trigger command."""

    def schedule_trigger() -> None:
        with lock:
            if state["running"]:
                state["pending"] = True
                return
            state["running"] = True

        def worker() -> None:
            while True:
                subprocess.run(trigger_cmd, check=False)
                with lock:
                    if state["pending"]:
                        state["pending"] = False
                        continue
                    state["running"] = False
                    return

        threading.Thread(target=worker, daemon=True).start()

    state = {"running": False, "pending": False}

    class WebhookHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            sys.stderr.write(f"[watchman-webhook] {fmt % args}\n")

        def send_json(self, code: int, body: dict[str, Any]) -> None:
            raw = (json.dumps(body) + "\n").encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            self.send_json(405, {"ok": False, "error": "method not allowed"})

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0]
            if path != route_path:
                self.send_json(404, {"ok": False, "error": "not found"})
                return

            try:
                length = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                self.send_json(400, {"ok": False, "error": "invalid content-length"})
                return
            if length <= 0 or length > MAX_BODY_BYTES:
                self.send_json(413, {"ok": False, "error": "invalid payload size"})
                return

            payload = self.rfile.read(length)
            sig = self.headers.get("X-Hub-Signature-256")
            if not verify_github_signature(secret, payload, sig):
                self.send_json(403, {"ok": False, "error": "invalid signature"})
                return

            event = self.headers.get("X-GitHub-Event")
            if event == "ping":
                self.send_json(200, {"ok": True, "pong": True})
                return

            try:
                data = json.loads(payload.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self.send_json(400, {"ok": False, "error": "invalid json"})
                return
            if not isinstance(data, dict):
                self.send_json(400, {"ok": False, "error": "invalid payload"})
                return

            trigger, detail = should_trigger_release(event, data)
            if not trigger:
                self.send_json(200, {"ok": True, "ignored": True, "reason": detail})
                return

            schedule_trigger()
            self.send_json(202, {"ok": True, "triggered": True, "tag": detail})

    return WebhookHandler


def main() -> int:
    """Run the localhost GitHub webhook receiver."""
    parser = argparse.ArgumentParser(description="Receive GitHub release webhooks for Watchman.")
    parser.add_argument("--host", default=os.environ.get("WATCHMAN_WEBHOOK_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("WATCHMAN_WEBHOOK_PORT", "9199")))
    parser.add_argument("--path", default=os.environ.get("WATCHMAN_WEBHOOK_PATH", "/_hook/watchman-release"))
    parser.add_argument("--secret-file", default=os.environ.get("WATCHMAN_WEBHOOK_SECRET_FILE", "/etc/incord/watchman-webhook.secret"))
    parser.add_argument(
        "--trigger-cmd",
        nargs="+",
        default=["/usr/bin/systemctl", "start", "watchman-dl-sync.service"],
    )
    args = parser.parse_args()

    secret_path = Path(args.secret_file)
    secret = secret_path.read_text(encoding="utf-8").strip().encode("utf-8")
    if not secret:
        print(f"error: empty secret file: {secret_path}", file=sys.stderr)
        return 1

    server = ThreadingHTTPServer(
        (args.host, args.port),
        make_handler(secret, args.path, args.trigger_cmd, threading.Lock()),
    )
    bound_port = server.server_address[1]
    print(f"listening on http://{args.host}:{bound_port}{args.path}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
