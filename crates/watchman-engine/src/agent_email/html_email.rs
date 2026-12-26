//! Pure-Rust rich HTML, MIME multipart, and plain-text email parser for Watchman Inbox.
//!
//! Safely converts any incoming email format (HTML newsletters, transactional receipts,
//! multipart/alternative MIME, quoted reply threads, or plain text) into structured
//! render blocks (`EmailDocument` -> `Vec<EmailBlock>`) with scripts, stylesheets,
//! hidden preheaders, and 1×1 tracking pixels stripped out.

#![deny(unsafe_code)]

use super::parse::parse_simple_headers;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EmailSpan {
    Text(String),
    Bold(String),
    Italic(String),
    Code(String),
    Link { label: String, url: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EmailBlock {
    Heading { level: u8, text: String },
    Paragraph(Vec<EmailSpan>),
    Quote(String),
    List { ordered: bool, items: Vec<String> },
    Table { headers: Vec<String>, rows: Vec<Vec<String>> },
    ActionButton { label: String, url: String },
    ImageCard { alt: String, src: String },
    CodeBlock(String),
    Divider,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EmailDocument {
    pub is_html: bool,
    pub blocks: Vec<EmailBlock>,
    pub plain_text: String,
}

/// Extracts `(html_part, plain_part)` from a raw MIME multipart payload if present.
pub fn extract_mime_parts(raw: &str) -> (Option<String>, Option<String>) {
    let normalized = raw.replace("\r\n", "\n");
    let Some((head, body)) = normalized.split_once("\n\n") else {
        return (None, None);
    };
    let headers = parse_simple_headers(head);
    let Some(ct) = headers.get("content-type") else {
        return (None, None);
    };
    let lower_ct = ct.to_ascii_lowercase();
    let Some(b_pos) = lower_ct.find("boundary=") else {
        if lower_ct.contains("text/html") {
            return (Some(body.trim().to_string()), None);
        }
        return (None, None);
    };
    let boundary = ct[b_pos + 9..]
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .trim_matches('"');
    if boundary.is_empty() {
        return (None, None);
    }

    let marker = format!("--{boundary}");
    let mut html_out = None;
    let mut plain_out = None;
    for part in body.split(&marker) {
        let part = part.trim_start_matches('\n');
        if part.is_empty() || part.starts_with("--") {
            continue;
        }
        if let Some((ph, pb)) = part.split_once("\n\n") {
            let ph_map = parse_simple_headers(ph);
            let pct = ph_map
                .get("content-type")
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_else(|| "text/plain".into());
            let cte = ph_map
                .get("content-transfer-encoding")
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            let decoded = if cte.contains("quoted-printable") {
                decode_quoted_printable(pb.trim_end())
            } else {
                pb.trim_end().to_string()
            };
            if pct.contains("text/html") && html_out.is_none() {
                html_out = Some(decoded);
            } else if pct.contains("text/plain") && plain_out.is_none() {
                plain_out = Some(decoded);
            } else if pct.contains("multipart/") {
                let (nested_h, nested_p) = extract_mime_parts(part);
                if html_out.is_none() {
                    html_out = nested_h;
                }
                if plain_out.is_none() {
                    plain_out = nested_p;
                }
            }
        }
    }
    (html_out, plain_out)
}

/// Detects whether a string contains HTML markup.
pub fn looks_like_html(input: &str) -> bool {
    let low = input.to_ascii_lowercase();
    low.contains("<!doctype html")
        || low.contains("<html")
        || low.contains("<body")
        || low.contains("<table")
        || low.contains("<div")
        || low.contains("<p>")
        || low.contains("<p ")
        || low.contains("<br")
        || low.contains("<a ")
        || low.contains("<h1")
        || low.contains("<h2")
        || low.contains("<h3")
        || low.contains("<span")
        || low.contains("<strong")
        || low.contains("<ul")
}

/// Parses an email from optional HTML body, optional plain-text body, and snippet fallback
/// into a clean, safe, richly formatted `EmailDocument`.
pub fn parse_email_document(
    body_html: &str,
    body_text: &str,
    snippet: &str,
) -> EmailDocument {
    // 1. Check for raw MIME multipart payload inside either field
    let raw_candidate = if !body_html.trim().is_empty() {
        body_html
    } else if !body_text.trim().is_empty() {
        body_text
    } else {
        snippet
    };

    let (mime_html, mime_plain) = if raw_candidate.to_ascii_lowercase().contains("content-type:")
        && (raw_candidate.contains("\n\n") || raw_candidate.contains("\r\n\r\n"))
    {
        extract_mime_parts(raw_candidate)
    } else {
        (None, None)
    };

    let html_src = if let Some(h) = mime_html.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(h)
    } else if !body_html.trim().is_empty() && looks_like_html(body_html) {
        Some(body_html)
    } else if !body_text.trim().is_empty() && looks_like_html(body_text) {
        Some(body_text)
    } else if !snippet.trim().is_empty() && looks_like_html(snippet) {
        Some(snippet)
    } else {
        None
    };

    if let Some(html) = html_src {
        let blocks = parse_html_to_blocks(html);
        let plain = if let Some(p) = mime_plain.as_ref().filter(|s| !s.trim().is_empty()) {
            p.clone()
        } else if !body_text.trim().is_empty() && !looks_like_html(body_text) {
            body_text.trim().to_string()
        } else {
            blocks_to_plain_text(&blocks)
        };
        if !blocks.is_empty() {
            return EmailDocument {
                is_html: true,
                blocks,
                plain_text: plain,
            };
        }
    }

    let text_src = mime_plain
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| (!body_text.trim().is_empty()).then_some(body_text.trim()))
        .or_else(|| (!body_html.trim().is_empty()).then_some(body_html.trim()))
        .or_else(|| (!snippet.trim().is_empty()).then_some(snippet.trim()))
        .unwrap_or("");

    let blocks = parse_plain_text_to_blocks(text_src);
    EmailDocument {
        is_html: false,
        blocks,
        plain_text: text_src.to_string(),
    }
}

fn decode_quoted_printable(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'=' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                i += 2;
                continue;
            }
            if i + 2 < bytes.len()
                && let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3])
                && let Ok(val) = u8::from_str_radix(hex_str, 16)
            {
                out.push(val);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// Decodes standard named, decimal (`&#123;`), and hex (`&#x1F4E7;`) HTML entities.
pub fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.char_indices().peekable();
    while let Some((i, ch)) = chars.next() {
        if ch != '&' {
            out.push(ch);
            continue;
        }
        let rest = &input[i + 1..];
        let Some(semi) = rest.find(';').filter(|&pos| pos <= 12) else {
            out.push('&');
            continue;
        };
        let entity = &rest[..semi];
        let decoded = match entity {
            "amp" => Some("&".to_string()),
            "lt" => Some("<".to_string()),
            "gt" => Some(">".to_string()),
            "quot" => Some("\"".to_string()),
            "apos" | "#39" | "#x27" | "#X27" => Some("'".to_string()),
            "nbsp" | "#160" | "#xA0" | "#xa0" => Some(" ".to_string()),
            "ndash" | "#8211" => Some("–".to_string()),
            "mdash" | "#8212" => Some("—".to_string()),
            "hellip" | "#8230" => Some("…".to_string()),
            "bull" | "#8226" => Some("•".to_string()),
            "middot" | "#183" => Some("·".to_string()),
            "copy" | "#169" => Some("©".to_string()),
            "reg" | "#174" => Some("®".to_string()),
            "trade" | "#8482" => Some("™".to_string()),
            "rarr" | "#8594" => Some("→".to_string()),
            "larr" | "#8592" => Some("←".to_string()),
            "lsquo" | "rsquo" => Some("'".to_string()),
            "ldquo" | "rdquo" => Some("\"".to_string()),
            "zwnj" | "zwj" | "shy" => Some(String::new()),
            _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                u32::from_str_radix(&entity[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
            }
            _ if entity.starts_with('#') => entity[1..]
                .parse::<u32>()
                .ok()
                .and_then(char::from_u32)
                .map(|c| c.to_string()),
            _ => None,
        };
        if let Some(rep) = decoded {
            out.push_str(&rep);
            for _ in 0..=semi {
                chars.next();
            }
        } else {
            out.push('&');
        }
    }
    out
}

fn collapse_ws(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_ws = false;
    for ch in s.chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    out.trim().to_string()
}

fn strip_tag_block(html: &str, tag: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let low = html.to_ascii_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut cursor = 0;
    while cursor < html.len() {
        if let Some(rel) = low[cursor..].find(&open) {
            let start = cursor + rel;
            let after_tag = start + open.len();
            let valid_boundary = html
                .as_bytes()
                .get(after_tag)
                .map(|b| matches!(b, b'>' | b' ' | b'\t' | b'\n' | b'\r' | b'/'))
                .unwrap_or(true);
            if !valid_boundary {
                out.push_str(&html[cursor..after_tag]);
                cursor = after_tag;
                continue;
            }
            out.push_str(&html[cursor..start]);
            if let Some(end_rel) = low[after_tag..].find(&close) {
                cursor = after_tag + end_rel + close.len();
            } else {
                break;
            }
        } else {
            out.push_str(&html[cursor..]);
            break;
        }
    }
    out
}

fn strip_comments(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut cursor = 0;
    while cursor < html.len() {
        if let Some(rel) = html[cursor..].find("<!--") {
            out.push_str(&html[cursor..cursor + rel]);
            let after = cursor + rel + 4;
            if let Some(end_rel) = html[after..].find("-->") {
                cursor = after + end_rel + 3;
            } else {
                break;
            }
        } else {
            out.push_str(&html[cursor..]);
            break;
        }
    }
    out
}

fn extract_attr(attrs: &str, name: &str) -> Option<String> {
    let low = attrs.to_ascii_lowercase();
    let needle = format!("{name}=");
    let mut search = 0;
    while let Some(rel) = low[search..].find(&needle) {
        let pos = search + rel;
        let boundary_ok = pos == 0
            || attrs.as_bytes()[pos - 1].is_ascii_whitespace()
            || attrs.as_bytes()[pos - 1] == b'<';
        let val_start = pos + needle.len();
        if boundary_ok && val_start < attrs.len() {
            let rest = &attrs[val_start..];
            let first = rest.as_bytes()[0];
            if first == b'"' || first == b'\'' {
                let q = first as char;
                if let Some(end) = rest[1..].find(q) {
                    return Some(decode_html_entities(&rest[1..1 + end]));
                }
            } else {
                let end = rest
                    .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
                    .unwrap_or(rest.len());
                return Some(decode_html_entities(&rest[..end]));
            }
        }
        search = val_start;
    }
    None
}

fn is_hidden_style(attrs: &str) -> bool {
    let low = attrs.to_ascii_lowercase().replace(' ', "");
    low.contains("display:none")
        || low.contains("visibility:hidden")
        || low.contains("mso-hide:all")
        || low.contains("max-height:0")
        || low.contains("opacity:0")
}

fn is_tracking_pixel(attrs: &str, src: &str, alt: &str) -> bool {
    if !alt.trim().is_empty() {
        return false;
    }
    let w = extract_attr(attrs, "width").and_then(|v| v.trim_end_matches("px").parse::<u32>().ok());
    let h =
        extract_attr(attrs, "height").and_then(|v| v.trim_end_matches("px").parse::<u32>().ok());
    if matches!(w, Some(0..=2)) || matches!(h, Some(0..=2)) {
        return true;
    }
    let low = src.to_ascii_lowercase();
    low.contains("/open?")
        || low.contains("track")
        || low.contains("pixel")
        || low.contains("beacon")
        || low.contains("spacer.gif")
}

fn is_cta_link(attrs: &str, label: &str) -> bool {
    let clean = label.trim();
    if clean.is_empty() || clean.len() > 48 {
        return false;
    }
    let low = attrs.to_ascii_lowercase();
    (low.contains("background-color") || low.contains("background:") || low.contains("class=\"btn"))
        && (low.contains("padding") || low.contains("border-radius") || low.contains("button"))
}

fn parse_html_to_blocks(raw_html: &str) -> Vec<EmailBlock> {
    let cleaned = strip_comments(raw_html);
    let cleaned = strip_tag_block(&cleaned, "script");
    let cleaned = strip_tag_block(&cleaned, "style");
    let cleaned = strip_tag_block(&cleaned, "head");
    let cleaned = strip_tag_block(&cleaned, "noscript");
    let cleaned = strip_tag_block(&cleaned, "svg");

    let mut blocks: Vec<EmailBlock> = Vec::new();
    let mut cur_spans: Vec<EmailSpan> = Vec::new();

    // Formatting stacks
    let mut bold_depth = 0usize;
    let mut italic_depth = 0usize;
    let mut code_depth = 0usize;
    let mut hidden_depth = 0usize;
    let mut heading_level: Option<u8> = None;
    let mut heading_buf = String::new();
    let mut in_pre = false;
    let mut pre_buf = String::new();
    let mut in_quote = false;
    let mut quote_buf = String::new();
    let mut list_stack: Vec<(bool, Vec<String>)> = Vec::new();
    let mut in_li = false;
    let mut li_buf = String::new();
    let mut active_link: Option<(String, bool, String)> = None; // (url, is_cta, label)

    // Simple table capture (only emitted as Table when it looks like a real multi-column data table)
    let mut in_table = false;
    let mut table_rows: Vec<(bool, Vec<String>)> = Vec::new(); // (is_header_row, cells)
    let mut cur_row: Option<(bool, Vec<String>)> = None;
    let mut cur_cell: Option<String> = None;

    let flush_paragraph = |spans: &mut Vec<EmailSpan>, out: &mut Vec<EmailBlock>| {
        let mut merged: Vec<EmailSpan> = Vec::new();
        for sp in spans.drain(..) {
            match sp {
                EmailSpan::Text(t) => {
                    if let Some(EmailSpan::Text(prev)) = merged.last_mut() {
                        prev.push_str(&t);
                    } else {
                        merged.push(EmailSpan::Text(t));
                    }
                }
                other => merged.push(other),
            }
        }
        // Trim leading/trailing empty whitespace spans
        while let Some(EmailSpan::Text(t)) = merged.first() {
            if t.trim().is_empty() {
                merged.remove(0);
            } else {
                break;
            }
        }
        while let Some(EmailSpan::Text(t)) = merged.last() {
            if t.trim().is_empty() {
                merged.pop();
            } else {
                break;
            }
        }
        if !merged.is_empty() {
            out.push(EmailBlock::Paragraph(merged));
        }
    };

    let bytes = cleaned.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            let Some(close_rel) = cleaned[i + 1..].find('>') else {
                break;
            };
            let tag_inner = cleaned[i + 1..i + 1 + close_rel].trim();
            i = i + 1 + close_rel + 1;

            if tag_inner.is_empty() || tag_inner.starts_with('!') || tag_inner.starts_with('?') {
                continue;
            }
            let is_closing = tag_inner.starts_with('/');
            let body = tag_inner.trim_start_matches('/').trim_end_matches('/').trim();
            let name_end = body
                .find(|c: char| c.is_whitespace() || c == '/')
                .unwrap_or(body.len());
            let tag = body[..name_end].to_ascii_lowercase();
            let attrs = &body[name_end..];

            if !is_closing && is_hidden_style(attrs) && !matches!(tag.as_str(), "br" | "hr" | "img")
            {
                hidden_depth += 1;
                continue;
            }
            if hidden_depth > 0 {
                if is_closing {
                    hidden_depth = hidden_depth.saturating_sub(1);
                }
                continue;
            }

            match tag.as_str() {
                "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                    let lvl = tag.as_bytes()[1].saturating_sub(b'0').clamp(1, 6);
                    if !is_closing {
                        flush_paragraph(&mut cur_spans, &mut blocks);
                        heading_level = Some(lvl);
                        heading_buf.clear();
                    } else if let Some(l) = heading_level.take() {
                        let txt = collapse_ws(&heading_buf);
                        if !txt.is_empty() {
                            blocks.push(EmailBlock::Heading { level: l, text: txt });
                        }
                        heading_buf.clear();
                    }
                }
                "pre" => {
                    if !is_closing {
                        flush_paragraph(&mut cur_spans, &mut blocks);
                        in_pre = true;
                        pre_buf.clear();
                    } else if in_pre {
                        in_pre = false;
                        let txt = pre_buf.trim().to_string();
                        if !txt.is_empty() {
                            blocks.push(EmailBlock::CodeBlock(txt));
                        }
                        pre_buf.clear();
                    }
                }
                "blockquote" => {
                    if !is_closing {
                        flush_paragraph(&mut cur_spans, &mut blocks);
                        in_quote = true;
                        quote_buf.clear();
                    } else if in_quote {
                        in_quote = false;
                        let txt = collapse_ws(&quote_buf);
                        if !txt.is_empty() {
                            blocks.push(EmailBlock::Quote(txt));
                        }
                        quote_buf.clear();
                    }
                }
                "ul" | "ol" => {
                    if !is_closing {
                        flush_paragraph(&mut cur_spans, &mut blocks);
                        list_stack.push((tag == "ol", Vec::new()));
                    } else if let Some((ordered, items)) = list_stack.pop()
                        && !items.is_empty()
                    {
                        blocks.push(EmailBlock::List { ordered, items });
                    }
                }
                "li" => {
                    if !is_closing {
                        in_li = true;
                        li_buf.clear();
                    } else if in_li {
                        in_li = false;
                        let txt = collapse_ws(&li_buf);
                        if !txt.is_empty() {
                            if let Some((_, items)) = list_stack.last_mut() {
                                items.push(txt);
                            } else {
                                blocks.push(EmailBlock::List {
                                    ordered: false,
                                    items: vec![txt],
                                });
                            }
                        }
                        li_buf.clear();
                    }
                }
                "table" => {
                    if !is_closing && !in_table {
                        // Only capture compact data tables (ones containing <th> or small rows);
                        // large email layout wrapper tables are flattened transparently!
                        if attrs.to_ascii_lowercase().contains("role=\"presentation\"")
                            || attrs.to_ascii_lowercase().contains("role='presentation'")
                        {
                            flush_paragraph(&mut cur_spans, &mut blocks);
                        } else {
                            // Peek ahead: if this table has a <th> and no nested <table, treat as data table
                            let rest_low = cleaned[i..].to_ascii_lowercase();
                            if let Some(end_tbl) = rest_low.find("</table>") {
                                let inner = &rest_low[..end_tbl];
                                if inner.contains("<th") && !inner.contains("<table") {
                                    flush_paragraph(&mut cur_spans, &mut blocks);
                                    in_table = true;
                                    table_rows.clear();
                                }
                            }
                        }
                    } else if is_closing && in_table {
                        in_table = false;
                        if let Some(cell) = cur_cell.take()
                            && let Some(row) = cur_row.as_mut()
                        {
                            row.1.push(collapse_ws(&cell));
                        }
                        if let Some(row) = cur_row.take()
                            && !row.1.is_empty()
                        {
                            table_rows.push(row);
                        }
                        let mut headers = Vec::new();
                        let mut data_rows = Vec::new();
                        for (is_hdr, cells) in table_rows.drain(..) {
                            if is_hdr && headers.is_empty() {
                                headers = cells;
                            } else if cells.iter().any(|c| !c.is_empty()) {
                                data_rows.push(cells);
                            }
                        }
                        if !headers.is_empty() || !data_rows.is_empty() {
                            blocks.push(EmailBlock::Table {
                                headers,
                                rows: data_rows,
                            });
                        }
                    }
                }
                "tr" => {
                    if in_table {
                        if !is_closing {
                            cur_row = Some((false, Vec::new()));
                        } else if let Some(row) = cur_row.take()
                            && !row.1.is_empty()
                        {
                            table_rows.push(row);
                        }
                    } else {
                        flush_paragraph(&mut cur_spans, &mut blocks);
                    }
                }
                "th" | "td" => {
                    if in_table {
                        if !is_closing {
                            if tag == "th"
                                && let Some(row) = cur_row.as_mut()
                            {
                                row.0 = true;
                            }
                            cur_cell = Some(String::new());
                        } else if let Some(cell) = cur_cell.take()
                            && let Some(row) = cur_row.as_mut()
                        {
                            row.1.push(collapse_ws(&cell));
                        }
                    } else if is_closing {
                        flush_paragraph(&mut cur_spans, &mut blocks);
                    }
                }
                "a" => {
                    if !is_closing {
                        if let Some(href) = extract_attr(attrs, "href")
                            && (href.starts_with("https://")
                                || href.starts_with("http://")
                                || href.starts_with("mailto:"))
                        {
                            active_link = Some((href, is_cta_link(attrs, "btn"), String::new()));
                            if is_cta_link(attrs, "action") {
                                // will confirm on close using actual label length
                            }
                        }
                    } else if let Some((url, maybe_cta, label)) = active_link.take() {
                        let clean = collapse_ws(&label);
                        let shown = if clean.is_empty() { url.clone() } else { clean };
                        if let Some(cell) = cur_cell.as_mut() {
                            cell.push_str(&shown);
                        } else if heading_level.is_some() {
                            heading_buf.push_str(&shown);
                        } else if in_li {
                            li_buf.push_str(&shown);
                        } else if in_quote {
                            quote_buf.push_str(&shown);
                        } else if maybe_cta && cur_spans.is_empty() && shown.len() <= 44 {
                            blocks.push(EmailBlock::ActionButton {
                                label: shown,
                                url,
                            });
                        } else {
                            cur_spans.push(EmailSpan::Link { label: shown, url });
                        }
                    }
                }
                "b" | "strong" => {
                    if !is_closing {
                        bold_depth += 1;
                    } else {
                        bold_depth = bold_depth.saturating_sub(1);
                    }
                }
                "i" | "em" => {
                    if !is_closing {
                        italic_depth += 1;
                    } else {
                        italic_depth = italic_depth.saturating_sub(1);
                    }
                }
                "code" => {
                    if !is_closing {
                        code_depth += 1;
                    } else {
                        code_depth = code_depth.saturating_sub(1);
                    }
                }
                "br" => {
                    if in_pre {
                        pre_buf.push('\n');
                    } else if in_quote {
                        quote_buf.push(' ');
                    } else if in_li {
                        li_buf.push(' ');
                    } else if let Some(cell) = cur_cell.as_mut() {
                        cell.push(' ');
                    } else {
                        flush_paragraph(&mut cur_spans, &mut blocks);
                    }
                }
                "hr" => {
                    flush_paragraph(&mut cur_spans, &mut blocks);
                    blocks.push(EmailBlock::Divider);
                }
                "img" => {
                    let src = extract_attr(attrs, "src").unwrap_or_default();
                    let alt = extract_attr(attrs, "alt").unwrap_or_default();
                    if !src.is_empty() && !is_tracking_pixel(attrs, &src, &alt) {
                        let clean_alt = collapse_ws(&alt);
                        if !clean_alt.is_empty() {
                            flush_paragraph(&mut cur_spans, &mut blocks);
                            blocks.push(EmailBlock::ImageCard {
                                alt: clean_alt,
                                src,
                            });
                        }
                    }
                }
                "p" | "div" | "section" | "article" | "header" | "footer" | "main" => {
                    flush_paragraph(&mut cur_spans, &mut blocks);
                }
                _ => {}
            }
        } else {
            let next_tag = cleaned[i..].find('<').map(|p| i + p).unwrap_or(cleaned.len());
            let raw_text = &cleaned[i..next_tag];
            i = next_tag;

            if hidden_depth > 0 {
                continue;
            }
            let decoded = decode_html_entities(raw_text);
            if in_pre {
                pre_buf.push_str(&decoded);
                continue;
            }
            if let Some((_, _, ref mut lbuf)) = active_link {
                lbuf.push_str(&decoded);
                continue;
            }
            if let Some(cell) = cur_cell.as_mut() {
                cell.push_str(&decoded);
                continue;
            }
            if heading_level.is_some() {
                heading_buf.push_str(&decoded);
                continue;
            }
            if in_li {
                li_buf.push_str(&decoded);
                continue;
            }
            if in_quote {
                quote_buf.push_str(&decoded);
                continue;
            }

            let collapsed = collapse_ws(&decoded);
            if collapsed.is_empty() {
                continue;
            }
            // Preserve a single inter-span space if needed
            let needs_space = !cur_spans.is_empty()
                && !collapsed.starts_with(['.', ',', ';', ':', '!', '?', ')']);
            if needs_space {
                cur_spans.push(EmailSpan::Text(" ".into()));
            }
            if code_depth > 0 {
                cur_spans.push(EmailSpan::Code(collapsed));
            } else if bold_depth > 0 {
                cur_spans.push(EmailSpan::Bold(collapsed));
            } else if italic_depth > 0 {
                cur_spans.push(EmailSpan::Italic(collapsed));
            } else {
                cur_spans.push(EmailSpan::Text(collapsed));
            }
        }
    }

    flush_paragraph(&mut cur_spans, &mut blocks);
    blocks
}

fn parse_plain_text_to_blocks(input: &str) -> Vec<EmailBlock> {
    let mut blocks = Vec::new();
    let mut para = String::new();
    let mut quote = String::new();
    let mut list_items: Vec<String> = Vec::new();

    let flush_para = |buf: &mut String, out: &mut Vec<EmailBlock>| {
        let t = buf.trim();
        if !t.is_empty() {
            out.push(EmailBlock::Paragraph(linkify_plain_text(t)));
        }
        buf.clear();
    };
    let flush_quote = |buf: &mut String, out: &mut Vec<EmailBlock>| {
        let t = buf.trim();
        if !t.is_empty() {
            out.push(EmailBlock::Quote(t.to_string()));
        }
        buf.clear();
    };
    let flush_list = |items: &mut Vec<String>, out: &mut Vec<EmailBlock>| {
        if !items.is_empty() {
            out.push(EmailBlock::List {
                ordered: false,
                items: std::mem::take(items),
            });
        }
    };

    for raw_line in input.replace("\r\n", "\n").lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            flush_para(&mut para, &mut blocks);
            flush_quote(&mut quote, &mut blocks);
            flush_list(&mut list_items, &mut blocks);
        } else if line == "---" || line == "***" || line == "___" {
            flush_para(&mut para, &mut blocks);
            flush_quote(&mut quote, &mut blocks);
            flush_list(&mut list_items, &mut blocks);
            blocks.push(EmailBlock::Divider);
        } else if let Some(q) = line.strip_prefix('>') {
            flush_para(&mut para, &mut blocks);
            flush_list(&mut list_items, &mut blocks);
            if !quote.is_empty() {
                quote.push('\n');
            }
            quote.push_str(q.trim());
        } else if let Some(item) = line
            .strip_prefix("- ")
            .or_else(|| line.strip_prefix("* "))
            .or_else(|| line.strip_prefix("• "))
        {
            flush_para(&mut para, &mut blocks);
            flush_quote(&mut quote, &mut blocks);
            list_items.push(item.trim().to_string());
        } else {
            flush_quote(&mut quote, &mut blocks);
            flush_list(&mut list_items, &mut blocks);
            if !para.is_empty() {
                para.push('\n');
            }
            para.push_str(line);
        }
    }
    flush_para(&mut para, &mut blocks);
    flush_quote(&mut quote, &mut blocks);
    flush_list(&mut list_items, &mut blocks);
    blocks
}

fn linkify_plain_text(text: &str) -> Vec<EmailSpan> {
    let mut spans = Vec::new();
    let mut cursor = 0;
    while cursor < text.len() {
        let next_https = text[cursor..].find("https://");
        let next_http = text[cursor..].find("http://");
        let next = match (next_https, next_http) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        let Some(rel) = next else {
            spans.push(EmailSpan::Text(text[cursor..].to_string()));
            break;
        };
        if rel > 0 {
            spans.push(EmailSpan::Text(text[cursor..cursor + rel].to_string()));
        }
        let start = cursor + rel;
        let end = text[start..]
            .find(|c: char| c.is_whitespace() || matches!(c, '>' | ')' | ']' | '"' | '\''))
            .map(|e| start + e)
            .unwrap_or(text.len());
        let url = text[start..end]
            .trim_end_matches(['.', ',', ';'])
            .to_string();
        spans.push(EmailSpan::Link {
            label: url.clone(),
            url: url.clone(),
        });
        cursor = start + url.len();
    }
    if spans.is_empty() {
        spans.push(EmailSpan::Text(text.to_string()));
    }
    spans
}

fn blocks_to_plain_text(blocks: &[EmailBlock]) -> String {
    let mut lines = Vec::new();
    for b in blocks {
        match b {
            EmailBlock::Heading { text, .. } => lines.push(text.clone()),
            EmailBlock::Paragraph(spans) => {
                let mut s = String::new();
                for sp in spans {
                    match sp {
                        EmailSpan::Text(t)
                        | EmailSpan::Bold(t)
                        | EmailSpan::Italic(t)
                        | EmailSpan::Code(t) => s.push_str(t),
                        EmailSpan::Link { label, url } => {
                            if label == url {
                                s.push_str(url);
                            } else {
                                s.push_str(&format!("{label} ({url})"));
                            }
                        }
                    }
                }
                lines.push(s);
            }
            EmailBlock::Quote(q) => lines.push(format!("> {q}")),
            EmailBlock::List { items, .. } => {
                for it in items {
                    lines.push(format!("• {it}"));
                }
            }
            EmailBlock::Table { headers, rows } => {
                if !headers.is_empty() {
                    lines.push(headers.join(" | "));
                }
                for r in rows {
                    lines.push(r.join(" | "));
                }
            }
            EmailBlock::ActionButton { label, url } => lines.push(format!("[{label}] {url}")),
            EmailBlock::ImageCard { alt, .. } => lines.push(format!("[Image: {alt}]")),
            EmailBlock::CodeBlock(c) => lines.push(c.clone()),
            EmailBlock::Divider => lines.push("---".into()),
        }
    }
    lines.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_html_newsletter_strips_scripts_styles_and_tracking_pixels() {
        let html = r#"<!DOCTYPE html>
<html>
<head><style>body { color: red; }</style><script>alert(1)</script></head>
<body>
  <div style="display:none">Hidden preheader</div>
  <h1>Welcome to Incord &amp; Watchman</h1>
  <p>Hello <strong>Ravi</strong>, check <a href="https://incord.ai">our docs</a>.</p>
  <a href="https://incord.ai/start" style="background-color:#2563eb;padding:10px 16px;border-radius:6px">Get Started</a>
  <img src="https://track.example/open?id=1" width="1" height="1" alt="" />
  <table>
    <tr><th>Plan</th><th>Price</th></tr>
    <tr><td>Pro</td><td>$20/mo</td></tr>
  </table>
</body>
</html>"#;
        let doc = parse_email_document(html, "", "");
        assert!(doc.is_html);
        assert!(!doc.plain_text.contains("alert(1)"));
        assert!(!doc.plain_text.contains("Hidden preheader"));
        assert!(doc.blocks.iter().any(|b| matches!(
            b,
            EmailBlock::Heading { level: 1, text } if text == "Welcome to Incord & Watchman"
        )));
        assert!(doc.blocks.iter().any(|b| matches!(
            b,
            EmailBlock::ActionButton { label, url } if label == "Get Started" && url == "https://incord.ai/start"
        )));
        assert!(doc.blocks.iter().any(|b| matches!(
            b,
            EmailBlock::Table { headers, rows } if headers == &["Plan", "Price"] && rows.len() == 1
        )));
        assert!(!doc.blocks.iter().any(|b| matches!(b, EmailBlock::ImageCard { .. })));
    }

    #[test]
    fn parses_multipart_mime_html_and_plain_fallback() {
        let raw = "Content-Type: multipart/alternative; boundary=\"b1\"\r\n\r\n--b1\r\nContent-Type: text/plain\r\n\r\nPlain version\r\n--b1\r\nContent-Type: text/html\r\n\r\n<h2>Receipt</h2><p>Paid &mdash; thanks!</p>\r\n--b1--";
        let doc = parse_email_document("", raw, "");
        assert!(doc.is_html);
        assert_eq!(doc.plain_text, "Plain version");
        assert!(doc.blocks.iter().any(|b| matches!(
            b,
            EmailBlock::Heading { level: 2, text } if text == "Receipt"
        )));
    }
}
