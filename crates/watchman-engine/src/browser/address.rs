//! Safe URL validation and address normalization (`browser/address.rs` pure-Rust port).
//! Allows ONLY `http://` and `https://` — rejects `javascript:`, `data:`, `file:`, etc.

#![deny(unsafe_code)]

use crate::url_encode;

pub const NO_ADDRESS: &str = "The page has no address yet.";

/// Validates a strict `http://` or `https://` URL without panicking.
pub fn validate_browser_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(NO_ADDRESS.into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err("Only http:// and https:// URLs are allowed.".into());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("URL contains invalid whitespace or control characters.".into());
    }
    let after_scheme = if lower.starts_with("https://") {
        &trimmed[8..]
    } else {
        &trimmed[7..]
    };
    let host = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() {
        return Err("URL is missing a host.".into());
    }
    Ok(trimmed.to_string())
}

/// Normalizes user bar input into an `http(s)` URL or safe DuckDuckGo search URL.
pub fn normalize_address_input(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(NO_ADDRESS.into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return validate_browser_url(trimmed);
    }
    if lower.contains(':') && !lower.starts_with("localhost:") && !lower.starts_with("127.0.0.1:") {
        return Err("Unsupported URL scheme.".into());
    }
    if lower.starts_with("localhost")
        || lower.starts_with("127.0.0.1")
        || (!trimmed.contains(' ') && trimmed.contains('.'))
    {
        let scheme = if lower.starts_with("localhost") || lower.starts_with("127.0.0.1") {
            "http"
        } else {
            "https"
        };
        return validate_browser_url(&format!("{scheme}://{trimmed}"));
    }
    Ok(safe_search_url(trimmed))
}

pub fn safe_search_url(query: &str) -> String {
    format!("https://duckduckgo.com/?q={}", url_encode(query.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_http_urls_and_blocks_dangerous_schemes() {
        assert_eq!(
            validate_browser_url("https://example.com/a").unwrap(),
            "https://example.com/a"
        );
        assert!(validate_browser_url("").is_err());
        assert!(validate_browser_url("javascript:alert(1)").is_err());
        assert!(validate_browser_url("file:///etc/passwd").is_err());
        assert_eq!(
            normalize_address_input("localhost:3000/app").unwrap(),
            "http://localhost:3000/app"
        );
        assert_eq!(
            normalize_address_input("rust lang").unwrap(),
            "https://duckduckgo.com/?q=rust%20lang"
        );
    }
}
