// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! A RAW MESSAGE READ AS SENDER, SUBJECT, DATE, TEXT AND HTML, for the owner's mail server (`server.rs`), whose IMAP gives the
//! message as it came. Only what reading a sign-up or log-in mail needs: headers (folded lines, RFC 2047 encoded words),
//! multipart bodies (the first text/plain and the first text/html part), base64 and quoted-printable, UTF-8 and Latin-1.
//! Attachments are skipped. Everything here is the sender's data: it is read, never run.
//!
//! Called by `server.rs`. Siblings: `parse.rs` (a message's text, links and codes for the agent).

use base64::Engine;

/// The most nested parts read: a message deeper than this is not a sign-up mail.
const DEPTH_MAX: usize = 8;

/// A message read from its raw form.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Parsed {
    pub(crate) from: String,
    pub(crate) subject: String,
    /// The `Date` header as written (RFC 5322), empty when there is none.
    pub(crate) date: String,
    pub(crate) text: String,
    pub(crate) html: String,
}

type Headers = Vec<(String, String)>;

/// Reads `raw`: its headers and the text it carries.
pub(crate) fn parse(raw: &[u8]) -> Parsed {
    let (headers, body) = split(raw);
    let mut parsed = Parsed {
        from: header(&headers, "from")
            .map(decode_words)
            .unwrap_or_default(),
        subject: header(&headers, "subject")
            .map(decode_words)
            .unwrap_or_default(),
        date: header(&headers, "date")
            .map(|d| d.trim().to_string())
            .unwrap_or_default(),
        ..Parsed::default()
    };
    walk(&headers, body, 0, &mut parsed);
    parsed
}

/// Reads only headers (an IMAP header fetch): sender, subject and date.
pub(crate) fn parse_headers(raw: &[u8]) -> Parsed {
    let (headers, _) = split(raw);
    Parsed {
        from: header(&headers, "from")
            .map(decode_words)
            .unwrap_or_default(),
        subject: header(&headers, "subject")
            .map(decode_words)
            .unwrap_or_default(),
        date: header(&headers, "date")
            .map(|d| d.trim().to_string())
            .unwrap_or_default(),
        ..Parsed::default()
    }
}

/// The headers (names lowercased, folded lines joined) and the body after the first empty line.
fn split(raw: &[u8]) -> (Headers, &[u8]) {
    let (head, body) = match find(raw, b"\r\n\r\n") {
        Some(at) => (&raw[..at], &raw[at + 4..]),
        None => match find(raw, b"\n\n") {
            Some(at) => (&raw[..at], &raw[at + 2..]),
            None => (raw, &raw[raw.len()..]),
        },
    };
    let mut headers: Headers = Vec::new();
    for line in String::from_utf8_lossy(head).split('\n') {
        let line = line.trim_end_matches('\r');
        if line.starts_with([' ', '\t']) {
            if let Some((_, value)) = headers.last_mut() {
                value.push(' ');
                value.push_str(line.trim());
            }
        } else if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
        }
    }
    (headers, body)
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn header<'a>(headers: &'a Headers, name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(n, _)| n == name)
        .map(|(_, v)| v.as_str())
}

/// `type/subtype` lowercased and its parameters (names lowercased, quotes removed).
fn content_type(value: &str) -> (String, Vec<(String, String)>) {
    let mut parts = value.split(';');
    let mime = parts.next().unwrap_or("").trim().to_ascii_lowercase();
    let params = parts
        .filter_map(|p| p.split_once('='))
        .map(|(k, v)| {
            (
                k.trim().to_ascii_lowercase(),
                v.trim().trim_matches('"').to_string(),
            )
        })
        .collect();
    (mime, params)
}

fn param<'a>(params: &'a [(String, String)], name: &str) -> Option<&'a str> {
    params
        .iter()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.as_str())
}

/// Fills `out` with the first text/plain and text/html parts of this part.
fn walk(headers: &Headers, body: &[u8], depth: usize, out: &mut Parsed) {
    if depth > DEPTH_MAX {
        return;
    }
    let (mime, params) = content_type(header(headers, "content-type").unwrap_or("text/plain"));
    let attachment = header(headers, "content-disposition")
        .is_some_and(|d| d.trim().to_ascii_lowercase().starts_with("attachment"));
    if mime.starts_with("multipart/") {
        let Some(boundary) = param(&params, "boundary").filter(|b| !b.is_empty()) else {
            return;
        };
        for part in parts(body, boundary) {
            let (part_headers, part_body) = split(part);
            walk(&part_headers, part_body, depth + 1, out);
        }
        return;
    }
    if attachment {
        return;
    }
    let encoding = header(headers, "content-transfer-encoding")
        .unwrap_or("7bit")
        .trim()
        .to_ascii_lowercase();
    let charset = param(&params, "charset").unwrap_or("utf-8");
    if mime == "text/plain" && out.text.is_empty() {
        out.text = text_of(&decode_transfer(body, &encoding), charset);
    } else if mime == "text/html" && out.html.is_empty() {
        out.html = text_of(&decode_transfer(body, &encoding), charset);
    } else if mime == "message/rfc822" {
        let (inner_headers, inner_body) = split(body);
        walk(&inner_headers, inner_body, depth + 1, out);
    }
}

/// The parts between `--boundary` lines, up to `--boundary--`.
fn parts<'a>(body: &'a [u8], boundary: &str) -> Vec<&'a [u8]> {
    let open = format!("--{boundary}");
    let mut found = Vec::new();
    let mut start: Option<usize> = None;
    let mut at = 0;
    while at <= body.len() {
        let end = body[at..]
            .iter()
            .position(|&b| b == b'\n')
            .map_or(body.len(), |p| at + p);
        let line = String::from_utf8_lossy(&body[at..end]);
        let line = line.trim_end_matches('\r');
        if line.starts_with(&open) {
            if let Some(begin) = start {
                // The part ends before the line break that precedes the boundary.
                let mut stop = at;
                if stop > begin && body[stop - 1] == b'\n' {
                    stop -= 1;
                }
                if stop > begin && body[stop - 1] == b'\r' {
                    stop -= 1;
                }
                found.push(&body[begin..stop]);
            }
            if line[open.len()..].starts_with("--") {
                return found;
            }
            start = Some((end + 1).min(body.len()));
        }
        at = end + 1;
    }
    found
}

fn decode_transfer(body: &[u8], encoding: &str) -> Vec<u8> {
    match encoding {
        "base64" => {
            let clean: Vec<u8> = body
                .iter()
                .copied()
                .filter(|b| !b.is_ascii_whitespace())
                .collect();
            base64::engine::general_purpose::STANDARD
                .decode(&clean)
                .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(&clean))
                .unwrap_or_default()
        }
        "quoted-printable" => quoted_printable(body, false),
        _ => body.to_vec(),
    }
}

/// Quoted-printable (`=XX`, soft line breaks); in an encoded word (`underscore`) `_` is a space.
fn quoted_printable(input: &[u8], underscore: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len());
    let mut i = 0;
    while i < input.len() {
        match input[i] {
            b'=' if input[i + 1..].starts_with(b"\r\n") => i += 3,
            b'=' if input[i + 1..].starts_with(b"\n") => i += 2,
            b'=' => match (hex(input.get(i + 1)), hex(input.get(i + 2))) {
                (Some(h), Some(l)) => {
                    out.push(h * 16 + l);
                    i += 3;
                }
                _ => {
                    out.push(b'=');
                    i += 1;
                }
            },
            b'_' if underscore => {
                out.push(b' ');
                i += 1;
            }
            other => {
                out.push(other);
                i += 1;
            }
        }
    }
    out
}

fn hex(byte: Option<&u8>) -> Option<u8> {
    byte.and_then(|b| (*b as char).to_digit(16))
        .map(|d| d as u8)
}

/// Bytes in `charset` as text: UTF-8 and ASCII as they are, Latin-1 and Windows-1252 byte by byte, anything else read as UTF-8.
fn text_of(bytes: &[u8], charset: &str) -> String {
    match charset.trim().to_ascii_lowercase().as_str() {
        "iso-8859-1" | "latin1" | "latin-1" | "windows-1252" | "cp1252" => {
            bytes.iter().map(|&b| b as char).collect()
        }
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

/// A header with its RFC 2047 encoded words (`=?utf-8?B?...?=`, `=?utf-8?Q?...?=`) read; space between two words is dropped.
pub(crate) fn decode_words(value: &str) -> String {
    let mut out = String::new();
    let mut rest = value;
    let mut last_was_word = false;
    while let Some(start) = rest.find("=?") {
        let before = &rest[..start];
        let Some((word, after)) = encoded_word(&rest[start..]) else {
            out.push_str(&rest[..start + 2]);
            rest = &rest[start + 2..];
            last_was_word = false;
            continue;
        };
        if !(last_was_word && before.trim().is_empty()) {
            out.push_str(before);
        }
        out.push_str(&word);
        rest = after;
        last_was_word = true;
    }
    out.push_str(rest);
    out.trim().to_string()
}

/// One encoded word at the start of `text`: its text and what follows it.
fn encoded_word(text: &str) -> Option<(String, &str)> {
    let inner = text.strip_prefix("=?")?;
    let (charset, inner) = inner.split_once('?')?;
    let (encoding, inner) = inner.split_once('?')?;
    let end = inner.find("?=")?;
    let (data, after) = (&inner[..end], &inner[end + 2..]);
    if data.contains(' ') {
        return None;
    }
    let bytes = match encoding.to_ascii_lowercase().as_str() {
        "b" => base64::engine::general_purpose::STANDARD
            .decode(data)
            .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(data))
            .ok()?,
        "q" => quoted_printable(data.as_bytes(), true),
        _ => return None,
    };
    // A charset may carry a language: `utf-8*en`.
    let charset = charset.split('*').next().unwrap_or(charset);
    Some((text_of(&bytes, charset), after))
}

#[cfg(test)]
#[path = "mime_tests.rs"]
mod tests;
