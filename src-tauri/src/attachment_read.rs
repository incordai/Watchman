//! Attachments read ON THIS COMPUTER before the AI sees them (the owner,
//! 2026-11-03: "decode docs, images, video and audio so the AI is cheap"). A
//! file dropped into a session or the chat box is read by the bundled
//! Inbrowse (`web_reader.rs`) and Watchman's own engine, and the agent is
//! handed its text instead of the file:
//!   * documents (PDF, Word, PowerPoint, OpenDocument, spreadsheets, CSV):
//!     `inbrowse extract` → their text;
//!   * images: `inbrowse ocr` (the engine's OCR, `POST /v1/ocr`) → the text in
//!     them; an image with no text in it is left as an image, since only its
//!     picture says anything;
//!   * video (MP4, WebM, Matroska, QuickTime) and audio that Inbrowse decodes
//!     (M4A/AAC, and WAV read directly): `inbrowse media --ocr` → captions, the
//!     text on its frames, and its sound as 16 kHz WAV, transcribed by the
//!     engine's speech-to-text (`POST /v1/memory/stt/transcribe`, at most 30 s
//!     a call, so in [`CHUNK_SECS`] pieces).
//! Anything else, or anything that fails, answers `None` and the file goes to
//! the agent as before. Called by `sessions/model/attachments.ts`
//! `prepareAttachments` when Settings › Sessions "Read attachments on this
//! computer" is on.

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;

/// The most text handed on per file; the rest is cut, and the answer says so.
pub(crate) const MAX_TEXT_CHARS: usize = 40_000;
/// Seconds of audio per speech-to-text call (the engine takes at most 30).
pub(crate) const CHUNK_SECS: usize = 28;
/// The most audio transcribed per file.
pub(crate) const MAX_AUDIO_SECS: usize = 20 * 60;
const STT_RATE: usize = 16_000;

/// What a file was read as.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Document,
    Image,
    Video,
    Audio,
}

/// A file's kind by its extension, or `None` for one read as it is.
pub(crate) fn kind_of(path: &Path) -> Option<Kind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "pdf" | "docx" | "doc" | "pptx" | "ppt" | "odt" | "odp" | "ods" | "xlsx" | "xls" | "csv" | "rtf" => Kind::Document,
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" => Kind::Image,
        "mp4" | "webm" | "mkv" | "mov" | "m4v" => Kind::Video,
        "m4a" | "aac" | "wav" => Kind::Audio,
        _ => return None,
    })
}

/// The text read from one attachment.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AttachmentText {
    pub(crate) kind: Kind,
    pub(crate) text: String,
    /// The text was longer than [`MAX_TEXT_CHARS`] and was cut.
    pub(crate) truncated: bool,
    /// What could not be read, in words (the frames OCR could not reach, …).
    pub(crate) notes: Vec<String>,
}

/// `text` held to [`MAX_TEXT_CHARS`] characters; whether it was cut.
pub(crate) fn capped(text: &str) -> (String, bool) {
    let text = text.trim();
    match text.char_indices().nth(MAX_TEXT_CHARS) {
        Some((at, _)) => (text[..at].to_string(), true),
        None => (text.to_string(), false),
    }
}

/// `inbrowse extract`'s answer: its `text`.
pub(crate) fn extract_text(json: &Value) -> String {
    json.get("text").and_then(Value::as_str).unwrap_or("").to_string()
}

/// `inbrowse ocr`'s answer: its `text`, or its lines' texts joined.
pub(crate) fn ocr_text(json: &Value) -> String {
    if let Some(text) = json.get("text").and_then(Value::as_str) {
        return text.to_string();
    }
    json.get("lines")
        .and_then(Value::as_array)
        .map(|lines| lines.iter().filter_map(|l| l.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"))
        .unwrap_or_default()
}

/// What `inbrowse media` found besides the sound: its captions, the text on
/// each frame with its time, and its warnings; and the WAV it wrote.
pub(crate) struct MediaReport {
    pub(crate) captions: Vec<String>,
    pub(crate) frames: Vec<(f64, String)>,
    pub(crate) audio: Option<String>,
    pub(crate) warnings: Vec<String>,
}

pub(crate) fn media_report(json: &Value) -> MediaReport {
    let list = |key: &str| json.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let captions = list("captions")
        .iter()
        .filter_map(|c| c.get("text").and_then(Value::as_str).or_else(|| c.as_str()))
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .collect();
    let frames = list("frames")
        .iter()
        .filter_map(|f| {
            let text = f.get("ocr").map(ocr_text).unwrap_or_default();
            let text = text.trim();
            (!text.is_empty()).then(|| (f.get("time_secs").and_then(Value::as_f64).unwrap_or(0.0), text.to_string()))
        })
        .collect();
    let audio = json.get("audio").and_then(|a| a.get("path")).and_then(Value::as_str).map(str::to_string);
    let warnings = list("warnings").iter().filter_map(Value::as_str).map(str::to_string).collect();
    MediaReport { captions, frames, audio, warnings }
}

/// A 16 kHz mono PCM16 WAV's samples as WAV files of at most [`CHUNK_SECS`]
/// each, at most [`MAX_AUDIO_SECS`] in all; whether audio was left out.
pub(crate) fn wav_chunks(wav: &[u8]) -> (Vec<Vec<u8>>, bool) {
    // The `data` chunk's bytes; a header that is not one is read as no audio.
    let Some(at) = wav.windows(4).position(|w| w == b"data") else { return (Vec::new(), false) };
    let Some(len) = wav.get(at + 4..at + 8).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize) else {
        return (Vec::new(), false);
    };
    let pcm = &wav[(at + 8).min(wav.len())..(at + 8 + len).min(wav.len())];
    let cap = MAX_AUDIO_SECS * STT_RATE * 2;
    let cut = pcm.len() > cap;
    let pcm = &pcm[..pcm.len().min(cap)];
    let chunks = pcm.chunks(CHUNK_SECS * STT_RATE * 2).map(wav_of).collect();
    (chunks, cut)
}

/// `pcm` (16 kHz mono PCM16) as a WAV file.
pub(crate) fn wav_of(pcm: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(44 + pcm.len());
    let len = pcm.len() as u32;
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&(STT_RATE as u32).to_le_bytes());
    out.extend_from_slice(&((STT_RATE * 2) as u32).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(pcm);
    out
}

/// One piece of audio's text from the engine's speech-to-text.
fn transcribe(wav: Vec<u8>) -> Result<String, String> {
    let url = format!("{}/v1/memory/stt/transcribe?language=auto", crate::runtime::engine::default_origin());
    let request = ureq::post(&url).timeout(Duration::from_secs(120)).set("content-type", "audio/wav");
    let answer = crate::runtime::engine::with_key(request, crate::runtime::engine::engine_key())
        .send_bytes(&wav)
        .map_err(|e| format!("speech-to-text: {e}"))?;
    let body = answer.into_string().map_err(|e| format!("speech-to-text: {e}"))?;
    let json: Value = serde_json::from_str(&body).map_err(|e| format!("speech-to-text: {e}"))?;
    Ok(json.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string())
}

/// Runs the bundled reader with `args`, pointed at Watchman's engine for OCR,
/// within `timeout`; its stdout as JSON.
fn reader_json(reader: &Path, args: &[&str], timeout: Duration) -> Result<Value, String> {
    let mut cmd = Command::new(reader);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    crate::hide_window_console(&mut cmd);
    crate::web_reader::point_at_engine(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("couldn't start the reader: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("the reader gave no output")?;
    let reading = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.read_to_end(&mut out);
        out
    });
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(100)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("reading the file took too long".into());
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    let out = reading.join().map_err(|_| "the reader's output was lost".to_string())?;
    serde_json::from_slice(&out).map_err(|_| "the reader could not read this file".to_string())
}

/// The text of `path`, read on this computer; `None` for a file of a kind
/// this does not read, or one it could not.
#[tauri::command(async)]
pub fn attachment_read(app: AppHandle, path: String) -> Option<AttachmentText> {
    let file = Path::new(&path);
    let kind = kind_of(file)?;
    if !file.is_file() {
        return None;
    }
    let reader = crate::web_reader::reader_path(&app)?;
    let result = match kind {
        Kind::Document => read_document(&reader, &path),
        Kind::Image => read_image(&reader, &path),
        Kind::Video | Kind::Audio => read_media(&reader, file, kind),
    };
    match result {
        Ok(Some(read)) => Some(read),
        Ok(None) => None,
        Err(why) => {
            crate::app_log::line("attachment.read", &format!("{kind:?}: {why}"));
            None
        }
    }
}

fn read_document(reader: &Path, path: &str) -> Result<Option<AttachmentText>, String> {
    let json = reader_json(reader, &["extract", path], Duration::from_secs(90))?;
    let (text, truncated) = capped(&extract_text(&json));
    Ok((!text.is_empty()).then_some(AttachmentText { kind: Kind::Document, text, truncated, notes: Vec::new() }))
}

fn read_image(reader: &Path, path: &str) -> Result<Option<AttachmentText>, String> {
    let json = reader_json(reader, &["ocr", path], Duration::from_secs(150))?;
    let (text, truncated) = capped(&ocr_text(&json));
    // An image with no text in it is only its picture: it goes as it is.
    Ok((text.chars().filter(|c| c.is_alphanumeric()).count() >= 8)
        .then_some(AttachmentText { kind: Kind::Image, text, truncated, notes: Vec::new() }))
}

fn read_media(reader: &Path, file: &Path, kind: Kind) -> Result<Option<AttachmentText>, String> {
    let out = std::env::temp_dir().join(format!("watchman-attachment-{}", uuid::Uuid::new_v4()));
    let read = (|| {
        let wav_in = file.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("wav"));
        let (report, wav) = if wav_in {
            (MediaReport { captions: Vec::new(), frames: Vec::new(), audio: None, warnings: Vec::new() }, std::fs::read(file).ok())
        } else {
            let path = file.to_string_lossy();
            let out_dir = out.to_string_lossy();
            let mut args = vec!["media", "--out-dir", &out_dir, "--max-frames", "12"];
            if kind == Kind::Video {
                args.push("--ocr");
            } else {
                args.push("--no-scene-changes");
            }
            args.push(&path);
            let report = media_report(&reader_json(reader, &args, Duration::from_secs(300))?);
            let wav = report.audio.as_deref().and_then(|p| std::fs::read(p).ok());
            (report, wav)
        };
        let mut parts: Vec<String> = Vec::new();
        let mut notes: Vec<String> = report.warnings.clone();
        if !report.captions.is_empty() {
            parts.push(format!("Captions:\n{}", report.captions.join("\n")));
        }
        if !report.frames.is_empty() {
            let lines: Vec<String> = report.frames.iter().map(|(t, text)| format!("[{t:.0}s] {text}")).collect();
            parts.push(format!("Text on screen:\n{}", lines.join("\n")));
        }
        if let Some(wav) = wav {
            let (chunks, cut) = wav_chunks(&wav);
            let mut spoken = Vec::new();
            for chunk in chunks {
                match transcribe(chunk) {
                    Ok(text) if !text.is_empty() => spoken.push(text),
                    Ok(_) => {}
                    Err(why) => {
                        notes.push(why);
                        break;
                    }
                }
            }
            if !spoken.is_empty() {
                parts.push(format!("Speech:\n{}", spoken.join(" ")));
            }
            if cut {
                notes.push(format!("only the first {} minutes of sound were transcribed", MAX_AUDIO_SECS / 60));
            }
        }
        let (text, truncated) = capped(&parts.join("\n\n"));
        Ok((!text.is_empty()).then_some(AttachmentText { kind, text, truncated, notes }))
    })();
    let _ = std::fs::remove_dir_all(&out);
    read
}

#[cfg(test)]
#[path = "attachment_read_tests.rs"]
mod tests;
