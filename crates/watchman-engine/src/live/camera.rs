//! Cross-platform native webcam enumeration and live RGBA capture via `nokhwa`
//! (Windows Media Foundation, macOS AVFoundation, Linux V4L2 — zero WebView).

#![deny(unsafe_code)]

use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::time::Duration;

use nokhwa::Camera;
use nokhwa::pixel_format::RgbAFormat;
use nokhwa::utils::{CameraIndex, RequestedFormat, RequestedFormatType};
use serde::{Deserialize, Serialize};

use super::LiveFrameRgba;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveCameraDevice {
    pub index: u32,
    pub name: String,
    pub description: String,
}

/// Enumerates connected OS webcams (Windows MSMF / macOS AVFoundation / Linux V4L2).
pub fn list_live_cameras() -> Vec<LiveCameraDevice> {
    let backend = nokhwa::native_api_backend().unwrap_or(nokhwa::utils::ApiBackend::Auto);
    let Ok(list) = nokhwa::query(backend) else {
        return Vec::new();
    };
    list.into_iter()
        .enumerate()
        .map(|(i, info)| {
            let idx = match info.index() {
                CameraIndex::Index(n) => *n,
                CameraIndex::String(_) => i as u32,
            };
            LiveCameraDevice {
                index: idx,
                name: info.human_name(),
                description: info.description().to_string(),
            }
        })
        .collect()
}

/// Live background webcam capture handle. Publishes the latest RGBA frame atomically
/// so the 60 FPS GPU UI thread never blocks on OS camera I/O.
pub struct LiveCameraHandle {
    stop: Arc<AtomicBool>,
    latest: Arc<Mutex<Option<LiveFrameRgba>>>,
    generation: Arc<AtomicU64>,
    last_error: Arc<Mutex<Option<String>>>,
}

impl LiveCameraHandle {
    pub fn start(camera_index: u32, max_edge: u32) -> Result<Self, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let latest: Arc<Mutex<Option<LiveFrameRgba>>> = Arc::new(Mutex::new(None));
        let generation = Arc::new(AtomicU64::new(0));
        let last_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

        let stop_bg = Arc::clone(&stop);
        let latest_bg = Arc::clone(&latest);
        let gen_bg = Arc::clone(&generation);
        let err_bg = Arc::clone(&last_error);

        // Quick open check on background thread so UI stays instant, reporting status via `last_error`.
        std::thread::Builder::new()
            .name(format!("watchman-live-cam-{camera_index}"))
            .spawn(move || {
                let requested = RequestedFormat::new::<RgbAFormat>(
                    RequestedFormatType::AbsoluteHighestFrameRate,
                );
                let mut cam = match Camera::new(CameraIndex::Index(camera_index), requested) {
                    Ok(c) => c,
                    Err(e) => {
                        if let Ok(mut g) = err_bg.lock() {
                            *g = Some(format!("Camera open failed: {e}"));
                        }
                        return;
                    }
                };
                if let Err(e) = cam.open_stream() {
                    if let Ok(mut g) = err_bg.lock() {
                        *g = Some(format!("Camera stream failed: {e}"));
                    }
                    return;
                }
                while !stop_bg.load(Ordering::Acquire) {
                    match cam.frame() {
                        Ok(buf) => {
                            if let Ok(img) = buf.decode_image::<RgbAFormat>() {
                                let frame = LiveFrameRgba::from_rgba_image_mirrored(img, max_edge);
                                if let Ok(mut slot) = latest_bg.lock() {
                                    *slot = Some(frame);
                                }
                                gen_bg.fetch_add(1, Ordering::Release);
                            }
                        }
                        Err(_) => {
                            std::thread::sleep(Duration::from_millis(60));
                        }
                    }
                    std::thread::sleep(Duration::from_millis(38)); // ~24 FPS cap
                }
                let _ = cam.stop_stream();
            })
            .map_err(|e| format!("Failed to spawn camera thread: {e}"))?;

        Ok(Self {
            stop,
            latest,
            generation,
            last_error,
        })
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    pub fn latest_frame(&self) -> Option<LiveFrameRgba> {
        self.latest.lock().ok().and_then(|g| g.clone())
    }

    pub fn last_error(&self) -> Option<String> {
        self.last_error.lock().ok().and_then(|g| g.clone())
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Release);
    }
}

impl Drop for LiveCameraHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}
