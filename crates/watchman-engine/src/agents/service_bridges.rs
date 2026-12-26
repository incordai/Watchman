//! Typed pure-Rust bridges for the 5-repo API parity audit (`inmem`, `inveda`, `inagent`,
//! `insi`, and `incord-code`).
//!
//! All URLs come exclusively from `crate::engine_api` (zero hardcoded ports or `/v1/` literals).

#![deny(unsafe_code)]

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    client_with_timeout, engine_api, get_json, post_json, put_json, read_owner_token,
};

// ── 1. INMEM Extended Bridges (Design Kit, OCR, Studio Files, Incode Keys, Secrets Values) ─

/// `GET /v1/design/backgrounds` — curated background catalog from `inmem`.
pub fn fetch_design_backgrounds() -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::design_kit::backgrounds(), tok.as_deref())
}

/// `GET /v1/design/palette?seed=...` — dynamic brand color / mood swatch generator.
pub fn fetch_design_palette(seed: &str) -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::design_kit::palette(seed), tok.as_deref())
}

/// Resolves a Design Studio output filename (or relative studio path) into its live `inmem` URL.
pub fn resolve_studio_file_url(name: &str) -> String {
    engine_api::design_kit::studio_file(name)
}

/// Returns true only when `url` has the exact same origin as `base` (followed by `/`, `?`, `#`,
/// or end-of-string), preventing prefix confusion like `http://127.0.0.1:9180.attacker.example`.
pub(crate) fn url_matches_origin(url: &str, base: &str) -> bool {
    let base = base.trim_end_matches('/');
    let Some(rest) = url.strip_prefix(base) else {
        return false;
    };
    rest.is_empty() || rest.starts_with('/') || rest.starts_with('?') || rest.starts_with('#')
}

/// Rasterizes freehand Design Studio composition sketch strokes into an opaque PNG byte buffer.
pub fn rasterize_sketch_png(
    width: u32,
    height: u32,
    strokes: &[Vec<[f32; 2]>],
) -> Result<Vec<u8>, String> {
    use image::{ImageEncoder as _, Rgba, RgbaImage};
    if width == 0 || height == 0 || width > 2048 || height > 2048 {
        return Err("Invalid sketch dimensions.".into());
    }
    if !strokes.iter().any(|s| !s.is_empty()) {
        return Err("Draw at least one stroke before attaching.".into());
    }
    let mut img = RgbaImage::from_pixel(width, height, Rgba([255, 255, 255, 255]));
    let ink = Rgba([24, 24, 28, 255]);
    let w_i = width as i32;
    let h_i = height as i32;
    let plot_disc = |buf: &mut RgbaImage, cx: i32, cy: i32| {
        for dy in -2..=2 {
            for dx in -2..=2 {
                if dx * dx + dy * dy <= 5 {
                    let px = cx.saturating_add(dx);
                    let py = cy.saturating_add(dy);
                    if px >= 0 && px < w_i && py >= 0 && py < h_i {
                        buf.put_pixel(px as u32, py as u32, ink);
                    }
                }
            }
        }
    };
    for stroke in strokes {
        if stroke.is_empty() {
            continue;
        }
        if stroke.len() == 1 {
            let [x, y] = stroke[0];
            if x.is_finite() && y.is_finite() {
                plot_disc(&mut img, x.round() as i32, y.round() as i32);
            }
            continue;
        }
        for pair in stroke.windows(2) {
            let [x0, y0] = pair[0];
            let [x1, y1] = pair[1];
            if !(x0.is_finite() && y0.is_finite() && x1.is_finite() && y1.is_finite()) {
                continue;
            }
            let dist = ((x1 - x0).hypot(y1 - y0)).ceil().max(1.0) as i32;
            let steps = dist.min(4096);
            for step in 0..=steps {
                let t = step as f32 / steps as f32;
                let px = (x0 + (x1 - x0) * t).round() as i32;
                let py = (y0 + (y1 - y0) * t).round() as i32;
                plot_disc(&mut img, px, py);
            }
        }
    }
    let mut out = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new(&mut out);
    encoder
        .write_image(img.as_raw(), width, height, image::ExtendedColorType::Rgba8)
        .map_err(|e| format!("Failed encoding sketch PNG: {e}"))?;
    Ok(out)
}

/// Ensures a Design Studio output reference (local path, `data:image/...;base64,...`, or HTTP(S) URL)
/// is available as a local image file on disk so GPU `ImageCache` can render its thumbnail cleanly.
pub fn cache_studio_media_preview(output_ref: &str) -> Option<String> {
    use base64::Engine as _;
    const MAX_PREVIEW_BYTES: usize = 25 * 1024 * 1024;
    const MAX_PREVIEW_B64_CHARS: usize = 35 * 1024 * 1024;
    let trimmed = output_ref.trim();
    if trimmed.is_empty() {
        return None;
    }
    let p = Path::new(trimmed);
    if p.is_file() {
        return Some(trimmed.to_string());
    }
    let cache_dir = crate::projects::prefs::watchman_data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("design-outputs");
    std::fs::create_dir_all(&cache_dir).ok()?;
    let hash = crate::fnv1a_hash(trimmed);

    if let Some(rest) = trimmed.strip_prefix("data:image/") {
        let (meta, b64) = rest.split_once(";base64,")?;
        let b64_trimmed = b64.trim();
        if b64_trimmed.is_empty() || b64_trimmed.len() > MAX_PREVIEW_B64_CHARS {
            return None;
        }
        let ext = match meta.to_ascii_lowercase().as_str() {
            "jpeg" | "jpg" => "jpg",
            "webp" => "webp",
            _ => "png",
        };
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64_trimmed)
            .ok()?;
        if bytes.is_empty() || bytes.len() > MAX_PREVIEW_BYTES {
            return None;
        }
        let out = cache_dir.join(format!("studio-{hash}.{ext}"));
        std::fs::write(&out, bytes).ok()?;
        return Some(out.display().to_string());
    }

    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        let client = client_with_timeout(12_000);
        let mut req = client.get(trimmed);
        if url_matches_origin(trimmed, &crate::inmem_base_url())
            && let Some(tok) = read_owner_token()
        {
            req = req.header("authorization", &format!("Bearer {tok}"));
        }
        let mut resp = req.call().ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let ct = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !ct.is_empty() && !ct.starts_with("image/") && !ct.contains("octet-stream") {
            return None;
        }
        let ext = if ct.contains("jpeg") || ct.contains("jpg") {
            "jpg"
        } else if ct.contains("webp") {
            "webp"
        } else {
            "png"
        };
        let bytes = resp
            .body_mut()
            .with_config()
            .limit(MAX_PREVIEW_BYTES as u64)
            .read_to_vec()
            .ok()?;
        if bytes.is_empty() {
            return None;
        }
        let out = cache_dir.join(format!("studio-{hash}.{ext}"));
        std::fs::write(&out, bytes).ok()?;
        return Some(out.display().to_string());
    }

    None
}

/// `POST /v1/memory/agents/incode/keys` — syncs BYOK provider API keys to `inmem` for `incode`.
pub fn sync_incode_provider_keys(keys: Value) -> Result<Value, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::settings::incode_keys(), keys, tok.as_deref())
}

/// `POST /v1/memory/secrets/values` — pushes decrypted project secret values to `inmem`'s
/// in-memory redaction vault (`guard/redact.rs`, 1:1 with `project_secrets.rs::share`).
pub fn sync_project_secret_values(project_key: &str, values: &[(String, String)]) -> Result<Value, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let items: Vec<Value> = values
        .iter()
        .map(|(name, value)| json!({ "name": name, "value": value }))
        .collect();
    post_json(
        &client,
        &engine_api::extended::secrets_values(),
        json!({ "project": project_key, "values": items }),
        tok.as_deref(),
    )
}

/// `POST /v1/ocr` — runs local engine OCR on an image file path or base64 payload.
pub fn run_engine_ocr(payload: Value) -> Result<Value, String> {
    let client = client_with_timeout(15_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::extended::ocr(), payload, tok.as_deref())
}

/// `GET /v1/memory/tools/{name}/schema` — fetches JSON input schema for an engine tool.
pub fn fetch_engine_tool_schema(name: &str) -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::extended::tool_schema(name), tok.as_deref())
}

/// `POST /v1/memory/audit/findings/{id}/resolve` — marks an audit finding resolved.
pub fn resolve_audit_finding_live(id: &str) -> Result<Value, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::extended::audit_finding_resolve(id),
        json!({}),
        tok.as_deref(),
    )
}

/// `POST /v1/memory/audit/findings/clear` — clears audit findings for a project.
pub fn clear_audit_findings_live(cwd: Option<&str>) -> Result<Value, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let body = match cwd.filter(|s| !s.trim().is_empty()) {
        Some(c) => json!({ "cwd": c }),
        None => json!({}),
    };
    post_json(
        &client,
        &engine_api::extended::audit_findings_clear(),
        body,
        tok.as_deref(),
    )
}

// ── 2. INAGENT (:9186) Missing Personal Assistant Bridges ────────────────────────────────

/// `POST /v1/personal/email/cleanup` — runs bulk inbox cleanup/archive rules via `inagent`.
pub fn run_personal_email_cleanup(body: Value) -> Result<Value, String> {
    let client = client_with_timeout(15_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::inagent::email_cleanup(), body, tok.as_deref())
}

/// `POST /v1/personal/judge/record` — records a user quality verdict for Personal Judge.
pub fn record_personal_judge(payload: Value) -> Result<Value, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::inagent::judge_record(), payload, tok.as_deref())
}

/// `GET /v1/personal/judge/status` — fetches Personal Judge scoring status.
pub fn fetch_personal_judge_status() -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::inagent::judge_status(), tok.as_deref())
}

/// `POST /v1/personal/judge/run` — triggers an evaluation sweep in Personal Judge.
pub fn run_personal_judge(payload: Value) -> Result<Value, String> {
    let client = client_with_timeout(15_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::inagent::judge_run(), payload, tok.as_deref())
}

/// `POST /v1/personal/x/growth/refresh` — refreshes X Growth trends & drafts.
pub fn refresh_personal_x_growth() -> Result<Value, String> {
    let client = client_with_timeout(15_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::x_growth_refresh(),
        json!({}),
        tok.as_deref(),
    )
}

/// `PUT /v1/personal/x/growth/config` — updates X Growth copilot preferences.
pub fn update_personal_x_growth_config(config: Value) -> Result<Value, String> {
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    put_json(
        &client,
        &engine_api::inagent::x_growth_config(),
        config,
        tok.as_deref(),
    )
}

/// `GET /v1/personal/calendar/providers` — lists connected calendar providers.
pub fn fetch_personal_calendar_providers() -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::inagent::calendar_providers(), tok.as_deref())
}

/// `POST /v1/personal/calendar/free-busy` — queries available time slots.
pub fn query_personal_calendar_free_busy(req: Value) -> Result<Value, String> {
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::inagent::calendar_free_busy(), req, tok.as_deref())
}

/// `POST /v1/personal/calendar/book` — books a calendar event via connected provider.
pub fn book_personal_calendar_event(req: Value) -> Result<Value, String> {
    let client = client_with_timeout(10_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::inagent::calendar_book(), req, tok.as_deref())
}

/// `GET /v1/personal/outbound/queue` — lists scheduled/queued outbound messages.
pub fn fetch_personal_outbound_queue() -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::inagent::outbound_queue(), tok.as_deref())
}

/// `GET /v1/personal/scheduler/status` — fetches Personal Assistant scheduler heartbeat status.
pub fn fetch_personal_scheduler_status() -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::inagent::scheduler_status(), tok.as_deref())
}

// ── 3. INVEDA (:9090) Direct Health & Source Bridge ──────────────────────────────────────

/// `GET /v1/search/health` — direct stateless health probe on local `inveda :9090`.
pub fn probe_inveda_health() -> Result<Value, String> {
    let client = client_with_timeout(3_000);
    get_json(&client, &engine_api::inveda::health(), None)
}

// ── 4. INSI (:9184) HTTP API Bridge ──────────────────────────────────────────────────────

/// `GET /v1/doctor` on `insi http` (`:9184`).
pub fn probe_insi_http_doctor() -> Result<Value, String> {
    let client = client_with_timeout(4_000);
    get_json(&client, &engine_api::insi_http::doctor(), None)
}

/// `POST /v1/check` on `insi http` (`:9184`).
pub fn run_insi_http_check(repo: &str) -> Result<Value, String> {
    let client = client_with_timeout(20_000);
    post_json(&client, &engine_api::insi_http::check(), json!({ "repo": repo }), None)
}

/// `POST /v1/errors/ingest` on `insi errors serve` (`:9185`).
pub fn ingest_insi_error_live(payload: Value) -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    post_json(&client, &engine_api::insi_errors::ingest(), payload, None)
}

// ── 5. INCODE Local Run Server (`.incode/serve.json`) Bridge ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct IncodeServeAddress {
    pub port: u16,
    pub url: String,
    pub workspace: String,
    pub pid: u32,
    #[serde(default)]
    pub at: String,
}

/// Reads `<workspace>/.incode/serve.json` published by a live `incode` run server.
pub fn read_incode_serve_address(workspace: &Path) -> Option<IncodeServeAddress> {
    let path = workspace.join(".incode").join("serve.json");
    let raw = std::fs::read_to_string(path).ok()?;
    let addr: IncodeServeAddress = serde_json::from_str(&raw).ok()?;
    if addr.url.starts_with("http://127.0.0.1:") || addr.url.starts_with("http://localhost:") {
        Some(addr)
    } else {
        None
    }
}

/// `GET /v1/run/state` against a live workspace's `incode` run server.
pub fn fetch_incode_run_state(workspace: &Path) -> Result<Value, String> {
    let addr = read_incode_serve_address(workspace)
        .ok_or_else(|| "No active .incode/serve.json for this workspace".to_string())?;
    let client = client_with_timeout(4_000);
    get_json(&client, &engine_api::incode_serve::run_state(&addr.url), None)
}

/// `GET /v1/project/gate` against a live workspace's `incode` run server.
pub fn fetch_incode_project_gate(workspace: &Path) -> Result<Value, String> {
    let addr = read_incode_serve_address(workspace)
        .ok_or_else(|| "No active .incode/serve.json for this workspace".to_string())?;
    let client = client_with_timeout(4_000);
    get_json(&client, &engine_api::incode_serve::project_gate(&addr.url), None)
}

/// `GET /v1/tasks` against a live workspace's `incode` run server.
pub fn fetch_incode_tasks(workspace: &Path) -> Result<Value, String> {
    let addr = read_incode_serve_address(workspace)
        .ok_or_else(|| "No active .incode/serve.json for this workspace".to_string())?;
    let client = client_with_timeout(4_000);
    get_json(&client, &engine_api::incode_serve::tasks(&addr.url), None)
}

/// `GET /v1/team` against a live workspace's `incode` run server.
pub fn fetch_incode_team(workspace: &Path) -> Result<Value, String> {
    let addr = read_incode_serve_address(workspace)
        .ok_or_else(|| "No active .incode/serve.json for this workspace".to_string())?;
    let client = client_with_timeout(4_000);
    get_json(&client, &engine_api::incode_serve::team(&addr.url), None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn studio_file_url_normalizes_plain_and_prefixed_names() {
        let ver = crate::api_version();
        let u1 = resolve_studio_file_url("st_1-0.glb");
        assert!(u1.ends_with(&format!("/{ver}/memory/studio/files/st_1-0.glb")));
        let u2 = resolve_studio_file_url(&format!("/{ver}/memory/studio/files/st_abc-0.mp4"));
        assert!(u2.ends_with(&format!("/{ver}/memory/studio/files/st_abc-0.mp4")));
    }

    #[test]
    fn incode_serve_address_rejects_non_loopback_urls() {
        let tmp = std::env::temp_dir().join(format!(
            "wm-incode-serve-test-{}",
            crate::current_unix_ms()
        ));
        let dir = tmp.join(".incode");
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(
            dir.join("serve.json"),
            r#"{"port":9999,"url":"http://evil.example:9999","workspace":"x","pid":1}"#,
        );
        assert!(read_incode_serve_address(&tmp).is_none());

        let _ = std::fs::write(
            dir.join("serve.json"),
            r#"{"port":4512,"url":"http://127.0.0.1:4512","workspace":"x","pid":42}"#,
        );
        let parsed = read_incode_serve_address(&tmp).expect("valid loopback serve.json");
        assert_eq!(parsed.port, 4512);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn cache_studio_media_preview_decodes_data_uri_and_rejects_empty() {
        assert!(cache_studio_media_preview("").is_none());
        let data_uri = "data:image/png;base64,iVBORw0KGgo=";
        let cached = cache_studio_media_preview(data_uri).expect("should decode data URI");
        let p = Path::new(&cached);
        assert!(p.is_file());
        assert_eq!(std::fs::read(p).unwrap().len(), 8);
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn url_matches_origin_enforces_exact_host_boundary() {
        let base = "http://127.0.0.1:9180";
        assert!(url_matches_origin("http://127.0.0.1:9180/v1/studio/a.png", base));
        assert!(url_matches_origin("http://127.0.0.1:9180?x=1", base));
        assert!(url_matches_origin("http://127.0.0.1:9180", base));
        assert!(!url_matches_origin("http://127.0.0.1:9180.attacker.example/x.png", base));
        assert!(!url_matches_origin("http://127.0.0.1:9180@attacker.example/x.png", base));
        assert!(!url_matches_origin("http://127.0.0.1:91801/x.png", base));
    }

    #[test]
    fn rasterize_sketch_png_produces_valid_png_and_rejects_empty() {
        assert!(rasterize_sketch_png(560, 340, &[]).is_err());
        assert!(rasterize_sketch_png(0, 340, &[vec![[10.0, 10.0]]]).is_err());
        let png = rasterize_sketch_png(120, 80, &[vec![[10.0, 10.0], [100.0, 60.0]]])
            .expect("valid sketch png");
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]));
    }
}
