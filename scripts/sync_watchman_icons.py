#!/usr/bin/env python3
"""Sync ALL 145+ exact Watchman Hugeicons and ALL 40+ AI provider SVGs from
D:\\Projects\\watchman into D:\\Projects\\Watchman-RUST\\crates\\watchman-icons.
"""

from __future__ import annotations

import json
import os
import re
import shutil
from pathlib import Path

WATCHMAN_ROOT = Path(r"D:\Projects\watchman")
RUST_ICONS_ROOT = Path(r"D:\Projects\Watchman-RUST\crates\watchman-icons")
HUGEICONS_ESM = WATCHMAN_ROOT / "node_modules" / "@hugeicons" / "core-free-icons" / "dist" / "esm"
PROVIDERS_SRC = WATCHMAN_ROOT / "src" / "assets" / "providers"
PROVIDERS_DST = RUST_ICONS_ROOT / "assets" / "providers"


def camel_to_screaming(name: str) -> str:
    s1 = re.sub(r"(.)([A-Z][a-z]+)", r"\1_\2", name)
    s2 = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", s1)
    return re.sub(r"[^A-Za-z0-9]+", "_", s2).strip("_").upper()


ATTR_MAP = {
    "strokeWidth": "stroke-width",
    "strokeLinecap": "stroke-linecap",
    "strokeLinejoin": "stroke-linejoin",
    "fillRule": "fill-rule",
    "clipRule": "clip-rule",
    "strokeMiterlimit": "stroke-miterlimit",
    "strokeDasharray": "stroke-dasharray",
    "strokeOpacity": "stroke-opacity",
    "fillOpacity": "fill-opacity",
}


def js_icon_to_svg_body(js_path: Path) -> str:
    raw = js_path.read_text(encoding="utf-8")
    m = re.search(r"const\s+\w+\s*=\s*(\[[\s\S]*?\]);", raw)
    if not m:
        raise ValueError(f"Could not parse icon array in {js_path}")
    arr_js = m.group(1)
    # Quote unquoted JS object keys -> valid JSON
    arr_json = re.sub(r'([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:', r'\1"\2":', arr_js)
    # Strip trailing commas if any
    arr_json = re.sub(r",\s*([}\]])", r"\1", arr_json)
    elements = json.loads(arr_json)

    parts: list[str] = []
    for elem in elements:
        tag, attrs = elem[0], elem[1]
        has_fill = "fill" in attrs
        attr_strs: list[str] = []
        if not has_fill:
            attr_strs.append('fill="none"')
        for k, v in attrs.items():
            if k == "key":
                continue
            svg_k = ATTR_MAP.get(k, k)
            # Match Watchman's strokeWidth=1.75 (from icons.tsx line 164)
            if svg_k == "stroke-width":
                v = "1.75"
            attr_strs.append(f'{svg_k}="{v}"')
        parts.append(f"<{tag} {' '.join(attr_strs)}/>")
    return "".join(parts)


def parse_watchman_icons_tsx() -> list[tuple[str, str]]:
    """Return list of (ExportName, HugeiconFileBase) from D:\\Projects\\watchman\\src\\shared\\ui\\icons.tsx."""
    src = (WATCHMAN_ROOT / "src" / "shared" / "ui" / "icons.tsx").read_text(encoding="utf-8")
    imports: dict[str, str] = {}
    for m in re.finditer(
        r'import\s+(\w+)\s+from\s+"@hugeicons/core-free-icons/(\w+)";',
        src,
    ):
        imports[m.group(1)] = m.group(2)

    exports: list[tuple[str, str]] = []
    for m in re.finditer(r"export const (\w+)\s*=\s*wrap\(\s*(\w+),", src):
        export_name, var_name = m.group(1), m.group(2)
        if var_name in imports:
            exports.append((export_name, imports[var_name]))
    return exports


def generate_hugeicons_rs(exports: list[tuple[str, str]]) -> None:
    lines = [
        "//! Auto-synced 1:1 from `D:\\Projects\\watchman\\src\\shared\\ui\\icons.tsx`",
        "//! and `@hugeicons/core-free-icons` (all exact Watchman chrome icons).",
        "",
        "#![forbid(unsafe_code)]",
        "",
        "use rune::Icon;",
        "",
    ]

    seen_consts: set[str] = set()
    count = 0
    for export_name, icon_file in exports:
        const_name = camel_to_screaming(export_name)
        if const_name in seen_consts:
            continue
        seen_consts.add(const_name)
        js_path = HUGEICONS_ESM / f"{icon_file}.js"
        if not js_path.is_file():
            print(f"WARN: missing {js_path}")
            continue
        body = js_icon_to_svg_body(js_path)
        slug = const_name.lower().replace("_", "-")
        lines.append(f'pub static {const_name}: Icon = Icon {{')
        lines.append(f'    name: "wm-{slug}",')
        lines.append("    view: 24.0,")
        lines.append(f'    body: r#"{body}"#,')
        lines.append("};")
        lines.append("")
        count += 1

    # Add Watchman's custom stroke icons from icons.tsx (FoldVertical, UnfoldVertical, Www)
    lines.extend([
        'pub static FOLD_VERTICAL: Icon = Icon {',
        '    name: "wm-fold-vertical",',
        "    view: 24.0,",
        r'    body: r#"<path fill="none" d="M2 12H4" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M8 12H10" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M14 12H16" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M20 12H22" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M7 2L12 7L17 2" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M7 22L12 17L17 22" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/>"#,',
        "};",
        "",
        'pub static UNFOLD_VERTICAL: Icon = Icon {',
        '    name: "wm-unfold-vertical",',
        "    view: 24.0,",
        r'    body: r#"<path fill="none" d="M2 12H4" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M8 12H10" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M14 12H16" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M20 12H22" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M7 7L12 2L17 7" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M7 17L12 22L17 17" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/>"#,',
        "};",
        "",
        'pub static WWW: Icon = Icon {',
        '    name: "wm-www",',
        "    view: 24.0,",
        r'    body: r#"<circle fill="none" cx="12" cy="12" r="10" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M4.6 7.4H19.4" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M4.6 16.6H19.4" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"/><path fill="none" d="M4.7 9.9L5.8 14.1L6.9 11.4L8.0 14.1L9.1 9.9" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"/><path fill="none" d="M9.8 9.9L10.9 14.1L12.0 11.4L13.1 14.1L14.2 9.9" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"/><path fill="none" d="M14.9 9.9L16.0 14.1L17.1 11.4L18.2 14.1L19.3 9.9" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"/>"#,',
        "};",
        "",
    ])

    out_path = RUST_ICONS_ROOT / "src" / "hugeicons.rs"
    out_path.write_text("\n".join(lines), encoding="utf-8")
    print(f"Generated {count + 3} exact Hugeicons into {out_path}")


# Monochrome provider SVGs that should follow currentColor in light & dark mode
MONO_PROVIDER_IDS = {
    "openai",
    "codex",
    "zai",
    "api-zai",
    "openrouter",
    "api-openrouter",
    "fal",
    "xai",
    "grok",
    "ollama",
    "moonshot",
    "cursor",
    "fx",
    "copilot",
    "githubcopilot",
    "hermes",
    "opencode",
    "pi",
    "api",
    "anthropic",
    "omp",
}


def normalize_mono_svg(svg_text: str) -> str:
    """Convert monochrome white/black fill or stroke to currentColor so Rune tints them cleanly."""
    out = re.sub(
        r'fill="(?:#fff|#ffffff|white|#000|#000000|black)"',
        'fill="currentColor"',
        svg_text,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r'stroke="(?:#fff|#ffffff|white|#000|#000000|black)"',
        'stroke="currentColor"',
        out,
        flags=re.IGNORECASE,
    )
    return out


def sync_providers() -> None:
    PROVIDERS_DST.mkdir(parents=True, exist_ok=True)
    svg_entries: list[tuple[str, str, str, bool]] = []

    for src_file in sorted(PROVIDERS_SRC.iterdir()):
        if not src_file.is_file():
            continue
        dst_file = PROVIDERS_DST / src_file.name
        if src_file.suffix.lower() == ".svg":
            raw = src_file.read_text(encoding="utf-8")
            stem = src_file.stem
            is_mono = stem.lower() in MONO_PROVIDER_IDS
            if is_mono:
                raw = normalize_mono_svg(raw)
            dst_file.write_text(raw, encoding="utf-8")
            const_name = camel_to_screaming(stem)
            svg_entries.append((const_name, stem, src_file.name, is_mono))
        else:
            shutil.copy2(src_file, dst_file)

    # Also copy Watchman app icon PNG into assets/
    watchman_png = WATCHMAN_ROOT / "public" / "watchman.png"
    if watchman_png.is_file():
        shutil.copy2(watchman_png, RUST_ICONS_ROOT / "assets" / "watchman.png")

    lines = [
        "//! All 40+ exact Watchman AI provider & harness brand icons copied from",
        "//! `D:\\Projects\\watchman\\src\\assets\\providers\\` and rendered natively via `Icon::svg`.",
        "",
        "#![forbid(unsafe_code)]",
        "",
        "use rune::Icon;",
        "",
    ]

    for const_name, stem, filename, _is_mono in svg_entries:
        lines.append(
            f'pub static {const_name}: Icon = Icon::svg("wm-prov-{stem}", include_str!("../assets/providers/{filename}"));'
        )

    lines.extend([
        "",
        "/// Resolve any provider, harness id, or API route (e.g. `claude`, `codex`,",
        "/// `api:openrouter::...`, `gemini`, `deepseek`, `xai`, `incode`) to its exact brand icon.",
        "/// Mirrors `D:\\Projects\\watchman\\src\\features\\sessions\\ui\\HarnessIcon.tsx`.",
        "pub fn resolve_provider(name_or_route: &str) -> &'static Icon {",
        "    let raw = name_or_route.trim().to_ascii_lowercase();",
        "    let cleaned = raw",
        '        .strip_prefix("api:")',
        '        .or_else(|| raw.strip_prefix("incode:"))',
        "        .unwrap_or(&raw);",
        '    let head = cleaned.split("::").next().unwrap_or(cleaned);',
        "    let compact: String = head",
        "        .chars()",
        "        .filter(|c| c.is_ascii_alphanumeric())",
        "        .collect();",
        "",
        "    match compact.as_str() {",
        '        s if s.starts_with("claudecode") => &CLAUDECODE_COLOR,',
        '        s if s.starts_with("claude") => &CLAUDE,',
        '        s if s.starts_with("anthropic") => &ANTHROPIC,',
        '        "codex" => &CODEX,',
        '        s if s.starts_with("openai") || s.starts_with("chatgpt") || s.starts_with("gpt") => &OPENAI,',
        '        s if s.starts_with("antigravity") || s == "agy" => &ANTIGRAVITY,',
        '        s if s.starts_with("gemini") || s.starts_with("google") => &GEMINI,',
        '        s if s.starts_with("copilot") || s == "githubcopilot" => &COPILOT,',
        '        s if s.starts_with("opencode") => &OPENCODE,',
        '        s if s.starts_with("cursor") => &CURSOR,',
        '        s if s.starts_with("deepseek") => &DEEPSEEK_COLOR,',
        '        s if s.starts_with("qwen") => &QWEN_COLOR,',
        '        s if s.starts_with("alibaba") || s.starts_with("dashscope") => &ALIBABA_COLOR,',
        '        s if s.starts_with("openrouter") => &OPENROUTER_COLOR,',
        '        s if s.starts_with("zai") || s.starts_with("zhipu") || s == "glm" => &ZAI,',
        '        s if s.starts_with("grok") => &GROK,',
        '        s if s.starts_with("xai") => &XAI,',
        '        s if s.starts_with("groq") => &GROQ,',
        '        s if s.starts_with("mistral") => &MISTRAL,',
        '        s if s.starts_with("together") => &TOGETHER,',
        '        s if s.starts_with("perplexity") || s == "pplx" => &PERPLEXITY,',
        '        s if s.starts_with("nvidia") || s == "nim" => &NVIDIA,',
        '        s if s.starts_with("ollama") => &OLLAMA,',
        '        s if s.starts_with("cohere") => &COHERE,',
        '        s if s.starts_with("fireworks") => &FIREWORKS,',
        '        s if s.starts_with("huggingface") || s == "hf" => &HUGGINGFACE,',
        '        s if s.starts_with("meta") || s.starts_with("llama") => &META,',
        '        s if s.starts_with("minimax") => &MINIMAX,',
        '        s if s.starts_with("moonshot") || s.starts_with("kimi") => &MOONSHOT,',
        '        s if s.starts_with("fal") => &FAL,',
        '        s if s.starts_with("runware") => &RUNWARE,',
        '        s if s.starts_with("atlas") => &ATLASCLOUD,',
        '        s if s.starts_with("hermes") => &HERMES,',
        '        "pi" => &PI,',
        '        "omp" => &OMP,',
        '        "fx" => &FX,',
        '        s if s.starts_with("incord") || s.starts_with("incode") || s.starts_with("manthan") || s == "local" => &crate::INCORD_MARK,',
        "        _ => &API,",
        "    }",
        "}",
        "",
    ])

    out_path = RUST_ICONS_ROOT / "src" / "providers.rs"
    out_path.write_text("\n".join(lines), encoding="utf-8")
    print(f"Synced {len(svg_entries)} provider SVGs into {PROVIDERS_DST} and generated {out_path}")


if __name__ == "__main__":
    exports = parse_watchman_icons_tsx()
    generate_hugeicons_rs(exports)
    sync_providers()
