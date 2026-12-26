//! Pure-Rust Watchman Live backend (`WatchmanLiveStage` counterpart):
//! - `links` — canonical `live.incord.ai` room IDs, slugs, and share URLs
//! - `screen` — cross-platform native monitor & open-window enumeration + live capture (`xcap`)
//! - `camera` — cross-platform native webcam discovery & live RGBA capture (`nokhwa`)
//! - `meeting` — Uma Talk / On-Demand / Silent meeting scribe, auto-saved Watchman Notes,
//!   local recordings folder (`Videos/Watchman Live` / `Movies/Watchman Live`), and
//!   post-call 16 kHz WAV STT decoder + Inmem AI DNA KB ingestion
//! - `room_control` — live `live.incord.ai` room join grant, password lock, and guest
//!   microphone moderation (`Open` / `Mute on Join` / `Hard Mute` / Speak Requests)

#![deny(unsafe_code)]

pub mod camera;
pub mod gestures;
pub mod links;
pub mod meeting;
pub mod moq_quic;
pub mod moq_wire;
pub mod room_control;
pub mod screen;
pub mod transport;

use std::io::Cursor;

use base64::Engine as _;
use image::{ImageFormat, RgbaImage, imageops::FilterType};

pub use camera::*;
pub use gestures::*;
pub use links::*;
pub use meeting::*;
pub use moq_quic::*;
pub use moq_wire::*;
pub use room_control::*;
pub use screen::*;
pub use transport::*;

/// Decoded RGBA8888 frame ready for zero-copy upload to a Rune GPU `Surface` (`pixels_fit`)
/// or JPEG/PNG snapshot encoding for Uma Live Vision.
#[derive(Clone, Debug)]
pub struct LiveFrameRgba {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl LiveFrameRgba {
    pub fn from_rgba_image(img: RgbaImage, max_edge: u32) -> Self {
        Self::from_rgba_image_opts(img, max_edge, false)
    }

    pub fn from_rgba_image_mirrored(img: RgbaImage, max_edge: u32) -> Self {
        Self::from_rgba_image_opts(img, max_edge, true)
    }

    fn from_rgba_image_opts(img: RgbaImage, max_edge: u32, mirror_x: bool) -> Self {
        let max_e = max_edge.max(64);
        let (w, h) = img.dimensions();
        let resized = if w > max_e || h > max_e {
            let scale = (max_e as f32 / w.max(h).max(1) as f32).min(1.0);
            let nw = ((w as f32 * scale).round() as u32).max(1);
            let nh = ((h as f32 * scale).round() as u32).max(1);
            image::imageops::resize(&img, nw, nh, FilterType::Triangle)
        } else {
            img
        };
        let final_img = if mirror_x {
            image::imageops::flip_horizontal(&resized)
        } else {
            resized
        };
        let (rw, rh) = final_img.dimensions();
        Self {
            width: rw,
            height: rh,
            rgba: final_img.into_raw(),
        }
    }

    /// Encodes this RGBA frame to a base64 JPEG string bounded by `max_edge` for Uma Live Vision.
    pub fn to_jpeg_base64(&self, max_edge: u32) -> Result<String, String> {
        let bytes = self.to_jpeg_bytes(max_edge)?;
        Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    pub fn to_jpeg_bytes(&self, max_edge: u32) -> Result<Vec<u8>, String> {
        let Some(img) = RgbaImage::from_raw(self.width, self.height, self.rgba.clone()) else {
            return Err("Invalid RGBA buffer dimensions.".into());
        };
        let max_e = max_edge.max(128);
        let (w, h) = img.dimensions();
        let final_rgba = if w > max_e || h > max_e {
            let scale = (max_e as f32 / w.max(h).max(1) as f32).min(1.0);
            let nw = ((w as f32 * scale).round() as u32).max(1);
            let nh = ((h as f32 * scale).round() as u32).max(1);
            image::imageops::resize(&img, nw, nh, FilterType::Triangle)
        } else {
            img
        };
        let rgb = image::DynamicImage::ImageRgba8(final_rgba).to_rgb8();
        let mut out = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(rgb)
            .write_to(&mut out, ImageFormat::Jpeg)
            .map_err(|e| format!("JPEG encode failed: {e}"))?;
        Ok(out.into_inner())
    }
}
