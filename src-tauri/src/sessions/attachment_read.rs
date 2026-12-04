// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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
//!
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
/// The most audio transcribed per file: a safety stop, not a sample (the
/// owner, 2026-11-03: "cutting is not an option", a short piece of a video
/// does not help the work). Three hours.
pub(crate) const MAX_AUDIO_SECS: usize = 3 * 60 * 60;
/// The most text a video's or recording's words hand on (its whole
/// transcript, where [`MAX_TEXT_CHARS`] holds a document).
pub(crate) const MAX_SPEECH_CHARS: usize = 400_000;
/// Frames of a video with no speech sent as pictures, spread over its length.
pub(crate) const SILENT_FRAMES: usize = 4;
/// Speech-to-text calls made at once.
const STT_PARALLEL: usize = 2;
const STT_RATE: usize = 16_000;

/// What a file was read as.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Document,
    Video,
    Audio,
}

/// A file's kind by its extension, or `None` for one read as it is.
/// Images intentionally return `None` (owner, 2026-12-01: OCR on images is poor,
/// so images go directly to the AI as vision input; PDF scans keep OCR via `Kind::Document`).
pub(crate) fn kind_of(path: &Path) -> Option<Kind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "pdf" | "docx" | "doc" | "pptx" | "ppt" | "odt" | "odp" | "ods" | "xlsx" | "xls"
        | "csv" | "rtf" => Kind::Document,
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
    /// A few frames of a video with no speech, as PNG files, sent to the
    /// model as pictures so it gets an idea of what the video shows
    /// ([`read_media`]); empty otherwise.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) frames: Vec<String>,
}

/// `text` held to [`MAX_TEXT_CHARS`] characters; whether it was cut.
pub(crate) fn capped(text: &str) -> (String, bool) {
    capped_to(text, MAX_TEXT_CHARS)
}

/// `text` held to `max` characters; whether it was cut.
pub(crate) fn capped_to(text: &str, max: usize) -> (String, bool) {
    let text = text.trim();
    match text.char_indices().nth(max) {
        Some((at, _)) => (text[..at].to_string(), true),
        None => (text.to_string(), false),
    }
}

/// `inbrowse extract`'s answer: its `text`.
pub(crate) fn extract_text(json: &Value) -> String {
    json.get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

/// `inbrowse ocr`'s answer: its `text`, or its lines' texts joined.
pub(crate) fn ocr_text(json: &Value) -> String {
    if let Some(text) = json.get("text").and_then(Value::as_str) {
        return text.to_string();
    }
    json.get("lines")
        .and_then(Value::as_array)
        .map(|lines| {
            lines
                .iter()
                .filter_map(|l| l.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

/// What `inbrowse media` found besides the sound: its captions, its frames'
/// pictures and its warnings; and the WAV it wrote. The frames are taken
/// without OCR ([`read_media`] reads a silent video's frames itself), so the
/// report carries their paths, not their text.
pub(crate) struct MediaReport {
    pub(crate) captions: Vec<String>,
    /// Every frame's PNG.
    pub(crate) frame_paths: Vec<String>,
    pub(crate) audio: Option<String>,
    pub(crate) warnings: Vec<String>,
}

pub(crate) fn media_report(json: &Value) -> MediaReport {
    let list = |key: &str| {
        json.get(key)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let captions = list("captions")
        .iter()
        .filter_map(|c| c.get("text").and_then(Value::as_str).or_else(|| c.as_str()))
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .collect();
    let frame_paths = list("frames")
        .iter()
        .filter_map(|f| f.get("path").and_then(Value::as_str))
        .map(str::to_string)
        .collect();
    let audio = json
        .get("audio")
        .and_then(|a| a.get("path"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let warnings = list("warnings")
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    MediaReport {
        captions,
        frame_paths,
        audio,
        warnings,
    }
}

/// A 16 kHz mono PCM16 WAV's samples as WAV files of at most [`CHUNK_SECS`]
/// each, at most [`MAX_AUDIO_SECS`] in all; whether audio was left out.
pub(crate) fn wav_chunks(wav: &[u8]) -> (Vec<Vec<u8>>, bool) {
    // The `data` chunk's bytes; a header that is not one is read as no audio.
    let Some(at) = wav.windows(4).position(|w| w == b"data") else {
        return (Vec::new(), false);
    };
    let Some(len) = wav
        .get(at + 4..at + 8)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize)
    else {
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
    let url = format!(
        "{}/v1/memory/stt/transcribe?language=auto",
        crate::runtime::engine::default_origin()
    );
    let request = ureq::post(&url)
        .timeout(Duration::from_secs(120))
        .set("content-type", "audio/wav");
    let answer = crate::runtime::engine::with_key(request, crate::runtime::engine::engine_key())
        .send_bytes(&wav)
        .map_err(|e| format!("speech-to-text: {e}"))?;
    let body = answer
        .into_string()
        .map_err(|e| format!("speech-to-text: {e}"))?;
    let json: Value = serde_json::from_str(&body).map_err(|e| format!("speech-to-text: {e}"))?;
    Ok(json
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string())
}

/// Runs the bundled reader with `args`, pointed at Watchman's engine for OCR,
/// within `timeout`; its stdout as JSON.
fn reader_json(reader: &Path, args: &[&str], timeout: Duration) -> Result<Value, String> {
    let mut cmd = Command::new(reader);
    // Its error output is kept: "could not read this file" alone named no
    // cause (localtest89, an image read that failed once and not again).
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::hide_window_console(&mut cmd);
    crate::web_reader::point_at_engine(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("couldn't start the reader: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("the reader gave no output")?;
    let mut stderr = child.stderr.take().ok_or("the reader gave no output")?;
    let reading = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.read_to_end(&mut out);
        out
    });
    let erring = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stderr.read_to_end(&mut out);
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
    let out = reading
        .join()
        .map_err(|_| "the reader's output was lost".to_string())?;
    let err = erring.join().unwrap_or_default();
    serde_json::from_slice(&out).map_err(|_| {
        let said = String::from_utf8_lossy(&err);
        let last = said
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("")
            .trim();
        if last.is_empty() {
            "the reader could not read this file".to_string()
        } else {
            format!(
                "the reader could not read this file: {}",
                last.chars().take(300).collect::<String>()
            )
        }
    })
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
    Ok((!text.is_empty()).then_some(AttachmentText {
        kind: Kind::Document,
        text,
        truncated,
        notes: Vec::new(),
        frames: Vec::new(),
    }))
}

/// A video or a recording, read for its WORDS first (the owner, 2026-11-03:
/// "if the video has the transcript get it and use it; if no voice then read
/// some frames only to get an idea of what it is"): its captions and its
/// whole speech, transcribed [`STT_PARALLEL`] pieces at a time. A video with
/// neither gets [`SILENT_FRAMES`] frames spread over its length, sent to the
/// model as pictures ([`AttachmentText::frames`]) with any text read off them.
/// Frames are taken without OCR (about 1 s for a 30 s video, against 5.4 s
/// with OCR on 12 frames, measured that evening), so a video with speech
/// never pays for reading pictures it does not need.
fn read_media(reader: &Path, file: &Path, kind: Kind) -> Result<Option<AttachmentText>, String> {
    let out = std::env::temp_dir().join(format!("watchman-attachment-{}", uuid::Uuid::new_v4()));
    let mut keep_frames = false;
    let read = (|| {
        let wav_in = file
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("wav"));
        let (report, wav) = if wav_in {
            let none = MediaReport {
                captions: Vec::new(),
                frame_paths: Vec::new(),
                audio: None,
                warnings: Vec::new(),
            };
            (none, std::fs::read(file).ok())
        } else {
            let path = file.to_string_lossy();
            let out_dir = out.to_string_lossy();
            let frames = SILENT_FRAMES.to_string();
            let args = [
                "media",
                "--out-dir",
                &out_dir,
                "--max-frames",
                &frames,
                "--no-scene-changes",
                &path,
            ];
            let report = media_report(&reader_json(reader, &args, Duration::from_secs(300))?);
            let wav = report.audio.as_deref().and_then(|p| std::fs::read(p).ok());
            (report, wav)
        };
        let mut parts: Vec<String> = Vec::new();
        let mut notes: Vec<String> = report.warnings.clone();
        if !report.captions.is_empty() {
            parts.push(format!("Captions:\n{}", report.captions.join("\n")));
        }
        if let Some(wav) = wav {
            let (chunks, cut) = wav_chunks(&wav);
            let (spoken, failed) = transcribe_all(chunks);
            notes.extend(failed);
            if !spoken.is_empty() {
                parts.push(format!("Speech:\n{}", spoken.join(" ")));
            }
            if cut {
                notes.push(format!(
                    "only the first {} hours of sound were transcribed",
                    MAX_AUDIO_SECS / 3600
                ));
            }
        }
        if parts.is_empty() && kind == Kind::Video && !report.frame_paths.is_empty() {
            // No voice: a few frames, as pictures, and any text on them.
            let seen: Vec<String> = report
                .frame_paths
                .iter()
                .filter_map(|p| reader_json(reader, &["ocr", p], Duration::from_secs(60)).ok())
                .map(|json| ocr_text(&json).trim().to_string())
                .filter(|t| !t.is_empty())
                .collect();
            let mut text = format!(
                "A video with no speech or captions; {} frames spread over it follow as pictures.",
                report.frame_paths.len()
            );
            if !seen.is_empty() {
                text.push_str(&format!("\n\nText on screen:\n{}", seen.join("\n")));
            }
            keep_frames = true;
            return Ok(Some(AttachmentText {
                kind,
                text,
                truncated: false,
                notes,
                frames: report.frame_paths.clone(),
            }));
        }
        let (text, truncated) = capped_to(&parts.join("\n\n"), MAX_SPEECH_CHARS);
        Ok((!text.is_empty()).then_some(AttachmentText {
            kind,
            text,
            truncated,
            notes,
            frames: Vec::new(),
        }))
    })();
    // A silent video's frames stay for the turn to send (the system's temp
    // folder, cleared by the system); everything else goes now.
    if !keep_frames {
        let _ = std::fs::remove_dir_all(&out);
    }
    read
}

/// Every piece's text, in order, [`STT_PARALLEL`] calls at a time; the
/// first failure stops it and is named.
fn transcribe_all(chunks: Vec<Vec<u8>>) -> (Vec<String>, Option<String>) {
    let mut spoken = Vec::new();
    let mut chunks = chunks.into_iter();
    loop {
        let batch: Vec<Vec<u8>> = chunks.by_ref().take(STT_PARALLEL).collect();
        if batch.is_empty() {
            return (spoken, None);
        }
        let calls: Vec<_> = batch
            .into_iter()
            .map(|c| std::thread::spawn(move || transcribe(c)))
            .collect();
        for call in calls {
            match call
                .join()
                .unwrap_or_else(|_| Err("speech-to-text: a call stopped".to_string()))
            {
                Ok(text) if !text.is_empty() => spoken.push(text),
                Ok(_) => {}
                Err(why) => return (spoken, Some(why)),
            }
        }
    }
}

#[cfg(test)]
#[path = "attachment_read_tests.rs"]
mod tests;
