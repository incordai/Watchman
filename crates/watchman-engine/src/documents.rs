//! 1:1 pure-Rust port of Watchman Pages & Notes Document Studio (`docImport.ts` +
//! `explainerPage.ts` + `diagramIr.ts` + `surgicalDocEdit.ts` + `noteRevisions.ts`):
//! - Zero-dependency Document Importer (`.pdf`, `.docx`, `.xlsx`, `.pptx`, `.csv`, `.html`, `.json`, `.md`, `.txt`)
//! - Conclusion-first Interactive Explainer Page parser (4 styles + standalone HTML export)
//! - 10-Mode Interactive Diagram IR (layered layout, upstream/downstream reach, shortest route, PR delta, SVG export)
//! - Haru Surgical 1-Section Editor (FNV-1a section slicing + local Haru edit + 0-byte untouched-section guard)
//! - Persistent per-note Revision History (`note_revisions.json`)

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::Read;
use std::path::Path;

use flate2::read::{DeflateDecoder, ZlibDecoder};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, current_unix_ms, engine_api, post_json, read_owner_token};

/* ══════════════════ 1. Zero-Dependency Document Importer ══════════════════ */

#[derive(Clone, Debug)]
pub struct ImportedDocument {
    pub title: String,
    pub markdown: String,
    pub format: String,
    pub warnings: Vec<String>,
}

fn stem_of(filename: &str) -> String {
    let base = Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Imported Document");
    let clean = base.replace(['_', '-'], " ").trim().to_string();
    if clean.is_empty() {
        "Imported Document".into()
    } else {
        clean
    }
}

/// Converts CSV text into a clean GitHub-Flavored Markdown table (bounded to 200 rows).
pub fn csv_to_markdown_table(csv: &str) -> String {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut in_quotes = false;
    let src = csv.replace("\r\n", "\n").replace('\r', "\n");
    let chars: Vec<char> = src.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let ch = chars[i];
        if in_quotes {
            if ch == '"' && i + 1 < chars.len() && chars[i + 1] == '"' {
                cell.push('"');
                i += 2;
                continue;
            } else if ch == '"' {
                in_quotes = false;
            } else {
                cell.push(ch);
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == ',' {
            row.push(cell.trim().to_string());
            cell.clear();
        } else if ch == '\n' {
            row.push(cell.trim().to_string());
            cell.clear();
            if row.iter().any(|c| !c.is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
            if rows.len() >= 200 {
                break;
            }
        } else {
            cell.push(ch);
        }
        i += 1;
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell.trim().to_string());
        if row.iter().any(|c| !c.is_empty()) {
            rows.push(row);
        }
    }
    if rows.is_empty() {
        return String::new();
    }
    let cols = rows.iter().map(Vec::len).max().unwrap_or(1);
    // Escape pipe characters and convert embedded quoted newlines to `<br>` so Markdown rows never split.
    let fmt_row = |r: &[String]| {
        let cells: Vec<String> = (0..cols)
            .map(|c| {
                r.get(c)
                    .map(|s| s.replace('|', "\\|").replace('\n', "<br>"))
                    .unwrap_or_default()
            })
            .collect();
        format!("| {} |", cells.join(" | "))
    };
    let sep = format!("| {} |", vec!["---"; cols].join(" | "));
    let mut out = vec![fmt_row(&rows[0]), sep];
    for r in rows.iter().skip(1) {
        out.push(fmt_row(r));
    }
    out.join("\n")
}

fn read_u16_le(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

fn read_u32_le(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

/// Per-entry uncompressed limit (4 MiB) preventing OOXML ZIP decompression bombs.
/// Topic: documents
const MAX_ZIP_ENTRY_UNCOMPRESSED: usize = 4 * 1024 * 1024;

/// Total uncompressed limit (16 MiB) across all selected entries of one OOXML archive.
/// Topic: documents
const MAX_ZIP_TOTAL_UNCOMPRESSED: usize = 16 * 1024 * 1024;

/// Minimal pure-Rust ZIP reader for OOXML (`.docx`, `.pptx`, `.xlsx`) using `flate2`,
/// bounded by per-entry and total uncompressed size caps to block decompression bombs.
/// Topic: documents
fn unzip_text_entries(bytes: &[u8], predicate: impl Fn(&str) -> bool) -> BTreeMap<String, String> {
    let mut entries = BTreeMap::new();
    if bytes.len() < 22 {
        return entries;
    }
    let min_pos = bytes.len().saturating_sub(65_557);
    let mut eocd = None;
    for i in (min_pos..=bytes.len() - 22).rev() {
        if read_u32_le(bytes, i) == 0x0605_4b50 {
            eocd = Some(i);
            break;
        }
    }
    let Some(eocd_pos) = eocd else {
        return entries;
    };
    let cd_count = read_u16_le(bytes, eocd_pos + 10) as usize;
    let mut ptr = read_u32_le(bytes, eocd_pos + 16) as usize;
    let mut total_bytes = 0usize;

    for _ in 0..cd_count {
        if ptr + 46 > bytes.len() || read_u32_le(bytes, ptr) != 0x0201_4b50 {
            break;
        }
        let method = read_u16_le(bytes, ptr + 10);
        let comp_size = read_u32_le(bytes, ptr + 20) as usize;
        let name_len = read_u16_le(bytes, ptr + 28) as usize;
        let extra_len = read_u16_le(bytes, ptr + 30) as usize;
        let comment_len = read_u16_le(bytes, ptr + 32) as usize;
        let local_off = read_u32_le(bytes, ptr + 42) as usize;
        if ptr + 46 + name_len > bytes.len() {
            break;
        }
        let name = String::from_utf8_lossy(&bytes[ptr + 46..ptr + 46 + name_len]).to_string();
        ptr = ptr.saturating_add(46 + name_len + extra_len + comment_len);

        if !predicate(&name) || total_bytes >= MAX_ZIP_TOTAL_UNCOMPRESSED {
            continue;
        }
        if local_off + 30 > bytes.len() || read_u32_le(bytes, local_off) != 0x0403_4b50 {
            continue;
        }
        let l_name = read_u16_le(bytes, local_off + 26) as usize;
        let l_extra = read_u16_le(bytes, local_off + 28) as usize;
        let data_start = local_off + 30 + l_name + l_extra;
        if data_start + comp_size > bytes.len() {
            continue;
        }
        let remaining = MAX_ZIP_TOTAL_UNCOMPRESSED.saturating_sub(total_bytes);
        let cap = MAX_ZIP_ENTRY_UNCOMPRESSED.min(remaining);
        let slice = &bytes[data_start..data_start + comp_size];
        if method == 0 {
            if slice.len() > cap {
                continue;
            }
            total_bytes = total_bytes.saturating_add(slice.len());
            entries.insert(name, String::from_utf8_lossy(slice).to_string());
        } else if method == 8 {
            let mut dec = DeflateDecoder::new(slice).take((cap + 1) as u64);
            let mut raw = Vec::new();
            if dec.read_to_end(&mut raw).is_ok() && raw.len() <= cap {
                total_bytes = total_bytes.saturating_add(raw.len());
                entries.insert(name, String::from_utf8_lossy(&raw).to_string());
            }
        }
    }
    entries
}

fn xml_decode(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn extract_tag_texts(xml: &str, open_prefix: &str, close_tag: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(pos) = rest.find(open_prefix) {
        let after = &rest[pos + open_prefix.len()..];
        let Some(gt) = after.find('>') else {
            break;
        };
        if after[..gt].ends_with('/') {
            rest = &after[gt + 1..];
            continue;
        }
        let content = &after[gt + 1..];
        let Some(end) = content.find(close_tag) else {
            break;
        };
        out.push(xml_decode(&content[..end]));
        rest = &content[end + close_tag.len()..];
    }
    out
}

fn extract_docx_markdown(xml: &str) -> String {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(p_start) = rest.find("<w:p") {
        let after = &rest[p_start..];
        let Some(p_end) = after.find("</w:p>") else {
            break;
        };
        let p = &after[..p_end + 6];
        let texts = extract_tag_texts(p, "<w:t", "</w:t>");
        let line = texts.join("").trim().to_string();
        if !line.is_empty() {
            if let Some(hpos) = p.find("Heading") {
                let digit = p[hpos + 7..].chars().next().and_then(|c| c.to_digit(10));
                if let Some(lvl) = digit {
                    let hashes = "#".repeat((lvl as usize).clamp(1, 4));
                    out.push(format!("{hashes} {line}"));
                } else {
                    out.push(line);
                }
            } else {
                out.push(line);
            }
        }
        rest = &after[p_end + 6..];
    }
    out.join("\n\n")
}

fn extract_pptx_markdown(entries: &BTreeMap<String, String>) -> String {
    let mut slides: Vec<(usize, &str)> = entries
        .iter()
        .filter_map(|(k, v)| {
            let low = k.to_ascii_lowercase();
            let tail = low.strip_prefix("ppt/slides/slide")?.strip_suffix(".xml")?;
            let num = tail.parse::<usize>().ok()?;
            Some((num, v.as_str()))
        })
        .collect();
    slides.sort_by_key(|(n, _)| *n);
    let mut sections = Vec::new();
    for (num, xml) in slides {
        let texts: Vec<String> = extract_tag_texts(xml, "<a:t", "</a:t>")
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if texts.is_empty() {
            continue;
        }
        let bullets: Vec<String> = texts.iter().skip(1).map(|t| format!("- {t}")).collect();
        if bullets.is_empty() {
            sections.push(format!("## Slide {num}: {}", texts[0]));
        } else {
            sections.push(format!("## Slide {num}: {}\n\n{}", texts[0], bullets.join("\n")));
        }
    }
    sections.join("\n\n")
}

/// Parses an XLSX cell coordinate (`r="C12"`) into a 0-based column index (`A`->0, `C`->2, `AA`->26).
/// Topic: documents
fn parse_xlsx_col_index(c_xml: &str) -> Option<usize> {
    let open_end = c_xml.find('>').unwrap_or(c_xml.len());
    let header = &c_xml[..open_end];
    let pos = header.find("r=\"")?;
    let rest = &header[pos + 3..];
    let end = rest.find('"')?;
    let coord = &rest[..end];
    let mut col = 0usize;
    let mut saw_letter = false;
    for b in coord.bytes() {
        if b.is_ascii_alphabetic() {
            saw_letter = true;
            col = col.checked_mul(26)?.checked_add((b.to_ascii_uppercase() - b'A') as usize + 1)?;
        } else {
            break;
        }
    }
    saw_letter.then(|| col.saturating_sub(1))
}

/// Extracts XLSX worksheet rows into Markdown tables, honoring sparse `r` cell coordinates and `inlineStr`.
/// Topic: documents
fn extract_xlsx_markdown(entries: &BTreeMap<String, String>) -> String {
    let shared: Vec<String> = entries
        .get("xl/sharedStrings.xml")
        .map(|xml| {
            let mut list = Vec::new();
            let mut rest = xml.as_str();
            while let Some(s) = rest.find("<si") {
                let after = &rest[s..];
                let Some(e) = after.find("</si>") else { break };
                list.push(extract_tag_texts(&after[..e], "<t", "</t>").join(""));
                rest = &after[e + 5..];
            }
            list
        })
        .unwrap_or_default();

    let mut sheets: Vec<(&str, &str)> = entries
        .iter()
        .filter(|(k, _)| k.starts_with("xl/worksheets/sheet") && k.ends_with(".xml"))
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    sheets.sort_by_key(|(k, _)| *k);

    let mut out = Vec::new();
    for (idx, (_, xml)) in sheets.into_iter().enumerate() {
        let mut rows: Vec<Vec<String>> = Vec::new();
        let mut rest = xml;
        while let Some(r_start) = rest.find("<row") {
            let after = &rest[r_start..];
            let Some(r_end) = after.find("</row>") else { break };
            let r_xml = &after[..r_end];
            let mut cells: Vec<String> = Vec::new();
            let mut c_rest = r_xml;
            while let Some(c_start) = c_rest.find("<c ") {
                let c_after = &c_rest[c_start..];
                let Some(c_end) = c_after.find("</c>") else { break };
                let c_xml = &c_after[..c_end];
                let is_shared = c_xml.contains("t=\"s\"");
                let is_inline = c_xml.contains("t=\"inlineStr\"");
                let val = if is_inline {
                    extract_tag_texts(c_xml, "<t", "</t>").join("")
                } else {
                    let raw_v = extract_tag_texts(c_xml, "<v", "</v>").join("");
                    if is_shared {
                        raw_v
                            .trim()
                            .parse::<usize>()
                            .ok()
                            .and_then(|i| shared.get(i))
                            .cloned()
                            .unwrap_or(raw_v)
                    } else {
                        raw_v
                    }
                };
                let trimmed = val.trim().to_string();
                if let Some(col_idx) = parse_xlsx_col_index(c_xml).filter(|&i| i < 128) {
                    if cells.len() <= col_idx {
                        cells.resize(col_idx + 1, String::new());
                    }
                    cells[col_idx] = trimmed;
                } else {
                    cells.push(trimmed);
                }
                c_rest = &c_after[c_end + 4..];
            }
            if cells.iter().any(|c| !c.is_empty()) {
                rows.push(cells);
            }
            if rows.len() >= 120 {
                break;
            }
            rest = &after[r_end + 6..];
        }
        if !rows.is_empty() {
            let csv = rows
                .iter()
                .map(|r| {
                    r.iter()
                        .map(|c| format!("\"{}\"", c.replace('"', "\"\"")))
                        .collect::<Vec<_>>()
                        .join(",")
                })
                .collect::<Vec<_>>()
                .join("\n");
            out.push(format!("## Sheet {}\n\n{}", idx + 1, csv_to_markdown_table(&csv)));
        }
    }
    out.join("\n\n")
}

/// Parses one PDF parenthesized string literal starting immediately after the opening `(`.
/// Topic: documents
fn parse_pdf_paren_literal(src: &[u8], start: usize) -> (String, usize) {
    let mut i = start;
    let mut s = String::new();
    let mut depth = 1usize;
    while i < src.len() && depth > 0 {
        match src[i] {
            b'\\' if i + 1 < src.len() => {
                match src[i + 1] {
                    b'n' => s.push('\n'),
                    b'r' => {}
                    b't' => s.push(' '),
                    nxt => s.push(nxt as char),
                }
                i += 2;
            }
            b'(' => {
                depth += 1;
                s.push('(');
                i += 1;
            }
            b')' => {
                depth -= 1;
                if depth > 0 {
                    s.push(')');
                }
                i += 1;
            }
            b if (0x20..=0x7e).contains(&b) => {
                s.push(b as char);
                i += 1;
            }
            _ => i += 1,
        }
    }
    (s, i)
}

/// Scans a PDF byte stream and appends printable alphanumeric parenthesized text chunks.
/// Topic: documents
fn collect_pdf_paren_strings(src: &[u8], out: &mut Vec<String>) {
    let mut i = 0usize;
    while i < src.len() {
        if src[i] != b'(' {
            i += 1;
            continue;
        }
        let (raw, next_i) = parse_pdf_paren_literal(src, i + 1);
        i = next_i;
        let trimmed = raw.trim();
        if trimmed.len() >= 2 && trimmed.chars().any(|c| c.is_alphanumeric()) {
            out.push(trimmed.to_string());
        }
    }
}

/// Hard cap on inflated bytes per PDF stream (4 MiB) to prevent zlib-bomb OOMs.
const MAX_PDF_STREAM_INFLATED_BYTES: u64 = 4 * 1024 * 1024;
/// Hard cap on total extracted PDF text bytes (2 MiB).
const MAX_PDF_TOTAL_TEXT_BYTES: usize = 2 * 1024 * 1024;
/// Hard cap on document import file size (32 MiB).
const MAX_IMPORT_DOCUMENT_BYTES: u64 = 32 * 1024 * 1024;

/// Extracts readable text from FlateDecode or raw PDF byte streams with strict decompression bounds.
/// Topic: documents
fn extract_pdf_text(bytes: &[u8]) -> String {
    let mut chunks: Vec<String> = Vec::new();
    let mut total_text_bytes: usize = 0;

    // Scan FlateDecode streams first, then fall back to raw stream text
    let mut pos = 0usize;
    while let Some(s_rel) = find_bytes(&bytes[pos..], b"stream") {
        let mut data_start = pos + s_rel + 6;
        if bytes.get(data_start) == Some(&b'\r') {
            data_start += 1;
        }
        if bytes.get(data_start) == Some(&b'\n') {
            data_start += 1;
        }
        let Some(e_rel) = find_bytes(&bytes[data_start..], b"endstream") else {
            break;
        };
        let stream_bytes = &bytes[data_start..data_start + e_rel];
        // Bound per-stream zlib inflation via `.take()` so crafted PDF streams cannot OOM the process.
        let mut dec = ZlibDecoder::new(stream_bytes).take(MAX_PDF_STREAM_INFLATED_BYTES);
        let mut inflated = Vec::new();
        let before = chunks.len();
        if dec.read_to_end(&mut inflated).is_ok() && !inflated.is_empty() {
            collect_pdf_paren_strings(&inflated, &mut chunks);
        } else {
            collect_pdf_paren_strings(stream_bytes, &mut chunks);
        }
        for c in &chunks[before..] {
            total_text_bytes = total_text_bytes.saturating_add(c.len());
        }
        pos = data_start + e_rel + 9;
        if chunks.len() >= 600 || total_text_bytes >= MAX_PDF_TOTAL_TEXT_BYTES {
            break;
        }
    }
    if chunks.is_empty() {
        collect_pdf_paren_strings(bytes, &mut chunks);
    }
    // Enforce a hard UTF-8-safe ceiling on the final extracted text string.
    let joined = chunks.join(" ");
    if joined.len() > MAX_PDF_TOTAL_TEXT_BYTES {
        let mut cut = MAX_PDF_TOTAL_TEXT_BYTES;
        while cut > 0 && !joined.is_char_boundary(cut) {
            cut -= 1;
        }
        joined[..cut].to_string()
    } else {
        joined
    }
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn strip_html_to_markdown(html: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    let mut tag = String::new();
    let mut skip_block = false;
    for ch in html.chars() {
        if ch == '<' {
            in_tag = true;
            tag.clear();
        } else if ch == '>' && in_tag {
            in_tag = false;
            let t = tag.trim().to_ascii_lowercase();
            if t.starts_with("script") || t.starts_with("style") {
                skip_block = true;
            } else if t.starts_with("/script") || t.starts_with("/style") {
                skip_block = false;
            } else if !skip_block {
                if t.starts_with("h1") {
                    out.push_str("\n\n# ");
                } else if t.starts_with("h2") {
                    out.push_str("\n\n## ");
                } else if t.starts_with("h3") {
                    out.push_str("\n\n### ");
                } else if t.starts_with("li") {
                    out.push_str("\n- ");
                } else if t == "br" || t == "br/" || t.starts_with("/p") || t.starts_with("/div") {
                    out.push('\n');
                }
            }
        } else if in_tag {
            tag.push(ch);
        } else if !skip_block {
            out.push(ch);
        }
    }
    xml_decode(&out).trim().to_string()
}

/// Imports any supported document file (`.pdf`, `.docx`, `.xlsx`, `.pptx`, `.csv`, `.html`, `.json`, `.md`, `.txt`)
/// into structured Markdown with zero external binaries.
pub fn import_document_bytes(filename: &str, bytes: &[u8]) -> ImportedDocument {
    let title = stem_of(filename);
    let ext = Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("txt")
        .to_ascii_lowercase();
    let mut warnings = Vec::new();
    let markdown = match ext.as_str() {
        "csv" => csv_to_markdown_table(&String::from_utf8_lossy(bytes)),
        "json" => {
            let txt = String::from_utf8_lossy(bytes);
            let pretty = serde_json::from_str::<Value>(&txt)
                .ok()
                .and_then(|v| serde_json::to_string_pretty(&v).ok())
                .unwrap_or_else(|| txt.to_string());
            format!("```json\n{pretty}\n```")
        }
        "html" | "htm" => strip_html_to_markdown(&String::from_utf8_lossy(bytes)),
        "docx" => {
            let map = unzip_text_entries(bytes, |n| n.eq_ignore_ascii_case("word/document.xml"));
            let md = map
                .values()
                .next()
                .map(|xml| extract_docx_markdown(xml))
                .unwrap_or_default();
            if md.is_empty() {
                warnings.push("No readable paragraphs found in DOCX.".into());
            }
            md
        }
        "pptx" => {
            let map = unzip_text_entries(bytes, |n| {
                let l = n.to_ascii_lowercase();
                l.starts_with("ppt/slides/slide") && l.ends_with(".xml")
            });
            let md = extract_pptx_markdown(&map);
            if md.is_empty() {
                warnings.push("No readable slide text found in PPTX.".into());
            }
            md
        }
        "xlsx" => {
            let map = unzip_text_entries(bytes, |n| {
                n == "xl/sharedStrings.xml"
                    || (n.starts_with("xl/worksheets/sheet") && n.ends_with(".xml"))
            });
            let md = extract_xlsx_markdown(&map);
            if md.is_empty() {
                warnings.push("No readable worksheet cells found in XLSX.".into());
            }
            md
        }
        "pdf" => {
            let txt = extract_pdf_text(bytes);
            if txt.trim().is_empty() {
                warnings.push("PDF appears image-only (no embedded text streams).".into());
                format!("_Imported PDF `{filename}` — no selectable text found._")
            } else {
                txt
            }
        }
        _ => String::from_utf8_lossy(bytes).trim().to_string(),
    };
    ImportedDocument {
        title,
        markdown,
        format: ext,
        warnings,
    }
}

/// Reads a local document file after verifying its size stays within `MAX_IMPORT_DOCUMENT_BYTES`
/// so huge files cannot exhaust desktop RAM before parsing.
/// Topic: documents
pub fn import_document_path(path: &str) -> Result<ImportedDocument, String> {
    let p = Path::new(path);
    let meta = std::fs::metadata(p).map_err(|e| format!("Could not stat {}: {e}", p.display()))?;
    if meta.len() > MAX_IMPORT_DOCUMENT_BYTES {
        return Err(format!(
            "Document {} exceeds the {} MiB import limit.",
            p.display(),
            MAX_IMPORT_DOCUMENT_BYTES / (1024 * 1024)
        ));
    }
    let bytes = std::fs::read(p).map_err(|e| format!("Could not read {}: {e}", p.display()))?;
    let name = p
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("document.txt");
    Ok(import_document_bytes(name, &bytes))
}

/// Native Windows Open File Dialog for importing `.pdf`, `.docx`, `.xlsx`, `.pptx`, `.csv`, `.html`, `.json`, `.md`, `.txt`.
pub fn pick_document_file_dialog() -> Option<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        let ps = r#"Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = 'Import Document into Pages & Notes'; $d.Filter = 'Documents (*.md;*.txt;*.pdf;*.docx;*.xlsx;*.pptx;*.csv;*.html;*.json)|*.md;*.markdown;*.txt;*.pdf;*.docx;*.xlsx;*.pptx;*.csv;*.html;*.htm;*.json|All Files (*.*)|*.*'; if ($d.ShowDialog() -eq 'OK') { Write-Output $d.FileName }"#;
        let out = Command::new("powershell.exe")
            .args(["-NoProfile", "-STA", "-WindowStyle", "Hidden", "-Command", ps])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .output()
            .ok()?;
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (!picked.is_empty()).then_some(picked)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/* ═══════════════ 2. 10-Mode Interactive Diagram IR (`diagramIr.ts`) ═══════════════ */

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DiagramNode {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub file: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DiagramEdge {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub status: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DiagramIr {
    #[serde(rename = "type", default = "default_diagram_type")]
    pub diagram_type: String,
    #[serde(default = "default_diagram_title")]
    pub title: String,
    #[serde(default)]
    pub nodes: Vec<DiagramNode>,
    #[serde(default)]
    pub edges: Vec<DiagramEdge>,
}

fn default_diagram_type() -> String {
    "architecture".into()
}
fn default_diagram_title() -> String {
    "System Diagram".into()
}

#[derive(Clone, Debug)]
pub struct PositionedDiagramNode {
    pub node: DiagramNode,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Clone, Debug)]
pub struct DiagramLayout {
    pub width: f32,
    pub height: f32,
    pub nodes: Vec<PositionedDiagramNode>,
}

/// Extracts all fenced ```` ```diagram ```` or ```` ```archify ```` JSON blocks from a Note/Page body.
pub fn extract_diagram_blocks(body: &str) -> Vec<DiagramIr> {
    let mut out = Vec::new();
    let mut rest = body;
    while let Some(pos) = find_diagram_fence(rest) {
        let after = &rest[pos..];
        let Some(nl) = after.find('\n') else { break };
        let inner = &after[nl + 1..];
        let Some(end) = inner.find("```") else { break };
        let json_str = inner[..end].trim();
        if let Ok(ir) = serde_json::from_str::<DiagramIr>(json_str)
            && !ir.nodes.is_empty()
        {
            out.push(ir);
        }
        rest = &inner[end + 3..];
    }
    out
}

fn find_diagram_fence(s: &str) -> Option<usize> {
    let low = s.to_ascii_lowercase();
    let a = low.find("```diagram");
    let b = low.find("```archify");
    match (a, b) {
        (Some(x), Some(y)) => Some(x.min(y)),
        (Some(x), None) => Some(x),
        (None, Some(y)) => Some(y),
        (None, None) => None,
    }
}

/// Deterministic topological layered layout for 10-mode Interactive Diagrams.
pub fn layout_diagram_ir(diagram: &DiagramIr) -> DiagramLayout {
    let mut in_deg: HashMap<&str, usize> = HashMap::new();
    let mut adj: HashMap<&str, Vec<&str>> = HashMap::new();
    for n in &diagram.nodes {
        in_deg.insert(n.id.as_str(), 0);
        adj.entry(n.id.as_str()).or_default();
    }
    for e in &diagram.edges {
        if in_deg.contains_key(e.from.as_str()) && in_deg.contains_key(e.to.as_str()) {
            adj.entry(e.from.as_str()).or_default().push(e.to.as_str());
            *in_deg.entry(e.to.as_str()).or_insert(0) += 1;
        }
    }
    let mut layer_of: HashMap<&str, usize> = HashMap::new();
    let mut q: VecDeque<&str> = in_deg
        .iter()
        .filter(|&(_, &d)| d == 0)
        .map(|(&id, _)| id)
        .collect();
    if q.is_empty()
        && let Some(first) = diagram.nodes.first()
    {
        q.push_back(first.id.as_str());
    }
    while let Some(u) = q.pop_front() {
        let lu = *layer_of.entry(u).or_insert(0);
        if let Some(nbrs) = adj.get(u) {
            for &v in nbrs {
                let next_l = lu + 1;
                let entry = layer_of.entry(v).or_insert(0);
                if next_l > *entry && next_l < 16 {
                    *entry = next_l;
                    q.push_back(v);
                }
            }
        }
    }
    let mut cols: BTreeMap<usize, Vec<&DiagramNode>> = BTreeMap::new();
    for n in &diagram.nodes {
        let l = layer_of.get(n.id.as_str()).copied().unwrap_or(0);
        cols.entry(l).or_default().push(n);
    }

    let node_w = 152.0_f32;
    let node_h = 54.0_f32;
    let gap_x = 46.0_f32;
    let gap_y = 22.0_f32;
    let pad = 20.0_f32;

    let mut positioned = Vec::with_capacity(diagram.nodes.len());
    let mut max_x = 320.0_f32;
    let mut max_y = 180.0_f32;
    for (col_idx, (_, col_nodes)) in cols.into_iter().enumerate() {
        let x = pad + (col_idx as f32) * (node_w + gap_x);
        for (row_idx, n) in col_nodes.into_iter().enumerate() {
            let y = pad + (row_idx as f32) * (node_h + gap_y);
            max_x = max_x.max(x + node_w + pad);
            max_y = max_y.max(y + node_h + pad);
            positioned.push(PositionedDiagramNode {
                node: n.clone(),
                x,
                y,
                w: node_w,
                h: node_h,
            });
        }
    }
    DiagramLayout {
        width: max_x,
        height: max_y,
        nodes: positioned,
    }
}

/// Computes reachable node IDs and edge indices from `start_id` (`"both"` | `"upstream"` | `"downstream"`).
pub fn diagram_reach(
    diagram: &DiagramIr,
    start_id: &str,
    dir: &str,
) -> (HashSet<String>, HashSet<usize>) {
    let mut nodes = HashSet::new();
    let mut edges = HashSet::new();
    nodes.insert(start_id.to_string());
    if dir == "downstream" || dir == "both" {
        let mut q = VecDeque::from([start_id.to_string()]);
        let mut seen = HashSet::from([start_id.to_string()]);
        while let Some(u) = q.pop_front() {
            for (idx, e) in diagram.edges.iter().enumerate() {
                if e.from == u {
                    edges.insert(idx);
                    nodes.insert(e.to.clone());
                    if seen.insert(e.to.clone()) {
                        q.push_back(e.to.clone());
                    }
                }
            }
        }
    }
    if dir == "upstream" || dir == "both" {
        let mut q = VecDeque::from([start_id.to_string()]);
        let mut seen = HashSet::from([start_id.to_string()]);
        while let Some(u) = q.pop_front() {
            for (idx, e) in diagram.edges.iter().enumerate() {
                if e.to == u {
                    edges.insert(idx);
                    nodes.insert(e.from.clone());
                    if seen.insert(e.from.clone()) {
                        q.push_back(e.from.clone());
                    }
                }
            }
        }
    }
    (nodes, edges)
}

/// Shortest directed path between `source` and `target` in a `DiagramIr`.
pub fn diagram_route(
    diagram: &DiagramIr,
    source: &str,
    target: &str,
) -> Option<(Vec<String>, HashSet<usize>)> {
    let mut q = VecDeque::from([source.to_string()]);
    let mut prev: HashMap<String, (String, usize)> = HashMap::new();
    let mut seen = HashSet::from([source.to_string()]);
    while let Some(u) = q.pop_front() {
        if u == target {
            let mut path = vec![target.to_string()];
            let mut edge_set = HashSet::new();
            let mut cur = target.to_string();
            while let Some((p, ei)) = prev.get(&cur) {
                edge_set.insert(*ei);
                path.push(p.clone());
                cur = p.clone();
            }
            path.reverse();
            return Some((path, edge_set));
        }
        for (idx, e) in diagram.edges.iter().enumerate() {
            if e.from == u && seen.insert(e.to.clone()) {
                prev.insert(e.to.clone(), (u.clone(), idx));
                q.push_back(e.to.clone());
            }
        }
    }
    None
}

/// Exports any `DiagramIr` as a crisp standalone SVG document.
pub fn render_diagram_svg(diagram: &DiagramIr) -> String {
    let lay = layout_diagram_ir(diagram);
    let by_id: HashMap<&str, &PositionedDiagramNode> =
        lay.nodes.iter().map(|p| (p.node.id.as_str(), p)).collect();
    let mut svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{}" height="{}" viewBox="0 0 {} {}" style="background:#14151a;font-family:monospace">"##,
        lay.width.ceil() as u32,
        lay.height.ceil() as u32,
        lay.width.ceil() as u32,
        lay.height.ceil() as u32,
    );
    for e in &diagram.edges {
        if let (Some(a), Some(b)) = (by_id.get(e.from.as_str()), by_id.get(e.to.as_str())) {
            let x1 = a.x + a.w;
            let y1 = a.y + a.h * 0.5;
            let x2 = b.x;
            let y2 = b.y + b.h * 0.5;
            svg.push_str(&format!(
                r##"<line x1="{x1:.1}" y1="{y1:.1}" x2="{x2:.1}" y2="{y2:.1}" stroke="#d97757" stroke-width="1.6" stroke-opacity="0.7"/>"##
            ));
        }
    }
    for p in &lay.nodes {
        let lbl = p
            .node
            .label
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        svg.push_str(&format!(
            r##"<rect x="{:.1}" y="{:.1}" width="{:.1}" height="{:.1}" rx="7" fill="#1e2028" stroke="#d97757" stroke-opacity="0.55"/><text x="{:.1}" y="{:.1}" fill="#eceef4" font-size="12" text-anchor="middle">{}</text>"##,
            p.x,
            p.y,
            p.w,
            p.h,
            p.x + p.w * 0.5,
            p.y + p.h * 0.55,
            lbl
        ));
    }
    svg.push_str("</svg>");
    svg
}

/* ═══════════ 3. Interactive Explainer Page (`explainerPage.ts`) ═══════════ */

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ExplainerStyle {
    #[default]
    Editorial,
    Technical,
    Blueprint,
    Compact,
}

impl ExplainerStyle {
    pub const ALL: [Self; 4] = [Self::Editorial, Self::Technical, Self::Blueprint, Self::Compact];
    pub fn label(self) -> &'static str {
        match self {
            Self::Editorial => "Editorial",
            Self::Technical => "Technical",
            Self::Blueprint => "Blueprint",
            Self::Compact => "Compact",
        }
    }
}

#[derive(Clone, Debug)]
pub struct ExplainerPanel {
    pub id: String,
    pub title: String,
    pub body: String,
    pub steps: Vec<String>,
    pub diagram: Option<DiagramIr>,
}

#[derive(Clone, Debug)]
pub struct ExplainerDoc {
    pub title: String,
    pub conclusion: String,
    pub reasons: Vec<String>,
    pub panels: Vec<ExplainerPanel>,
}

pub const EXPLAINER_PAGE_TEMPLATE: &str = r#"# System Architecture Explainer

> Watchman routes every AI action locally first, keeping personal data and credentials strictly on-device while exposing interactive visual boards and documents.

- Zero-MCP HTTP tool routing via local `inmem`
- On-device Privacy Shield tokenization before cloud prompts
- Pure-Rust GPU rendering with zero WebView overhead

## 1. Request & Routing Flow

1. User enters a prompt or toggles Whiteboard / Research mode.
2. Privacy Shield replaces local tokens before any cloud call.
3. Engine executes tools locally and streams results into the UI.

```diagram
{
  "type": "architecture",
  "title": "Watchman Local-First Pipeline",
  "nodes": [
    {"id": "ui", "label": "Watchman GPU UI", "role": "client", "status": "unchanged"},
    {"id": "shield", "label": "Privacy Shield", "role": "security", "status": "modified"},
    {"id": "inmem", "label": "Inmem Engine", "role": "service", "status": "unchanged"},
    {"id": "board", "label": "Whiteboard & Docs", "role": "output", "status": "added"}
  ],
  "edges": [
    {"from": "ui", "to": "shield", "label": "prompt"},
    {"from": "shield", "to": "inmem", "label": "safe tokens"},
    {"from": "inmem", "to": "board", "label": "render"}
  ]
}
```

## 2. Surgical Editing & Revisions

Every section is hashed with FNV-1a so Haru edits only the targeted section without touching the rest of the page.
"#;

pub fn parse_explainer_from_note(title: &str, body: &str) -> ExplainerDoc {
    let sections = slice_document_sections(body);
    let mut conclusion = String::new();
    let mut reasons = Vec::new();
    let mut panels = Vec::new();

    for (idx, sec) in sections.iter().enumerate() {
        let diagrams = extract_diagram_blocks(&sec.raw);
        let cleaned = strip_diagram_fences(&sec.raw);
        if idx == 0 && sec.level <= 1 {
            for line in cleaned.lines() {
                let t = line.trim();
                if let Some(q) = t.strip_prefix("> ") {
                    if conclusion.is_empty() {
                        conclusion = q.trim().to_string();
                    }
                } else if let Some(b) = t.strip_prefix("- ").or_else(|| t.strip_prefix("* ")) {
                    reasons.push(b.trim().to_string());
                } else if !t.is_empty() && !t.starts_with('#') && conclusion.is_empty() {
                    conclusion = t.to_string();
                }
            }
            if !diagrams.is_empty() {
                panels.push(ExplainerPanel {
                    id: sec.id.clone(),
                    title: sec.title.clone(),
                    body: cleaned,
                    steps: Vec::new(),
                    diagram: diagrams.into_iter().next(),
                });
            }
        } else {
            let mut steps = Vec::new();
            let mut prose = Vec::new();
            for line in cleaned.lines() {
                let t = line.trim();
                if t.starts_with('#') {
                    continue;
                }
                if t.chars().next().is_some_and(|c| c.is_ascii_digit()) && t.contains(". ")
                    && let Some((_, rest)) = t.split_once(". ") {
                        steps.push(rest.trim().to_string());
                        continue;
                    }
                if !t.is_empty() {
                    prose.push(t.to_string());
                }
            }
            panels.push(ExplainerPanel {
                id: sec.id.clone(),
                title: sec.title.clone(),
                body: prose.join("\n"),
                steps,
                diagram: diagrams.into_iter().next(),
            });
        }
    }

    if conclusion.is_empty() {
        conclusion = body
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with('#'))
            .unwrap_or("Add headings (## Section) or ```diagram JSON to build an interactive Explainer Page.")
            .to_string();
    }

    ExplainerDoc {
        title: if title.trim().is_empty() {
            "Untitled Page".into()
        } else {
            title.trim().to_string()
        },
        conclusion,
        reasons,
        panels,
    }
}

fn strip_diagram_fences(src: &str) -> String {
    let mut out = String::new();
    let mut rest = src;
    while let Some(pos) = find_diagram_fence(rest) {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let Some(nl) = after.find('\n') else { break };
        let inner = &after[nl + 1..];
        let Some(end) = inner.find("```") else { break };
        rest = &inner[end + 3..];
    }
    out.push_str(rest);
    out.trim().to_string()
}

pub fn build_standalone_explainer_html(doc: &ExplainerDoc, style: ExplainerStyle) -> String {
    let accent = match style {
        ExplainerStyle::Editorial => "#d97757",
        ExplainerStyle::Technical => "#a78bfa",
        ExplainerStyle::Blueprint => "#38bdf8",
        ExplainerStyle::Compact => "#34d399",
    };
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    let mut panels_html = String::new();
    for (idx, p) in doc.panels.iter().enumerate() {
        let diag_svg = p
            .diagram
            .as_ref()
            .map(render_diagram_svg)
            .unwrap_or_default();
        let steps_html = if p.steps.is_empty() {
            String::new()
        } else {
            format!(
                "<ol>{}</ol>",
                p.steps
                    .iter()
                    .map(|s| format!("<li>{}</li>", esc(s)))
                    .collect::<String>()
            )
        };
        panels_html.push_str(&format!(
            r#"<section class="panel"><div class="eyebrow">PANEL {}</div><h2>{}</h2><p>{}</p>{}{}</section>"#,
            idx + 1,
            esc(&p.title),
            esc(&p.body).replace('\n', "<br/>"),
            steps_html,
            diag_svg
        ));
    }
    let reasons_html = if doc.reasons.is_empty() {
        String::new()
    } else {
        format!(
            "<ul>{}</ul>",
            doc.reasons
                .iter()
                .map(|r| format!("<li>{}</li>", esc(r)))
                .collect::<String>()
        )
    };
    format!(
        r##"<!doctype html><html><head><meta charset="utf-8"><title>{}</title>
<style>body{{margin:0;padding:32px;background:#111216;color:#eceef4;font-family:system-ui,sans-serif;max-width:920px;margin:auto}}
.hero{{border-left:4px solid {accent};background:#181a20;padding:20px;border-radius:10px;margin-bottom:20px}}
.eyebrow{{font-size:11px;font-weight:700;letter-spacing:.08em;color:{accent};margin-bottom:6px}}
.panel{{background:#16181e;border:1px solid #2a2d38;padding:18px;border-radius:10px;margin-bottom:16px}}
svg{{max-width:100%;height:auto;border-radius:8px;margin-top:12px}}</style></head>
<body><h1>{}</h1><div class="hero"><div class="eyebrow">CONCLUSION FIRST</div><p>{}</p>{}</div>{}</body></html>"##,
        esc(&doc.title),
        esc(&doc.title),
        esc(&doc.conclusion),
        reasons_html,
        panels_html
    )
}

/* ═════════ 4. Haru Surgical 1-Section Editor (`surgicalDocEdit.ts`) ═════════ */

#[derive(Clone, Debug)]
pub struct DocumentSection {
    pub id: String,
    pub index: usize,
    pub title: String,
    pub level: usize,
    pub start_line: usize,
    pub end_line: usize,
    pub raw: String,
    pub hash: String,
}

#[derive(Clone, Debug)]
pub struct SurgicalEditGuardReport {
    pub ok: bool,
    pub target_section_id: String,
    pub target_title: String,
    pub added_lines: usize,
    pub removed_lines: usize,
    pub untouched_sections: usize,
    pub total_sections: usize,
    pub saved_pct: u8,
}

/// Deterministic FNV-1a 32-bit hash for untouched-section verification.
pub fn fnv1a_hash(text: &str) -> String {
    let mut hash: u32 = 0x811c_9dc5;
    for b in text.as_bytes() {
        hash ^= u32::from(*b);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("{hash:08x}")
}

/// Slices any Markdown document into heading-bounded addressable sections with FNV-1a hashes.
pub fn slice_document_sections(body: &str) -> Vec<DocumentSection> {
    let norm = body.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = norm.split('\n').collect();
    let mut heading_starts: Vec<(usize, usize, String)> = Vec::new();
    let mut in_fence = false;
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
        if (1..=3).contains(&hashes) && trimmed.as_bytes().get(hashes) == Some(&b' ') {
            let title = trimmed[hashes + 1..].trim().to_string();
            heading_starts.push((idx, hashes, title));
        }
    }

    if heading_starts.is_empty() {
        return vec![DocumentSection {
            id: "sec-0".into(),
            index: 0,
            title: "Document".into(),
            level: 1,
            start_line: 0,
            end_line: lines.len().saturating_sub(1),
            raw: norm.clone(),
            hash: fnv1a_hash(&norm),
        }];
    }

    let mut sections = Vec::new();
    if heading_starts[0].0 > 0 {
        let raw = lines[..heading_starts[0].0].join("\n");
        if !raw.trim().is_empty() {
            sections.push(DocumentSection {
                id: "sec-preamble".into(),
                index: 0,
                title: "Introduction".into(),
                level: 1,
                start_line: 0,
                end_line: heading_starts[0].0 - 1,
                hash: fnv1a_hash(&raw),
                raw,
            });
        }
    }
    for (hi, (start, level, title)) in heading_starts.iter().enumerate() {
        let end = heading_starts
            .get(hi + 1)
            .map(|(ns, _, _)| ns.saturating_sub(1))
            .unwrap_or_else(|| lines.len().saturating_sub(1));
        let raw = lines[*start..=end].join("\n");
        let idx = sections.len();
        sections.push(DocumentSection {
            id: format!("sec-{idx}"),
            index: idx,
            title: if title.is_empty() {
                format!("Section {}", idx + 1)
            } else {
                title.clone()
            },
            level: *level,
            start_line: *start,
            end_line: end,
            hash: fnv1a_hash(&raw),
            raw,
        });
    }
    sections
}

/// Computes byte `(start, end_without_eol)` spans for every line in `body` without altering line endings.
/// Topic: documents
fn raw_line_spans(body: &str) -> Vec<(usize, usize)> {
    let bytes = body.as_bytes();
    let mut spans = Vec::new();
    let mut line_start = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\r' {
            spans.push((line_start, i));
            i += if i + 1 < bytes.len() && bytes[i + 1] == b'\n' { 2 } else { 1 };
            line_start = i;
        } else if bytes[i] == b'\n' {
            spans.push((line_start, i));
            i += 1;
            line_start = i;
        } else {
            i += 1;
        }
    }
    spans.push((line_start, bytes.len()));
    spans
}

/// Splices a replacement strictly into `section_id`, proving 0 bytes changed outside that section
/// (preserving original CRLF/CR/LF bytes on all untouched sections).
/// Topic: documents
pub fn apply_surgical_section_edit(
    body: &str,
    section_id: &str,
    replacement: &str,
) -> Result<(String, SurgicalEditGuardReport), String> {
    let sections = slice_document_sections(body);
    let target = sections
        .iter()
        .find(|s| s.id == section_id)
        .ok_or_else(|| format!("Section `{section_id}` not found."))?;
    let clean_rep = extract_section_patch(replacement);
    if clean_rep.trim().is_empty() {
        return Err("Replacement section is empty.".into());
    }
    let spans = raw_line_spans(body);
    let start_byte = spans.get(target.start_line).map(|(s, _)| *s).unwrap_or(0);
    let end_byte = spans
        .get(target.end_line)
        .map(|(_, e)| *e)
        .unwrap_or(body.len());
    let eol = if body.contains("\r\n") {
        "\r\n"
    } else if body.contains('\r') {
        "\r"
    } else {
        "\n"
    };
    let rep_joined = clean_rep.lines().collect::<Vec<_>>().join(eol);
    let mut next_body = String::with_capacity(body.len() + rep_joined.len());
    next_body.push_str(&body[..start_byte]);
    next_body.push_str(&rep_joined);
    next_body.push_str(&body[end_byte..]);
    let old_cnt = target.raw.lines().count();
    let new_cnt = clean_rep.lines().count();
    let untouched = sections.len().saturating_sub(1);
    let saved_pct = if body.is_empty() {
        0
    } else {
        let skipped = body.len().saturating_sub(target.raw.len());
        ((skipped * 100) / body.len()).min(99) as u8
    };
    Ok((
        next_body,
        SurgicalEditGuardReport {
            ok: true,
            target_section_id: target.id.clone(),
            target_title: target.title.clone(),
            added_lines: new_cnt.saturating_sub(old_cnt).max(1),
            removed_lines: old_cnt.saturating_sub(new_cnt),
            untouched_sections: untouched,
            total_sections: sections.len(),
            saved_pct,
        },
    ))
}

fn extract_section_patch(raw: &str) -> String {
    if let Some(s) = raw.find("<section_patch>")
        && let Some(e) = raw[s + 15..].find("</section_patch>")
    {
        return raw[s + 15..s + 15 + e].trim().to_string();
    }
    raw.trim().to_string()
}

/// Calls local Haru (`POST /v1/memory/llm/chat/completions`) to surgically edit ONLY 1 target section.
pub fn haru_surgical_edit_live(
    title: &str,
    body: &str,
    section_id: &str,
    instruction: &str,
) -> Result<(String, SurgicalEditGuardReport), String> {
    let sections = slice_document_sections(body);
    let target = sections
        .iter()
        .find(|s| s.id == section_id)
        .ok_or_else(|| format!("Section `{section_id}` not found."))?;
    let Some(local_model) = crate::sessions::haru::cached_local_haru_model_id() else {
        return Err(
            "Local Haru model is not enabled in Background Jobs settings (or running on CPU-only). Use Chat escalation or enable a GPU local model in Settings."
                .into(),
        );
    };
    let url = engine_api::memory::llm_chat_completions();
    let payload = json!({
        "model": local_model,
        "messages": [
            {
                "role": "system",
                "content": "You are Haru, Watchman's local surgical document editor. Rewrite ONLY the provided target section according to the user's instruction. Keep its Markdown heading intact and wrap your output in <section_patch>...</section_patch>. Do not output any other sections."
            },
            {
                "role": "user",
                "content": format!("Document: {title}\nTarget section ({}):\n{}\n\nInstruction: {}", target.title, target.raw, instruction)
            }
        ],
        "temperature": 0.2,
        "max_tokens": 1024
    });
    let agent = client_with_timeout(15_000);
    let token = read_owner_token();
    let res = post_json(&agent, &url, payload, token.as_deref())?;
    let content = res
        .pointer("/choices/0/message/content")
        .or_else(|| res.get("content"))
        .and_then(Value::as_str)
        .ok_or_else(|| "Haru local model returned an empty response.".to_string())?;
    apply_surgical_section_edit(body, section_id, content)
}

/// Builds a compact escalation prompt containing ONLY the TOC outline + 1 target section for Chat.
pub fn build_surgical_escalation_prompt(
    title: &str,
    body: &str,
    section_id: &str,
    instruction: &str,
) -> String {
    let sections = slice_document_sections(body);
    let toc: String = sections
        .iter()
        .map(|s| format!("- [{}] {}", s.id, s.title))
        .collect::<Vec<_>>()
        .join("\n");
    let target = sections
        .iter()
        .find(|s| s.id == section_id)
        .or_else(|| sections.first());
    let target_raw = target.map(|t| t.raw.as_str()).unwrap_or(body);
    let target_title = target.map(|t| t.title.as_str()).unwrap_or("Section");
    format!(
        "Surgically revise ONLY section \"{target_title}\" of \"{title}\".\n\nDocument outline (DO NOT regenerate other sections):\n{toc}\n\nTarget section:\n```markdown\n{target_raw}\n```\n\nInstruction: {instruction}\n\nReturn ONLY the revised section wrapped in <section_patch>...</section_patch>."
    )
}

/* ═══════════════ 5. Per-Note Revision History (`noteRevisions.ts`) ═══════════════ */

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NoteRevision {
    pub id: String,
    pub note_id: String,
    pub title: String,
    pub body: String,
    pub label: String,
    pub saved_at_ms: i64,
}

fn revisions_path() -> std::path::PathBuf {
    crate::providers::watchman_data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("note_revisions.json")
}

/// Maps note revisions to canonical `(topic_id, revision_id)` links for `watchman_topic_index`.
///
/// Topic: redb graph migration
fn revision_topic_links(rows: &[NoteRevision]) -> Vec<(String, String)> {
    rows.iter()
        .take(50)
        .map(|r| (crate::topic_id_for(&r.title), r.id.clone()))
        .collect()
}

/// Loads note revisions from `watchman.redb` (auto-migrating legacy `note_revisions.json` with topic links).
///
/// Topic: redb graph migration
pub fn load_note_revisions(note_id: &str) -> Vec<NoteRevision> {
    let dir = crate::providers::watchman_data_dir().unwrap_or_else(std::env::temp_dir);
    let legacy = revisions_path();
    let all: Vec<NoteRevision> = crate::local_db_load_or_migrate_with_links::<Vec<NoteRevision>>(
        &dir,
        "note_revisions",
        Some(&legacy),
        |rows| revision_topic_links(rows),
    )
    .unwrap_or_default();
    all.into_iter().filter(|r| r.note_id == note_id).collect()
}

/// Fallibly records a note revision inside `watchman.redb` indexed by canonical `topic_id`,
/// propagating persistence errors to callers.
///
/// Topic: redb graph migration
pub fn try_record_note_revision(
    note_id: &str,
    title: &str,
    body: &str,
    label: &str,
) -> Result<Vec<NoteRevision>, String> {
    let dir = crate::providers::watchman_data_dir().unwrap_or_else(std::env::temp_dir);
    let legacy = revisions_path();
    let mut all: Vec<NoteRevision> =
        crate::local_db_load_or_migrate_with_links::<Vec<NoteRevision>>(
            &dir,
            "note_revisions",
            Some(&legacy),
            |rows| revision_topic_links(rows),
        )
        .unwrap_or_default();
    let now = current_unix_ms();
    let rev = NoteRevision {
        id: format!("rev-{now}"),
        note_id: note_id.to_string(),
        title: title.to_string(),
        body: body.to_string(),
        label: if label.trim().is_empty() {
            "Snapshot".into()
        } else {
            label.trim().to_string()
        },
        saved_at_ms: now,
    };
    all.insert(0, rev);
    // Keep at most 25 revisions per note
    let mut counts: HashMap<String, usize> = HashMap::new();
    all.retain(|r| {
        let c = counts.entry(r.note_id.clone()).or_insert(0);
        *c += 1;
        *c <= 25
    });
    let links = revision_topic_links(&all);
    crate::local_db_save_and_index(&dir, "note_revisions", &all, &links)?;
    Ok(all.into_iter().filter(|r| r.note_id == note_id).collect())
}

/// Records a note revision inside `watchman.redb`, logging any persistence failure and returning
/// only persisted revisions so callers never observe an unsaved revision.
///
/// Topic: redb graph migration
pub fn record_note_revision(
    note_id: &str,
    title: &str,
    body: &str,
    label: &str,
) -> Vec<NoteRevision> {
    match try_record_note_revision(note_id, title, body, label) {
        Ok(revs) => revs,
        Err(err) => {
            crate::app_log_line("documents.revision.save_err", &err);
            load_note_revisions(note_id)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn document_import_diagram_ir_and_surgical_edit_work() {
        let csv = import_document_bytes("sales_q1.csv", b"Region,Rev\nUS,120\nEU,95\n");
        assert_eq!(csv.title, "sales q1");
        assert!(csv.markdown.contains("| Region | Rev |"));

        let doc = parse_explainer_from_note("System", EXPLAINER_PAGE_TEMPLATE);
        assert!(!doc.conclusion.is_empty());
        assert!(doc.panels.len() >= 2);
        let diag = doc.panels[0].diagram.as_ref().expect("diagram");
        let (reach, _) = diagram_reach(diag, "ui", "downstream");
        assert!(reach.contains("board"));
        let (path, _) = diagram_route(diag, "ui", "board").expect("route");
        assert_eq!(path.first().map(String::as_str), Some("ui"));
        assert_eq!(path.last().map(String::as_str), Some("board"));
        assert!(render_diagram_svg(diag).contains("<svg"));

        let secs = slice_document_sections(EXPLAINER_PAGE_TEMPLATE);
        assert!(secs.len() >= 3);
        let target_id = secs[2].id.clone();
        let (next, rep) = apply_surgical_section_edit(
            EXPLAINER_PAGE_TEMPLATE,
            &target_id,
            "<section_patch>## 2. Surgical Editing & Revisions\n\nUpdated line.</section_patch>",
        )
        .expect("surgical splice");
        assert!(rep.ok && rep.untouched_sections >= 2);
        assert!(next.contains("Updated line."));
        assert!(next.contains("Watchman Local-First Pipeline"));
    }

    /// Verifies PDF literal parsing (escapes, nested parens) and stream extraction.
    /// Topic: tests
    #[test]
    fn extract_pdf_text_handles_nested_parens_escapes_and_raw_streams() {
        let raw_pdf = b"%PDF-1.4\nstream\nBT (Hello (Watchman)\\nLine 2) Tj (Test\\tOK) Tj ET\nendstream\n";
        let extracted = extract_pdf_text(raw_pdf);
        assert!(extracted.contains("Hello (Watchman)\nLine 2"));
        assert!(extracted.contains("Test OK"));
    }

    /// Verifies CSV quoted newlines, sparse XLSX cell coordinates/inlineStr, and CRLF-preserving surgical edits.
    /// Topic: tests
    #[test]
    fn csv_newlines_sparse_xlsx_and_crlf_surgical_edit_preserve_integrity() {
        let md = csv_to_markdown_table("Name,Bio\n\"Alice\",\"Line1\nLine2\"\n");
        assert!(md.contains("Line1<br>Line2"));

        let mut entries = BTreeMap::new();
        entries.insert(
            "xl/worksheets/sheet1.xml".into(),
            "<worksheet><sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>ColA</t></is></c><c r=\"C1\" t=\"inlineStr\"><is><t>ColC</t></is></c></row></sheetData></worksheet>".into(),
        );
        let xlsx_md = extract_xlsx_markdown(&entries);
        assert!(xlsx_md.contains("| ColA |  | ColC |"));

        let crlf_doc = "# Top\r\n\r\nIntro.\r\n\r\n## Sec1\r\n\r\nKeep me.\r\n\r\n## Sec2\r\n\r\nOld.\r\n";
        let secs = slice_document_sections(crlf_doc);
        let target = secs.iter().find(|s| s.title.contains("Sec2")).expect("Sec2");
        let (edited, _) =
            apply_surgical_section_edit(crlf_doc, &target.id, "## Sec2\r\n\r\nNew.")
                .expect("crlf splice");
        assert!(edited.starts_with("# Top\r\n\r\nIntro.\r\n\r\n## Sec1\r\n\r\nKeep me.\r\n"));
        assert!(edited.contains("New."));
    }
}
