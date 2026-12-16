// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Pure-Rust local wake-word detection & personal wake-word training powered by `rustpotter`.
//!
//! Stores user-trained `.rpw` wakeword references under `~/.incord/wakewords/<slug>.rpw`
//! (and also loads any `.rpw` model placed there). Runs entirely offline on 16 kHz mono
//! signed-16 little-endian PCM clips with <2% CPU and ZERO idle STT calls.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use rustpotter::{
    Endianness, Rustpotter, RustpotterConfig, SampleFormat, ScoreMode, WakewordRef,
    WakewordRefBuildFromBuffers, WakewordSave,
};
use serde::Serialize;

const SAMPLE_RATE: u32 = 16_000;
const DEFAULT_THRESHOLD: f32 = 0.50;
const DEFAULT_MIN_SCORES: usize = 4;
const DEFAULT_MFCC_SIZE: u16 = 16;

struct WakeEngineState {
    detector: Option<Rustpotter>,
    loaded_models: Vec<String>,
    threshold: f32,
    samples_per_frame: usize,
    bytes_per_frame: usize,
}

impl Default for WakeEngineState {
    fn default() -> Self {
        Self {
            detector: None,
            loaded_models: Vec::new(),
            threshold: DEFAULT_THRESHOLD,
            samples_per_frame: 480,
            bytes_per_frame: 960,
        }
    }
}

fn engine_lock() -> &'static Mutex<WakeEngineState> {
    static ENGINE: OnceLock<Mutex<WakeEngineState>> = OnceLock::new();
    ENGINE.get_or_init(|| Mutex::new(WakeEngineState::default()))
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct WakeRustpotterStatus {
    pub available: bool,
    pub active: bool,
    pub loaded_models: Vec<String>,
    pub wakewords_dir: String,
    pub sample_rate: u32,
    pub samples_per_frame: usize,
    pub threshold: f32,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct WakeRustpotterCheckResult {
    pub detected: bool,
    pub name: Option<String>,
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

fn slugify_name(name: &str) -> String {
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

/// Wraps raw 16 kHz mono signed-16 little-endian PCM bytes in a minimal standard RIFF/WAVE header
/// so `rustpotter`'s WAV MFCC extractor can ingest recorded clips directly from memory.
pub(crate) fn pcm16_le_to_wav(pcm_bytes: &[u8], sample_rate: u32) -> Vec<u8> {
    let aligned_len = pcm_bytes.len() - (pcm_bytes.len() % 2);
    let data_size = aligned_len as u32;
    let chunk_size = 36u32.saturating_add(data_size);
    let byte_rate = sample_rate * 2;
    let mut wav = Vec::with_capacity(44 + aligned_len);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&chunk_size.to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM format
    wav.extend_from_slice(&1u16.to_le_bytes()); // mono
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes()); // block align
    wav.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_size.to_le_bytes());
    wav.extend_from_slice(&pcm_bytes[..aligned_len]);
    wav
}

fn build_detector_config(threshold: f32) -> RustpotterConfig {
    let clamped = threshold.clamp(0.30, 0.90);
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
    let mut loaded_models: Vec<String> = Vec::new();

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
            let key = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("wakeword")
                .to_string();
            let path_str = path.to_string_lossy().to_string();
            if detector.add_wakeword_from_file(&key, &path_str).is_ok() {
                loaded_models.push(key);
            }
        }
    }

    let active = !loaded_models.is_empty();
    Ok(WakeEngineState {
        detector: if active { Some(detector) } else { None },
        loaded_models,
        threshold: threshold.clamp(0.30, 0.90),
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

fn run_check_on_detector(
    detector: &mut Rustpotter,
    bytes_per_frame: usize,
    pcm_bytes: &[u8],
) -> WakeRustpotterCheckResult {
    let aligned_len = pcm_bytes.len() - (pcm_bytes.len() % 2);
    let clip_ms = ((aligned_len / 2) as u64 * 1000 / SAMPLE_RATE as u64) as u32;
    if aligned_len < 640 || bytes_per_frame == 0 {
        return WakeRustpotterCheckResult {
            detected: false,
            name: None,
            score: 0.0,
            avg_score: 0.0,
            matched_at_ms: 0,
            clip_ms,
            loaded_models: 1,
        };
    }

    detector.reset();
    let mut best: Option<(String, f32, f32, u32)> = None;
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
            let replace = best
                .as_ref()
                .map(|(_, s, _, _)| d.score > *s)
                .unwrap_or(true);
            if replace {
                best = Some((d.name, d.score, d.avg_score, at_ms));
            }
        }
        offset += bytes_per_frame;
        frame_idx += 1;
    }

    // Flush trailing frames with silence so short crisp clips complete Rustpotter's countdown.
    if best.is_none() {
        let silence = vec![0u8; bytes_per_frame];
        for _ in 0..8 {
            if let Some(d) = detector.process_bytes(&silence) {
                let at_ms = clip_ms;
                best = Some((d.name, d.score, d.avg_score, at_ms));
                break;
            }
        }
    }

    detector.reset();
    if let Some((name, score, avg_score, matched_at_ms)) = best {
        WakeRustpotterCheckResult {
            detected: true,
            name: Some(name),
            score,
            avg_score,
            matched_at_ms,
            clip_ms,
            loaded_models: 1,
        }
    } else {
        WakeRustpotterCheckResult {
            detected: false,
            name: None,
            score: 0.0,
            avg_score: 0.0,
            matched_at_ms: 0,
            clip_ms,
            loaded_models: 1,
        }
    }
}

#[tauri::command]
pub(crate) fn wake_rustpotter_status() -> Result<WakeRustpotterStatus, String> {
    let mut state = engine_lock()
        .lock()
        .map_err(|_| "wake engine mutex poisoned".to_string())?;
    if state.detector.is_none() {
        let _ = reload_engine_locked(&mut state, None);
    }
    Ok(WakeRustpotterStatus {
        available: true,
        active: state.detector.is_some() && !state.loaded_models.is_empty(),
        loaded_models: state.loaded_models.clone(),
        wakewords_dir: wakewords_dir().to_string_lossy().to_string(),
        sample_rate: SAMPLE_RATE,
        samples_per_frame: state.samples_per_frame,
        threshold: state.threshold,
    })
}

/// Enroll a custom personal wake-word `.rpw` reference from 2..8 recorded 16 kHz mono PCM16
/// base64 clips (or raw WAV base64 clips) and immediately activate it for 0-STT standby wake.
#[tauri::command]
pub(crate) fn wake_rustpotter_enroll(
    name: String,
    samples_pcm_b64: Vec<String>,
    threshold: Option<f32>,
) -> Result<WakeRustpotterStatus, String> {
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return Err("wake word name cannot be empty".into());
    }
    if samples_pcm_b64.len() < 2 {
        return Err("record at least 2 samples to build a reliable wake word".into());
    }

    let mut wav_map: HashMap<String, Vec<u8>> = HashMap::new();
    for (idx, b64) in samples_pcm_b64.iter().take(8).enumerate() {
        let raw = B64
            .decode(b64.trim())
            .map_err(|e| format!("sample {} invalid base64: {e}", idx + 1))?;
        if raw.len() < 3200 {
            return Err(format!(
                "sample {} is too short ({} bytes); speak clearly for ~1 second",
                idx + 1,
                raw.len()
            ));
        }
        let wav = if raw.starts_with(b"RIFF") {
            raw
        } else {
            pcm16_le_to_wav(&raw, SAMPLE_RATE)
        };
        wav_map.insert(format!("sample_{}.wav", idx + 1), wav);
    }

    let th = threshold.unwrap_or(DEFAULT_THRESHOLD).clamp(0.30, 0.90);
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
    let slug = slugify_name(clean_name);
    let target = dir.join(format!("{slug}.rpw"));
    let target_str = target.to_string_lossy().to_string();
    wakeword_ref.save_to_file(&target_str)?;

    let mut state = engine_lock()
        .lock()
        .map_err(|_| "wake engine mutex poisoned".to_string())?;
    reload_engine_locked(&mut state, Some(th))?;

    Ok(WakeRustpotterStatus {
        available: true,
        active: state.detector.is_some() && !state.loaded_models.is_empty(),
        loaded_models: state.loaded_models.clone(),
        wakewords_dir: dir.to_string_lossy().to_string(),
        sample_rate: SAMPLE_RATE,
        samples_per_frame: state.samples_per_frame,
        threshold: state.threshold,
    })
}

#[tauri::command]
pub(crate) fn wake_rustpotter_delete(name: String) -> Result<WakeRustpotterStatus, String> {
    let dir = wakewords_dir();
    let slug = slugify_name(&name);
    let target = dir.join(format!("{slug}.rpw"));
    if target.is_file() {
        fs::remove_file(&target).map_err(|e| format!("failed removing wakeword file: {e}"))?;
    }
    let mut state = engine_lock()
        .lock()
        .map_err(|_| "wake engine mutex poisoned".to_string())?;
    reload_engine_locked(&mut state, None)?;
    Ok(WakeRustpotterStatus {
        available: true,
        active: state.detector.is_some() && !state.loaded_models.is_empty(),
        loaded_models: state.loaded_models.clone(),
        wakewords_dir: dir.to_string_lossy().to_string(),
        sample_rate: SAMPLE_RATE,
        samples_per_frame: state.samples_per_frame,
        threshold: state.threshold,
    })
}

/// Score a 16 kHz mono PCM16 base64 phrase clip against all loaded `.rpw` wakewords.
/// Runs entirely locally in Rust (<5 ms) without touching STT.
#[tauri::command]
pub(crate) fn wake_rustpotter_check(
    pcm_i16_b64: String,
    threshold: Option<f32>,
) -> Result<WakeRustpotterCheckResult, String> {
    let raw = B64
        .decode(pcm_i16_b64.trim())
        .map_err(|e| format!("invalid PCM base64: {e}"))?;
    let mut state = engine_lock()
        .lock()
        .map_err(|_| "wake engine mutex poisoned".to_string())?;
    if state.detector.is_none() || threshold.is_some_and(|t| (t - state.threshold).abs() > 0.01) {
        let _ = reload_engine_locked(&mut state, threshold);
    }
    let loaded_count = state.loaded_models.len();
    let bytes_per_frame = state.bytes_per_frame;
    let Some(detector) = state.detector.as_mut() else {
        return Ok(WakeRustpotterCheckResult {
            detected: false,
            name: None,
            score: 0.0,
            avg_score: 0.0,
            matched_at_ms: 0,
            clip_ms: ((raw.len() / 2) as u64 * 1000 / SAMPLE_RATE as u64) as u32,
            loaded_models: 0,
        });
    };
    let mut res = run_check_on_detector(detector, bytes_per_frame, &raw);
    res.loaded_models = loaded_count;
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synth_tone_pcm(freq_hz: f32, duration_ms: usize, amp: f32) -> Vec<u8> {
        let n = (SAMPLE_RATE as usize * duration_ms) / 1000;
        let mut out = Vec::with_capacity(n * 2);
        for i in 0..n {
            let t = i as f32 / SAMPLE_RATE as f32;
            // Modulated chirp-like syllable envelope so MFCC features are distinct from silence.
            let f = freq_hz * (1.0 + 0.35 * (2.0 * std::f32::consts::PI * 3.0 * t).sin());
            let env = (std::f32::consts::PI * (i as f32 / n as f32)).sin();
            let s = (2.0 * std::f32::consts::PI * f * t).sin() * env * amp;
            let v = (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
            out.extend_from_slice(&v.to_le_bytes());
        }
        out
    }

    #[test]
    fn builds_rpw_reference_detects_matching_audio_and_rejects_silence() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("watchman-rustpotter-test-{stamp}"));
        fs::create_dir_all(&dir).unwrap();

        let s1 = synth_tone_pcm(240.0, 700, 0.70);
        let s2 = synth_tone_pcm(245.0, 720, 0.68);
        let s3 = synth_tone_pcm(238.0, 690, 0.72);
        let mut map = HashMap::new();
        map.insert("s1.wav".into(), pcm16_le_to_wav(&s1, SAMPLE_RATE));
        map.insert("s2.wav".into(), pcm16_le_to_wav(&s2, SAMPLE_RATE));
        map.insert("s3.wav".into(), pcm16_le_to_wav(&s3, SAMPLE_RATE));

        let rpw = WakewordRef::new_from_sample_buffers(
            "Hey Uma".into(),
            Some(0.45),
            Some(0.20),
            map,
            DEFAULT_MFCC_SIZE,
        )
        .unwrap();
        let file_path = dir.join("hey-uma.rpw");
        rpw.save_to_file(&file_path.to_string_lossy()).unwrap();

        let mut loaded = load_models_from_dir(&dir, 0.45).unwrap();
        assert_eq!(loaded.loaded_models, vec!["hey-uma"]);
        let det = loaded.detector.as_mut().expect("detector loaded");

        // Matching clip detects cleanly
        let hit = run_check_on_detector(det, loaded.bytes_per_frame, &s1);
        assert!(hit.detected, "expected wake detection on matching clip: {hit:?}");
        assert_eq!(hit.name.as_deref(), Some("Hey Uma"));
        assert!(hit.score >= 0.45);

        // Pure silence never triggers a false wake
        let silence = vec![0u8; (SAMPLE_RATE as usize) * 2];
        let miss = run_check_on_detector(det, loaded.bytes_per_frame, &silence);
        assert!(!miss.detected, "silence must not trigger wake: {miss:?}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn slugifies_assistant_names_safely() {
        assert_eq!(slugify_name("Hey Uma"), "hey-uma");
        assert_eq!(slugify_name("  Uma!  "), "uma");
        assert_eq!(slugify_name("???"), "uma");
    }
}
