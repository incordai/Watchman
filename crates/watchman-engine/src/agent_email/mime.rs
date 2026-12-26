//! Pure-Rust RFC-5322 / MIME parser (`agent_email/mime.rs` 1:1 port).
//!
//! Handles folded headers, RFC 2047 encoded words (`=?charset?B?...?=` & `=?charset?Q?...?=`),
//! nested `multipart/*` boundaries (depth <= 8), `message/rfc822`, `base64` and
//! `quoted-printable` transfer encodings, and UTF-8 / Latin-1 / Windows-1252 charsets.

#![deny(unsafe_code)]

use base64::Engine;

const DEPTH_MAX: usize = 8;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ParsedMimeMessage {
    pub from: String,
    pub subject: String,
    pub date: String,
    pub text: String,
    pub html: String,
}

type Headers = Vec<(String, String)>;

/// Parses a complete raw RFC-5322 message (headers + text/plain + text/html).
pub fn parse_mime_message(raw: &[u8]) -> ParsedMimeMessage {
    let (headers, body) = split_headers_body(raw);
    let mut parsed = ParsedMimeMessage {
        from: header(&headers, "from")
            .map(decode_mime_words)
            .unwrap_or_default(),
        subject: header(&headers, "subject")
            .map(decode_mime_words)
            .unwrap_or_default(),
        date: header(&headers, "date")
            .map(|d| d.trim().to_string())
            .unwrap_or_default(),
        ..ParsedMimeMessage::default()
    };
    walk_mime(&headers, body, 0, &mut parsed);
    parsed
}

/// Parses headers only (e.g. from an IMAP `BODY.PEEK[HEADER.FIELDS ...]` fetch).
pub fn parse_mime_headers(raw: &[u8]) -> ParsedMimeMessage {
    let (headers, _) = split_headers_body(raw);
    ParsedMimeMessage {
        from: header(&headers, "from")
            .map(decode_mime_words)
            .unwrap_or_default(),
        subject: header(&headers, "subject")
            .map(decode_mime_words)
            .unwrap_or_default(),
        date: header(&headers, "date")
            .map(|d| d.trim().to_string())
            .unwrap_or_default(),
        ..ParsedMimeMessage::default()
    }
}

/// Extracts the plain-text body from either a single-part or `multipart/*` RFC-5322 email.
pub fn extract_mime_plain_text(raw: &str) -> String {
    let parsed = parse_mime_message(raw.as_bytes());
    if !parsed.text.trim().is_empty() {
        return parsed.text.trim_end().to_string();
    }
    if !parsed.html.trim().is_empty() {
        return super::html_email::parse_email_document(&parsed.html, "", "")
            .plain_text
            .trim()
            .to_string();
    }
    String::new()
}

fn split_headers_body(raw: &[u8]) -> (Headers, &[u8]) {
    let (head, body) = match find_bytes(raw, b"\r\n\r\n") {
        Some(at) => (&raw[..at], &raw[at + 4..]),
        None => match find_bytes(raw, b"\n\n") {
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

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn header<'a>(headers: &'a Headers, name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(n, _)| n == name)
        .map(|(_, v)| v.as_str())
}

fn parse_content_type(value: &str) -> (String, Vec<(String, String)>) {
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

fn walk_mime(headers: &Headers, body: &[u8], depth: usize, out: &mut ParsedMimeMessage) {
    if depth > DEPTH_MAX {
        return;
    }
    let (mime, params) = parse_content_type(header(headers, "content-type").unwrap_or("text/plain"));
    let attachment = header(headers, "content-disposition")
        .is_some_and(|d| d.trim().to_ascii_lowercase().starts_with("attachment"));
    if mime.starts_with("multipart/") {
        let Some(boundary) = param(&params, "boundary").filter(|b| !b.is_empty()) else {
            return;
        };
        for part in split_multipart(body, boundary) {
            let (part_headers, part_body) = split_headers_body(part);
            walk_mime(&part_headers, part_body, depth + 1, out);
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
        out.text = decode_charset(&decode_transfer(body, &encoding), charset);
    } else if mime == "text/html" && out.html.is_empty() {
        out.html = decode_charset(&decode_transfer(body, &encoding), charset);
    } else if mime == "message/rfc822" {
        let (inner_headers, inner_body) = split_headers_body(body);
        walk_mime(&inner_headers, inner_body, depth + 1, out);
    }
}

fn split_multipart<'a>(body: &'a [u8], boundary: &str) -> Vec<&'a [u8]> {
    let open = format!("--{boundary}");
    let mut found = Vec::new();
    let mut start: Option<usize> = None;
    let mut at = 0usize;
    while at <= body.len() {
        let end = body[at..]
            .iter()
            .position(|&b| b == b'\n')
            .map_or(body.len(), |p| at + p);
        let line = String::from_utf8_lossy(&body[at..end]);
        let line = line.trim_end_matches('\r');
        if line.starts_with(&open) {
            if let Some(begin) = start {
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
        "quoted-printable" => decode_quoted_printable(body, false),
        _ => body.to_vec(),
    }
}

fn decode_quoted_printable(input: &[u8], underscore_is_space: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len());
    let mut i = 0usize;
    while i < input.len() {
        match input[i] {
            b'=' if input[i + 1..].starts_with(b"\r\n") => i += 3,
            b'=' if input[i + 1..].starts_with(b"\n") => i += 2,
            b'=' => match (hex_nibble(input.get(i + 1)), hex_nibble(input.get(i + 2))) {
                (Some(h), Some(l)) => {
                    out.push(h * 16 + l);
                    i += 3;
                }
                _ => {
                    out.push(b'=');
                    i += 1;
                }
            },
            b'_' if underscore_is_space => {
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

fn hex_nibble(byte: Option<&u8>) -> Option<u8> {
    byte.and_then(|b| (*b as char).to_digit(16))
        .map(|d| d as u8)
}

fn decode_charset(bytes: &[u8], charset: &str) -> String {
    match charset.trim().to_ascii_lowercase().as_str() {
        "iso-8859-1" | "latin1" | "latin-1" | "windows-1252" | "cp1252" => {
            bytes.iter().map(|&b| b as char).collect()
        }
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

/// Decodes RFC 2047 encoded words (`=?utf-8?B?...?=`, `=?utf-8?Q?...?=`).
pub fn decode_mime_words(value: &str) -> String {
    let mut out = String::new();
    let mut rest = value;
    let mut last_was_word = false;
    while let Some(start) = rest.find("=?") {
        let before = &rest[..start];
        let Some((word, after)) = decode_one_encoded_word(&rest[start..]) else {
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

fn decode_one_encoded_word(text: &str) -> Option<(String, &str)> {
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
        "q" => decode_quoted_printable(data.as_bytes(), true),
        _ => return None,
    };
    let charset = charset.split('*').next().unwrap_or(charset);
    Some((decode_charset(&bytes, charset), after))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_text_plain_from_multipart_message() {
        let msg = "Content-Type: multipart/alternative; boundary=\"abc\"\r\n\r\n--abc\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHello plain\r\n--abc\r\nContent-Type: text/html\r\n\r\n<b>Hello</b>\r\n--abc--";
        assert_eq!(extract_mime_plain_text(msg), "Hello plain");
    }

    #[test]
    fn decodes_rfc2047_and_quoted_printable_and_base64() {
        assert_eq!(
            decode_mime_words("=?utf-8?Q?Verify_your_email?= =?utf-8?B?IOKAnE9L4oCd?="),
            "Verify your email \u{201c}OK\u{201d}"
        );
        let raw = concat!(
            "From: =?utf-8?Q?Incord_Team?= <team@incord.ai>\r\n",
            "Subject: =?utf-8?B?Q29kZSA5OTk5?=\r\n",
            "Content-Type: multipart/alternative; boundary=b1\r\n\r\n",
            "--b1\r\n",
            "Content-Type: text/plain; charset=utf-8\r\n",
            "Content-Transfer-Encoding: quoted-printable\r\n\r\n",
            "Your code is =\r\n9999=21\r\n",
            "--b1\r\n",
            "Content-Type: text/html; charset=utf-8\r\n",
            "Content-Transfer-Encoding: base64\r\n\r\n",
            "PGI+OTk5OTwvYj4=\r\n",
            "--b1--\r\n"
        );
        let parsed = parse_mime_message(raw.as_bytes());
        assert_eq!(parsed.from, "Incord Team <team@incord.ai>");
        assert_eq!(parsed.subject, "Code 9999");
        assert_eq!(parsed.text, "Your code is 9999!");
        assert_eq!(parsed.html, "<b>9999</b>");
    }
}
