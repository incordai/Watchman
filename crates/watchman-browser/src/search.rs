//! Incord X Search Home, Search Results, and Finance MarketPanel data models
//! (1:1 port of `searchHome.ts`, `searchResults.ts`, `marketData.ts`, and `memory-engine.json`).

#![forbid(unsafe_code)]

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::{Deserialize, Serialize};

pub const DEFAULT_SEARCH_URL: &str = "https://www.google.com/search?q={query}";
pub const DEFAULT_CATEGORY: &str = "general";
pub const PAGE_SIZE: usize = 20;
pub const TOP_COMMENTS: usize = 3;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum SearchEngine {
    #[default]
    Google,
    DuckDuckGo,
    Brave,
    Bing,
    IncordXDemo,
}

impl SearchEngine {
    pub fn id(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::DuckDuckGo => "duckduckgo",
            Self::Brave => "brave",
            Self::Bing => "bing",
            Self::IncordXDemo => "incordx_demo",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Google => "Google",
            Self::DuckDuckGo => "DuckDuckGo",
            Self::Brave => "Brave",
            Self::Bing => "Bing",
            Self::IncordXDemo => "Incord X Demo",
        }
    }

    pub fn template(self) -> &'static str {
        match self {
            Self::Google => "https://www.google.com/search?q={query}",
            Self::DuckDuckGo => "https://duckduckgo.com/?q={query}",
            Self::Brave => "https://search.brave.com/search?q={query}",
            Self::Bing => "https://www.bing.com/search?q={query}",
            Self::IncordXDemo => "https://www.google.com/search?q={query}",
        }
    }
}

pub const SEARCH_ENGINES: &[SearchEngine] = &[
    SearchEngine::Google,
    SearchEngine::DuckDuckGo,
    SearchEngine::Brave,
    SearchEngine::Bing,
    SearchEngine::IncordXDemo,
];

/// Quick clickable search operators for structured queries on Incord X Search Home.
pub const SEARCH_OPERATOR_CHIPS: &[(&str, &str)] = &[
    ("site:", "Restrict to one website (e.g. site:github.com)"),
    ("filetype:pdf", "Find PDF documents & papers"),
    ("intitle:", "Match words in the page title"),
    ("inurl:", "Match words in the URL path"),
    ("site:reddit.com ", "Search Reddit discussions"),
    ("site:github.com ", "Search GitHub repos & issues"),
];

pub const TYPE_MS: u64 = 70;
pub const ERASE_MS: u64 = 35;
pub const HOLD_MS: u64 = 1100;

pub const COMING_SOON_LINE: &str =
    "A knowledge base that humans and AI agents can explore, free.";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SearchCategory {
    pub id: &'static str,
    pub label: &'static str,
    pub query: &'static str,
    pub color: &'static str,
    pub rgb: [u8; 3],
    pub topics: &'static [&'static str],
}

pub const SEARCH_CATEGORIES: &[SearchCategory] = &[
    SearchCategory {
        id: "general",
        label: "General",
        query: "{query}",
        color: "#B4F0E6",
        rgb: [0xB4, 0xF0, 0xE6],
        topics: &["People", "Politics", "Internet", "Weather"],
    },
    SearchCategory {
        id: "finance",
        label: "Finance",
        query: "{query} finance",
        color: "#F2D27A",
        rgb: [0xF2, 0xD2, 0x7A],
        topics: &["Budget", "Announcements", "Market analysis"],
    },
    SearchCategory {
        id: "business",
        label: "Business",
        query: "{query} business",
        color: "#A9C7FF",
        rgb: [0xA9, 0xC7, 0xFF],
        topics: &["Companies", "Startups", "Deals", "Leadership"],
    },
    SearchCategory {
        id: "research",
        label: "Research",
        query: "{query} research papers",
        color: "#D3B4F5",
        rgb: [0xD3, 0xB4, 0xF5],
        topics: &["Papers", "Science", "Studies", "Data"],
    },
    SearchCategory {
        id: "commerce",
        label: "Commerce",
        query: "{query} buy price",
        color: "#F7B39A",
        rgb: [0xF7, 0xB3, 0x9A],
        topics: &["Products", "Prices", "Offers", "Reviews"],
    },
];

pub fn category_by_id(id: &str) -> &'static SearchCategory {
    SEARCH_CATEGORIES
        .iter()
        .find(|c| c.id.eq_ignore_ascii_case(id))
        .unwrap_or(&SEARCH_CATEGORIES[0])
}

pub fn category_color_rgb(id: &str) -> [u8; 3] {
    category_by_id(id).rgb
}

/// Pure hover-typing animation (`IncordSearchHome.tsx` `typedAt`).
pub fn typed_at(topics: &[&str], ms: u64) -> String {
    if topics.is_empty() {
        return String::new();
    }
    let cycles: Vec<u64> = topics
        .iter()
        .map(|t| {
            let len = t.chars().count() as u64;
            len * TYPE_MS + HOLD_MS + len * ERASE_MS
        })
        .collect();
    let total: u64 = cycles.iter().sum();
    if total == 0 {
        return String::new();
    }
    let mut left = ms % total;
    for (i, topic) in topics.iter().enumerate() {
        if left < cycles[i] {
            let chars: Vec<char> = topic.chars().collect();
            let len = chars.len() as u64;
            if left < len * TYPE_MS {
                let take = ((left / TYPE_MS) + 1).min(len) as usize;
                return chars[..take].iter().collect();
            }
            left -= len * TYPE_MS;
            if left < HOLD_MS {
                return (*topic).to_string();
            }
            left -= HOLD_MS;
            let drop_n = (left / ERASE_MS) + 1;
            let keep = len.saturating_sub(drop_n) as usize;
            return chars[..keep].iter().collect();
        }
        left -= cycles[i];
    }
    topics[0].to_string()
}

/// Exact `looksLikeAddress` from `searchHome.ts`.
pub fn looks_like_address(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() || t.chars().any(char::is_whitespace) {
        return false;
    }
    // Explicit browser URL schemes ONLY (so search operators like `site:github.com`,
    // `filetype:pdf`, `intitle:rust`, `business:openai` are NEVER mistaken for URLs!)
    if let Some(colon) = t.find(':') {
        let scheme = t[..colon].to_ascii_lowercase();
        let rest = &t[colon + 1..];
        let known_scheme = matches!(scheme.as_str(), "http" | "https");
        if known_scheme && !rest.is_empty() {
            return true;
        }
        // Reject search operators (`site:`, `filetype:`, `intitle:`, `inurl:`, `business:`, etc.)
        if !rest.starts_with(|c: char| c.is_ascii_digit()) {
            return false;
        }
    }
    let lower = t.to_ascii_lowercase();
    if lower == "localhost"
        || lower.starts_with("localhost:")
        || lower.starts_with("localhost/")
        || lower.starts_with("[::1]")
    {
        return true;
    }
    // IPv4 with optional :port or /path
    let host_part = t.split(['/', ':']).next().unwrap_or("");
    let octets: Vec<&str> = host_part.split('.').collect();
    if octets.len() == 4 && octets.iter().all(|o| !o.is_empty() && o.parse::<u8>().is_ok()) {
        return true;
    }
    // Domain with TLD >= 2 ASCII letters (e.g. example.com, docs.rs/serde)
    if !host_part.starts_with('.') && !host_part.ends_with('.') && host_part.contains('.')
        && let Some(tld) = host_part.rsplit('.').next()
            && tld.len() >= 2 && tld.bytes().all(|b| b.is_ascii_alphabetic()) {
                return true;
            }
    false
}

/// Normalizes a direct address (`localhost:5173` -> `http://localhost:5173`, `example.com` -> `https://example.com`).
pub fn normalize_address(input: &str) -> Option<String> {
    let t = input.trim();
    if t.is_empty() {
        return None;
    }
    let lower = t.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Some(t.to_string());
    }
    if lower.starts_with("file:")
        || lower.starts_with("about:")
        || lower.starts_with("chrome:")
        || lower.starts_with("data:")
        || lower.starts_with("javascript:")
        || lower.starts_with("ftp:")
        || lower.starts_with("view-source:")
    {
        return None;
    }
    let is_local = lower.starts_with("localhost")
        || lower.starts_with("127.")
        || lower.starts_with("0.0.0.0")
        || lower.starts_with("[::1]");
    if is_local {
        return Some(format!("http://{t}"));
    }
    let host_part = t.split('/').next().unwrap_or("");
    if let Some((host, port)) = host_part.split_once(':')
        && !host.contains('.') && !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) {
            return Some(format!("http://{t}"));
        }
    Some(format!("https://{t}"))
}

/// Expands user search text into an organized, operator-backed query for the selected category
/// (or explicit prefix like `business:`, `finance:`, `research:`, `commerce:`, `site:`).
/// If the user already wrote `site:` or `filetype:`, their explicit operator is respected cleanly.
pub fn expand_search_query(words: &str, category: &str) -> String {
    let trimmed = words.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    let (effective_cat, body) = if let Some(rest) = lower
        .strip_prefix("business:")
        .map(|_| trimmed["business:".len()..].trim())
    {
        ("business", rest)
    } else if let Some(rest) = lower
        .strip_prefix("finance:")
        .map(|_| trimmed["finance:".len()..].trim())
    {
        ("finance", rest)
    } else if let Some(rest) = lower
        .strip_prefix("research:")
        .map(|_| trimmed["research:".len()..].trim())
    {
        ("research", rest)
    } else if let Some(rest) = lower
        .strip_prefix("commerce:")
        .map(|_| trimmed["commerce:".len()..].trim())
    {
        ("commerce", rest)
    } else if let Some(rest) = lower
        .strip_prefix("general:")
        .map(|_| trimmed["general:".len()..].trim())
    {
        ("general", rest)
    } else {
        (category_by_id(category).id, trimmed)
    };

    if body.is_empty() {
        return trimmed.to_string();
    }

    let body_low = body.to_ascii_lowercase();
    let has_explicit_scope = body_low.contains("site:") || body_low.contains("filetype:");
    if has_explicit_scope || effective_cat == "general" {
        return body.to_string();
    }

    match effective_cat {
        "finance" => format!(
            "{body} (site:finance.yahoo.com OR site:bloomberg.com OR site:reuters.com OR site:tradingview.com OR site:sec.gov)"
        ),
        "business" => format!(
            "{body} (site:crunchbase.com OR site:linkedin.com/company OR site:techcrunch.com OR site:forbes.com OR site:bloomberg.com)"
        ),
        "research" => format!(
            "{body} (site:arxiv.org OR site:scholar.google.com OR site:github.com OR site:wikipedia.org OR filetype:pdf)"
        ),
        "commerce" => format!(
            "{body} (site:amazon.com OR site:reddit.com OR site:rtings.com OR \"review\" OR \"price\")"
        ),
        _ => body.to_string(),
    }
}

/// Short human-readable summary of the pre-built search scope for a category.
pub fn category_scope_hint(category: &str) -> &'static str {
    match category_by_id(category).id {
        "finance" => "Pre-built Finance search: finance.yahoo.com, bloomberg.com, reuters.com, tradingview.com, sec.gov",
        "business" => "Pre-built Business search: crunchbase.com, linkedin.com/company, techcrunch.com, forbes.com, bloomberg.com",
        "research" => "Pre-built Research search: arxiv.org, scholar.google.com, github.com, wikipedia.org, filetype:pdf",
        "commerce" => "Pre-built Commerce search: amazon.com, reddit.com, rtings.com, reviews & pricing",
        _ => "Live web search — supports site:, filetype:pdf, intitle:, inurl:, business:, finance:, research:",
    }
}

/// Builds the live search engine URL for `words` in `category`.
pub fn search_address_for_engine(engine: SearchEngine, words: &str, category: &str) -> String {
    let expanded = expand_search_query(words, category);
    let encoded = utf8_percent_encode(expanded.trim(), NON_ALPHANUMERIC).to_string();
    engine.template().replace("{query}", &encoded)
}

/// Builds the default Google search URL for `words` in `category` (`searchHome.ts` `searchAddress`).
pub fn search_address(words: &str, category: &str) -> String {
    search_address_for_engine(SearchEngine::Google, words, category)
}

/// What a navigation input resolves to: either an `Address(url)` or an `IncordSearch { query, category }`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NavigationTarget {
    Address(String),
    Search { query: String, category: String },
}

pub fn resolve_input(text: &str, category: &str) -> Option<NavigationTarget> {
    let t = text.trim();
    if t.is_empty() {
        return None;
    }
    if looks_like_address(t) {
        normalize_address(t).map(NavigationTarget::Address)
    } else {
        Some(NavigationTarget::Search {
            query: t.to_string(),
            category: category_by_id(category).id.to_string(),
        })
    }
}

/// Checks if a URL is on a local origin (`localhost`, `127.0.0.1`, `::1`, or explicit dev URL).
pub fn is_local_page(url_str: &str, dev_url: Option<&str>) -> bool {
    let Ok(parsed) = url::Url::parse(url_str) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    if let Some(host) = parsed.host_str() {
        let h = host.to_ascii_lowercase();
        if h == "localhost" || h == "127.0.0.1" || h == "::1" || h == "[::1]" {
            return true;
        }
    }
    if let Some(dev) = dev_url.and_then(|u| url::Url::parse(u).ok()) {
        return parsed.origin() == dev.origin();
    }
    false
}

// ── Search Results Model (`searchResults.ts` 1:1) ─────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResultKind {
    Web,
    News,
    Docs,
    Video,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuestionAnswer {
    pub question: String,
    pub answer: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResultComment {
    pub author: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebResult {
    pub id: String,
    pub kind: ResultKind,
    pub title: String,
    pub url: String,
    pub site: String,
    pub snippet: String,
    pub summary: String,
    pub comments: Vec<ResultComment>,
    pub conclusion: String,
    pub questions: Vec<QuestionAnswer>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SocialSite {
    X,
    Youtube,
    Facebook,
    Linkedin,
    Reddit,
}

impl SocialSite {
    pub fn id(self) -> &'static str {
        match self {
            SocialSite::X => "x",
            SocialSite::Youtube => "youtube",
            SocialSite::Facebook => "facebook",
            SocialSite::Linkedin => "linkedin",
            SocialSite::Reddit => "reddit",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SocialComment {
    pub author: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub likes: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SocialPost {
    pub id: String,
    pub author: String,
    pub text: String,
    pub age: String,
    pub reach: String,
    pub comments: Vec<SocialComment>,
}

pub fn top_comments(comments: &[SocialComment], n: usize) -> Vec<&SocialComment> {
    let mut indexed: Vec<(usize, &SocialComment)> = comments.iter().enumerate().collect();
    indexed.sort_by(|(ia, a), (ib, b)| {
        let la = a.likes.map(|v| v as i64).unwrap_or(-1);
        let lb = b.likes.map(|v| v as i64).unwrap_or(-1);
        lb.cmp(&la).then_with(|| ia.cmp(ib))
    });
    indexed.into_iter().take(n).map(|(_, c)| c).collect()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SocialResult {
    pub site: SocialSite,
    pub name: String,
    pub title: String,
    pub url: String,
    pub description: String,
    pub posts: Vec<SocialPost>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SearchAnswer {
    pub query: String,
    pub category: String,
    pub demo: bool,
    pub results: Vec<WebResult>,
    pub social: Vec<SocialResult>,
}

impl SearchAnswer {
    /// Returns `(full_json, web_only_json, social_only_json)` matching `IncordSearchResults.tsx` 1:1.
    pub fn to_json_views(&self, category: &str, market: Option<&MarketData>) -> (String, String, String) {
        let full = serde_json::to_string_pretty(&serde_json::json!({
            "query": self.query,
            "category": category,
            "demo": self.demo,
            "results": self.results,
            "social": self.social,
            "market": market,
        }))
        .unwrap_or_default();
        let web = serde_json::to_string_pretty(&serde_json::json!({
            "query": self.query,
            "category": category,
            "demo": self.demo,
            "results": self.results,
            "market": market,
        }))
        .unwrap_or_default();
        let social = serde_json::to_string_pretty(&self.social).unwrap_or_default();
        (full, web, social)
    }
}

/// Runs a live Incord X Search via `watchman_engine::inbrowse_dork_text`, structuring
/// results into the exact `SearchAnswer` format for both Human and AI JSON views.
/// Falls back to a clearly marked `demo: true` answer only when `inbrowse` is offline.
pub fn run_incord_search(query: &str, category: &str) -> SearchAnswer {
    let q = query.trim();
    let cat = category_by_id(category);
    let expanded = cat.query.replace("{query}", q);
    if let Ok(raw) = watchman_engine::inbrowse_dork_text(&expanded, 24) {
        let parsed = parse_dork_results(q, cat.id, &raw);
        if !parsed.results.is_empty() {
            return parsed;
        }
    }
    demo_results(q, cat.id)
}

fn parse_dork_results(query: &str, category: &str, raw: &str) -> SearchAnswer {
    let mut results = Vec::new();
    let mut cur_title = String::new();
    let mut cur_url = String::new();
    let mut cur_snippet = String::new();

    let flush = |results: &mut Vec<WebResult>,
                 title: &mut String,
                 url: &mut String,
                 snippet: &mut String| {
        if url.is_empty() {
            title.clear();
            snippet.clear();
            return;
        }
        let idx = results.len() + 1;
        let site = extract_site_name(url);
        let kind = if url.contains("youtube.com") || url.contains("youtu.be") {
            ResultKind::Video
        } else if url.contains("docs.") || url.contains("wikipedia.org") || url.contains("github.com") {
            ResultKind::Docs
        } else if url.contains("/news") || url.contains("reuters") || url.contains("bloomberg") {
            ResultKind::News
        } else {
            ResultKind::Web
        };
        let t = if title.is_empty() { site.clone() } else { title.clone() };
        let snip = if snippet.is_empty() {
            format!("Live result from {site} for \"{query}\".")
        } else {
            snippet.clone()
        };
        results.push(WebResult {
            id: format!("r{idx}"),
            kind,
            title: t.clone(),
            url: url.clone(),
            site: site.clone(),
            snippet: snip.clone(),
            summary: snip.clone(),
            comments: Vec::new(),
            conclusion: format!("Open {site} to inspect the full page for {t}."),
            questions: vec![QuestionAnswer {
                question: "Source".into(),
                answer: url.clone(),
            }],
            date: None,
        });
        title.clear();
        url.clear();
        snippet.clear();
    };

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            flush(&mut results, &mut cur_title, &mut cur_url, &mut cur_snippet);
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("http://").or_else(|| trimmed.strip_prefix("https://")) {
            let full = if trimmed.starts_with("http://") {
                format!("http://{rest}")
            } else {
                format!("https://{rest}")
            };
            if !cur_url.is_empty() {
                flush(&mut results, &mut cur_title, &mut cur_url, &mut cur_snippet);
            }
            cur_url = full.split_whitespace().next().unwrap_or("").to_string();
        } else if let Some(pos) = trimmed.find("https://").or_else(|| trimmed.find("http://")) {
            let prefix = trimmed[..pos].trim().trim_matches(|c| c == '-' || c == '*' || c == '[' || c == ']' || c == '(');
            let url_slice = trimmed[pos..]
                .split(|c: char| c.is_whitespace() || c == ')' || c == ']')
                .next()
                .unwrap_or("");
            if !cur_url.is_empty() {
                flush(&mut results, &mut cur_title, &mut cur_url, &mut cur_snippet);
            }
            if !prefix.is_empty() {
                cur_title = prefix.to_string();
            }
            cur_url = url_slice.to_string();
        } else if cur_title.is_empty() {
            cur_title = trimmed
                .trim_start_matches(|c: char| c.is_ascii_digit() || matches!(c, '.' | ')' | '-' | '*' | '#' | ' '))
                .to_string();
        } else if cur_snippet.len() < 320 {
            if !cur_snippet.is_empty() {
                cur_snippet.push(' ');
            }
            cur_snippet.push_str(trimmed);
        }
    }
    flush(&mut results, &mut cur_title, &mut cur_url, &mut cur_snippet);

    let enc = utf8_percent_encode(query, NON_ALPHANUMERIC).to_string();
    let social = build_social_links(query, &enc, false);

    SearchAnswer {
        query: query.to_string(),
        category: category.to_string(),
        demo: false,
        results,
        social,
    }
}

pub fn extract_site_name(url_str: &str) -> String {
    if let Ok(u) = url::Url::parse(url_str)
        && let Some(host) = u.host_str() {
            let clean = host.strip_prefix("www.").unwrap_or(host);
            let stem = clean.split('.').next().unwrap_or(clean);
            let mut chars = stem.chars();
            if let Some(first) = chars.next() {
                return format!("{}{}", first.to_ascii_uppercase(), chars.as_str());
            }
        }
    "Web".to_string()
}

pub fn display_host_path(url_str: &str) -> String {
    if let Ok(u) = url::Url::parse(url_str) {
        let host = u.host_str().unwrap_or("").trim_start_matches("www.");
        let path = u.path();
        if path == "/" || path.is_empty() {
            return host.to_string();
        }
        return format!("{host}{path}");
    }
    url_str.to_string()
}

fn build_social_links(q: &str, enc: &str, demo: bool) -> Vec<SocialResult> {
    let base_domain = if demo { "example" } else { "com" };
    vec![
        SocialResult {
            site: SocialSite::X,
            name: "X".into(),
            title: format!("Posts about {q} on X"),
            url: format!("https://x.{base_domain}/search?q={enc}"),
            description: "What people post right now: launches, opinions and reactions.".into(),
            posts: if demo {
                vec![
                    SocialPost {
                        id: "x1".into(),
                        author: "@gpu_watch".into(),
                        text: "Benchmarks for the new cards are in. Efficiency is the story this time.".into(),
                        age: "2h".into(),
                        reach: "1.2k likes".into(),
                        comments: vec![SocialComment {
                            author: "@pcbuilder".into(),
                            text: "Waiting for the mid-range ones.".into(),
                            likes: None,
                        }],
                    },
                    SocialPost {
                        id: "x2".into(),
                        author: "@ai_daily".into(),
                        text: "Most AI training still runs on GPUs. Here is why parallel maths matters.".into(),
                        age: "5h".into(),
                        reach: "860 likes".into(),
                        comments: Vec::new(),
                    },
                ]
            } else {
                Vec::new()
            },
        },
        SocialResult {
            site: SocialSite::Youtube,
            name: "YouTube".into(),
            title: format!("{q} videos"),
            url: format!("https://youtube.{base_domain}/results?search_query={enc}"),
            description: "Reviews, explainers and keynotes.".into(),
            posts: if demo {
                vec![SocialPost {
                    id: "y1".into(),
                    author: "Tech Explained".into(),
                    text: "How a GPU really works, in 12 minutes".into(),
                    age: "3d".into(),
                    reach: "240k views".into(),
                    comments: vec![SocialComment {
                        author: "viewer21".into(),
                        text: "Best explanation I've seen.".into(),
                        likes: None,
                    }],
                }]
            } else {
                Vec::new()
            },
        },
        SocialResult {
            site: SocialSite::Reddit,
            name: "Reddit".into(),
            title: format!("r/hardware: {q}"),
            url: format!("https://reddit.{base_domain}/search/?q={enc}"),
            description: "Long discussions, buying advice and benchmarks from the community.".into(),
            posts: if demo {
                vec![SocialPost {
                    id: "rd1".into(),
                    author: "u/benchmarker".into(),
                    text: "Measured power use across three generations: results inside.".into(),
                    age: "1d".into(),
                    reach: "3.4k upvotes".into(),
                    comments: vec![
                        SocialComment { author: "u/quietfan".into(), text: "Undervolting numbers would be great.".into(), likes: Some(212) },
                        SocialComment { author: "u/benchmarker".into(), text: "Coming in the follow-up.".into(), likes: Some(140) },
                        SocialComment { author: "u/fanless".into(), text: "Which driver version was this on?".into(), likes: Some(18) },
                        SocialComment { author: "u/coolerguy".into(), text: "Great work, saved.".into(), likes: Some(402) },
                        SocialComment { author: "u/lurker".into(), text: "Interesting.".into(), likes: Some(3) },
                    ],
                }]
            } else {
                Vec::new()
            },
        },
        SocialResult {
            site: SocialSite::Linkedin,
            name: "LinkedIn".into(),
            title: format!("{q} on LinkedIn"),
            url: format!("https://linkedin.{base_domain}/search/results/all/?keywords={enc}"),
            description: "Company updates, hiring and industry commentary.".into(),
            posts: if demo {
                vec![SocialPost {
                    id: "l1".into(),
                    author: "Industry analyst".into(),
                    text: "Why AI infrastructure spending keeps rising, and what it means for teams.".into(),
                    age: "2d".into(),
                    reach: "512 reactions".into(),
                    comments: Vec::new(),
                }]
            } else {
                Vec::new()
            },
        },
        SocialResult {
            site: SocialSite::Facebook,
            name: "Facebook".into(),
            title: format!("{q} on Facebook"),
            url: format!("https://facebook.{base_domain}/search/top?q={enc}"),
            description: "Pages, groups and community posts.".into(),
            posts: if demo {
                vec![SocialPost {
                    id: "f1".into(),
                    author: "PC Gaming Group".into(),
                    text: "Show your builds! Which card are you running?".into(),
                    age: "6h".into(),
                    reach: "320 reactions".into(),
                    comments: vec![SocialComment {
                        author: "Sam".into(),
                        text: "Still on my old card, works fine.".into(),
                        likes: None,
                    }],
                }]
            } else {
                Vec::new()
            },
        },
    ]
}

/// Exact fallback demo results (`searchResults.ts` `demoResults`), clearly flagged `demo: true`.
pub fn demo_results(query: &str, category: &str) -> SearchAnswer {
    let q = if query.trim().is_empty() { "nvidia" } else { query.trim() };
    let enc = utf8_percent_encode(q, NON_ALPHANUMERIC).to_string();
    let mut results = vec![
        WebResult {
            id: "r1".into(),
            kind: ResultKind::Web,
            title: format!("{q}: Official overview and platform"),
            url: format!("https://duckduckgo.com/?q={enc}"),
            site: "Incord X".into(),
            snippet: format!("Overview, resources, and primary references for {q}."),
            summary: format!("Primary summary for {q}. Start inbrowse (:9187) for live web indexing."),
            comments: Vec::new(),
            conclusion: format!("Starting point for exploring {q}."),
            questions: vec![
                QuestionAnswer { question: "What is it?".into(), answer: format!("Primary reference for {q}.") },
            ],
            date: None,
        },
        WebResult {
            id: "r2".into(),
            kind: ResultKind::Docs,
            title: format!("{q} - Encyclopedia & Docs"),
            url: format!("https://en.wikipedia.org/wiki/Special:Search?search={enc}"),
            site: "Wikipedia".into(),
            snippet: format!("Neutral background, history, and technical reference for {q}."),
            summary: format!("Reference summary covering history, architecture, and key facts about {q}."),
            comments: Vec::new(),
            conclusion: "Neutral overview with linked citations.".into(),
            questions: vec![
                QuestionAnswer { question: "Why read it?".into(), answer: "Fast neutral overview and citations.".into() },
            ],
            date: None,
        },
        WebResult {
            id: "r3".into(),
            kind: ResultKind::News,
            title: format!("Latest coverage and analysis on {q}"),
            url: format!("https://duckduckgo.com/?q={enc}+news&iar=news"),
            site: "News".into(),
            snippet: format!("Recent developments, commentary, and community reaction around {q}."),
            summary: format!("NEWS SUMMARY (demo): Connect inbrowse (:9187) to stream live news articles for {q}."),
            comments: vec![
                ResultComment { author: "dev_kai".into(), text: "Clear breakdown of the key points.".into() },
                ResultComment { author: "mlstudent".into(), text: "Helpful context and references.".into() },
            ],
            conclusion: "Summary of recent coverage and reader discussion.".into(),
            questions: vec![
                QuestionAnswer { question: "Is this live?".into(), answer: "Demo fallback while inbrowse is offline.".into() },
            ],
            date: Some("Demo article".into()),
        },
    ];
    let topics = ["guide", "overview", "tutorial", "comparison", "history", "glossary", "FAQ", "case study", "benchmarks", "forum thread"];
    for k in 0..22 {
        let n = results.len() + 1;
        let topic = topics[k % topics.len()];
        results.push(WebResult {
            id: format!("r{n}"),
            kind: ResultKind::Web,
            title: format!("{q}: {topic} (demo result {n})"),
            url: format!("https://duckduckgo.com/?q={enc}+{}", topic.replace(' ', "+")),
            site: "Example".into(),
            snippet: format!("A demo {topic} page about {q}."),
            summary: format!("Demo summary of a {topic} page about {q}."),
            comments: Vec::new(),
            conclusion: format!("A demo {topic}; live inbrowse results replace it."),
            questions: vec![QuestionAnswer {
                question: "Is this real?".into(),
                answer: "No, it is a demo result.".into(),
            }],
            date: None,
        });
    }
    SearchAnswer {
        query: q.to_string(),
        category: category.to_string(),
        demo: true,
        results,
        social: build_social_links(q, &enc, true),
    }
}

// ── Finance MarketPanel Math (`marketData.ts` 1:1) ───────────────────────────

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PricePoint {
    pub day: usize,
    pub close: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MacdSeries {
    pub macd: Vec<f64>,
    pub signal: Vec<f64>,
    pub histogram: Vec<f64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sentiment {
    pub score: i32,
    pub bullish: u32,
    pub neutral: u32,
    pub bearish: u32,
    pub basis: String,
}

impl Sentiment {
    pub fn word(&self) -> &'static str {
        if self.score >= 15 {
            "Bullish"
        } else if self.score <= -15 {
            "Bearish"
        } else {
            "Neutral"
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MarketData {
    pub symbol: String,
    pub name: String,
    pub currency: String,
    pub demo: bool,
    pub prices: Vec<PricePoint>,
    pub rsi: Vec<Option<f64>>,
    pub macd: MacdSeries,
    pub sentiment: Sentiment,
}

pub fn ema(values: &[f64], period: usize) -> Vec<f64> {
    if values.is_empty() || period == 0 {
        return Vec::new();
    }
    let k = 2.0 / (period as f64 + 1.0);
    let mut out = Vec::with_capacity(values.len());
    out.push(values[0]);
    for i in 1..values.len() {
        out.push(values[i] * k + out[i - 1] * (1.0 - k));
    }
    out
}

pub fn rsi(closes: &[f64], period: usize) -> Vec<Option<f64>> {
    let mut out = vec![None; closes.len()];
    if period == 0 || closes.len() <= period {
        return out;
    }
    let mut gain = 0.0;
    let mut loss = 0.0;
    for i in 1..=period {
        let change = closes[i] - closes[i - 1];
        if change > 0.0 {
            gain += change;
        } else {
            loss += -change;
        }
    }
    gain /= period as f64;
    loss /= period as f64;
    let calc = |g: f64, l: f64| -> f64 {
        if g == 0.0 && l == 0.0 {
            50.0
        } else if l == 0.0 {
            100.0
        } else {
            100.0 - 100.0 / (1.0 + g / l)
        }
    };
    out[period] = Some(calc(gain, loss));
    for i in (period + 1)..closes.len() {
        let change = closes[i] - closes[i - 1];
        let g = change.max(0.0);
        let l = (-change).max(0.0);
        gain = (gain * (period - 1) as f64 + g) / period as f64;
        loss = (loss * (period - 1) as f64 + l) / period as f64;
        out[i] = Some(calc(gain, loss));
    }
    out
}

pub fn macd(closes: &[f64], fast: usize, slow: usize, signal_period: usize) -> MacdSeries {
    let fast_line = ema(closes, fast);
    let slow_line = ema(closes, slow);
    let line: Vec<f64> = fast_line
        .iter()
        .zip(slow_line.iter())
        .map(|(f, s)| f - s)
        .collect();
    let signal = ema(&line, signal_period);
    let histogram: Vec<f64> = line
        .iter()
        .zip(signal.iter())
        .map(|(v, s)| v - s)
        .collect();
    MacdSeries {
        macd: line,
        signal,
        histogram,
    }
}

/// Repeatable Mulberry32 demo market (`marketData.ts` `demoMarket` 1:1).
pub fn demo_market(query: &str) -> MarketData {
    let sym = infer_symbol(query);
    let name = if sym == "NVDA" {
        "NVIDIA Corporation".to_string()
    } else {
        format!("{sym} Market")
    };
    let mut seed: u32 = 7;
    for b in sym.bytes() {
        seed = seed.wrapping_mul(31).wrapping_add(b as u32);
    }
    let mut a = seed;
    let mut next_f64 = || -> f64 {
        a = a.wrapping_add(0x6d2b_79f5);
        let mut t = a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4_294_967_296.0
    };
    let mut prices = Vec::with_capacity(120);
    let mut close = 120.0_f64;
    for day in 0..120 {
        close = (close * (1.0 + (next_f64() - 0.47) * 0.035)).max(5.0);
        prices.push(PricePoint {
            day,
            close: (close * 100.0).round() / 100.0,
        });
    }
    let closes: Vec<f64> = prices.iter().map(|p| p.close).collect();
    MarketData {
        symbol: sym,
        name,
        currency: "USD".into(),
        demo: true,
        prices,
        rsi: rsi(&closes, 14),
        macd: macd(&closes, 12, 26, 9),
        sentiment: Sentiment {
            score: 38,
            bullish: 58,
            neutral: 22,
            bearish: 20,
            basis: "Demo reading of posts and news".into(),
        },
    }
}

fn infer_symbol(query: &str) -> String {
    let upper = query.trim().to_ascii_uppercase();
    if upper.contains("NVIDIA") || upper.contains("NVDA") {
        return "NVDA".into();
    }
    if upper.contains("APPLE") || upper.contains("AAPL") {
        return "AAPL".into();
    }
    if upper.contains("MICROSOFT") || upper.contains("MSFT") {
        return "MSFT".into();
    }
    if upper.contains("TESLA") || upper.contains("TSLA") {
        return "TSLA".into();
    }
    if upper.contains("BITCOIN") || upper.contains("BTC") {
        return "BTC".into();
    }
    let token = upper
        .split_whitespace()
        .find(|w| (1..=5).contains(&w.len()) && w.bytes().all(|b| b.is_ascii_uppercase()))
        .unwrap_or("NVDA");
    token.to_string()
}
