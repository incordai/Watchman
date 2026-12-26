//! Pure-Rust offline wake-word, Watchman activity-word, and `incu` shortcut spotter powered by
//! `rustpotter` — exact 1:1 port of `D:\Projects\watchman\src-tauri\src\app\rustpotter_wake.rs`.
//!
//! Stores user-trained `.rpw` acoustic references under `~/.incord/wakewords/<slug>.rpw`
//! alongside `~/.incord/wakewords/manifest.json` mapping each slug to its category
//! (`wake` | `voice_cmd` | `incu_shortcut`) and canonical command phrase.
//! Runs entirely offline on 16 kHz mono signed-16 little-endian PCM clips (<5 ms, 0 STT calls).

#![deny(unsafe_code)]

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{
    Arc, Mutex, OnceLock,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use rustpotter::{
    Endianness, Rustpotter, RustpotterConfig, SampleFormat, ScoreMode, WakewordRef,
    WakewordRefBuildFromBuffers, WakewordSave,
};
use serde::{Deserialize, Serialize};

use super::mic::encode_mono_16k_wav;

const SAMPLE_RATE: u32 = 16_000;
const DEFAULT_WAKE_THRESHOLD: f32 = 0.50;
const DEFAULT_CMD_THRESHOLD: f32 = 0.54;
const SENSITIVE_CMD_MIN_THRESHOLD: f32 = 0.62;
const DEFAULT_MIN_SCORES: usize = 4;
const DEFAULT_MFCC_SIZE: u16 = 16;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WakeModelMeta {
    pub slug: String,
    pub label: String,
    pub phrase: String,
    pub category: String,
    pub threshold: f32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct WakeManifest {
    #[serde(default)]
    models: HashMap<String, WakeModelMeta>,
}

struct WakeEngineState {
    detector: Option<Rustpotter>,
    loaded_models: Vec<String>,
    models: Vec<WakeModelMeta>,
    meta_by_slug: HashMap<String, WakeModelMeta>,
    meta_by_label: HashMap<String, WakeModelMeta>,
    threshold: f32,
    samples_per_frame: usize,
    bytes_per_frame: usize,
}

impl Default for WakeEngineState {
    fn default() -> Self {
        Self {
            detector: None,
            loaded_models: Vec::new(),
            models: Vec::new(),
            meta_by_slug: HashMap::new(),
            meta_by_label: HashMap::new(),
            threshold: DEFAULT_WAKE_THRESHOLD,
            samples_per_frame: 480,
            bytes_per_frame: 960,
        }
    }
}

fn engine_lock() -> &'static Mutex<WakeEngineState> {
    static ENGINE: OnceLock<Mutex<WakeEngineState>> = OnceLock::new();
    ENGINE.get_or_init(|| Mutex::new(WakeEngineState::default()))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct WakeRustpotterStatus {
    pub available: bool,
    pub active: bool,
    pub loaded_models: Vec<String>,
    pub models: Vec<WakeModelMeta>,
    pub wakewords_dir: String,
    pub sample_rate: u32,
    pub samples_per_frame: usize,
    pub threshold: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WakeRustpotterCheckResult {
    pub detected: bool,
    pub slug: Option<String>,
    pub name: Option<String>,
    pub phrase: Option<String>,
    pub category: Option<String>,
    pub score: f32,
    pub avg_score: f32,
    pub matched_at_ms: u32,
    pub clip_ms: u32,
    pub loaded_models: usize,
}

fn wakewords_dir() -> PathBuf {
    if let Ok(home) = std::env::var("INCORD_HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("wakewords");
        }
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(".incord").join("wakewords")
}

fn normalize_category(raw: Option<&str>) -> String {
    match raw
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "voice_cmd" | "voice_command" | "command" | "activity" => "voice_cmd".to_string(),
        "incu_shortcut" | "incu" | "shortcut" | "desktop" => "incu_shortcut".to_string(),
        _ => "wake".to_string(),
    }
}

fn is_sensitive_permission_phrase(label: &str, phrase: &str) -> bool {
    let combined = format!("{label} {phrase}").to_ascii_lowercase();
    combined
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|tok| matches!(tok, "approve" | "allow" | "deny" | "reject" | "dismiss"))
}

pub fn effective_wake_threshold(
    category: &str,
    label: &str,
    phrase: &str,
    requested: Option<f32>,
) -> f32 {
    let base = match requested {
        Some(v) => v,
        None if category == "wake" => DEFAULT_WAKE_THRESHOLD,
        None => DEFAULT_CMD_THRESHOLD,
    };
    let clamped = base.clamp(0.35, 0.90);
    if is_sensitive_permission_phrase(label, phrase) {
        clamped.max(SENSITIVE_CMD_MIN_THRESHOLD)
    } else {
        clamped
    }
}

pub fn slugify_wake_name(name: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in name.trim().chars() {
        let lc = ch.to_ascii_lowercase();
        if lc.is_ascii_alphanumeric() {
            out.push(lc);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "uma".to_string()
    } else {
        trimmed
    }
}

fn manifest_path(dir: &Path) -> PathBuf {
    dir.join("manifest.json")
}

fn read_manifest(dir: &Path) -> WakeManifest {
    let path = manifest_path(dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return WakeManifest::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn write_manifest(dir: &Path, manifest: &WakeManifest) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("failed creating wakewords dir: {e}"))?;
    let json = serde_json::to_string_pretty(manifest)
        .map_err(|e| format!("failed serializing wake manifest: {e}"))?;
    fs::write(manifest_path(dir), json).map_err(|e| format!("failed writing wake manifest: {e}"))
}

pub fn pcm16_le_to_wav(pcm_bytes: &[u8], sample_rate: u32) -> Vec<u8> {
    let aligned_len = pcm_bytes.len() - (pcm_bytes.len() % 2);
    let data_size = aligned_len as u32;
    let chunk_size = 36u32.saturating_add(data_size);
    let byte_rate = sample_rate * 2;
    let mut wav = Vec::with_capacity(44 + aligned_len);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&chunk_size.to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_size.to_le_bytes());
    wav.extend_from_slice(&pcm_bytes[..aligned_len]);
    wav
}

fn build_detector_config(threshold: f32) -> RustpotterConfig {
    let clamped = threshold.clamp(0.35, 0.90);
    let mut cfg = RustpotterConfig::default();
    cfg.fmt.sample_rate = SAMPLE_RATE as usize;
    cfg.fmt.sample_format = SampleFormat::I16;
    cfg.fmt.channels = 1;
    cfg.fmt.endianness = Endianness::Little;
    cfg.detector.threshold = clamped;
    cfg.detector.avg_threshold = (clamped * 0.50).clamp(0.15, 0.55);
    cfg.detector.min_scores = DEFAULT_MIN_SCORES;
    cfg.detector.eager = true;
    cfg.detector.score_mode = ScoreMode::Max;
    cfg.filters.gain_normalizer.enabled = true;
    cfg.filters.band_pass.enabled = true;
    cfg.filters.band_pass.low_cutoff = 80.0;
    cfg.filters.band_pass.high_cutoff = 400.0;
    cfg
}

fn load_models_from_dir(dir: &Path, threshold: f32) -> Result<WakeEngineState, String> {
    let cfg = build_detector_config(threshold);
    let mut detector = Rustpotter::new(&cfg)?;
    let samples_per_frame = detector.get_samples_per_frame();
    let bytes_per_frame = detector.get_bytes_per_frame();
    let manifest = read_manifest(dir);
    let mut loaded_models: Vec<String> = Vec::new();
    let mut models: Vec<WakeModelMeta> = Vec::new();
    let mut meta_by_slug: HashMap<String, WakeModelMeta> = HashMap::new();
    let mut meta_by_label: HashMap<String, WakeModelMeta> = HashMap::new();

    if dir.is_dir() {
        let mut paths: Vec<PathBuf> = fs::read_dir(dir)
            .map_err(|e| format!("failed reading wakewords dir: {e}"))?
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|ext| ext.eq_ignore_ascii_case("rpw"))
            })
            .collect();
        paths.sort();

        for path in paths {
            let slug = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("wakeword")
                .to_string();
            let path_str = path.to_string_lossy().to_string();
            if detector.add_wakeword_from_file(&slug, &path_str).is_ok() {
                let meta = manifest.models.get(&slug).cloned().unwrap_or_else(|| {
                    let fallback_label = slug.replace('-', " ");
                    WakeModelMeta {
                        slug: slug.clone(),
                        label: fallback_label.clone(),
                        phrase: fallback_label,
                        category: "wake".to_string(),
                        threshold: DEFAULT_WAKE_THRESHOLD,
                    }
                });
                loaded_models.push(slug.clone());
                meta_by_label.insert(meta.label.to_ascii_lowercase(), meta.clone());
                meta_by_slug.insert(slug, meta.clone());
                models.push(meta);
            }
        }
    }

    let active = !loaded_models.is_empty();
    Ok(WakeEngineState {
        detector: if active { Some(detector) } else { None },
        loaded_models,
        models,
        meta_by_slug,
        meta_by_label,
        threshold: threshold.clamp(0.35, 0.90),
        samples_per_frame,
        bytes_per_frame,
    })
}

fn reload_engine_locked(state: &mut WakeEngineState, threshold: Option<f32>) -> Result<(), String> {
    let dir = wakewords_dir();
    let th = threshold.unwrap_or(state.threshold);
    let fresh = load_models_from_dir(&dir, th)?;
    *state = fresh;
    Ok(())
}

fn lookup_meta<'a>(state: &'a WakeEngineState, det_name: &str) -> Option<&'a WakeModelMeta> {
    let slug_key = slugify_wake_name(det_name);
    state
        .meta_by_slug
        .get(det_name)
        .or_else(|| state.meta_by_slug.get(&slug_key))
        .or_else(|| state.meta_by_label.get(&det_name.trim().to_ascii_lowercase()))
}

fn run_check_on_state(
    state: &mut WakeEngineState,
    pcm_bytes: &[u8],
    allowed_categories: Option<&[String]>,
) -> WakeRustpotterCheckResult {
    let aligned_len = pcm_bytes.len() - (pcm_bytes.len() % 2);
    let clip_ms = ((aligned_len / 2) as u64 * 1000 / SAMPLE_RATE as u64) as u32;

    let matching_model_count = match allowed_categories {
        Some(cats) if !cats.is_empty() => state
            .models
            .iter()
            .filter(|m| cats.iter().any(|c| c.eq_ignore_ascii_case(&m.category)))
            .count(),
        _ => state.loaded_models.len(),
    };

    if matching_model_count == 0 || aligned_len < 640 || state.bytes_per_frame == 0 {
        return WakeRustpotterCheckResult {
            detected: false,
            slug: None,
            name: None,
            phrase: None,
            category: None,
            score: 0.0,
            avg_score: 0.0,
            matched_at_ms: 0,
            clip_ms,
            loaded_models: matching_model_count,
        };
    }

    let bytes_per_frame = state.bytes_per_frame;
    let Some(detector) = state.detector.as_mut() else {
        return WakeRustpotterCheckResult {
            detected: false,
            slug: None,
            name: None,
            phrase: None,
            category: None,
            score: 0.0,
            avg_score: 0.0,
            matched_at_ms: 0,
            clip_ms,
            loaded_models: 0,
        };
    };

    detector.reset();
    let mut candidates: Vec<(String, f32, f32, u32)> = Vec::new();
    let mut offset = 0usize;
    let mut frame_idx = 0usize;
    let frame_ms = ((bytes_per_frame / 2) as f32 * 1000.0 / SAMPLE_RATE as f32).max(1.0);

    while offset < aligned_len {
        let end = (offset + bytes_per_frame).min(aligned_len);
        let det = if end - offset == bytes_per_frame {
            detector.process_bytes(&pcm_bytes[offset..end])
        } else {
            let mut padded = vec![0u8; bytes_per_frame];
            padded[..(end - offset)].copy_from_slice(&pcm_bytes[offset..end]);
            detector.process_bytes(&padded)
        };
        if let Some(d) = det {
            let at_ms = ((frame_idx as f32) * frame_ms) as u32;
            candidates.push((d.name, d.score, d.avg_score, at_ms));
        }
        offset += bytes_per_frame;
        frame_idx += 1;
    }

    if candidates.is_empty() {
        let silence = vec![0u8; bytes_per_frame];
        for _ in 0..8 {
            if let Some(d) = detector.process_bytes(&silence) {
                candidates.push((d.name, d.score, d.avg_score, clip_ms));
                break;
            }
        }
    }

    detector.reset();

    let mut best: Option<(WakeModelMeta, f32, f32, u32)> = None;
    for (det_name, score, avg_score, at_ms) in candidates {
        let meta = lookup_meta(state, &det_name)
            .cloned()
            .unwrap_or_else(|| WakeModelMeta {
                slug: slugify_wake_name(&det_name),
                label: det_name.clone(),
                phrase: det_name.clone(),
                category: "wake".to_string(),
                threshold: DEFAULT_WAKE_THRESHOLD,
            });
        if let Some(cats) = allowed_categories
            && !cats.is_empty()
            && !cats.iter().any(|c| c.eq_ignore_ascii_case(&meta.category))
        {
            continue;
        }
        if score < meta.threshold {
            continue;
        }
        let replace = best.as_ref().map(|(_, s, _, _)| score > *s).unwrap_or(true);
        if replace {
            best = Some((meta, score, avg_score, at_ms));
        }
    }

    if let Some((meta, score, avg_score, matched_at_ms)) = best {
        WakeRustpotterCheckResult {
            detected: true,
            slug: Some(meta.slug),
            name: Some(meta.label),
            phrase: Some(meta.phrase),
            category: Some(meta.category),
            score,
            avg_score,
            matched_at_ms,
            clip_ms,
            loaded_models: matching_model_count,
        }
    } else {
        WakeRustpotterCheckResult {
            detected: false,
            slug: None,
            name: None,
            phrase: None,
            category: None,
            score: 0.0,
            avg_score: 0.0,
            matched_at_ms: 0,
            clip_ms,
            loaded_models: matching_model_count,
        }
    }
}

fn status_from_state(state: &WakeEngineState, dir: &Path) -> WakeRustpotterStatus {
    WakeRustpotterStatus {
        available: true,
        active: state.detector.is_some() && !state.loaded_models.is_empty(),
        loaded_models: state.loaded_models.clone(),
        models: state.models.clone(),
        wakewords_dir: dir.to_string_lossy().to_string(),
        sample_rate: SAMPLE_RATE,
        samples_per_frame: state.samples_per_frame,
        threshold: state.threshold,
    }
}

/// Returns the live status of all trained `.rpw` acoustic models under `~/.incord/wakewords`.
pub fn wake_rustpotter_status() -> Result<WakeRustpotterStatus, String> {
    let mut state = engine_lock()
        .lock()
        .map_err(|_| "wake engine mutex poisoned".to_string())?;
    if state.detector.is_none() {
        let _ = reload_engine_locked(&mut state, None);
    }
    Ok(status_from_state(&state, &wakewords_dir()))
}

/// Enrolls a custom personal `.rpw` acoustic model from 2..=8 raw 16 kHz mono WAV or PCM16
/// buffers and immediately reloads the detector.
pub fn wake_rustpotter_enroll_buffers(
    name: &str,
    samples: &[Vec<u8>],
    threshold: Option<f32>,
    category: Option<&str>,
    phrase: Option<&str>,
) -> Result<WakeRustpotterStatus, String> {
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return Err("keyword name cannot be empty".into());
    }
    if samples.len() < 2 {
        return Err("record at least 2 samples to build a reliable acoustic model".into());
    }

    let cat = normalize_category(category);
    let canonical_phrase = phrase
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(clean_name)
        .to_string();

    let mut wav_map: HashMap<String, Vec<u8>> = HashMap::new();
    for (idx, raw) in samples.iter().take(8).enumerate() {
        if raw.len() < 3200 {
            return Err(format!(
                "sample {} is too short ({} bytes); speak clearly for ~1 second",
                idx + 1,
                raw.len()
            ));
        }
        let wav = if raw.starts_with(b"RIFF") {
            raw.clone()
        } else {
            pcm16_le_to_wav(raw, SAMPLE_RATE)
        };
        wav_map.insert(format!("sample_{}.wav", idx + 1), wav);
    }

    let th = effective_wake_threshold(&cat, clean_name, &canonical_phrase, threshold);
    let avg_th = (th * 0.50).clamp(0.15, 0.55);
    let wakeword_ref = WakewordRef::new_from_sample_buffers(
        clean_name.to_string(),
        Some(th),
        Some(avg_th),
        wav_map,
        DEFAULT_MFCC_SIZE,
    )?;

    let dir = wakewords_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("failed creating wakewords dir: {e}"))?;
    let slug = slugify_wake_name(clean_name);
    let target = dir.join(format!("{slug}.rpw"));
    let target_str = target.to_string_lossy().to_string();
    wakeword_ref.save_to_file(&target_str)?;

    let mut manifest = read_manifest(&dir);
    manifest.models.insert(
        slug.clone(),
        WakeModelMeta {
            slug,
            label: clean_name.to_string(),
            phrase: canonical_phrase,
            category: cat,
            threshold: th,
        },
    );
    write_manifest(&dir, &manifest)?;

    let mut state = engine_lock()
        .lock()
        .map_err(|_| "wake engine mutex poisoned".to_string())?;
    reload_engine_locked(&mut state, None)?;

    Ok(status_from_state(&state, &dir))
}

/// Deletes a trained `.rpw` model and updates `manifest.json`.
pub fn wake_rustpotter_delete(name: &str) -> Result<WakeRustpotterStatus, String> {
    let dir = wakewords_dir();
    let slug = slugify_wake_name(name);
    let target = dir.join(format!("{slug}.rpw"));
    if target.is_file() {
        fs::remove_file(&target).map_err(|e| format!("failed removing wakeword file: {e}"))?;
    }
    let mut manifest = read_manifest(&dir);
    if manifest.models.remove(&slug).is_some() {
        let _ = write_manifest(&dir, &manifest);
    }
    let mut state = engine_lock()
        .lock()
        .map_err(|_| "wake engine mutex poisoned".to_string())?;
    reload_engine_locked(&mut state, None)?;
    Ok(status_from_state(&state, &dir))
}

/// Scores a 16 kHz mono PCM16 clip against loaded `.rpw` models matching `categories`.
pub fn wake_rustpotter_check_pcm(
    pcm_bytes: &[u8],
    threshold: Option<f32>,
    categories: Option<&[String]>,
) -> Result<WakeRustpotterCheckResult, String> {
    let mut state = engine_lock()
        .lock()
        .map_err(|_| "wake engine mutex poisoned".to_string())?;
    if state.detector.is_none() || threshold.is_some_and(|t| (t - state.threshold).abs() > 0.01) {
        let _ = reload_engine_locked(&mut state, threshold);
    }
    Ok(run_check_on_state(&mut state, pcm_bytes, categories))
}

/// Live cancellable 3-sample VAD microphone capture session for training a Rustpotter preset
/// (Wake word, Watchman Activity word, or Incu shortcut) directly on `cpal`.
pub struct RustpotterTrainingCapture {
    stop: Arc<AtomicBool>,
}

impl RustpotterTrainingCapture {
    #[allow(clippy::type_complexity)]
    pub fn start(
        target_samples: usize,
        on_sample: Arc<dyn Fn(usize) + Send + Sync>,
        on_complete: Arc<dyn Fn(Result<Vec<Vec<u8>>, String>) + Send + Sync>,
    ) -> Result<Self, String> {
        let host = cpal::default_host();
        if host.default_input_device().is_none() {
            return Err("No audio input microphone detected on this system.".into());
        }
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);
        let needed = target_samples.clamp(2, 6);

        std::thread::Builder::new()
            .name("watchman-rpw-train".into())
            .spawn(move || {
                let res = capture_training_clips(stop_bg, needed, on_sample);
                on_complete(res);
            })
            .map_err(|e| format!("Failed to start training microphone thread: {e}"))?;

        Ok(Self { stop })
    }

    pub fn cancel(&self) {
        self.stop.store(true, Ordering::Release);
    }
}

impl Drop for RustpotterTrainingCapture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

fn capture_training_clips(
    stop: Arc<AtomicBool>,
    target_samples: usize,
    on_sample: Arc<dyn Fn(usize) + Send + Sync>,
) -> Result<Vec<Vec<u8>>, String> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| "No audio input microphone detected.".to_string())?;
    let supported = device
        .default_input_config()
        .map_err(|e| format!("Default input config error: {e}"))?;
    let sample_rate = supported.sample_rate().0.max(8_000);
    let channels = supported.channels().max(1);
    let sample_format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();

    struct CaptureState {
        speaking: bool,
        phrase: Vec<i16>,
        speech_started: Option<Instant>,
        last_loud: Option<Instant>,
        clips: Vec<Vec<u8>>,
        done: bool,
    }

    let state = Arc::new(Mutex::new(CaptureState {
        speaking: false,
        phrase: Vec::new(),
        speech_started: None,
        last_loud: None,
        clips: Vec::new(),
        done: false,
    }));

    let process = {
        let state = Arc::clone(&state);
        let on_sample = Arc::clone(&on_sample);
        move |pcm: &[i16]| {
            if pcm.is_empty() {
                return;
            }
            let sum_sq: f64 = pcm
                .iter()
                .map(|&s| {
                    let f = f64::from(s) / 32768.0;
                    f * f
                })
                .sum();
            let rms = (sum_sq / pcm.len() as f64).sqrt() as f32;
            let now = Instant::now();
            let mut notify_count: Option<usize> = None;

            if let Ok(mut st) = state.lock() {
                if st.done {
                    return;
                }
                if rms >= 0.012 {
                    if !st.speaking {
                        st.speaking = true;
                        st.speech_started = Some(now);
                        st.phrase.clear();
                    }
                    st.last_loud = Some(now);
                }
                if st.speaking {
                    st.phrase.extend_from_slice(pcm);
                    let elapsed = st
                        .speech_started
                        .map(|t| now.duration_since(t))
                        .unwrap_or_default();
                    let silent_for = st
                        .last_loud
                        .map(|t| now.duration_since(t))
                        .unwrap_or_default();
                    let finished_phrase = (silent_for >= Duration::from_millis(420)
                        && elapsed >= Duration::from_millis(200))
                        || elapsed >= Duration::from_millis(2_600);
                    if finished_phrase {
                        let samples = std::mem::take(&mut st.phrase);
                        st.speaking = false;
                        st.speech_started = None;
                        st.last_loud = None;
                        let wav = encode_mono_16k_wav(&samples, sample_rate, channels);
                        if wav.len() >= 3_244 {
                            st.clips.push(wav);
                            let count = st.clips.len();
                            notify_count = Some(count);
                            if count >= target_samples {
                                st.done = true;
                            }
                        }
                    }
                }
            }
            if let Some(c) = notify_count {
                on_sample(c);
            }
        }
    };

    let err_fn = |err| {
        crate::app::app_log_line("rpw.train.mic", &format!("{err}"));
    };

    let stream = match sample_format {
        cpal::SampleFormat::F32 => device
            .build_input_stream(
                &config,
                move |data: &[f32], _| {
                    let pcm: Vec<i16> = data
                        .iter()
                        .map(|&s| (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)
                        .collect();
                    process(&pcm);
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("Mic stream error: {e}"))?,
        cpal::SampleFormat::I16 => device
            .build_input_stream(
                &config,
                move |data: &[i16], _| process(data),
                err_fn,
                None,
            )
            .map_err(|e| format!("Mic stream error: {e}"))?,
        cpal::SampleFormat::U16 => device
            .build_input_stream(
                &config,
                move |data: &[u16], _| {
                    let pcm: Vec<i16> = data
                        .iter()
                        .map(|&s| (s as i32 - 32768) as i16)
                        .collect();
                    process(&pcm);
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("Mic stream error: {e}"))?,
        other => return Err(format!("Unsupported mic sample format: {other:?}")),
    };

    stream.play().map_err(|e| format!("Mic play error: {e}"))?;

    let started = Instant::now();
    while !stop.load(Ordering::Acquire) {
        if let Ok(st) = state.lock()
            && st.done
        {
            break;
        }
        if started.elapsed() > Duration::from_secs(90) {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(stream);

    if stop.load(Ordering::Acquire) {
        return Err("Training cancelled.".into());
    }
    let clips = state
        .lock()
        .map_err(|_| "Capture state lock poisoned".to_string())?
        .clips
        .clone();
    if clips.len() < target_samples {
        return Err(format!(
            "Timed out after capturing {}/{target_samples} spoken samples.",
            clips.len()
        ));
    }
    Ok(clips)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synth_tone_pcm(freq_hz: f32, mod_hz: f32, duration_ms: usize, amp: f32) -> Vec<u8> {
        let n = (SAMPLE_RATE as usize * duration_ms) / 1000;
        let mut out = Vec::with_capacity(n * 2);
        for i in 0..n {
            let t = i as f32 / SAMPLE_RATE as f32;
            let f = freq_hz * (1.0 + 0.35 * (2.0 * std::f32::consts::PI * mod_hz * t).sin());
            let env = (std::f32::consts::PI * (i as f32 / n as f32)).sin();
            let s = (2.0 * std::f32::consts::PI * f * t).sin() * env * amp;
            let v = (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
            out.extend_from_slice(&v.to_le_bytes());
        }
        out
    }

    #[test]
    fn rustpotter_supports_multi_category_manifest_and_filtering() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("watchman-rust-rpw-{stamp}"));
        fs::create_dir_all(&dir).unwrap();

        let s1 = synth_tone_pcm(240.0, 3.0, 700, 0.70);
        let s2 = synth_tone_pcm(245.0, 3.1, 720, 0.68);
        let s3 = synth_tone_pcm(238.0, 2.9, 690, 0.72);
        let mut map = HashMap::new();
        map.insert("s1.wav".into(), pcm16_le_to_wav(&s1, SAMPLE_RATE));
        map.insert("s2.wav".into(), pcm16_le_to_wav(&s2, SAMPLE_RATE));
        map.insert("s3.wav".into(), pcm16_le_to_wav(&s3, SAMPLE_RATE));

        let rpw = WakewordRef::new_from_sample_buffers(
            "Open Chrome".into(),
            Some(0.45),
            Some(0.20),
            map,
            DEFAULT_MFCC_SIZE,
        )
        .unwrap();
        rpw.save_to_file(&dir.join("open-chrome.rpw").to_string_lossy())
            .unwrap();

        let mut manifest = WakeManifest::default();
        manifest.models.insert(
            "open-chrome".into(),
            WakeModelMeta {
                slug: "open-chrome".into(),
                label: "Open Chrome".into(),
                phrase: "open chrome".into(),
                category: "incu_shortcut".into(),
                threshold: 0.45,
            },
        );
        write_manifest(&dir, &manifest).unwrap();

        let mut loaded = load_models_from_dir(&dir, 0.45).unwrap();
        assert_eq!(loaded.loaded_models, vec!["open-chrome"]);

        let wake_only = run_check_on_state(&mut loaded, &s1, Some(&["wake".to_string()]));
        assert!(!wake_only.detected);
        assert_eq!(wake_only.loaded_models, 0);

        let active_hit = run_check_on_state(
            &mut loaded,
            &s1,
            Some(&[
                "wake".to_string(),
                "voice_cmd".to_string(),
                "incu_shortcut".to_string(),
            ]),
        );
        assert!(active_hit.detected);
        assert_eq!(active_hit.phrase.as_deref(), Some("open chrome"));
        assert_eq!(active_hit.category.as_deref(), Some("incu_shortcut"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enforces_higher_safety_threshold_for_approve_and_deny() {
        assert!(effective_wake_threshold("voice_cmd", "Approve", "approve", Some(0.45)) >= 0.62);
        assert!(effective_wake_threshold("voice_cmd", "Deny", "deny", None) >= 0.62);
        assert_eq!(
            effective_wake_threshold("wake", "Hey Uma", "Hey Uma", None),
            0.50
        );
        assert_eq!(
            effective_wake_threshold("incu_shortcut", "Open X.com", "open x.com", None),
            0.54
        );
    }
}
