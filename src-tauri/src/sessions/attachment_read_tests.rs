// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! `attachment_read.rs` without the reader or the engine: what each file is
//! read as, and how Inbrowse's answers (shapes taken from real runs of
//! Inbrowse 0.3.0, 2026-11-03) become the text handed on.

use serde_json::json;

use super::*;

#[test]
fn a_file_is_read_by_its_kind_and_others_go_as_they_are() {
    assert_eq!(kind_of(Path::new("C:/a/Report.PDF")), Some(Kind::Document));
    assert_eq!(kind_of(Path::new("deck.pptx")), Some(Kind::Document));
    assert_eq!(
        kind_of(Path::new("shot.png")),
        None,
        "images go straight to vision without OCR"
    );
    assert_eq!(
        kind_of(Path::new("photo.jpg")),
        None,
        "images go straight to vision without OCR"
    );
    assert_eq!(kind_of(Path::new("talk.mp4")), Some(Kind::Video));
    assert_eq!(kind_of(Path::new("memo.m4a")), Some(Kind::Audio));
    assert_eq!(
        kind_of(Path::new("main.rs")),
        None,
        "code goes to the agent as it is"
    );
    assert_eq!(
        kind_of(Path::new("notes.txt")),
        None,
        "plain text is read by the agent as it is"
    );
    assert_eq!(
        kind_of(Path::new("song.mp3")),
        None,
        "not decoded by Inbrowse 0.3.0: sent as it is"
    );
    assert_eq!(kind_of(Path::new("README")), None);
}

#[test]
fn long_text_is_cut_and_says_so() {
    let (short, cut) = capped("  hello  ");
    assert_eq!((short.as_str(), cut), ("hello", false));
    let long = "é".repeat(MAX_TEXT_CHARS + 5);
    let (kept, cut) = capped(&long);
    assert!(cut);
    assert_eq!(
        kept.chars().count(),
        MAX_TEXT_CHARS,
        "cut on a character, never inside one"
    );
}

#[test]
fn documents_and_images_give_their_text() {
    // `inbrowse extract`, as it printed for a CSV.
    let extracted = json!({ "format": "csv", "text": "a,b\n1,2", "sections": [{ "kind": "body", "text": "a,b\n1,2" }] });
    assert_eq!(extract_text(&extracted), "a,b\n1,2");
    assert_eq!(
        ocr_text(&json!({ "text": "Invoice 4417\nTotal 12.00", "lines": [] })),
        "Invoice 4417\nTotal 12.00"
    );
    let lines_only =
        json!({ "lines": [{ "text": "first", "box": [0, 0, 5, 5] }, { "text": "second" }] });
    assert_eq!(ocr_text(&lines_only), "first\nsecond");
}

/// `inbrowse media` on h264_aac.mp4 with one caption: its captions, every
/// frame's picture (with or without OCR text in the report, which is not read
/// here; a silent video's frames are read one by one), its sound and warnings.
#[test]
fn a_videos_report_gives_captions_frames_and_its_sound() {
    let report = json!({
        "container": "mp4", "duration_secs": 2.0,
        "audio": { "format": "wav", "sample_rate": 16000, "channels": 1, "path": "C:/t/audio-16k-mono.wav" },
        "frames": [
            { "time_secs": 0.0, "reason": "interval", "path": "C:/t/frame-0000-0ms.png", "ocr": { "text": "Quarterly results" } },
            { "time_secs": 1.0, "reason": "scene_change", "path": "C:/t/frame-0001-1000ms.png" }
        ],
        "captions": [{ "start_secs": 0.5, "text": " Welcome back " }],
        "warnings": ["ocr_unavailable: the engine has no OCR endpoint (frames from 1 on not read)"]
    });
    let read = media_report(&report);
    assert_eq!(read.captions, vec!["Welcome back"]);
    assert_eq!(
        read.frame_paths,
        vec!["C:/t/frame-0000-0ms.png", "C:/t/frame-0001-1000ms.png"],
        "every frame, with or without text"
    );
    assert_eq!(read.audio.as_deref(), Some("C:/t/audio-16k-mono.wav"));
    assert_eq!(read.warnings.len(), 1);
}

/// The engine takes at most 30 s a call: 70 s of sound goes in three pieces
/// of at most CHUNK_SECS, each a valid WAV of the same format.
#[test]
fn sound_is_sent_in_pieces_the_engine_takes() {
    let secs = 70;
    let pcm = vec![0u8; secs * STT_RATE * 2];
    let (chunks, cut) = wav_chunks(&wav_of(&pcm));
    assert!(!cut);
    assert_eq!(chunks.len(), 3);
    for chunk in &chunks {
        assert_eq!(&chunk[..4], b"RIFF");
        assert_eq!(&chunk[8..16], b"WAVEfmt ");
        let data = u32::from_le_bytes([chunk[40], chunk[41], chunk[42], chunk[43]]) as usize;
        assert_eq!(data + 44, chunk.len());
        assert!(data <= CHUNK_SECS * STT_RATE * 2);
    }
    let total: usize = chunks.iter().map(|c| c.len() - 44).sum();
    assert_eq!(total, pcm.len(), "no sound lost between pieces");
}

#[test]
fn very_long_sound_is_held_to_the_limit_and_says_so() {
    let pcm = vec![0u8; (MAX_AUDIO_SECS + 30) * STT_RATE * 2];
    let (chunks, cut) = wav_chunks(&wav_of(&pcm));
    assert!(cut);
    let total: usize = chunks.iter().map(|c| c.len() - 44).sum();
    assert_eq!(total, MAX_AUDIO_SECS * STT_RATE * 2);
    assert_eq!(
        wav_chunks(b"not a wav").0.len(),
        0,
        "a file with no data chunk gives no pieces"
    );
}
