//! Live public model catalog fetching (OpenRouter & Fal.ai) + universal
//! modality classification (`LLM` · `Voice` · `Image` · `Video`).
//!
//! Ensures Watchman NEVER displays stale hardcoded "reference" API models:
//! - Providers with public live `/models` APIs (OpenRouter, Fal.ai) are fetched live
//!   and cached in memory for 5 minutes (bypassed on explicit Refresh).
//! - Key-gated providers (Gemini, OpenAI, Anthropic, Z.ai, Runware, Atlas Cloud)
//!   only show models when `inmem` fetched them live using the user's saved key
//!   (`catalog_source == "live_api"`).

#![deny(unsafe_code)]

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::api_pool::{ApiPoolModel, ApiPoolSnapshot};
use crate::client_with_timeout;

const CACHE_TTL: Duration = Duration::from_secs(300);
const OPENROUTER_MODELS_URL: &str = "https://openrouter.ai/api/v1/models";
const FAL_MODELS_BASE_URL: &str = "https://api.fal.ai/v1/models";

/// Universal API model modality segment (`LLM` · `Voice` · `Image` · `Video`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApiModelModality {
    #[default]
    Llm,
    Voice,
    Image,
    Video,
}

impl ApiModelModality {
    pub const ALL: [Self; 4] = [Self::Llm, Self::Voice, Self::Image, Self::Video];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Llm => "llm",
            Self::Voice => "voice",
            Self::Image => "image",
            Self::Video => "video",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Llm => "LLM",
            Self::Voice => "Voice",
            Self::Image => "Image",
            Self::Video => "Video",
        }
    }
}

/// Classifies any API model into `LLM`, `Voice`, `Image`, or `Video` using explicit API
/// metadata (`category`, `output_modalities`, `supported_voices`) first, then ID/label heuristics.
pub fn classify_model_modality(
    id: &str,
    label: &str,
    raw_category: Option<&str>,
    output_modalities: &[String],
    has_voices: bool,
) -> ApiModelModality {
    // 1. Explicit provider category (e.g. Fal.ai `text-to-video`, `text-to-image`, `text-to-speech`, `llm`)
    if let Some(cat) = raw_category {
        let c = cat.trim().to_ascii_lowercase();
        if c.contains("video") || c.contains("t2v") || c.contains("i2v") {
            return ApiModelModality::Video;
        }
        if c.contains("speech") || c.contains("audio") || c.contains("voice") || c.contains("tts") || c.contains("stt") {
            return ApiModelModality::Voice;
        }
        if c.contains("image") || c.contains("t2i") || c.contains("i2i") || c.contains("upscale") || c.contains("inpaint") {
            return ApiModelModality::Image;
        }
        if c == "llm" || c.contains("chat") || c.contains("text") {
            return ApiModelModality::Llm;
        }
    }

    // 2. Explicit output modalities (e.g. OpenRouter `architecture.output_modalities`)
    if !output_modalities.is_empty() {
        let outs: Vec<String> = output_modalities
            .iter()
            .map(|s| s.trim().to_ascii_lowercase())
            .collect();
        let has_text = outs.iter().any(|m| m == "text");
        if outs.iter().any(|m| m == "video") {
            return ApiModelModality::Video;
        }
        if outs.iter().any(|m| m == "audio") && !has_text {
            return ApiModelModality::Voice;
        }
        if outs.iter().any(|m| m == "image") && !has_text {
            return ApiModelModality::Image;
        }
        if has_voices || outs.iter().any(|m| m == "audio") {
            return ApiModelModality::Voice;
        }
        if outs.iter().any(|m| m == "image") {
            return ApiModelModality::Image;
        }
    }

    // 3. Model ID & label keywords for key-fetched `/models` catalogs (OpenAI, Gemini, Runware, Atlas, etc.)
    let hay = format!("{} {}", id.to_ascii_lowercase(), label.to_ascii_lowercase());

    if [
        "veo",
        "sora",
        "kling",
        "runway",
        "luma",
        "hailuo",
        "seedance",
        "pika",
        "vidu",
        "wan-2",
        "wan2",
        "wan/",
        "hunyuan-video",
        "minimax-video",
        "pixverse",
        "cogvideo",
        "video",
        "t2v",
        "i2v",
    ]
    .iter()
    .any(|k| hay.contains(k))
    {
        return ApiModelModality::Video;
    }

    if has_voices
        || [
            "tts",
            "whisper",
            "transcribe",
            "realtime",
            "native-audio",
            "-audio",
            "/audio",
            "speech",
            "voice",
            "kokoro",
            "chatterbox",
            "elevenlabs",
            "orpheus",
            "cartesia",
            "dia-",
            "playai",
            "suno",
            "lyria",
            "music",
        ]
        .iter()
        .any(|k| hay.contains(k))
    {
        return ApiModelModality::Voice;
    }

    if [
        "imagen",
        "flux",
        "dall-e",
        "gpt-image",
        "nano-banana",
        "sdxl",
        "stable-diffusion",
        "sd3",
        "ideogram",
        "recraft",
        "seedream",
        "hidream",
        "kontext",
        "bfl:",
        "runware:100",
        "runware:101",
        "civitai:",
        "midjourney",
        "qwen-image",
        "image-gen",
        "-image",
        "/image",
        "text-to-image",
        "image-to-image",
    ]
    .iter()
    .any(|k| hay.contains(k))
    {
        return ApiModelModality::Image;
    }

    ApiModelModality::Llm
}

// Live public Kilo Gateway models endpoint (OpenRouter-compatible schema with `isFree`).
const KILO_MODELS_URL: &str = "https://api.kilo.ai/api/gateway/models";

/// Topic: api provider models
/// In-memory TTL cache for public live API model catalogs (OpenRouter, Fal.ai, Kilo Gateway).
struct LiveCatalogCache {
    fetched_at: Instant,
    openrouter: Vec<ApiPoolModel>,
    fal: Vec<ApiPoolModel>,
    kilo: Vec<ApiPoolModel>,
}

static LIVE_CACHE: OnceLock<Mutex<Option<LiveCatalogCache>>> = OnceLock::new();

// Fetch public live model catalogs for OpenRouter, Fal.ai, and Kilo Gateway in parallel.
fn fetch_live_public_catalogs(
    force_refresh: bool,
) -> (Vec<ApiPoolModel>, Vec<ApiPoolModel>, Vec<ApiPoolModel>) {
    let lock = LIVE_CACHE.get_or_init(|| Mutex::new(None));
    if !force_refresh
        && let Ok(guard) = lock.lock()
        && let Some(cached) = guard.as_ref()
        && cached.fetched_at.elapsed() < CACHE_TTL
    {
        return (
            cached.openrouter.clone(),
            cached.fal.clone(),
            cached.kilo.clone(),
        );
    }

    let (openrouter, fal, kilo) = std::thread::scope(|s| {
        let or_h = s.spawn(fetch_live_openrouter_models);
        let fal_h = s.spawn(fetch_live_fal_models);
        let kilo_h = s.spawn(fetch_live_kilo_models);
        (
            or_h.join().unwrap_or_default(),
            fal_h.join().unwrap_or_default(),
            kilo_h.join().unwrap_or_default(),
        )
    });

    if (!openrouter.is_empty() || !fal.is_empty() || !kilo.is_empty())
        && let Ok(mut guard) = lock.lock()
    {
        *guard = Some(LiveCatalogCache {
            fetched_at: Instant::now(),
            openrouter: openrouter.clone(),
            fal: fal.clone(),
            kilo: kilo.clone(),
        });
    }

    (openrouter, fal, kilo)
}

/// Parses live JSON from `GET https://openrouter.ai/api/v1/models` into segmented models
/// across LLM, Voice, Image, and Video (preserving newest models per modality).
pub fn parse_openrouter_models_json(v: &Value) -> Vec<ApiPoolModel> {
    let Some(arr) = v.get("data").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut llm = Vec::new();
    let mut voice = Vec::new();
    let mut image = Vec::new();
    let mut video = Vec::new();

    for item in arr {
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if id.is_empty() {
            continue;
        }
        let label = item
            .get("name")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| id.clone());
        let ctx = item
            .get("context_length")
            .or_else(|| item.get("top_provider").and_then(|t| t.get("context_length")))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let out_mods: Vec<String> = item
            .get("architecture")
            .and_then(|a| a.get("output_modalities"))
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default();
        let has_voices = item
            .get("supported_voices")
            .and_then(Value::as_array)
            .is_some_and(|a| !a.is_empty());
        let prompt_price = item
            .get("pricing")
            .and_then(|p| p.get("prompt"))
            .and_then(Value::as_str)
            .and_then(|s| s.parse::<f64>().ok());
        // Recognize Kilo Gateway `isFree`, `-free`, and `/free` alongside OpenRouter `:free` / $0 pricing.
        let free_available = item.get("isFree").and_then(Value::as_bool) == Some(true)
            || id.ends_with(":free")
            || id.ends_with("-free")
            || id.ends_with("/free")
            || prompt_price.is_some_and(|p| p == 0.0);

        let modality = classify_model_modality(&id, &label, None, &out_mods, has_voices);
        let model = ApiPoolModel {
            id,
            label,
            modality,
            category: None,
            free_available,
            free_rpm: if free_available { Some(20) } else { None },
            free_rpd: if free_available { Some(50) } else { None },
            paid_rpm: 120,
            context_window: ctx,
            available_now: false,
            pricing_note: None,
        };
        match modality {
            ApiModelModality::Llm => {
                if llm.len() < 40 {
                    llm.push(model);
                }
            }
            ApiModelModality::Voice => {
                if voice.len() < 24 {
                    voice.push(model);
                }
            }
            ApiModelModality::Image => {
                if image.len() < 24 {
                    image.push(model);
                }
            }
            ApiModelModality::Video => {
                if video.len() < 24 {
                    video.push(model);
                }
            }
        }
    }

    let mut out = Vec::with_capacity(llm.len() + voice.len() + image.len() + video.len());
    out.extend(llm);
    out.extend(voice);
    out.extend(image);
    out.extend(video);
    out
}

fn fetch_live_openrouter_models() -> Vec<ApiPoolModel> {
    let client = client_with_timeout(5_000);
    let Ok(mut resp) = client.get(OPENROUTER_MODELS_URL).call() else {
        return Vec::new();
    };
    if resp.status().as_u16() >= 400 {
        return Vec::new();
    }
    let Ok(val) = resp.body_mut().read_json::<Value>() else {
        return Vec::new();
    };
    parse_openrouter_models_json(&val)
}

/// Topic: api provider models
/// Fetches the live public Kilo Gateway model list (`https://api.kilo.ai/api/gateway/models`).
fn fetch_live_kilo_models() -> Vec<ApiPoolModel> {
    let client = client_with_timeout(5_000);
    let Ok(mut resp) = client.get(KILO_MODELS_URL).call() else {
        return Vec::new();
    };
    if resp.status().as_u16() >= 400 {
        return Vec::new();
    }
    let Ok(val) = resp.body_mut().read_json::<Value>() else {
        return Vec::new();
    };
    parse_openrouter_models_json(&val)
}

/// Parses live JSON from `GET https://api.fal.ai/v1/models` into segmented models.
pub fn parse_fal_models_json(v: &Value) -> Vec<ApiPoolModel> {
    let Some(arr) = v.get("models").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let id = item
            .get("endpoint_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if id.is_empty() {
            continue;
        }
        let meta = item.get("metadata");
        let label = meta
            .and_then(|m| m.get("display_name"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| id.clone());
        let category = meta
            .and_then(|m| m.get("category"))
            .and_then(Value::as_str)
            .map(String::from);
        let modality = classify_model_modality(&id, &label, category.as_deref(), &[], false);
        out.push(ApiPoolModel {
            id,
            label,
            modality,
            category,
            free_available: false,
            free_rpm: None,
            free_rpd: None,
            paid_rpm: 60,
            context_window: 0,
            available_now: false,
            pricing_note: None,
        });
    }
    out
}

fn fetch_live_fal_models() -> Vec<ApiPoolModel> {
    let queries = [
        "status=active&category=llm&limit=12",
        "status=active&category=text-to-speech&limit=10",
        "status=active&category=speech-to-text&limit=6",
        "status=active&category=text-to-image&limit=14",
        "status=active&category=text-to-video&limit=14",
    ];
    let mut combined = Vec::new();
    std::thread::scope(|s| {
        let handles: Vec<_> = queries
            .iter()
            .map(|q| {
                s.spawn(move || {
                    let client = client_with_timeout(4_500);
                    let url = format!("{FAL_MODELS_BASE_URL}?{q}");
                    let Ok(mut resp) = client.get(&url).call() else {
                        return Vec::new();
                    };
                    if resp.status().as_u16() >= 400 {
                        return Vec::new();
                    }
                    let Ok(val) = resp.body_mut().read_json::<Value>() else {
                        return Vec::new();
                    };
                    parse_fal_models_json(&val)
                })
            })
            .collect();
        for h in handles {
            for m in h.join().unwrap_or_default() {
                if !combined.iter().any(|x: &ApiPoolModel| x.id == m.id) {
                    combined.push(m);
                }
            }
        }
    });
    combined
}

/// Applies live fetched catalogs to `ApiPoolSnapshot`, strips ALL stale hardcoded
/// `"reference"` model lists, and classifies every live model into `LLM | Voice | Image | Video`.
pub fn enrich_pool_with_live_catalogs(snap: &mut ApiPoolSnapshot, force_refresh: bool) {
    // Include Kilo Gateway alongside OpenRouter and Fal.ai for live public model discovery.
    let needs_public = snap.providers.iter().any(|p| {
        (p.id == "openrouter" || p.id == "fal" || p.id == "kilo")
            && p.catalog_source.as_deref() != Some("live_api")
    });
    let (live_or, live_fal, live_kilo) = if needs_public || force_refresh {
        fetch_live_public_catalogs(force_refresh)
    } else {
        (Vec::new(), Vec::new(), Vec::new())
    };

    let has_gemini_key = snap
        .providers
        .iter()
        .any(|p| p.id == "gemini" && (p.has_free_key || p.has_paid_key));
    if !has_gemini_key {
        snap.google_voice_services.clear();
    }

    for prov in &mut snap.providers {
        // Inject fresh live public catalog for OpenRouter & Fal.ai if inmem didn't fetch live_api
        if prov.id == "openrouter"
            && (prov.catalog_source.as_deref() != Some("live_api") || force_refresh)
            && !live_or.is_empty()
        {
            let has_free = prov.has_free_key;
            let has_paid = prov.has_paid_key;
            prov.models = live_or
                .iter()
                .cloned()
                .map(|mut m| {
                    m.available_now = has_paid || (has_free && m.free_available);
                    m
                })
                .collect();
            prov.catalog_source = Some("live_api".into());
            continue;
        }
        if prov.id == "fal"
            && (prov.catalog_source.as_deref() != Some("live_api") || force_refresh)
            && !live_fal.is_empty()
        {
            let has_key = prov.has_free_key || prov.has_paid_key;
            prov.models = live_fal
                .iter()
                .cloned()
                .map(|mut m| {
                    m.available_now = has_key;
                    m
                })
                .collect();
            prov.catalog_source = Some("live_api".into());
            continue;
        }
        // Inject live public Kilo Gateway catalog; Kilo's free models work anonymously without a key.
        if prov.id == "kilo"
            && (prov.catalog_source.as_deref() != Some("live_api") || force_refresh)
            && !live_kilo.is_empty()
        {
            let has_paid = prov.has_paid_key;
            prov.models = live_kilo
                .iter()
                .cloned()
                .map(|mut m| {
                    m.available_now = m.free_available || has_paid;
                    m
                })
                .collect();
            prov.catalog_source = Some("live_api".into());
            continue;
        }

        // Topic: api provider models
        // Key-gated providers without any saved key must never display stale hardcoded "reference"
        // models. Once the user HAS saved a key (e.g. Gemini hitting HTTP 429 on /v1beta/models),
        // preserve inmem's verified fallback catalog so all free/paid models remain visible and usable.
        let has_saved_key = prov.has_free_key || prov.has_paid_key;
        if prov.catalog_source.as_deref() != Some("live_api") && !has_saved_key {
            prov.models.clear();
            continue;
        }

        // Classify every fetched or keyed-fallback model from inmem into LLM / Voice / Image / Video
        for m in &mut prov.models {
            m.modality = classify_model_modality(
                &m.id,
                &m.label,
                m.category.as_deref(),
                &[],
                false,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn classifies_llm_voice_image_and_video_modalities() {
        let or = parse_openrouter_models_json(&json!({
            "data": [
                {
                    "id": "google/gemini-helium",
                    "name": "Gemini Helium",
                    "context_length": 1048576,
                    "architecture": { "output_modalities": ["text"] },
                    "pricing": { "prompt": "0.0000015" }
                },
                {
                    "id": "openai/gpt-audio-mini",
                    "name": "GPT Audio Mini",
                    "context_length": 128000,
                    "architecture": { "output_modalities": ["audio", "text"] },
                    "supported_voices": ["alloy"],
                    "pricing": { "prompt": "0.000001" }
                },
                {
                    "id": "google/nano-banana-image",
                    "name": "Nano Banana Image",
                    "context_length": 32000,
                    "architecture": { "output_modalities": ["image"] },
                    "pricing": { "prompt": "0" }
                }
            ]
        }));
        assert_eq!(or.len(), 3);
        assert_eq!(or[0].modality, ApiModelModality::Llm);
        assert_eq!(or[1].modality, ApiModelModality::Voice);
        assert_eq!(or[2].modality, ApiModelModality::Image);
        assert!(or[2].free_available);

        let fal = parse_fal_models_json(&json!({
            "models": [
                {
                    "endpoint_id": "fal-ai/veo-3",
                    "metadata": { "display_name": "Veo 3", "category": "text-to-video" }
                },
                {
                    "endpoint_id": "fal-ai/kokoro/american-english",
                    "metadata": { "display_name": "Kokoro TTS", "category": "text-to-speech" }
                },
                {
                    "endpoint_id": "google/nano-banana-3",
                    "metadata": { "display_name": "Nano Banana 3", "category": "text-to-image" }
                }
            ]
        }));
        assert_eq!(fal[0].modality, ApiModelModality::Video);
        assert_eq!(fal[1].modality, ApiModelModality::Voice);
        assert_eq!(fal[2].modality, ApiModelModality::Image);
    }

    #[test]
    fn strips_stale_hardcoded_reference_models() {
        let mut snap = ApiPoolSnapshot {
            providers: vec![super::super::api_pool::ApiPoolProvider {
                id: "openai".into(),
                name: "OpenAI".into(),
                catalog_source: Some("reference".into()),
                models: vec![ApiPoolModel {
                    id: "gpt-4.1".into(),
                    label: "GPT-4.1".into(),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            ..Default::default()
        };
        enrich_pool_with_live_catalogs(&mut snap, false);
        assert!(
            snap.providers[0].models.is_empty(),
            "Stale hardcoded reference models must never be shown"
        );
    }

    /// Topic: tests
    /// Verifies providers with a saved key keep inmem's fallback models when the live /models probe returns 429.
    #[test]
    fn preserves_saved_key_fallback_models_when_live_probe_rate_limited() {
        let mut snap = ApiPoolSnapshot {
            providers: vec![super::super::api_pool::ApiPoolProvider {
                id: "gemini".into(),
                name: "Google Gemini API".into(),
                has_free_key: true,
                catalog_source: Some("fallback".into()),
                catalog_error: Some("HTTP 429".into()),
                models: vec![ApiPoolModel {
                    id: "gemini-2.5-flash".into(),
                    label: "Gemini 2.5 Flash".into(),
                    free_available: true,
                    available_now: true,
                    ..Default::default()
                }],
                ..Default::default()
            }],
            ..Default::default()
        };
        enrich_pool_with_live_catalogs(&mut snap, false);
        assert_eq!(snap.providers[0].models.len(), 1);
        assert_eq!(snap.providers[0].models[0].id, "gemini-2.5-flash");
        assert_eq!(snap.providers[0].models[0].modality, ApiModelModality::Llm);
    }
}
