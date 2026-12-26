//! Pure-Rust email address parsing, header normalization, snippet extraction, and inbox-id validation.

#![deny(unsafe_code)]

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EmailAddress {
    pub display_name: Option<String>,
    pub address: String,
}

/// Validates an agent inbox id before using it in URLs or storage keys.
pub fn is_valid_inbox_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        && !id.contains("..")
}

/// Parses `"Alice <alice@example.com>"` or `"alice@example.com"`.
pub fn parse_email_address(raw: &str) -> Option<EmailAddress> {
    let trimmed = raw.trim();
    if let Some((name, rest)) = trimmed.split_once('<')
        && let Some((addr, _)) = rest.split_once('>')
    {
        let clean_addr = addr.trim().to_ascii_lowercase();
        if !looks_like_email(&clean_addr) {
            return None;
        }
        let clean_name = name.trim().trim_matches('"').trim();
        return Some(EmailAddress {
            display_name: (!clean_name.is_empty()).then(|| clean_name.to_string()),
            address: clean_addr,
        });
    }
    let clean = trimmed.to_ascii_lowercase();
    looks_like_email(&clean).then_some(EmailAddress {
        display_name: None,
        address: clean,
    })
}

fn looks_like_email(s: &str) -> bool {
    let Some((local, domain)) = s.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.is_empty()
        && domain.contains('.')
        && !s.contains(char::is_whitespace)
        && !domain.contains('@')
}

/// Strips repeated `Re:` / `Fwd:` prefixes and collapses whitespace.
pub fn normalize_subject(raw: &str) -> String {
    let mut s = raw.trim();
    loop {
        let lower = s.to_ascii_lowercase();
        if lower.starts_with("re:") {
            s = s[3..].trim_start();
        } else if lower.starts_with("fwd:") {
            s = s[4..].trim_start();
        } else {
            break;
        }
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Extracts a safe single-line plain-text preview clipped to `max_chars`.
pub fn extract_plain_snippet(body: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for ch in body.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_chars)
        .collect()
}

/// Parses unfolded RFC-5322-style `Header: value` lines (lowercase keys).
pub fn parse_simple_headers(raw_headers: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for line in raw_headers.lines() {
        if line.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            map.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_addresses_subjects_and_snippets() {
        let a = parse_email_address("\"Ada Lovelace\" <Ada@Example.COM>").unwrap();
        assert_eq!(a.display_name.as_deref(), Some("Ada Lovelace"));
        assert_eq!(a.address, "ada@example.com");
        assert!(parse_email_address("not-an-email").is_none());
        assert_eq!(normalize_subject("Re: Fwd:  Hello   world "), "Hello world");
        assert_eq!(
            extract_plain_snippet("<p>Hello <b>world</b>!</p>", 40),
            "Hello world!"
        );
        assert!(is_valid_inbox_id("inbox_1-a.b"));
        assert!(!is_valid_inbox_id("../secret"));
    }
}
