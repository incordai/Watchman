//! Pure-Rust URL and file-path hyperlink detector for terminal rows.
//!
//! Handles OSC 8 hyperlinks, `http://` / `https://` URLs, Windows paths (`D:\a\b.rs:12:4`),
//! and relative source paths (`src/main.rs:42`).

/// A resolved clickable target inside terminal output.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LinkKind {
    Url(String),
    FilePath {
        path: String,
        line: Option<u32>,
        col: Option<u32>,
    },
}

/// One detected link span on a single terminal row (column indices are 0-based, end exclusive).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DetectedLink {
    pub start_col: u16,
    pub end_col: u16,
    pub kind: LinkKind,
}

fn trim_trailing_punct(mut s: &str) -> &str {
    while let Some(last) = s.chars().last() {
        let unbalanced_close = match last {
            ')' => s.matches(')').count() > s.matches('(').count(),
            ']' => s.matches(']').count() > s.matches('[').count(),
            '}' => s.matches('}').count() > s.matches('{').count(),
            '.' | ',' | ';' | ':' | '!' | '?' | '\'' | '"' | '>' => true,
            _ => false,
        };
        if unbalanced_close {
            s = &s[..s.len() - last.len_utf8()];
        } else {
            break;
        }
    }
    s
}

/// Parses trailing `:line` or `:line:col` suffixes off a file path token.
fn split_path_line_col(token: &str) -> (&str, Option<u32>, Option<u32>) {
    // Do not strip drive letter colon (`C:`).
    let min_colon_idx = if token.len() >= 2 && token.as_bytes()[1] == b':' {
        2
    } else {
        0
    };
    let tail = &token[min_colon_idx..];
    let parts: Vec<&str> = tail.split(':').collect();
    if parts.len() >= 3
        && let Ok(line) = parts[parts.len() - 2].parse::<u32>()
        && let Ok(col) = parts[parts.len() - 1].parse::<u32>()
    {
        let cut = parts[..parts.len() - 2].join(":");
        let path_len = min_colon_idx + cut.len();
        return (&token[..path_len], Some(line), Some(col));
    }
    if parts.len() >= 2
        && let Ok(line) = parts[parts.len() - 1].parse::<u32>()
    {
        let cut = parts[..parts.len() - 1].join(":");
        let path_len = min_colon_idx + cut.len();
        return (&token[..path_len], Some(line), None);
    }
    (token, None, None)
}

fn looks_like_file_path(path: &str) -> bool {
    if path.len() < 3 || path.contains("://") {
        return false;
    }
    let bytes = path.as_bytes();
    let is_win_abs = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    if is_win_abs {
        return true;
    }
    let has_sep = path.contains('/') || path.contains('\\');
    if !has_sep {
        return false;
    }
    let last = path.rsplit(['/', '\\']).next().unwrap_or("");
    let has_ext = last.contains('.') && !last.ends_with('.') && !last.starts_with('.');
    has_ext || path.starts_with("./") || path.starts_with(".\\")
}

/// Scans a row's display text and returns all non-overlapping HTTP(S) URLs and file paths.
pub fn detect_links_in_row(row_text: &str) -> Vec<DetectedLink> {
    let mut out = Vec::new();
    let mut char_col: usize = 0;
    let mut iter = row_text.char_indices().peekable();

    while let Some((start_byte, ch)) = iter.next() {
        if ch.is_whitespace() || matches!(ch, '<' | '>' | '"' | '\'' | '(' | '[' | '{' | '|') {
            char_col += 1;
            continue;
        }
        let tok_col = char_col;
        let mut end_byte = start_byte + ch.len_utf8();
        char_col += 1;
        while let Some(&(nb, nc)) = iter.peek() {
            if nc.is_whitespace() || matches!(nc, '<' | '>' | '"' | '\'' | '|') {
                break;
            }
            end_byte = nb + nc.len_utf8();
            char_col += 1;
            iter.next();
        }
        let raw_tok = &row_text[start_byte..end_byte];
        let trimmed = trim_trailing_punct(raw_tok);
        if trimmed.is_empty() {
            continue;
        }
        let trimmed_chars = trimmed.chars().count();
        let end_col = tok_col.saturating_add(trimmed_chars);

        if (trimmed.starts_with("https://") || trimmed.starts_with("http://"))
            && trimmed.len() > 10
        {
            out.push(DetectedLink {
                start_col: tok_col.min(u16::MAX as usize) as u16,
                end_col: end_col.min(u16::MAX as usize) as u16,
                kind: LinkKind::Url(trimmed.to_string()),
            });
            continue;
        }

        // Also handle trailing `)` / `]` around file path tokens like `(src/main.rs:42)`.
        let path_clean = trimmed.trim_end_matches([')', ']', '}']);
        let (path_part, line, col) = split_path_line_col(path_clean);
        if looks_like_file_path(path_part) {
            let p_end_col = tok_col.saturating_add(path_clean.chars().count());
            out.push(DetectedLink {
                start_col: tok_col.min(u16::MAX as usize) as u16,
                end_col: p_end_col.min(u16::MAX as usize) as u16,
                kind: LinkKind::FilePath {
                    path: path_part.to_string(),
                    line,
                    col,
                },
            });
        }
    }
    out
}

/// Resolves a clicked cell column on a row (OSC 8 URI wins over plain-text detection).
pub fn resolve_link_at(row_text: &str, col: u16, osc8_uri: Option<&str>) -> Option<LinkKind> {
    if let Some(uri) = osc8_uri {
        let u = uri.trim();
        if u.starts_with("https://") || u.starts_with("http://") {
            return Some(LinkKind::Url(u.to_string()));
        }
    }
    detect_links_in_row(row_text)
        .into_iter()
        .find(|l| col >= l.start_col && col < l.end_col)
        .map(|l| l.kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_urls_and_windows_and_relative_file_paths() {
        let line = "see https://incord.ai/docs, and D:\\Projects\\Watchman-RUST\\src\\main.rs:42:7 (src/lib.rs:9)";
        let links = detect_links_in_row(line);
        assert_eq!(links.len(), 3);
        assert_eq!(links[0].kind, LinkKind::Url("https://incord.ai/docs".into()));
        assert_eq!(
            links[1].kind,
            LinkKind::FilePath {
                path: r"D:\Projects\Watchman-RUST\src\main.rs".into(),
                line: Some(42),
                col: Some(7),
            }
        );
        assert_eq!(
            links[2].kind,
            LinkKind::FilePath {
                path: "src/lib.rs".into(),
                line: Some(9),
                col: None,
            }
        );
        assert_eq!(
            resolve_link_at(line, links[0].start_col + 2, None),
            Some(LinkKind::Url("https://incord.ai/docs".into()))
        );
    }

    #[test]
    fn rejects_non_http_osc8_schemes() {
        assert_eq!(resolve_link_at("click", 1, Some("javascript:alert(1)")), None);
        assert_eq!(
            resolve_link_at("click", 1, Some("https://example.com")),
            Some(LinkKind::Url("https://example.com".into()))
        );
    }
}
