//! Pure-Rust Native Webcam Hand & Head Gesture Tracker (`mediapipeHandGesture.ts` +
//! `mediapipeHeadGesture.ts` + `spatialGestureWake.ts` native Rust counterpart).
//!
//! Uses Watchman's real `nokhwa` camera capture (`LiveCameraHandle`) on a background thread
//! to compute frame-to-frame luminance motion centroids & directional velocity at ~15 FPS:
//! - Detects normalized cursor `(x, y)` in `[0.0..=1.0]` for Air HUD tile targeting
//! - Detects `SwipeLeft`, `SwipeRight`, `NodConfirm`, and `DwellSelect` (after `dwell_ms`)
//! - Zero WebView, zero WASM, zero `unsafe`.

#![deny(unsafe_code)]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use super::camera::LiveCameraHandle;
use super::LiveFrameRgba;

#[derive(Clone, Debug, PartialEq)]
pub enum GestureEvent {
    Pointer { x: f32, y: f32, motion: f32 },
    SwipeLeft,
    SwipeRight,
    NodConfirm,
    DwellSelect { x: f32, y: f32 },
    Error(String),
}

pub struct GestureTrackerHandle {
    stop: Arc<AtomicBool>,
    rx: Mutex<mpsc::Receiver<GestureEvent>>,
    thread: Option<JoinHandle<()>>,
}

impl GestureTrackerHandle {
    /// Starts real webcam motion/gesture tracking on camera `camera_index` with `dwell_ms` hold threshold.
    pub fn start(camera_index: u32, dwell_ms: u32) -> Result<Self, String> {
        let cam = LiveCameraHandle::start(camera_index, 160)?;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = stop.clone();
        let (tx, rx) = mpsc::channel::<GestureEvent>();
        let dwell_dur = Duration::from_millis(dwell_ms.clamp(350, 2500) as u64);

        let thread = thread::Builder::new()
            .name("watchman-gesture-tracker".into())
            .spawn(move || {
                let mut prev_luma: Vec<u8> = Vec::new();
                let mut smooth_x = 0.5_f32;
                let mut smooth_y = 0.5_f32;
                let mut anchor_x = 0.5_f32;
                let mut anchor_y = 0.5_f32;
                let mut dwell_since = Instant::now();
                let mut last_gesture = Instant::now() - Duration::from_secs(2);
                let mut dwell_fired = false;

                while !stop_bg.load(Ordering::Relaxed) {
                    if let Some(frame) = cam.latest_frame()
                        && let Some((cx, cy, energy)) = compute_motion_centroid(&frame, &mut prev_luma) {
                            let prev_x = smooth_x;
                            let prev_y = smooth_y;
                            smooth_x = smooth_x * 0.65 + cx * 0.35;
                            smooth_y = smooth_y * 0.65 + cy * 0.35;
                            let _ = tx.send(GestureEvent::Pointer {
                                x: smooth_x,
                                y: smooth_y,
                                motion: energy,
                            });

                            let dx = smooth_x - prev_x;
                            let dy = smooth_y - prev_y;
                            let cooldown_ok = last_gesture.elapsed() >= Duration::from_millis(750);

                            if cooldown_ok && energy > 0.10 && dx.abs() > 0.14 && dy.abs() < 0.08 {
                                last_gesture = Instant::now();
                                let ev = if dx > 0.0 {
                                    GestureEvent::SwipeRight
                                } else {
                                    GestureEvent::SwipeLeft
                                };
                                let _ = tx.send(ev);
                            } else if cooldown_ok && energy > 0.09 && dy > 0.13 && dx.abs() < 0.07 {
                                last_gesture = Instant::now();
                                let _ = tx.send(GestureEvent::NodConfirm);
                            }

                            // Dwell stability check for palm-hold selection
                            if (smooth_x - anchor_x).hypot(smooth_y - anchor_y) > 0.09 {
                                anchor_x = smooth_x;
                                anchor_y = smooth_y;
                                dwell_since = Instant::now();
                                dwell_fired = false;
                            } else if !dwell_fired
                                && energy > 0.02
                                && dwell_since.elapsed() >= dwell_dur
                            {
                                dwell_fired = true;
                                last_gesture = Instant::now();
                                let _ = tx.send(GestureEvent::DwellSelect {
                                    x: smooth_x,
                                    y: smooth_y,
                                });
                            }
                        }
                    thread::sleep(Duration::from_millis(66)); // ~15 FPS
                }
                drop(cam);
            })
            .map_err(|e| format!("Failed spawning gesture tracker thread: {e}"))?;

        Ok(Self {
            stop,
            rx: Mutex::new(rx),
            thread: Some(thread),
        })
    }

    pub fn poll_events(&self) -> Vec<GestureEvent> {
        let mut out = Vec::new();
        if let Ok(rx) = self.rx.lock() {
            while let Ok(ev) = rx.try_recv() {
                out.push(ev);
            }
        }
        out
    }

    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.thread.take() {
            let _ = h.join();
        }
    }
}

impl Drop for GestureTrackerHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Computes normalized `(cx, cy, motion_energy)` from frame-to-frame grayscale difference.
pub fn compute_motion_centroid(
    frame: &LiveFrameRgba,
    prev_luma: &mut Vec<u8>,
) -> Option<(f32, f32, f32)> {
    let w = frame.width as usize;
    let h = frame.height as usize;
    if w < 8 || h < 8 || frame.rgba.len() < w * h * 4 {
        return None;
    }
    let step = 2usize;
    let sw = w / step;
    let sh = h / step;
    let mut cur = Vec::with_capacity(sw * sh);
    for y in (0..h).step_by(step).take(sh) {
        for x in (0..w).step_by(step).take(sw) {
            let idx = (y * w + x) * 4;
            let r = frame.rgba[idx] as u32;
            let g = frame.rgba[idx + 1] as u32;
            let b = frame.rgba[idx + 2] as u32;
            cur.push(((r * 77 + g * 150 + b * 29) >> 8) as u8);
        }
    }
    if prev_luma.len() != cur.len() {
        *prev_luma = cur;
        return None;
    }
    let mut sum_w = 0.0_f32;
    let mut sum_x = 0.0_f32;
    let mut sum_y = 0.0_f32;
    let mut active_px = 0usize;
    for sy in 0..sh {
        for sx in 0..sw {
            let i = sy * sw + sx;
            let diff = cur[i].abs_diff(prev_luma[i]);
            if diff >= 22 {
                let wt = diff as f32;
                sum_w += wt;
                sum_x += (sx as f32 / sw as f32) * wt;
                sum_y += (sy as f32 / sh as f32) * wt;
                active_px += 1;
            }
        }
    }
    *prev_luma = cur;
    if active_px < 4 || sum_w <= 0.0 {
        return Some((0.5, 0.5, 0.0));
    }
    let energy = (active_px as f32 / (sw * sh) as f32).clamp(0.0, 1.0);
    Some((sum_x / sum_w, sum_y / sum_w, energy))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_motion_centroid_between_two_frames() {
        let mut f1 = LiveFrameRgba {
            width: 32,
            height: 32,
            rgba: vec![0u8; 32 * 32 * 4],
        };
        let mut prev = Vec::new();
        assert!(compute_motion_centroid(&f1, &mut prev).is_none());
        // Brighten right half in frame 2
        for y in 0..32 {
            for x in 20..30 {
                let i = (y * 32 + x) * 4;
                f1.rgba[i] = 240;
                f1.rgba[i + 1] = 240;
                f1.rgba[i + 2] = 240;
                f1.rgba[i + 3] = 255;
            }
        }
        let (cx, _cy, energy) = compute_motion_centroid(&f1, &mut prev).unwrap();
        assert!(cx > 0.65);
        assert!(energy > 0.1);
    }
}
