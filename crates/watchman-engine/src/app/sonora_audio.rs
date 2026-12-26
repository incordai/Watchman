// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Pure-Rust WebRTC audio capture denoiser powered by `sonora`.
//!
//! Runs High-Pass Filtering (cuts desk thumps / AC rumble), WebRTC Noise Suppression
//! (`NoiseSuppressionLevel::High`, ~18 dB stationary & room noise attenuation), and
//! Adaptive Digital AGC2 on 16 kHz mono signed-16 little-endian PCM clips in 10 ms
//! (160-sample) frames before both `rustpotter` acoustic spotting and STT transcription.

#![deny(unsafe_code)]

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use sonora::config::{
    AdaptiveDigital, FixedDigital, GainController2, HighPassFilter, NoiseSuppression,
    NoiseSuppressionLevel,
};
use sonora::{AudioProcessing, Config, StreamConfig};

const SAMPLE_RATE_HZ: u32 = 16_000;
const CHANNELS: u16 = 1;
/// 10 ms frame at 16 kHz mono = 160 samples (320 bytes of PCM16 LE).
const FRAME_SAMPLES: usize = 160;
/// Reset noise estimator if idle for more than 45s (e.g. user moved to a different room/mic).
const IDLE_RESET_AFTER: Duration = Duration::from_secs(45);

fn build_apm() -> AudioProcessing {
    let config = Config {
        high_pass_filter: Some(HighPassFilter::default()),
        noise_suppression: Some(NoiseSuppression {
            level: NoiseSuppressionLevel::High,
            analyze_linear_aec_output_when_available: false,
        }),
        gain_controller2: Some(GainController2 {
            input_volume_controller: false,
            adaptive_digital: Some(AdaptiveDigital {
                headroom_db: 5.0,
                max_gain_db: 24.0,
                initial_gain_db: 6.0,
                max_gain_change_db_per_second: 6.0,
                max_output_noise_level_dbfs: -50.0,
            }),
            fixed_digital: FixedDigital { gain_db: 0.0 },
        }),
        ..Default::default()
    };
    AudioProcessing::builder()
        .config(config)
        .capture_config(StreamConfig::new(SAMPLE_RATE_HZ, CHANNELS))
        .build()
}

struct SonoraState {
    apm: AudioProcessing,
    last_used: Instant,
}

impl SonoraState {
    fn new() -> Self {
        Self {
            apm: build_apm(),
            last_used: Instant::now(),
        }
    }

    fn reset_if_idle(&mut self) {
        if self.last_used.elapsed() > IDLE_RESET_AFTER {
            self.apm = build_apm();
        }
        self.last_used = Instant::now();
    }

    fn process_pcm16_le(&mut self, pcm_bytes: &[u8]) -> Result<Vec<u8>, String> {
        self.reset_if_idle();
        process_pcm16_le_with_apm(&mut self.apm, pcm_bytes)
    }

    fn process_mono16k_i16(&mut self, samples: &[i16]) -> Result<Vec<i16>, String> {
        self.reset_if_idle();
        process_mono16k_i16_with_apm(&mut self.apm, samples)
    }
}

fn state_lock() -> &'static Mutex<SonoraState> {
    static STATE: OnceLock<Mutex<SonoraState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(SonoraState::new()))
}

fn process_pcm16_le_with_apm(
    apm: &mut AudioProcessing,
    pcm_bytes: &[u8],
) -> Result<Vec<u8>, String> {
    let aligned_bytes = pcm_bytes.len() - (pcm_bytes.len() % 2);
    if aligned_bytes == 0 {
        return Ok(Vec::new());
    }
    let total_samples = aligned_bytes / 2;
    let mut out = Vec::with_capacity(aligned_bytes);
    let mut src_frame = [0i16; FRAME_SAMPLES];
    let mut dst_frame = [0i16; FRAME_SAMPLES];

    let mut sample_idx = 0usize;
    while sample_idx < total_samples {
        let count = (total_samples - sample_idx).min(FRAME_SAMPLES);
        for (i, slot) in src_frame.iter_mut().take(count).enumerate() {
            let byte_off = (sample_idx + i) * 2;
            *slot = i16::from_le_bytes([pcm_bytes[byte_off], pcm_bytes[byte_off + 1]]);
        }
        if count < FRAME_SAMPLES {
            src_frame[count..].fill(0);
        }
        apm.process_capture_i16(&src_frame, &mut dst_frame)
            .map_err(|e| format!("sonora process_capture_i16 failed: {e}"))?;
        for &sample in &dst_frame[..count] {
            out.extend_from_slice(&sample.to_le_bytes());
        }
        sample_idx += count;
    }

    Ok(out)
}

fn process_mono16k_i16_with_apm(
    apm: &mut AudioProcessing,
    samples: &[i16],
) -> Result<Vec<i16>, String> {
    if samples.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::with_capacity(samples.len());
    let mut src_frame = [0i16; FRAME_SAMPLES];
    let mut dst_frame = [0i16; FRAME_SAMPLES];

    let mut sample_idx = 0usize;
    while sample_idx < samples.len() {
        let count = (samples.len() - sample_idx).min(FRAME_SAMPLES);
        src_frame[..count].copy_from_slice(&samples[sample_idx..sample_idx + count]);
        if count < FRAME_SAMPLES {
            src_frame[count..].fill(0);
        }
        apm.process_capture_i16(&src_frame, &mut dst_frame)
            .map_err(|e| format!("sonora process_capture_i16 failed: {e}"))?;
        out.extend_from_slice(&dst_frame[..count]);
        sample_idx += count;
    }

    Ok(out)
}

/// Denoise a 16 kHz mono signed-16 little-endian PCM buffer using WebRTC APM (`sonora`).
/// Preserves exact aligned byte length.
pub fn denoise_pcm16_le(pcm_bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut guard = state_lock()
        .lock()
        .map_err(|_| "sonora audio mutex poisoned".to_string())?;
    guard.process_pcm16_le(pcm_bytes)
}

/// Denoise 16 kHz mono `i16` PCM samples using WebRTC APM (`sonora`).
/// Falls back to returning the original samples unchanged if the APM reports an error.
pub fn denoise_mono16k_i16(samples: &[i16]) -> Vec<i16> {
    if samples.is_empty() {
        return Vec::new();
    }
    match state_lock().lock() {
        Ok(mut guard) => match guard.process_mono16k_i16(samples) {
            Ok(cleaned) => cleaned,
            Err(err) => {
                crate::app::app_log_line("voice.sonora", &format!("denoise.err err={err}"));
                samples.to_vec()
            }
        },
        Err(_) => {
            crate::app::app_log_line("voice.sonora", "denoise.err err=mutex_poisoned");
            samples.to_vec()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rms_i16_le(bytes: &[u8]) -> f64 {
        let n = bytes.len() / 2;
        if n == 0 {
            return 0.0;
        }
        let mut sum = 0.0f64;
        for chunk in bytes.as_chunks::<2>().0 {
            let s = i16::from_le_bytes([chunk[0], chunk[1]]) as f64 / 32768.0;
            sum += s * s;
        }
        (sum / n as f64).sqrt()
    }

    fn synth_stationary_noise(duration_ms: usize, amp: f32) -> Vec<u8> {
        let n = (SAMPLE_RATE_HZ as usize * duration_ms) / 1000;
        let mut out = Vec::with_capacity(n * 2);
        // Deterministic xorshift32 white-noise generator for reproducible tests.
        let mut seed: u32 = 0x1234_5678;
        for _ in 0..n {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            let unit = (seed as f32 / u32::MAX as f32) * 2.0 - 1.0;
            let s = (unit * amp).clamp(-1.0, 1.0);
            let v = (s * i16::MAX as f32) as i16;
            out.extend_from_slice(&v.to_le_bytes());
        }
        out
    }

    #[test]
    fn preserves_exact_aligned_length_including_partial_tail_frame() {
        let mut apm = build_apm();
        // 355 samples = 2 full 160-sample frames + 35 tail samples = 710 bytes (+1 odd trailing byte).
        let mut input = vec![0u8; 711];
        for i in 0..355usize {
            let v = ((i as f32 * 0.1).sin() * 4000.0) as i16;
            let b = v.to_le_bytes();
            input[i * 2] = b[0];
            input[i * 2 + 1] = b[1];
        }
        let out = process_pcm16_le_with_apm(&mut apm, &input).expect("denoise ok");
        assert_eq!(out.len(), 710);

        let mut apm2 = build_apm();
        let samples: Vec<i16> = (0..355usize)
            .map(|i| ((i as f32 * 0.1).sin() * 4000.0) as i16)
            .collect();
        let out_i16 = process_mono16k_i16_with_apm(&mut apm2, &samples).expect("denoise i16 ok");
        assert_eq!(out_i16.len(), 355);
    }

    #[test]
    fn attenuates_stationary_background_noise_after_warmup() {
        let mut apm = build_apm();
        let noisy = synth_stationary_noise(1500, 0.08);
        let cleaned = process_pcm16_le_with_apm(&mut apm, &noisy).expect("denoise ok");
        assert_eq!(cleaned.len(), noisy.len());
        // Measure the second half (after WebRTC NS converges on the noise spectrum).
        let half = (noisy.len() / 2) & !1;
        let in_rms = rms_i16_le(&noisy[half..]);
        let out_rms = rms_i16_le(&cleaned[half..]);
        assert!(
            out_rms < in_rms * 0.5,
            "expected sonora NS to cut stationary noise by >50% (in={in_rms:.5}, out={out_rms:.5})"
        );
    }

    #[test]
    fn suppresses_subsonic_dc_rumble_via_high_pass_filter() {
        let mut apm = build_apm();
        let n = SAMPLE_RATE_HZ as usize; // 1.0 s of 20 Hz desk/AC rumble
        let mut rumble = Vec::with_capacity(n * 2);
        for i in 0..n {
            let t = i as f32 / SAMPLE_RATE_HZ as f32;
            let v = ((2.0 * std::f32::consts::PI * 20.0 * t).sin() * 0.25 * i16::MAX as f32) as i16;
            rumble.extend_from_slice(&v.to_le_bytes());
        }
        let cleaned = process_pcm16_le_with_apm(&mut apm, &rumble).expect("denoise ok");
        let half = (rumble.len() / 2) & !1;
        let in_rms = rms_i16_le(&rumble[half..]);
        let out_rms = rms_i16_le(&cleaned[half..]);
        assert!(
            out_rms < in_rms * 0.35,
            "expected high-pass filter to attenuate 20 Hz rumble (in={in_rms:.5}, out={out_rms:.5})"
        );
    }
}
