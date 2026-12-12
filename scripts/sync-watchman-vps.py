#!/usr/bin/env python3
# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

"""Sync the latest complete Watchman release into versioned incord.ai folders.

Polls the public GitHub Releases API for incordai/Watchman, waits until all
six desktop installers (Windows .exe, macOS arm64/x64 .dmg, Linux .deb,
.AppImage, .rpm) are attached, downloads and verifies them into a staging
folder, publishes /opt/incord/web/dl/watchman/<version>/ atomically, and
updates desktop-version.json, latest.json, and convenience symlinks.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

try:
    import fcntl
except ImportError:  # Windows test hosts lack POSIX fcntl
    fcntl = None  # type: ignore[assignment]

DEFAULT_RELEASE_API = "https://api.github.com/repos/incordai/Watchman/releases/latest"
DEFAULT_DEST = "/opt/incord/web/dl/watchman"
DEFAULT_BASE_URL = "https://incord.ai/dl/watchman"
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")

ASSET_SPECS: tuple[dict[str, Any], ...] = (
    {
        "key": "windows",
        "filename": "Watchman_{version}_x64-setup.exe",
        "symlink": "Watchman_x64-setup.exe",
        "match": lambda n: n.lower().endswith("setup.exe") and not n.endswith(".sig"),
    },
    {
        "key": "mac_arm64",
        "filename": "Watchman_{version}_aarch64.dmg",
        "symlink": "Watchman_aarch64.dmg",
        "match": lambda n: bool(re.search(r"(aarch64|arm64)\.dmg$", n, re.I)),
    },
    {
        "key": "mac_x64",
        "filename": "Watchman_{version}_x64.dmg",
        "symlink": "Watchman_x64.dmg",
        "match": lambda n: bool(re.search(r"(x64|x86_64)\.dmg$", n, re.I)),
    },
    {
        "key": "linux_deb",
        "filename": "Watchman_{version}_amd64.deb",
        "symlink": "Watchman_amd64.deb",
        "match": lambda n: n.lower().endswith(".deb"),
    },
    {
        "key": "linux_appimage",
        "filename": "Watchman_{version}_amd64.AppImage",
        "symlink": "Watchman_amd64.AppImage",
        "match": lambda n: n.lower().endswith(".appimage"),
    },
    {
        "key": "linux_rpm",
        "filename": "Watchman-{version}-1.x86_64.rpm",
        "symlink": "Watchman_x86_64.rpm",
        "match": lambda n: n.lower().endswith(".rpm"),
    },
)

OPTIONAL_ASSET_SPECS: tuple[dict[str, Any], ...] = (
    {
        "key": "windows_msi",
        "filename": "Watchman_{version}_x64_en-US.msi",
        "symlink": "Watchman_x64.msi",
        "match": lambda n: n.lower().endswith(".msi") and not n.endswith(".sig"),
    },
)

UPDATER_SPECS: tuple[dict[str, Any], ...] = (
    {
        "platform": "windows-x86_64",
        "url_filename": "Watchman_{version}_x64-setup.exe",
        "sig_filename": "Watchman_{version}_x64-setup.exe.sig",
        "match_tar": None,
        "match_sig": lambda n: n.lower().endswith("setup.exe.sig"),
    },
    {
        "platform": "darwin-aarch64",
        "url_filename": "Watchman_{version}_aarch64.app.tar.gz",
        "sig_filename": "Watchman_{version}_aarch64.app.tar.gz.sig",
        "match_tar": lambda n: (
            n == "Watchman.app.tar.gz"
            or bool(re.search(r"(aarch64|arm64).*\.app\.tar\.gz$", n, re.I))
        ),
        "match_sig": lambda n: (
            n == "Watchman.app.tar.gz.sig"
            or bool(re.search(r"(aarch64|arm64).*\.app\.tar\.gz\.sig$", n, re.I))
        ),
    },
    {
        "platform": "darwin-x86_64",
        "url_filename": "Watchman_{version}_x64.app.tar.gz",
        "sig_filename": "Watchman_{version}_x64.app.tar.gz.sig",
        "match_tar": lambda n: (
            n == "Watchman_x64.app.tar.gz"
            or bool(re.search(r"(x64|x86_64).*\.app\.tar\.gz$", n, re.I))
        ),
        "match_sig": lambda n: (
            n == "Watchman_x64.app.tar.gz.sig"
            or bool(re.search(r"(x64|x86_64).*\.app\.tar\.gz\.sig$", n, re.I))
        ),
    },
)


def normalize_version(tag: str) -> str | None:
    """Strip a leading v from a release tag and validate semver shape."""
    clean = tag.strip().lstrip("vV")
    return clean if SEMVER_RE.match(clean) else None


def find_asset(assets: list[dict[str, Any]], matcher: Any) -> dict[str, Any] | None:
    """Return the first GitHub asset whose name matches the predicate."""
    for asset in assets:
        name = asset.get("name")
        url = asset.get("browser_download_url")
        if isinstance(name, str) and isinstance(url, str) and url.startswith(("https://", "http://")) and matcher(name):
            return asset
    return None


def http_get_json(url: str, token: str | None) -> Any:
    """Fetch JSON over HTTP/HTTPS with GitHub API headers."""
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "incord-watchman-vps-sync"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def download_asset(asset: dict[str, Any], target: Path, token: str | None) -> str:
    """Stream an asset to disk, validate size/sha256 when provided, and return hex SHA-256."""
    url = str(asset["browser_download_url"])
    headers = {"User-Agent": "incord-watchman-vps-sync"}
    if token and "api.github.com" in url:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    digest = hashlib.sha256()
    written = 0
    tmp = target.with_suffix(target.suffix + ".part")
    with urllib.request.urlopen(req, timeout=300) as resp, tmp.open("wb") as fh:
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            fh.write(chunk)
            digest.update(chunk)
            written += len(chunk)
    expected_size = asset.get("size")
    if isinstance(expected_size, int) and expected_size > 0 and written != expected_size:
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"size mismatch for {target.name}: got {written}, expected {expected_size}")
    expected_digest = asset.get("digest")
    actual_hex = digest.hexdigest()
    if isinstance(expected_digest, str) and expected_digest.startswith("sha256:"):
        want_hex = expected_digest.split(":", 1)[1].strip().lower()
        if actual_hex != want_hex:
            tmp.unlink(missing_ok=True)
            raise RuntimeError(f"sha256 mismatch for {target.name}: got {actual_hex}, expected {want_hex}")
    os.replace(tmp, target)
    return actual_hex


def atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    """Write formatted JSON atomically using a temporary file."""
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def update_symlink(link_path: Path, target_rel: str) -> None:
    """Create or atomically replace a POSIX symlink where supported."""
    if os.name == "nt":
        return
    tmp = link_path.with_name(f".{link_path.name}.symtmp")
    tmp.unlink(missing_ok=True)
    os.symlink(target_rel, tmp)
    os.replace(tmp, link_path)


def extract_notes(raw_body: Any, version: str) -> str:
    """Return release notes text with clean LF line endings."""
    if isinstance(raw_body, str) and raw_body.strip():
        return raw_body.replace("\r\n", "\n").strip()
    return f"Watchman {version}"


def sync_release(api_url: str, dest_dir: Path, base_url: str, token: str | None) -> str:
    """Fetch the latest complete release and update dest_dir atomically."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    base_url = base_url.rstrip("/")

    rel = http_get_json(api_url, token)
    if not isinstance(rel, dict) or rel.get("draft") or rel.get("prerelease"):
        return "skipped: latest release is draft/prerelease or invalid"

    version = normalize_version(str(rel.get("tag_name") or ""))
    if not version:
        return "skipped: invalid release tag"

    assets = rel.get("assets")
    if not isinstance(assets, list) or not assets:
        return f"skipped: {version} has no assets"

    resolved_installers: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
    for spec in ASSET_SPECS:
        matched = find_asset(assets, spec["match"])
        if not matched:
            return f"waiting: {version} missing {spec['key']} asset"
        resolved_installers[spec["key"]] = (spec, matched)

    resolved_optional: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
    for spec in OPTIONAL_ASSET_SPECS:
        matched = find_asset(assets, spec["match"])
        if matched:
            resolved_optional[spec["key"]] = (spec, matched)

    any_updater = any(
        find_asset(assets, uspec["match_sig"]) or (uspec["match_tar"] and find_asset(assets, uspec["match_tar"]))
        for uspec in UPDATER_SPECS
    )
    resolved_updater: list[tuple[dict[str, Any], dict[str, Any] | None, dict[str, Any]]] = []
    for uspec in UPDATER_SPECS:
        sig_asset = find_asset(assets, uspec["match_sig"])
        tar_asset = find_asset(assets, uspec["match_tar"]) if uspec["match_tar"] else None
        if sig_asset and (uspec["match_tar"] is None or tar_asset):
            resolved_updater.append((uspec, tar_asset, sig_asset))
        elif any_updater:
            return f"waiting: {version} missing {uspec['platform']} updater asset"

    stamp = {
        "version": version,
        "assets": sorted(
            [
                f"{spec['key']}:{asset.get('id')}:{asset.get('updated_at')}:{asset.get('size')}"
                for spec, asset in resolved_installers.values()
            ]
            + [
                f"opt:{spec['key']}:{asset.get('id')}:{asset.get('updated_at')}:{asset.get('size')}"
                for spec, asset in resolved_optional.values()
            ]
            + [
                f"upd:{us['platform']}:{(tar or {}).get('id')}:{sig.get('id')}:{sig.get('updated_at')}"
                for us, tar, sig in resolved_updater
            ]
        ),
    }

    ver_dir = dest_dir / version
    stamp_path = ver_dir / ".sync-meta.json"
    if stamp_path.exists():
        try:
            existing = json.loads(stamp_path.read_text(encoding="utf-8"))
            manifests_ok = (dest_dir / "desktop-version.json").exists() and (
                len(resolved_updater) < len(UPDATER_SPECS) or (dest_dir / "latest.json").exists()
            )
            if existing == stamp and manifests_ok:
                return f"up-to-date: {version}"
        except (OSError, json.JSONDecodeError):
            pass

    staging = dest_dir / f".staging-{version}"
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True, exist_ok=True)
    try:
        checksum_lines: list[str] = []
        downloaded_names: set[str] = set()
        installers_urls: dict[str, str] = {}

        for key, (spec, asset) in [*resolved_installers.items(), *resolved_optional.items()]:
            filename = spec["filename"].format(version=version)
            hex_digest = download_asset(asset, staging / filename, token)
            checksum_lines.append(f"{hex_digest}  {filename}")
            downloaded_names.add(filename)
            installers_urls[key] = f"{base_url}/{version}/{filename}"

        platforms_feed: dict[str, dict[str, str]] = {}
        for uspec, tar_asset, sig_asset in resolved_updater:
            sig_name = uspec["sig_filename"].format(version=version)
            download_asset(sig_asset, staging / sig_name, token)
            sig_text = (staging / sig_name).read_text(encoding="utf-8").strip()
            url_name = uspec["url_filename"].format(version=version)
            if tar_asset and url_name not in downloaded_names:
                hex_digest = download_asset(tar_asset, staging / url_name, token)
                checksum_lines.append(f"{hex_digest}  {url_name}")
                downloaded_names.add(url_name)
            platforms_feed[uspec["platform"]] = {
                "signature": sig_text,
                "url": f"{base_url}/{version}/{url_name}",
            }

        (staging / "SHA256SUMS.txt").write_text("\n".join(checksum_lines) + "\n", encoding="utf-8")

        notes = extract_notes(rel.get("body"), version)
        pub_date = str(rel.get("published_at") or rel.get("created_at") or "")
        ver_base = f"{base_url}/{version}"
        manifest = {
            "version": version,
            "notes": notes,
            "pub_date": pub_date,
            "base_url": ver_base,
            "url": installers_urls["windows"],
            "installers": installers_urls,
        }
        (staging / "desktop-version.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        (staging / ".sync-meta.json").write_text(json.dumps(stamp, indent=2) + "\n", encoding="utf-8")

        if ver_dir.exists():
            shutil.rmtree(ver_dir)
        os.replace(staging, ver_dir)

        if len(platforms_feed) == len(UPDATER_SPECS):
            atomic_write_json(
                dest_dir / "latest.json",
                {
                    "version": version,
                    "notes": notes,
                    "pub_date": pub_date,
                    "platforms": platforms_feed,
                },
            )
        atomic_write_json(dest_dir / "desktop-version.json", manifest)

        update_symlink(dest_dir / "latest", version)
        for spec, _ in [*resolved_installers.values(), *resolved_optional.values()]:
            update_symlink(dest_dir / spec["symlink"], f"{version}/{spec['filename'].format(version=version)}")
        for spec in OPTIONAL_ASSET_SPECS:
            if spec["key"] not in resolved_optional:
                symlink_path = dest_dir / spec["symlink"]
                if symlink_path.is_symlink() or symlink_path.exists():
                    symlink_path.unlink(missing_ok=True)

        return f"synced: {version} ({len(downloaded_names)} files)"
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def main() -> int:
    """CLI entry point with single-instance file locking."""
    parser = argparse.ArgumentParser(description="Pull latest Watchman installers into local version folders.")
    parser.add_argument("--api-url", default=os.environ.get("WATCHMAN_RELEASE_API", DEFAULT_RELEASE_API))
    parser.add_argument("--dest", default=os.environ.get("VPS_DL_DIR", DEFAULT_DEST))
    parser.add_argument("--base-url", default=os.environ.get("WATCHMAN_DL_BASE_URL", DEFAULT_BASE_URL))
    args = parser.parse_args()

    dest_dir = Path(args.dest)
    dest_dir.mkdir(parents=True, exist_ok=True)
    lock_path = dest_dir / ".sync.lock"
    token = (os.environ.get("GITHUB_TOKEN") or "").strip() or None

    with lock_path.open("w", encoding="utf-8") as lock_fh:
        if fcntl is not None:
            fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX)
        try:
            status = sync_release(args.api_url, dest_dir, args.base_url, token)
            print(status)
            return 0
        except (urllib.error.URLError, TimeoutError, OSError, RuntimeError) as exc:
            print(f"error: failed syncing release: {exc}", file=sys.stderr)
            return 1


if __name__ == "__main__":
    raise SystemExit(main())
