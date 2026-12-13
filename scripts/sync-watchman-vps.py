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
import tarfile
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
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
TOOL_NAMES: tuple[str, ...] = ("inmem", "inagent", "inveda", "incode", "insi", "insbx")
TOOL_ARCHIVE_RE = re.compile(
    r"^(inmem|inagent|inveda|incode|insi|insbx)-([a-z0-9_]+-[a-z0-9_-]+)\.(tar\.gz|zip)$",
    re.I,
)
TOOL_RAW_BIN_RE = re.compile(
    r"^(inmem|inagent|inveda|incode|insi|insbx)-([a-z0-9_]+-[a-z0-9_-]+?)(\.exe)?$",
    re.I,
)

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


def sha256_file(path: Path) -> str:
    """Return lowercase hex SHA-256 of a local file."""
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def parse_tool_archive_name(name: str) -> tuple[str, str, str] | None:
    """Parse `<tool>-<target>.(tar.gz|zip)` into `(tool, target, ext)`."""
    m = TOOL_ARCHIVE_RE.match(name.strip())
    if not m:
        return None
    return (m.group(1).lower(), m.group(2), m.group(3).lower())


def derive_tools_dest(dest_dir: Path, override: str | None = None) -> Path:
    """Return the standalone tools download directory (sibling `tools/` by default)."""
    if override and override.strip():
        return Path(override.strip())
    return dest_dir.parent / "tools"


def derive_tools_base_url(base_url: str, override: str | None = None) -> str:
    """Return the public base URL for standalone core tools (sibling `/tools` by default)."""
    if override and override.strip():
        return override.strip().rstrip("/")
    clean = base_url.rstrip("/")
    parent = clean.rsplit("/", 1)[0] if "/" in clean else clean
    return f"{parent}/tools"


def publish_tools_bundle(
    tools_dest: Path,
    tools_base_url: str,
    version: str,
    pub_date: str,
    tool_files: list[tuple[str, str, Path, str]],
    merge_existing: bool = False,
) -> dict[str, dict[str, dict[str, Any]]]:
    """Publish standalone core binaries into `<tools_dest>/<tool>/<version>/` and update `manifest.json`."""
    if not tool_files:
        return {}
    tools_dest.mkdir(parents=True, exist_ok=True)
    tools_base_url = tools_base_url.rstrip("/")
    manifest_path = tools_dest / "manifest.json"
    tools_map: dict[str, dict[str, dict[str, Any]]] = {}
    if merge_existing and manifest_path.exists():
        try:
            prev = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(prev, dict) and prev.get("version") == version and isinstance(prev.get("tools"), dict):
                for tname, targets in prev["tools"].items():
                    if isinstance(tname, str) and isinstance(targets, dict):
                        tools_map[tname] = dict(targets)
        except (OSError, json.JSONDecodeError):
            pass

    for tool, target, src_path, hex_digest in tool_files:
        tool_ver_dir = tools_dest / tool / version
        tool_ver_dir.mkdir(parents=True, exist_ok=True)
        out_path = tool_ver_dir / src_path.name
        tmp = out_path.with_suffix(out_path.suffix + ".part")
        shutil.copy2(src_path, tmp)
        os.replace(tmp, out_path)
        size = out_path.stat().st_size
        update_symlink(tools_dest / tool / "latest", version)
        update_symlink(tools_dest / tool / src_path.name, f"{version}/{src_path.name}")
        tools_map.setdefault(tool, {})[target] = {
            "filename": src_path.name,
            "url": f"{tools_base_url}/{tool}/{version}/{src_path.name}",
            "latest_url": f"{tools_base_url}/{tool}/{src_path.name}",
            "sha256": hex_digest,
            "size": size,
        }

    manifest = {
        "version": version,
        "pub_date": pub_date,
        "base_url": tools_base_url,
        "tools": tools_map,
    }
    atomic_write_json(manifest_path, manifest)
    return tools_map


def package_raw_tool_binary(raw_bin: Path, tool: str, target: str, is_exe: bool, out_dir: Path) -> Path:
    """Wrap a raw compiled binary (`inmem-aarch64-apple-darwin` or `.exe`) into a `.tar.gz` or `.zip`."""
    if is_exe or "windows" in target.lower():
        archive = out_dir / f"{tool}-{target}.zip"
        with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.write(raw_bin, arcname=f"{tool}.exe")
        return archive
    archive = out_dir / f"{tool}-{target}.tar.gz"
    with tarfile.open(archive, "w:gz") as tf:
        info = tf.gettarinfo(str(raw_bin), arcname=tool)
        info.mode = 0o755
        with raw_bin.open("rb") as fh:
            tf.addfile(info, fh)
    return archive


def publish_local_dir(
    local_dir: Path,
    version_raw: str,
    dest_dir: Path,
    base_url: str,
    tools_dest: Path,
    tools_base_url: str,
) -> str:
    """Publish locally built core tool binaries and/or Watchman installers directly to the VPS without GitHub."""
    version = normalize_version(version_raw)
    if not version:
        raise RuntimeError(f"invalid semver version: {version_raw!r}")
    if not local_dir.is_dir():
        raise RuntimeError(f"local build directory not found: {local_dir}")

    pub_date = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    staging = dest_dir / f".local-stage-{version}"
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True, exist_ok=True)
    try:
        tool_entries: list[tuple[str, str, Path, str]] = []
        seen_tools: set[tuple[str, str]] = set()
        entries = sorted(p for p in local_dir.iterdir() if p.is_file())

        # Pass 1: pre-packaged archives (`<tool>-<target>.tar.gz` / `.zip`).
        for path in entries:
            parsed = parse_tool_archive_name(path.name)
            if parsed:
                tool, target, _ = parsed
                seen_tools.add((tool, target))
                tool_entries.append((tool, target, path, sha256_file(path)))

        # Pass 2: raw compiled binaries (`<tool>-<target>[.exe]`), auto-packed for download.
        for path in entries:
            if parse_tool_archive_name(path.name):
                continue
            m = TOOL_RAW_BIN_RE.match(path.name)
            if not m:
                continue
            tool, target, exe_ext = m.group(1).lower(), m.group(2), bool(m.group(3))
            if (tool, target) in seen_tools:
                continue
            packed = package_raw_tool_binary(path, tool, target, exe_ext, staging)
            seen_tools.add((tool, target))
            tool_entries.append((tool, target, packed, sha256_file(packed)))

        tools_map = publish_tools_bundle(
            tools_dest,
            tools_base_url,
            version,
            pub_date,
            tool_entries,
            merge_existing=True,
        )

        # Optional Watchman desktop installers found in local_dir.
        installer_count = 0
        ver_dir = dest_dir / version
        all_specs = [*ASSET_SPECS, *OPTIONAL_ASSET_SPECS]
        matched_installers: list[tuple[dict[str, Any], Path]] = []
        for spec in all_specs:
            for path in entries:
                if spec["match"](path.name):
                    matched_installers.append((spec, path))
                    break

        if matched_installers:
            ver_dir.mkdir(parents=True, exist_ok=True)
            existing_manifest: dict[str, Any] = {}
            manifest_file = dest_dir / "desktop-version.json"
            if manifest_file.exists():
                try:
                    prev = json.loads(manifest_file.read_text(encoding="utf-8"))
                    if isinstance(prev, dict) and prev.get("version") == version:
                        existing_manifest = prev
                except (OSError, json.JSONDecodeError):
                    pass
            installers_urls: dict[str, str] = dict(existing_manifest.get("installers") or {})
            base_clean = base_url.rstrip("/")
            for spec, src_path in matched_installers:
                filename = spec["filename"].format(version=version)
                target_file = ver_dir / filename
                tmp = target_file.with_suffix(target_file.suffix + ".part")
                shutil.copy2(src_path, tmp)
                os.replace(tmp, target_file)
                installers_urls[spec["key"]] = f"{base_clean}/{version}/{filename}"
                update_symlink(dest_dir / spec["symlink"], f"{version}/{filename}")
                installer_count += 1
            update_symlink(dest_dir / "latest", version)
            sums = [
                f"{sha256_file(p)}  {p.name}"
                for p in sorted(ver_dir.iterdir())
                if p.is_file() and p.name not in {"SHA256SUMS.txt", "desktop-version.json", ".sync-meta.json"}
            ]
            (ver_dir / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n", encoding="utf-8")
            manifest = {
                "version": version,
                "notes": existing_manifest.get("notes") or f"Watchman {version}",
                "pub_date": pub_date,
                "base_url": f"{base_clean}/{version}",
                "url": installers_urls.get("windows") or next(iter(installers_urls.values()), ""),
                "installers": installers_urls,
                **({"tools": tools_map} if tools_map else {}),
            }
            atomic_write_json(ver_dir / "desktop-version.json", manifest)
            atomic_write_json(manifest_file, manifest)

        if not tool_entries and not matched_installers:
            return f"skipped: no tool binaries or Watchman installers found in {local_dir}"
        return f"published-local: {version} ({len(tool_entries)} tools, {installer_count} installers)"
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def sync_release(
    api_url: str,
    dest_dir: Path,
    base_url: str,
    token: str | None,
    tools_dest: Path | None = None,
    tools_base_url: str | None = None,
) -> str:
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

    resolved_tools: list[tuple[str, str, dict[str, Any]]] = []
    seen_tool_keys: set[tuple[str, str]] = set()
    for asset in assets:
        name = asset.get("name")
        url = asset.get("browser_download_url")
        if not (isinstance(name, str) and isinstance(url, str) and url.startswith(("https://", "http://"))):
            continue
        parsed = parse_tool_archive_name(name)
        if parsed and (parsed[0], parsed[1]) not in seen_tool_keys:
            seen_tool_keys.add((parsed[0], parsed[1]))
            resolved_tools.append((parsed[0], parsed[1], asset))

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
            + [
                f"tool:{tool}:{target}:{asset.get('id')}:{asset.get('updated_at')}:{asset.get('size')}"
                for tool, target, asset in resolved_tools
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

        tools_stage = staging / "tools"
        downloaded_tools: list[tuple[str, str, Path, str]] = []
        if resolved_tools:
            tools_stage.mkdir(parents=True, exist_ok=True)
            for tool, target, asset in resolved_tools:
                filename = str(asset["name"])
                out_path = tools_stage / filename
                hex_digest = download_asset(asset, out_path, token)
                checksum_lines.append(f"{hex_digest}  tools/{filename}")
                downloaded_names.add(f"tools/{filename}")
                downloaded_tools.append((tool, target, out_path, hex_digest))

        (staging / "SHA256SUMS.txt").write_text("\n".join(checksum_lines) + "\n", encoding="utf-8")

        notes = extract_notes(rel.get("body"), version)
        pub_date = str(rel.get("published_at") or rel.get("created_at") or "")
        effective_tools_dest = tools_dest if tools_dest is not None else derive_tools_dest(dest_dir)
        effective_tools_base = derive_tools_base_url(base_url, tools_base_url)
        tools_manifest_map = publish_tools_bundle(
            effective_tools_dest,
            effective_tools_base,
            version,
            pub_date,
            downloaded_tools,
            merge_existing=False,
        )

        ver_base = f"{base_url}/{version}"
        manifest: dict[str, Any] = {
            "version": version,
            "notes": notes,
            "pub_date": pub_date,
            "base_url": ver_base,
            "url": installers_urls["windows"],
            "installers": installers_urls,
        }
        if tools_manifest_map:
            manifest["tools"] = tools_manifest_map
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
    parser = argparse.ArgumentParser(description="Pull latest Watchman installers & standalone core tools into local version folders.")
    parser.add_argument("--api-url", default=os.environ.get("WATCHMAN_RELEASE_API", DEFAULT_RELEASE_API))
    parser.add_argument("--dest", default=os.environ.get("VPS_DL_DIR", DEFAULT_DEST))
    parser.add_argument("--base-url", default=os.environ.get("WATCHMAN_DL_BASE_URL", DEFAULT_BASE_URL))
    parser.add_argument("--tools-dest", default=os.environ.get("VPS_TOOLS_DL_DIR", ""))
    parser.add_argument("--tools-base-url", default=os.environ.get("TOOLS_DL_BASE_URL", ""))
    parser.add_argument(
        "--publish-local",
        default="",
        help="Publish locally built core binaries and/or installers from this folder directly to the VPS (no GitHub required).",
    )
    parser.add_argument(
        "--version",
        default="",
        help="Release semver version (e.g. 1.0.9) required when using --publish-local.",
    )
    args = parser.parse_args()

    dest_dir = Path(args.dest)
    dest_dir.mkdir(parents=True, exist_ok=True)
    tools_dest = derive_tools_dest(dest_dir, args.tools_dest or None)
    tools_base_url = derive_tools_base_url(args.base_url, args.tools_base_url or None)
    lock_path = dest_dir / ".sync.lock"
    token = (os.environ.get("GITHUB_TOKEN") or "").strip() or None

    with lock_path.open("w", encoding="utf-8") as lock_fh:
        if fcntl is not None:
            fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX)
        try:
            if args.publish_local:
                if not args.version:
                    print("error: --version is required with --publish-local", file=sys.stderr)
                    return 2
                status = publish_local_dir(
                    Path(args.publish_local),
                    args.version,
                    dest_dir,
                    args.base_url,
                    tools_dest,
                    tools_base_url,
                )
            else:
                status = sync_release(
                    args.api_url,
                    dest_dir,
                    args.base_url,
                    token,
                    tools_dest=tools_dest,
                    tools_base_url=tools_base_url,
                )
            print(status)
            return 0
        except (urllib.error.URLError, TimeoutError, OSError, RuntimeError) as exc:
            print(f"error: failed syncing release: {exc}", file=sys.stderr)
            return 1


if __name__ == "__main__":
    raise SystemExit(main())
