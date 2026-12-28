//! Spoken Reply Cleaner, 60-Word TTS Summarizer (`speakable.ts` + `spokenReply.ts` 1:1),
//! and cached Website Favicon & Article Thumbnail Image Fetcher (`NewsBox.tsx` 1:1).

#![deny(unsafe_code)]

use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use crate::client_with_timeout;

/// Past this many words a reply is summarized into 1–3 spoken sentences (`spokenReply.ts`).
pub const SPOKEN_WORD_LIMIT: usize = 60;

const KNOWN_SOURCE_DOMAINS: &[(&str, &str)] = &[
    ("trendkia", "trendkia.com"),
    ("techcrunch", "techcrunch.com"),
    ("the next web", "thenextweb.com"),
    ("tnw", "thenextweb.com"),
    ("cryptoslate", "cryptoslate.com"),
    ("coindesk", "coindesk.com"),
    ("cointelegraph", "cointelegraph.com"),
    ("decrypt", "decrypt.co"),
    ("the block", "theblock.co"),
    ("reuters", "reuters.com"),
    ("bloomberg", "bloomberg.com"),
    ("cnbc", "cnbc.com"),
    ("yahoo finance", "finance.yahoo.com"),
    ("yahoo", "finance.yahoo.com"),
    ("the verge", "theverge.com"),
    ("wired", "wired.com"),
    ("ars technica", "arstechnica.com"),
    ("hacker news", "news.ycombinator.com"),
    ("github", "github.com"),
    ("reddit", "reddit.com"),
    ("twitter", "x.com"),
    ("sec edgar", "sec.gov"),
    ("bbc", "bbc.com"),
    ("financial times", "ft.com"),
    ("wsj", "wsj.com"),
    ("forbes", "forbes.com"),
    ("business insider", "businessinsider.com"),
    ("engadget", "engadget.com"),
    ("venturebeat", "venturebeat.com"),
    ("new york times", "nytimes.com"),
    ("nytimes", "nytimes.com"),
    ("the guardian", "theguardian.com"),
    ("guardian", "theguardian.com"),
    ("associated press", "apnews.com"),
    ("ndtv", "ndtv.com"),
    ("the hindu", "thehindu.com"),
    ("times of india", "timesofindia.indiatimes.com"),
    ("indian express", "indianexpress.com"),
    ("hindustan times", "hindustantimes.com"),
    ("livemint", "livemint.com"),
    ("economic times", "economictimes.indiatimes.com"),
    ("moneycontrol", "moneycontrol.com"),
    ("coingecko", "coingecko.com"),
    ("coinmarketcap", "coinmarketcap.com"),
    ("binance", "binance.com"),
    ("crypto markets", "coingecko.com"),
    ("openai", "openai.com"),
    ("anthropic", "anthropic.com"),
    ("nvidia", "nvidia.com"),
    ("substack", "substack.com"),
    ("medium", "medium.com"),
    ("radar", "incord.ai"),
    ("incord", "incord.ai"),
];

fn is_heading_line(line: &str) -> bool {
    let t = line.trim();
    if t.is_empty() {
        return false;
    }
    if t.starts_with('#') {
        return true;
    }
    // Standalone bold heading line like `**Markets & Crypto**` or `**Summary:**`
    if ((t.starts_with("**") && (t.ends_with("**") || t.ends_with("**:")))
        || (t.starts_with("__") && (t.ends_with("__") || t.ends_with("__:"))))
        && t.len() <= 96
        && !t.contains(". ")
        && !t.contains("? ")
    {
        return true;
    }
    false
}

/// True when a line/sentence is tool-calling chatter, raw JSON, or markup noise that voice must NEVER speak.
pub fn is_tool_or_markup_noise(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() {
        return true;
    }
    if t.starts_with('{') || t.starts_with('[') || t.starts_with("```") || t.starts_with('<') {
        return true;
    }
    let low = t.to_ascii_lowercase();
    // Tool invocation chatter or raw tool names
    let tool_markers = [
        "calling tool",
        "call_tool",
        "tool_call",
        "tool_use",
        "call_mcp_tool",
        "incord_call",
        "running tool",
        "invoking tool",
        "executing tool",
        "using tool ",
        "tool result:",
        "computer use · incu",
        "open_app",
        "screen_info",
        "get_live_market",
        "fetch_news",
        "web_search",
        "inveda_",
        "inmem_",
        "\"tool\":",
        "\"arguments\":",
        "\"function\":",
    ];
    if tool_markers.iter().any(|m| low.contains(m)) {
        return true;
    }
    // Table divider lines like `| --- | --- |`
    if t.starts_with('|') && t.ends_with('|') {
        return true;
    }
    false
}

fn strip_tagged_blocks(input: &str, tag: &str) -> String {
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(s) = rest.find(&open) {
        out.push_str(&rest[..s]);
        let after = &rest[s..];
        if let Some(e) = after.find(&close) {
            rest = &after[e + close.len()..];
        } else {
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

fn strip_markdown_links_and_urls(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'['
            && let Some(close_br) = line[i + 1..].find("](")
        {
            let label_end = i + 1 + close_br;
            let url_start = label_end + 2;
            if let Some(close_par) = line[url_start..].find(')') {
                let label = line[i + 1..label_end].trim();
                let url_end = url_start + close_par + 1;
                let after = line[url_end..].trim();
                // Drop trailing source links like `[Reuters](https://...)` at end of a prose sentence
                let words_before = out.split_whitespace().count();
                if !(after.is_empty() && words_before >= 3) && !label.starts_with("http") {
                    out.push_str(label);
                }
                i = url_end;
                continue;
            }
        }
        if let Some(ch) = line[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    // Strip any bare http(s)://, www., raw epoch/ID/0000 placeholder tokens
    out.split_whitespace()
        .filter(|w| {
            let l = w.trim_matches(|c: char| matches!(c, '(' | ')' | '<' | '>' | '[' | ']' | ',' | ';' | ':' | '.'));
            if l.starts_with("http://") || l.starts_with("https://") || l.starts_with("www.") {
                return false;
            }
            // Drop awkward placeholder zeroes (`0000`, `00000`, `0.0000`) and raw 10+ digit epoch/hex IDs
            if l.len() >= 4 && l.bytes().all(|b| b == b'0' || b == b'.') {
                return false;
            }
            if l.len() >= 10 && l.bytes().all(|b| b.is_ascii_digit()) {
                return false;
            }
            if l.len() >= 12 && l.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') && l.contains('-') {
                return false;
            }
            true
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Cleans an assistant reply for natural human TTS (`speakable.ts` 1:1):
/// strips `Topic:` headers, fenced code, `<explain>`/`<tool_call>`/`<whiteboard>` XML blocks,
/// tool-calling chatter, Markdown headings, bold-only titles, tables, URLs, and raw inline marks.
pub fn clean_speakable_text(raw: &str) -> String {
    let mut s = raw.replace('\r', "");
    for tag in ["explain", "tool_call", "tool_result", "whiteboard", "thinking", "thought"] {
        s = strip_tagged_blocks(&s, tag);
    }

    let mut in_fence = false;
    let mut lines_out = Vec::new();
    for line in s.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() {
            continue;
        }
        let low = trimmed.to_ascii_lowercase();
        if low.starts_with("topic:") || low.starts_with("**topic:**") || low.starts_with("> topic:") {
            continue;
        }
        if is_heading_line(trimmed) || is_tool_or_markup_noise(trimmed) {
            continue;
        }
        // Strip leading list bullet or numbering
        let no_bullet = trimmed
            .trim_start_matches(['-', '*', '•', '>'])
            .trim_start();
        let no_num = if let Some(dot) = no_bullet.find(". ")
            && dot <= 3
            && no_bullet[..dot].bytes().all(|b| b.is_ascii_digit())
        {
            no_bullet[dot + 2..].trim_start()
        } else {
            no_bullet
        };
        let cleaned_links = strip_markdown_links_and_urls(no_num);
        let plain = cleaned_links
            .replace("**", "")
            .replace("__", "")
            .replace('`', "")
            .replace("  ", " ");
        let plain = plain.trim().trim_end_matches([':', '|', '—', '–', '-']).trim();
        if !plain.is_empty() && !is_tool_or_markup_noise(plain) {
            lines_out.push(plain.to_string());
        }
    }
    lines_out.join(" ")
}

/// Splits cleaned prose into sentences and takes up to `max_sentences` within `max_words`.
fn concise_sentence_slice(clean: &str, max_sentences: usize, max_words: usize) -> String {
    let mut picked = Vec::new();
    let mut words_used = 0usize;
    let mut cur = String::new();
    for ch in clean.chars() {
        cur.push(ch);
        if matches!(ch, '.' | '!' | '?') {
            let s = cur.trim().to_string();
            let wc = s.split_whitespace().count();
            if wc >= 3 {
                if picked.is_empty() || words_used + wc <= max_words {
                    picked.push(s);
                    words_used += wc;
                    if picked.len() >= max_sentences {
                        break;
                    }
                } else {
                    break;
                }
            }
            cur.clear();
        }
    }
    if picked.is_empty() {
        clean
            .split_whitespace()
            .take(max_words)
            .collect::<Vec<_>>()
            .join(" ")
    } else {
        picked.join(" ")
    }
}

/// Extracts non-bulleted narrative summary prose from a raw reply so offline fallback
/// prefers the AI's executive overview instead of reading bulleted news headlines one by one.
fn extract_prose_synthesis_fallback(raw: &str) -> Option<String> {
    let mut prose = Vec::new();
    let mut in_fence = false;
    for line in raw.replace('\r', "").lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() {
            continue;
        }
        let low = trimmed.to_ascii_lowercase();
        if low.starts_with("topic:")
            || low.starts_with("**topic:**")
            || low.starts_with("> topic:")
            || is_heading_line(trimmed)
            || is_tool_or_markup_noise(trimmed)
        {
            continue;
        }
        // Skip bulleted or numbered headline list items and `[Source]` tag lines
        let is_list_item = trimmed.starts_with(['-', '*', '•', '>'])
            || trimmed.starts_with('[')
            || (trimmed.len() > 3
                && trimmed.as_bytes()[0].is_ascii_digit()
                && trimmed.find(". ").is_some_and(|d| d <= 3));
        if is_list_item {
            continue;
        }
        let cleaned = clean_speakable_text(trimmed);
        if cleaned.split_whitespace().count() >= 5 {
            prose.push(cleaned);
        }
    }
    if prose.is_empty() {
        None
    } else {
        Some(concise_sentence_slice(&prose.join(" "), 3, SPOKEN_WORD_LIMIT))
    }
}

/// Produces the natural spoken briefing for a finished reply (`spokenReply.ts` 1:1):
/// - Short non-list replies (<= 60 words): spoken directly after `clean_speakable_text`.
/// - Long replies (> 60 words) OR bulleted news/market dumps: synthesizes ALL findings into
///   ONE cohesive 2–3 sentence voice overview via local Incord Mini (8s budget), falling back
///   to narrative prose (skipping raw bulleted headlines) — NEVER reading every individual news item.
pub fn spoken_summary_for_tts(raw_reply: &str) -> String {
    let clean = clean_speakable_text(raw_reply);
    if clean.is_empty() {
        return String::new();
    }
    let bullet_count = raw_reply
        .lines()
        .filter(|l| {
            let t = l.trim_start();
            t.starts_with("- ")
                || t.starts_with("* ")
                || t.starts_with("• ")
                || (t.len() > 3 && t.as_bytes()[0].is_ascii_digit() && t.find(". ").is_some_and(|d| d <= 3))
        })
        .count();
    let wc = clean.split_whitespace().count();
    if wc <= SPOKEN_WORD_LIMIT && bullet_count < 2 {
        return clean;
    }

    let clipped: String = clean.chars().take(4_500).collect();
    let prompt = format!(
        "You are Watchman's voice assistant speaking aloud to the user while visual charts and news cards are already shown on screen.\n\
         Synthesize ALL the data, market moves, and news below into ONE unified, natural spoken summary of 2 to 3 short sentences.\n\
         DO NOT read individual news articles or list headlines one by one — blend everything into one big-picture takeaway.\n\
         Never mention tools, searches, code, URLs, headings, or markdown. Plain conversational spoken sentences only.\n\n\
         Data & Reply:\n{clipped}"
    );
    if let Ok(sum) = crate::harness::run_local_text_prompt(&prompt, Some("low"), Some(8_000), |_| {}) {
        let sum_clean = clean_speakable_text(&sum);
        let swc = sum_clean.split_whitespace().count();
        if (4..=SPOKEN_WORD_LIMIT * 2).contains(&swc) {
            return sum_clean;
        }
    }
    if let Some(prose) = extract_prose_synthesis_fallback(raw_reply)
        && !prose.is_empty()
    {
        return prose;
    }
    concise_sentence_slice(&clean, 2, SPOKEN_WORD_LIMIT)
}

// ── Cached Website Favicon & Article Image Fetcher (`NewsBox.tsx` 1:1) ────────

#[derive(Clone, Debug)]
pub struct CachedRgbaImage {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

static IMAGE_CACHE: OnceLock<Mutex<HashMap<String, Option<CachedRgbaImage>>>> = OnceLock::new();
static IMAGE_INFLIGHT: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
static IMAGE_CACHE_VERSION: AtomicU64 = AtomicU64::new(0);

/// Monotonic version bumped whenever a background favicon or remote thumbnail finishes decoding.
pub fn remote_media_cache_version() -> u64 {
    IMAGE_CACHE_VERSION.load(Ordering::Relaxed)
}

fn img_cache() -> &'static Mutex<HashMap<String, Option<CachedRgbaImage>>> {
    IMAGE_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn img_inflight() -> &'static Mutex<std::collections::HashSet<String>> {
    IMAGE_INFLIGHT.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

/// Resolves `(host, origin)` from an article URL, source name, or optional title publication hint.
pub fn resolve_favicon_host_with_title(
    url: Option<&str>,
    source: &str,
    title: Option<&str>,
) -> Option<(String, String)> {
    if let Some(found) = resolve_favicon_host(url, source) {
        return Some(found);
    }
    if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
        let low = t.to_ascii_lowercase();
        for &(name, domain) in KNOWN_SOURCE_DOMAINS {
            if name != "radar" && low.contains(name) {
                return Some((domain.to_string(), format!("https://{domain}")));
            }
        }
        if low.contains("ethereum") || low.contains("bitcoin") || low.contains("funding rate") || low.contains("open interest") {
            return Some(("coingecko.com".into(), "https://coingecko.com".into()));
        }
    }
    None
}

/// Non-blocking cached favicon lookup using URL, source name, and optional headline publication hint.
pub fn get_or_fetch_site_favicon_with_title(
    url: Option<&str>,
    source: &str,
    title: Option<&str>,
) -> Option<CachedRgbaImage> {
    let (host, origin) = resolve_favicon_host_with_title(url, source, title)?;
    get_or_fetch_site_favicon_for_host(&host, &origin)
}

/// Resolves `(host, origin)` from an article URL or known news source name (`NewsBox.tsx`).
pub fn resolve_favicon_host(url: Option<&str>, source: &str) -> Option<(String, String)> {
    if let Some(u) = url.map(str::trim).filter(|s| !s.is_empty())
        && let Some((scheme, rest)) = u.split_once("://")
        && (scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))
    {
        let host = rest
            .split(['/', '?', '#'])
            .next()
            .unwrap_or("")
            .split('@')
            .next_back()
            .unwrap_or("")
            .split(':')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if !host.is_empty() && host.contains('.') {
            return Some((host.clone(), format!("{scheme}://{host}")));
        }
    }
    let key = source.trim().to_ascii_lowercase();
    if key.is_empty() {
        return None;
    }
    for &(name, domain) in KNOWN_SOURCE_DOMAINS {
        if key == name || key.contains(name) {
            return Some((domain.to_string(), format!("https://{domain}")));
        }
    }
    if key.contains('.') && !key.contains(' ') {
        return Some((key.clone(), format!("https://{key}")));
    }
    None
}

fn download_and_decode_rgba(url: &str, max_w: u32, max_h: u32) -> Option<CachedRgbaImage> {
    let client = client_with_timeout(4_500);
    let mut resp = client
        .get(url)
        .header("User-Agent", "Watchman/1.0")
        .call()
        .ok()?;
    if resp.status().as_u16() >= 400 {
        return None;
    }
    let mut bytes = Vec::new();
    resp.body_mut()
        .as_reader()
        .take(2 * 1024 * 1024)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.is_empty() {
        return None;
    }
    let dyn_img = image::load_from_memory(&bytes).ok()?;
    let resized = if dyn_img.width() > max_w || dyn_img.height() > max_h {
        dyn_img.thumbnail(max_w, max_h)
    } else {
        dyn_img
    };
    let rgba = resized.to_rgba8();
    let (w, h) = rgba.dimensions();
    Some(CachedRgbaImage {
        width: w,
        height: h,
        rgba: rgba.into_raw(),
    })
}

/// Non-blocking cached favicon lookup: returns decoded RGBA immediately if cached,
/// otherwise spawns a background fetch across `{origin}/favicon.ico`, `apple-touch-icon.png`,
/// and Google/DDG favicon services so the next frame paints the real site favicon.
pub fn get_or_fetch_site_favicon(url: Option<&str>, source: &str) -> Option<CachedRgbaImage> {
    let (host, origin) = resolve_favicon_host(url, source)?;
    get_or_fetch_site_favicon_for_host(&host, &origin)
}

fn get_or_fetch_site_favicon_for_host(host: &str, origin: &str) -> Option<CachedRgbaImage> {
    let key = format!("fav:{host}");
    if let Ok(g) = img_cache().lock()
        && let Some(cached) = g.get(&key)
    {
        return cached.clone();
    }
    let should_spawn = img_inflight()
        .lock()
        .map(|mut set| set.insert(key.clone()))
        .unwrap_or(false);
    if should_spawn {
        let host = host.to_string();
        let origin = origin.to_string();
        std::thread::spawn(move || {
            let candidates = [
                format!("https://www.google.com/s2/favicons?domain={host}&sz=64"),
                format!("{origin}/apple-touch-icon.png"),
                format!("{origin}/favicon.ico"),
                format!("https://icons.duckduckgo.com/ip3/{host}.ico"),
            ];
            let mut decoded = None;
            for c in &candidates {
                if let Some(img) = download_and_decode_rgba(c, 32, 32) {
                    decoded = Some(img);
                    break;
                }
            }
            if let Ok(mut g) = img_cache().lock() {
                if g.len() > 240 {
                    g.clear();
                }
                g.insert(key.clone(), decoded);
            }
            if let Ok(mut set) = img_inflight().lock() {
                set.remove(&key);
            }
            IMAGE_CACHE_VERSION.fetch_add(1, Ordering::Relaxed);
        });
    }
    None
}

/// Non-blocking cached article thumbnail lookup (`image_url` -> decoded RGBA thumbnail).
pub fn get_or_fetch_remote_thumbnail(image_url: &str) -> Option<CachedRgbaImage> {
    let clean = image_url.trim();
    if !(clean.starts_with("https://") || clean.starts_with("http://")) {
        return None;
    }
    let key = format!("img:{clean}");
    if let Ok(g) = img_cache().lock()
        && let Some(cached) = g.get(&key)
    {
        return cached.clone();
    }
    let should_spawn = img_inflight()
        .lock()
        .map(|mut set| set.insert(key.clone()))
        .unwrap_or(false);
    if should_spawn {
        let u = clean.to_string();
        std::thread::spawn(move || {
            let decoded = download_and_decode_rgba(&u, 160, 120);
            if let Ok(mut g) = img_cache().lock() {
                if g.len() > 240 {
                    g.clear();
                }
                g.insert(key.clone(), decoded);
            }
            if let Ok(mut set) = img_inflight().lock() {
                set.remove(&key);
            }
            IMAGE_CACHE_VERSION.fetch_add(1, Ordering::Relaxed);
        });
    }
    None
}

/// Incremental abbreviation-aware sentence queue for overlapping streaming TTS synthesis
/// as tokens arrive (cuts time-to-first-audio without splitting on `e.g.`, `v1.2`, or `Mr.`).
///
/// Topic: voice streaming
#[derive(Clone, Debug, Default)]
pub struct SentenceQueue {
    buf: String,
}

impl SentenceQueue {
    /// Pushes streamed text delta and returns any complete speakable sentences ready for TTS.
    ///
    /// Topic: voice streaming
    pub fn push_delta(&mut self, delta: &str) -> Vec<String> {
        self.buf.push_str(delta);
        let mut ready = Vec::new();
        while let Some(split_at) = find_sentence_split(&self.buf) {
            let head = self.buf[..split_at].trim().to_string();
            let tail = self.buf[split_at..].trim_start().to_string();
            self.buf = tail;
            if !head.is_empty() {
                ready.push(head);
            }
        }
        ready
    }

    /// Flushes any remaining trailing text at end-of-stream.
    ///
    /// Topic: voice streaming
    pub fn finish(&mut self) -> Option<String> {
        let rest = self.buf.trim().to_string();
        self.buf.clear();
        (!rest.is_empty()).then_some(rest)
    }
}

/// Finds the byte end of the first complete sentence, ignoring common abbreviations and version numbers.
///
/// Topic: voice streaming
fn find_sentence_split(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if !matches!(b, b'.' | b'!' | b'?') {
            continue;
        }
        let next_is_ws = bytes.get(i + 1).is_some_and(|c| c.is_ascii_whitespace());
        if !next_is_ws {
            continue;
        }
        if b == b'.' {
            let prefix = &s[..=i];
            let lower = prefix.to_ascii_lowercase();
            let is_abbrev = ["e.g.", "i.e.", "mr.", "mrs.", "ms.", "dr.", "vs.", "etc."]
                .iter()
                .any(|ab| lower.ends_with(ab));
            let prev_digit = i > 0 && bytes[i - 1].is_ascii_digit();
            let after_ws_digit = bytes
                .get(i + 2)
                .is_some_and(|c| c.is_ascii_digit());
            if is_abbrev || (prev_digit && after_ws_digit) {
                continue;
            }
        }
        if i + 1 >= 12 {
            return Some(i + 1);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_tool_calls_headings_and_urls_for_speech() {
        let raw = "Topic: market update\n## Markets & Crypto\nCalling tool get_live_market...\nBitcoin rose 5% today [CoinDesk](https://coindesk.com/btc).\n```json\n{\"price\": 47000}\n```";
        let clean = clean_speakable_text(raw);
        assert!(!clean.contains("Topic:"));
        assert!(!clean.contains("Markets & Crypto"));
        assert!(!clean.contains("Calling tool"));
        assert!(!clean.contains("coindesk.com"));
        assert!(clean.contains("Bitcoin rose 5% today"));
        assert!(is_tool_or_markup_noise("Calling tool open_app now"));
        assert_eq!(
            resolve_favicon_host(Some("https://www.coindesk.com/markets/btc"), "CoinDesk")
                .map(|(h, _)| h)
                .as_deref(),
            Some("www.coindesk.com")
        );
    }

    /// Verifies streaming `SentenceQueue` yields complete sentences incrementally while
    /// preserving abbreviations like `e.g.` and `Dr.` and version dots like `v1.2`.
    ///
    /// Topic: tests
    #[test]
    fn sentence_queue_streams_complete_sentences_and_skips_abbreviations() {
        let mut q = SentenceQueue::default();
        assert!(q.push_delta("Build v1.2 is ready, e.g. ").is_empty());
        let out = q.push_delta("on Windows now. Next step is deploying! ");
        assert_eq!(
            out,
            vec![
                "Build v1.2 is ready, e.g. on Windows now.".to_string(),
                "Next step is deploying!".to_string(),
            ]
        );
        assert!(q.push_delta("Final tail").is_empty());
        assert_eq!(q.finish().as_deref(), Some("Final tail"));
        assert!(q.finish().is_none());
    }
}
