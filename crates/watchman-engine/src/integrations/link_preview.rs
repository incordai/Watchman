//! Safe link metadata preview extractor (`integrations/link_preview.rs` pure-Rust port).
//! Blocks non-HTTP(S) schemes and loopback/private IP literals before fetching.

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkPreview {
    pub url: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub image: Option<String>,
}

pub fn is_safe_public_preview_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(r) = lower.strip_prefix("https://") {
        r
    } else if let Some(r) = lower.strip_prefix("http://") {
        r
    } else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    if authority.starts_with('[') {
        // Reject IPv6 loopback, unique local (fc00::/7), link-local (fe80::/10), unspecified (::)
        let inner = authority.trim_start_matches('[').split(']').next().unwrap_or("");
        if inner == "::1" || inner == "::" || inner.starts_with("fc") || inner.starts_with("fd") || inner.starts_with("fe80") {
            return false;
        }
        return !inner.is_empty();
    }
    let host = authority.split(':').next().unwrap_or("");
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".local")
        || host == "0.0.0.0"
        || host.starts_with("127.")
        || host.starts_with("10.")
        || host.starts_with("192.168.")
        || host.starts_with("169.254.")
    {
        return false;
    }
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() == 4
        && let (Ok(a), Ok(b)) = (parts[0].parse::<u8>(), parts[1].parse::<u8>())
    {
        // RFC 1918 172.16.0.0/12 and CGNAT 100.64.0.0/10
        if (a == 172 && (16..=31).contains(&b)) || (a == 100 && (64..=127).contains(&b)) {
            return false;
        }
    }
    true
}

fn extract_tag_content(html: &str, open_tag: &str, close_tag: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find(open_tag)?;
    let gt = lower[start..].find('>')? + start + 1;
    let end = lower[gt..].find(close_tag)? + gt;
    let txt = html[gt..end].trim();
    (!txt.is_empty()).then(|| txt.chars().take(300).collect())
}

fn extract_meta_content(html: &str, key: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let needle = key.to_ascii_lowercase();
    let mut offset = 0;
    while let Some(rel) = lower[offset..].find("<meta") {
        let start = offset + rel;
        let end = lower[start..].find('>')? + start + 1;
        let tag = &html[start..end];
        let tag_l = &lower[start..end];
        if tag_l.contains(&needle)
            && let Some(c_pos) = tag_l.find("content=")
        {
            let after = tag[c_pos + 8..].trim_start();
            let quote = after.chars().next()?;
            if matches!(quote, '"' | '\'') {
                let rest = &after[1..];
                let q_end = rest.find(quote)?;
                let val = rest[..q_end].trim();
                if !val.is_empty() {
                    return Some(val.chars().take(400).collect());
                }
            }
        }
        offset = end;
    }
    None
}

pub fn parse_html_preview(url: &str, html: &str) -> LinkPreview {
    LinkPreview {
        url: url.to_string(),
        title: extract_meta_content(html, "og:title")
            .or_else(|| extract_tag_content(html, "<title", "</title>")),
        description: extract_meta_content(html, "og:description")
            .or_else(|| extract_meta_content(html, "name=\"description\"")),
        image: extract_meta_content(html, "og:image"),
    }
}

pub fn fetch_link_preview(url: &str) -> Result<LinkPreview, String> {
    use std::io::Read;
    if !is_safe_public_preview_url(url) {
        return Err("Refused unsafe or private preview URL.".into());
    }
    let client: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_millis(6_000)))
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .into();
    let mut resp = client
        .get(url.trim())
        .header("User-Agent", "WatchmanLinkPreview/0.1")
        .call()
        .map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    if (300..400).contains(&status) {
        if let Some(loc) = resp.headers().get("location").and_then(|v| v.to_str().ok())
            && is_safe_public_preview_url(loc)
        {
            resp = client
                .get(loc.trim())
                .header("User-Agent", "WatchmanLinkPreview/0.1")
                .call()
                .map_err(|e| e.to_string())?;
        } else {
            return Err("Refused redirect to unsafe URL.".into());
        }
    }
    if resp.status().as_u16() >= 400 {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let mut bytes = Vec::new();
    let _ = resp
        .body_mut()
        .as_reader()
        .take(128 * 1024)
        .read_to_end(&mut bytes);
    let html = String::from_utf8_lossy(&bytes);
    Ok(parse_html_preview(url.trim(), &html))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_urls_and_parses_og_tags() {
        assert!(!is_safe_public_preview_url("http://127.0.0.1:9180/health"));
        assert!(!is_safe_public_preview_url("http://localhost:3000"));
        assert!(!is_safe_public_preview_url("file:///etc/passwd"));
        assert!(is_safe_public_preview_url("https://incord.ai/"));
        let p = parse_html_preview(
            "https://incord.ai",
            r#"<html><head><title>Fallback</title><meta property="og:title" content="Incord"><meta property="og:description" content="Pure Rust"></head></html>"#,
        );
        assert_eq!(p.title.as_deref(), Some("Incord"));
        assert_eq!(p.description.as_deref(), Some("Pure Rust"));
    }
}
