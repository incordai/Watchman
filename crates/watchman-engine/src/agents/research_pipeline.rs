//! Multi-stage Chat Research pipeline, auto-detected live Inveda fetcher (`RESEARCH_RE`),
//! personal research template context & signal extraction, model-emitted `watchman_tool` /
//! `deep_research` execution, and inline visual `ActivityCardRecord` builders.
//!
//! Zero MCP, zero hardcoded `/v1/` paths (all HTTP routes go through `crate::memory_engine::extra_apis`).

#![deny(unsafe_code)]

use std::collections::HashSet;

use serde_json::{Value, json};

use crate::agents::personal_chat::{ActivityCardRecord, ResearchTemplateInfo};
use crate::memory_engine::agent_settings::ResearchPrefs;
use crate::memory_engine::extra_apis::{
    format_research_context_markdown, run_research_context_full, run_research_source,
};
use crate::usage::current_unix_ms;

const CORE_INVEDA_DEEP_SOURCES: [&str; 5] = ["news", "markets", "crypto", "edgar", "docs"];

#[derive(Clone, Debug, Default)]
pub struct ChatResearchResult {
    pub prompt_block: String,
    pub visual_cards: Vec<ActivityCardRecord>,
    pub sources_used: Vec<String>,
    pub warnings: Vec<String>,
    pub error_notice: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct WatchmanToolExecution {
    pub tool_results_block: String,
    pub visual_cards: Vec<ActivityCardRecord>,
    pub cleaned_reply: String,
    pub executed: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedResearchToolCall {
    pub tool: String,
    pub query: String,
    pub symbol: Option<String>,
    pub category: Option<String>,
    pub args: Value,
}

/// Converts a configured window token (`4h`, `12h`, `24h`, `7d`, `14d`, `30d`, `90d`) to whole days.
pub fn window_to_days(window: &str) -> u32 {
    match window.trim().to_ascii_lowercase().as_str() {
        "4h" | "12h" | "24h" => 1,
        "7d" => 7,
        "14d" => 14,
        "30d" => 30,
        "90d" => 90,
        other => other
            .trim_end_matches('d')
            .parse::<u32>()
            .unwrap_or(1)
            .max(1),
    }
}

/// True when `prompt` expresses a live-data, news, markets, crypto, EDGAR, docs, or web lookup
/// intent (1:1 Rust port of `personalTools.ts::RESEARCH_RE`).
pub fn matches_live_research_intent(prompt: &str) -> bool {
    let raw = prompt.trim();
    if raw.is_empty() {
        return false;
    }
    let low = raw.to_ascii_lowercase();

    // Exact phrase/keyword triggers matching RESEARCH_RE
    const PHRASES: &[&str] = &[
        "deep research",
        "research ",
        "reserch",
        "investigate",
        "latest news",
        "latest updates",
        "latest update",
        "latest developments",
        "latest version",
        "latest release",
        "latest price",
        "breaking news",
        "headlines",
        "news today",
        "what's new",
        "what is new",
        "what's happening",
        "what is happening",
        "what's trending",
        "what is trending",
        "what's the price",
        "what is the price",
        "what's the latest",
        "what is the latest",
        "look up ",
        "search the web",
        "search online",
        "search for ",
        "bitcoin",
        "ethereum",
        "solana",
        "cryptocurrency",
        "cryptocurrencies",
        "funding rate",
        "open interest",
        "fear and greed",
        "stock price",
        "share price",
        "stock quote",
        "market cap",
        "earnings report",
        "earnings call",
        "earnings date",
        "earnings results",
        "sec filing",
        "edgar",
        "fomc",
        "cpi data",
        "cpi report",
        "cpi inflation",
        "interest rate",
        "s&p 500",
        "sp500",
        "nasdaq",
        "dow jones",
        "russell 2000",
        "10y yield",
        "treasury yield",
        "nifty",
        "sensex",
        "bank nifty",
        "shanghai composite",
        "shenzhen",
        "hang seng",
        "nikkei",
        "kospi",
        "ftse",
        "cac 40",
        "euro stoxx",
        "asx 200",
        "ibovespa",
        "bovespa",
        "reliance",
        "wipro",
        "infosys",
        "hdfc",
        "icici",
        "tata motors",
        "tata steel",
        "nvidia",
        "gold price",
        "silver price",
        "oil price",
        "crude oil",
        "brent",
        "natural gas",
        "copper price",
        "forex",
        "usd/inr",
        "usdinr",
        "rupee",
        "exchange rate",
        "official docs",
        "official doc",
        "release notes",
        "changelog",
        "current price",
        "current version",
        "current release",
        "current ceo",
        "current score",
        "weather",
        "forecast",
        "temperature",
        "market update",
        "market summary",
        "market overview",
        "global markets",
    ];
    if PHRASES.iter().any(|p| low.contains(p)) {
        return true;
    }

    // Word-boundary token triggers (tickers, SEC forms, indices)
    const EXACT_WORDS: &[&str] = &[
        "research", "btc", "eth", "sol", "crypto", "defi", "vix", "dax", "nse", "bse", "tcs",
        "nvda", "aapl", "tsla", "msft", "googl", "amzn", "10-k", "10k", "10-q", "10q", "8-k",
        "8k", "news",
    ];
    for tok in low.split(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '-' | '.' | '^')) {
        if tok.is_empty() {
            continue;
        }
        if EXACT_WORDS.contains(&tok) {
            return true;
        }
        // Index tickers like ^GSPC, ^NSEI
        if tok.starts_with('^') && tok.len() >= 3 && tok.len() <= 11 {
            return true;
        }
        // Exchange-suffixed symbols like RELIANCE.NS, 0700.HK, SAP.DE
        if let Some((stem, ext)) = tok.rsplit_once('.')
            && stem.len() >= 2
            && stem.len() <= 12
            && matches!(
                ext,
                "ns" | "bo" | "hk" | "l" | "de" | "t" | "pa" | "to" | "ax" | "ss" | "sz"
            )
        {
            return true;
        }
    }
    false
}

fn is_broad_finance_query(prompt: &str) -> bool {
    let low = prompt.to_ascii_lowercase();
    const BROAD: &[&str] = &[
        "finance",
        "financial",
        "markets",
        "market update",
        "market summary",
        "market overview",
        "market today",
        "market news",
        "global markets",
        "macro",
        "economy",
        "crypto market",
        "how are markets",
    ];
    BROAD.iter().any(|p| low.contains(p))
}

fn str_of(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(Value::as_str) {
            let t = s.trim();
            if !t.is_empty() {
                return t.to_string();
            }
        }
    }
    String::new()
}

fn num_of(v: &Value, keys: &[&str]) -> Option<f64> {
    for k in keys {
        if let Some(val) = v.get(*k) {
            if let Some(n) = val.as_f64() {
                return Some(n);
            }
            if let Some(s) = val.as_str() {
                let clean: String = s
                    .chars()
                    .filter(|c| c.is_ascii_digit() || matches!(c, '.' | '-' | '+'))
                    .collect();
                if let Ok(n) = clean.parse::<f64>() {
                    return Some(n);
                }
            }
        }
    }
    None
}

fn collect_rows_from_value(v: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    for key in ["rows", "items", "results"] {
        if let Some(arr) = v.get(key).and_then(Value::as_array) {
            out.extend(arr.iter().cloned());
        }
    }
    if let Some(secs) = v.get("sections") {
        if let Some(arr) = secs.as_array() {
            for sec in arr {
                for key in ["rows", "items"] {
                    if let Some(rows) = sec.get(key).and_then(Value::as_array) {
                        out.extend(rows.iter().cloned());
                    }
                }
            }
        } else if let Some(obj) = secs.as_object() {
            for sec_val in obj.values() {
                if let Some(rows) = sec_val.as_array() {
                    out.extend(rows.iter().cloned());
                } else {
                    for key in ["rows", "items"] {
                        if let Some(rows) = sec_val.get(key).and_then(Value::as_array) {
                            out.extend(rows.iter().cloned());
                        }
                    }
                }
            }
        }
    }
    out
}

/// Builds inline visual `ActivityCardRecord`s (Market Radar Charts, News feed, Docs/Filings,
/// Weather) from raw Inveda `/memory/research/context` and `/memory/research` JSON responses.
pub fn build_visual_cards_from_research(
    query: &str,
    values: &[Value],
) -> Vec<ActivityCardRecord> {
    let now_s = current_unix_ms() / 1000;
    let mut charts: Vec<Value> = Vec::new();
    let mut news: Vec<Value> = Vec::new();
    let mut docs: Vec<Value> = Vec::new();
    let mut weather_val: Option<Value> = None;
    let mut seen_symbols: HashSet<String> = HashSet::new();
    let mut seen_titles: HashSet<String> = HashSet::new();

    let norm_chart_key = |sym: &str| -> String {
        let u = sym.trim().to_ascii_uppercase();
        u.strip_suffix("-USD")
            .or_else(|| u.strip_suffix("USDT"))
            .or_else(|| u.strip_suffix("/USD"))
            .unwrap_or(&u)
            .to_string()
    };

    for val in values {
        if weather_val.is_none()
            && let Some(w) = val.get("weather").filter(|x| x.is_object())
        {
            weather_val = Some(w.clone());
        }
        if let Some(arr) = val
            .get("charts")
            .or_else(|| val.get("markets"))
            .and_then(Value::as_array)
        {
            for item in arr {
                let sym = str_of(item, &["symbol", "ticker"]);
                if !sym.is_empty()
                    && num_of(item, &["price", "last", "close"]).is_some_and(|p| p > 0.0)
                    && seen_symbols.insert(norm_chart_key(&sym))
                {
                    charts.push(item.clone());
                }
            }
        }

        for row in collect_rows_from_value(val) {
            let src = str_of(&row, &["source", "category", "kind"]).to_ascii_lowercase();
            let title = str_of(&row, &["title", "headline", "name"]);
            let url = str_of(&row, &["url", "link"]);
            let summary = str_of(&row, &["summary", "text", "snippet"]);
            let date = str_of(&row, &["date", "published", "timestamp"]);
            let metrics = row.get("metrics").unwrap_or(&row);

            // 1. Structured market/crypto quote -> radar chart entry (deduplicated by base ticker so BTC-USD and BTC don't duplicate)
            let sym = str_of(metrics, &["symbol", "ticker"]);
            let price = num_of(metrics, &["price", "last", "close"]);
            if !sym.is_empty() && price.is_some_and(|p| p > 0.0) {
                let sym_u = sym.to_ascii_uppercase();
                if seen_symbols.insert(norm_chart_key(&sym_u)) {
                    let change_pct = num_of(metrics, &["change_pct", "changePct", "pct_change"])
                        .unwrap_or(0.0);
                    let asset_class = if src.contains("crypto")
                        || sym_u.ends_with("-USD")
                        || matches!(sym_u.as_str(), "BTC" | "ETH" | "SOL" | "XRP" | "DOGE" | "ADA" | "BNB" | "AVAX")
                    {
                        "crypto"
                    } else {
                        "equity"
                    };
                    let mut entry = json!({
                        "symbol": sym_u,
                        "name": if title.is_empty() { sym_u.clone() } else { title.clone() },
                        "price": price.unwrap_or(0.0),
                        "change_pct": change_pct,
                        "asset_class": asset_class,
                    });
                    if let Some(closes) = metrics.get("closes").and_then(Value::as_array) {
                        entry["closes"] = Value::Array(closes.clone());
                    }
                    charts.push(entry);
                }
                continue;
            }

            if title.is_empty() {
                continue;
            }
            let dedup_key = title.to_ascii_lowercase();
            if !seen_titles.insert(dedup_key) {
                continue;
            }

            // 2. SEC EDGAR filings or Official Docs -> docs card
            if src.contains("edgar")
                || src.contains("sec")
                || src.contains("docs")
                || title.contains("10-K")
                || title.contains("10-Q")
                || title.contains("8-K")
            {
                if docs.len() < 8 {
                    let doc_type = if src.contains("edgar") || src.contains("sec") {
                        "SEC"
                    } else {
                        "DOC"
                    };
                    docs.push(json!({
                        "doc_type": doc_type,
                        "title": title,
                        "source": if src.is_empty() { "Docs".to_string() } else { src },
                        "date": if date.is_empty() { "Recent".to_string() } else { date },
                        "url": url,
                    }));
                }
                continue;
            }

            // 3. News / community headlines -> news card
            if (src.contains("news")
                || src.contains("reddit")
                || src.contains("hackernews")
                || src.contains("x")
                || src.contains("web")
                || src.contains("polymarket"))
                && news.len() < 8
            {
                news.push(json!({
                    "title": title,
                    "source": if src.is_empty() { "Research".to_string() } else { src },
                    "category": "Research",
                    "summary": summary.chars().take(240).collect::<String>(),
                    "time_label": if date.is_empty() { "Recent".to_string() } else { date },
                    "url": url,
                }));
            }
        }
    }

    let mut meta = serde_json::Map::new();
    if !charts.is_empty() {
        meta.insert("charts".into(), Value::Array(charts));
    }
    if !news.is_empty() {
        meta.insert("news".into(), Value::Array(news));
    }
    if !docs.is_empty() {
        meta.insert("docs".into(), Value::Array(docs));
    }
    if let Some(w) = weather_val {
        meta.insert("weather".into(), w);
    }

    if meta.is_empty() {
        return Vec::new();
    }

    let short_q: String = query.trim().chars().take(56).collect();
    vec![ActivityCardRecord {
        id: format!("research-vis-{now_s}"),
        kind: "trend".into(),
        connector: "research".into(),
        status: "open".into(),
        title: format!("Live Research · {short_q}"),
        body: String::new(),
        summary: Some("Structured live findings from Inveda & enabled research sources.".into()),
        recipient: None,
        contact_key: None,
        timestamp: Some("now".into()),
        created_at_unix: now_s,
        card_id: None,
        payload_sha256: None,
        action_id: None,
        undo_until_unix: None,
        url: None,
        meta: Value::Object(meta),
    }]
}

/// Computes the exact list of sources for a Chat Research turn.
/// When `prefs.depth == "deep"`, forces all 5 core Inveda sources (`news`, `markets`, `crypto`,
/// `edgar`, `docs`) ON alongside the user's enabled sources!
pub fn active_research_sources(prefs: &ResearchPrefs) -> Vec<String> {
    let mut list: Vec<String> = prefs
        .enabled_sources
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if prefs.depth.eq_ignore_ascii_case("deep") {
        for core in CORE_INVEDA_DEEP_SOURCES {
            if !list.iter().any(|s| s == core) {
                list.push(core.to_string());
            }
        }
    }
    if list.is_empty() {
        list.push("web".into());
        list.push("news".into());
    }
    list
}

/// Full multi-stage Chat Research pipeline (`Remembering…` -> `Planning research…` ->
/// `Searching Inveda & sources…` -> `Synthesizing findings…`), honoring user's `prefs.window`,
/// `prefs.news_category`, `prefs.depth`, and `prefs.enabled_sources`.
pub fn run_chat_research_pipeline<F: FnMut(&str)>(
    prompt: &str,
    prefs: &ResearchPrefs,
    mut on_progress: F,
) -> ChatResearchResult {
    let clean_q: String = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
    let q_short: String = clean_q.chars().take(240).collect();
    if q_short.is_empty() {
        return ChatResearchResult::default();
    }

    on_progress("Remembering…");
    let window = if prefs.window.trim().is_empty() {
        "24h"
    } else {
        prefs.window.trim()
    };
    let days = window_to_days(window);
    let news_cat = (!prefs.news_category.trim().is_empty()
        && !prefs.news_category.eq_ignore_ascii_case("auto"))
    .then_some(prefs.news_category.as_str());
    let (limit, budget_ms, max_sources) = match prefs.depth.as_str() {
        "quick" => (5usize, 7_000u64, 4usize),
        "deep" => (10usize, 14_000u64, 12usize),
        _ => (7usize, 10_000u64, 7usize),
    };

    on_progress("Planning research…");
    let sources = active_research_sources(prefs);
    let run_sources: Vec<String> = sources.into_iter().take(max_sources).collect();

    on_progress("Searching Inveda & sources…");
    let mut raw_values: Vec<Value> = Vec::new();
    let mut md_sections: Vec<String> = Vec::new();
    let mut sources_used: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    // 1. Primary Inveda context bundle (`/memory/research/context`) with user's configured window & news_category
    match run_research_context_full(
        &q_short,
        Some("auto"),
        None,
        window,
        news_cat,
        None,
        Some(limit),
        Some(budget_ms),
    ) {
        Ok(ctx_val) => {
            if let Some(arr) = ctx_val.get("sources_used").and_then(Value::as_array) {
                for s in arr.iter().filter_map(Value::as_str) {
                    if !sources_used.iter().any(|x| x == s) {
                        sources_used.push(s.to_string());
                    }
                }
            }
            if let Some(arr) = ctx_val.get("warnings").and_then(Value::as_array) {
                for w in arr.iter().filter_map(Value::as_str) {
                    warnings.push(w.to_string());
                }
            }
            let md = format_research_context_markdown(&ctx_val);
            if !md.is_empty() && !md.starts_with("No live research findings") {
                md_sections.push(format!("## Live Context ({window})\n{md}"));
            }
            raw_values.push(ctx_val);
        }
        Err(err) => {
            warnings.push(format!("inveda context: {err}"));
        }
    }

    // 2. Parallel per-source `/memory/research` across enabled sources (bounded concurrency)
    let handles: Vec<_> = run_sources
        .into_iter()
        .map(|src| {
            let q = q_short.clone();
            let win = window.to_string();
            let nc = news_cat.map(String::from);
            std::thread::spawn(move || {
                let res = run_research_source(
                    &src,
                    &q,
                    limit,
                    Some(days),
                    Some(&win),
                    if src == "news" { nc.as_deref() } else { None },
                );
                (src, res)
            })
        })
        .collect();

    for h in handles {
        let Ok((src, res)) = h.join() else {
            continue;
        };
        match res {
            Ok(val) => {
                let rows = collect_rows_from_value(&val);
                if !rows.is_empty() {
                    if !sources_used.iter().any(|x| x == &src) {
                        sources_used.push(src.clone());
                    }
                    let md = format_research_context_markdown(&val);
                    if !md.is_empty() && !md.starts_with("No live research findings") {
                        md_sections.push(format!("## Source: {src}\n{md}"));
                    }
                    raw_values.push(val);
                } else if let Some(note) = val.get("note").and_then(Value::as_str)
                    && !note.trim().is_empty()
                {
                    warnings.push(format!("{src}: {}", note.trim()));
                }
            }
            Err(err) => {
                warnings.push(format!("{src}: {err}"));
            }
        }
    }

    on_progress("Synthesizing findings…");
    let visual_cards = build_visual_cards_from_research(&q_short, &raw_values);

    let mut final_parts = md_sections;
    if !sources_used.is_empty() {
        final_parts.push(format!("**Sources searched ({window}):** {}", sources_used.join(", ")));
    }
    if !warnings.is_empty() {
        let warn_block = warnings
            .iter()
            .take(6)
            .map(|w| format!("- {w}"))
            .collect::<Vec<_>>()
            .join("\n");
        final_parts.push(format!("**Skipped / warnings:**\n{warn_block}"));
    }

    let error_notice = if raw_values.is_empty() && !warnings.is_empty() {
        Some(warnings.join("; "))
    } else {
        None
    };

    let prompt_block: String = final_parts.join("\n\n").chars().take(6_000).collect();

    ChatResearchResult {
        prompt_block,
        visual_cards,
        sources_used,
        warnings,
        error_notice,
    }
}

/// Auto-detects live-data / markets / crypto / EDGAR / news / docs prompts even when the Chat
/// Research toggle is OFF, fetches live Inveda data (with `/memory/research` `source: "auto"`
/// fallback), and returns formatted `<watchman_live_personal_data>` + inline visual cards.
pub fn auto_detect_and_fetch_live_inveda(
    prompt: &str,
    user_dna_symbols: &[String],
    prefs: &ResearchPrefs,
) -> Option<ChatResearchResult> {
    if !matches_live_research_intent(prompt) {
        return None;
    }
    let clean_q: String = prompt
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(220)
        .collect();
    if clean_q.is_empty() {
        return None;
    }
    let window = if prefs.window.trim().is_empty() {
        "24h"
    } else {
        prefs.window.trim()
    };
    let news_cat = (!prefs.news_category.trim().is_empty()
        && !prefs.news_category.eq_ignore_ascii_case("auto"))
    .then_some(prefs.news_category.as_str());

    let mut raw_values: Vec<Value> = Vec::new();
    let mut md_parts: Vec<String> = Vec::new();
    let mut sources_used: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    // Broad finance query + DNA asset symbols -> fetch user's primary DNA asset AND global macro in parallel
    let primary_dna = if is_broad_finance_query(&clean_q) {
        user_dna_symbols.iter().find(|s| {
            let t = s.trim();
            t.len() >= 2
                && t.len() <= 14
                && t.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '^' | '.' | '=' | '_' | '-'))
        })
    } else {
        None
    };

    if let Some(sym) = primary_dna {
        let sym_u = sym.trim().to_ascii_uppercase();
        let is_crypto = matches!(sym_u.as_str(), "BTC" | "ETH" | "SOL" | "BNB" | "XRP" | "DOGE")
            || sym_u.ends_with("-USD");
        let yahoo_sym = if is_crypto && !sym_u.ends_with("-USD") {
            format!("{sym_u}-USD")
        } else {
            sym_u
        };
        let win_owned = window.to_string();
        let cat_asset = if is_crypto { "crypto" } else { "equity" };
        let t_asset = std::thread::spawn(move || {
            run_research_context_full(
                &yahoo_sym,
                Some(cat_asset),
                Some(&yahoo_sym),
                &win_owned,
                None,
                None,
                Some(4),
                Some(6_000),
            )
        });
        let win_macro = window.to_string();
        let t_macro = std::thread::spawn(move || {
            run_research_context_full(
                "S&P 500 gold oil global markets indices forex",
                Some("macro"),
                None,
                &win_macro,
                None,
                None,
                Some(6),
                Some(6_000),
            )
        });
        for v in [t_asset.join().ok(), t_macro.join().ok()].into_iter().flatten().flatten() {
            let md = format_research_context_markdown(&v);
            if !md.is_empty() && !md.starts_with("No live research findings") {
                md_parts.push(md);
            }
            raw_values.push(v);
        }
    } else {
        match run_research_context_full(
            &clean_q,
            Some("auto"),
            None,
            window,
            news_cat,
            None,
            Some(6),
            Some(8_000),
        ) {
            Ok(v) => {
                if !collect_rows_from_value(&v).is_empty()
                    || v.get("summary")
                        .or_else(|| v.get("context"))
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty())
                {
                    let md = format_research_context_markdown(&v);
                    if !md.is_empty() && !md.starts_with("No live research findings") {
                        md_parts.push(md);
                    }
                    raw_values.push(v);
                }
            }
            Err(e) => warnings.push(e),
        }
    }

    // Fallback to `/memory/research` `source: "auto"` if context returned no rows
    if raw_values.is_empty() {
        match run_research_source("auto", &clean_q, 8, Some(30), None, None) {
            Ok(v) if !collect_rows_from_value(&v).is_empty() => {
                let md = format_research_context_markdown(&v);
                if !md.is_empty() && !md.starts_with("No live research findings") {
                    md_parts.push(md);
                }
                sources_used.push("auto".into());
                raw_values.push(v);
            }
            Ok(_) => {}
            Err(e) => warnings.push(e),
        }
    }

    if md_parts.is_empty() && raw_values.is_empty() {
        return None;
    }

    let visual_cards = build_visual_cards_from_research(&clean_q, &raw_values);
    let body: String = md_parts.join("\n\n").chars().take(4_500).collect();
    let prompt_block = format!(
        "<watchman_live_personal_data>\nLive Inveda Research Data (auto-fetched for this turn — cite URLs and synthesize directly in plain language):\n{body}\n</watchman_live_personal_data>"
    );

    Some(ChatResearchResult {
        prompt_block,
        visual_cards,
        sources_used,
        warnings,
        error_notice: None,
    })
}

/// Extracts `r/<subreddit>` references and `https?://...` URLs from a user Chat message
/// so Personal Research Template learns new chat signals automatically.
pub fn extract_chat_research_signals(message: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw_tok in message.split_whitespace() {
        let tok = raw_tok.trim_matches(|c: char| {
            matches!(c, '(' | ')' | '[' | ']' | '<' | '>' | '"' | '\'' | ',' | ';' | '!' | '?')
        });
        let tok = tok.trim_end_matches('.');
        if tok.starts_with("https://") || tok.starts_with("http://") {
            let key = tok.to_ascii_lowercase();
            if tok.len() >= 12 && seen.insert(key) {
                out.push(tok.to_string());
            }
        } else if (tok.starts_with("r/") || tok.starts_with("/r/")) && tok.len() >= 4 {
            let cleaned = tok.trim_start_matches('/');
            let sub = &cleaned[2..];
            if !sub.is_empty()
                && sub
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_')
            {
                let sig = format!("r/{sub}");
                if seen.insert(sig.to_ascii_lowercase()) {
                    out.push(sig);
                }
            }
        }
    }
    out
}

/// Formats `research_template` items with non-empty `last_finding` into a
/// `<watchman_live_personal_data>` block for Chat prompt injection.
pub fn format_research_template_context(tpl: &ResearchTemplateInfo) -> Option<String> {
    let lines: Vec<String> = tpl
        .items
        .iter()
        .filter_map(|item| {
            let finding = item.last_finding.as_deref()?.trim();
            if finding.is_empty() {
                return None;
            }
            let short: String = finding.chars().take(360).collect();
            let url_part = item
                .last_finding_url
                .as_deref()
                .map(str::trim)
                .filter(|u| !u.is_empty())
                .map(|u| format!(" ({u})"))
                .unwrap_or_default();
            Some(format!("- {}: {short}{url_part}", item.topic.trim()))
        })
        .take(12)
        .collect();
    if lines.is_empty() {
        return None;
    }
    Some(format!(
        "<watchman_live_personal_data>\nLive Research Radar summaries for the owner's tracked interests (use naturally when relevant):\n{}\n</watchman_live_personal_data>",
        lines.join("\n")
    ))
}

/// Parses model-emitted ```` ```watchman_tool ```` (`market_quote`, `search_news`, `web_search`)
/// and ```` ```watchman ```` (`deep_research`) blocks without discarding other ```` ```watchman ```` lines.
pub fn parse_watchman_research_tool_blocks(
    reply_markdown: &str,
) -> (Vec<ParsedResearchToolCall>, String) {
    let mut calls: Vec<ParsedResearchToolCall> = Vec::new();
    let mut out = String::with_capacity(reply_markdown.len());
    let mut rest = reply_markdown;

    while let Some(open_idx) = rest.find("```") {
        let after_ticks = &rest[open_idx + 3..];
        let line_end = after_ticks.find('\n');
        let tag = match line_end {
            Some(nl) => after_ticks[..nl].trim(),
            None => after_ticks.trim(),
        };

        let is_tool_fence = tag.eq_ignore_ascii_case("watchman_tool");
        let is_watchman_fence = tag.eq_ignore_ascii_case("watchman");

        if (is_tool_fence || is_watchman_fence)
            && let Some(nl) = line_end
        {
            let body_start = open_idx + 3 + nl + 1;
            let tail = &rest[body_start..];
            let (body, remainder) = match tail.find("```") {
                Some(close_rel) => (&tail[..close_rel], &tail[close_rel + 3..]),
                None => (tail, ""),
            };

            let mut kept_lines: Vec<&str> = Vec::new();
            let mut matched_here = false;

            for line in body.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(trimmed)
                    && let Some(obj) = val.as_object()
                {
                    let tool_name = obj
                        .get("tool")
                        .or_else(|| obj.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_ascii_lowercase();
                    let args = obj.get("args").or_else(|| obj.get("arguments")).unwrap_or(&val);

                    // Allow both core research tools AND all extended Uma / Watchman Operator tools.
                    let wants = if is_tool_fence {
                        matches!(
                            tool_name.as_str(),
                            "market_quote"
                                | "search_news"
                                | "web_search"
                                | "email_cleanup"
                                | "sync_inbox"
                                | "draft_reply"
                                | "create_calendar_event"
                                | "calendar_book"
                                | "calendar_free_busy"
                                | "track_interest"
                                | "remove_interest"
                        ) || super::uma_tools::is_uma_extra_tool(&tool_name)
                    } else {
                        matches!(
                            tool_name.as_str(),
                            "deep_research"
                                | "email_cleanup"
                                | "sync_inbox"
                                | "draft_reply"
                                | "create_calendar_event"
                                | "calendar_book"
                                | "calendar_free_busy"
                                | "track_interest"
                                | "remove_interest"
                        ) || super::uma_tools::is_uma_extra_tool(&tool_name)
                    };

                    if wants {
                        let query = str_of(args, &["query", "topic", "q", "symbol", "name", "title", "owner_prompt"]);
                        let symbol = {
                            let s = str_of(args, &["symbol", "ticker"]);
                            (!s.is_empty()).then_some(s)
                        };
                        let category = {
                            let c = str_of(args, &["category"]);
                            (!c.is_empty()).then_some(c)
                        };
                        // Treat extended Uma/Watchman Operator tools as executable action tools too.
                        let is_action = matches!(
                            tool_name.as_str(),
                            "email_cleanup"
                                | "sync_inbox"
                                | "draft_reply"
                                | "create_calendar_event"
                                | "calendar_book"
                                | "calendar_free_busy"
                                | "track_interest"
                                | "remove_interest"
                        ) || super::uma_tools::is_uma_extra_tool(&tool_name);
                        if is_action || !query.is_empty() || symbol.is_some() {
                            calls.push(ParsedResearchToolCall {
                                tool: tool_name,
                                query: if query.is_empty() {
                                    symbol.clone().unwrap_or_default()
                                } else {
                                    query
                                },
                                symbol,
                                category,
                                args: args.clone(),
                            });
                            matched_here = true;
                            continue;
                        }
                    }
                }
                kept_lines.push(line);
            }

            out.push_str(&rest[..open_idx]);
            if !matched_here {
                // Keep original fence untouched if nothing in it was a research tool
                let consumed_len = rest.len() - remainder.len();
                out.push_str(&rest[open_idx..consumed_len]);
            } else if !kept_lines.is_empty() {
                // Preserve non-research lines (e.g. `save_dna_field` inside ```watchman)
                out.push_str(&format!("```{tag}\n{}\n```", kept_lines.join("\n")));
            }
            rest = remainder;
            continue;
        }

        let advance = open_idx + 3 + line_end.map(|nl| nl + 1).unwrap_or(after_ticks.len());
        out.push_str(&rest[..advance]);
        rest = &rest[advance..];
    }
    out.push_str(rest);
    (calls, out.trim().to_string())
}

/// Detects and executes model-emitted ```` ```watchman_tool ```` (`market_quote`, `search_news`,
/// `web_search`) or ```` ```watchman ```` (`deep_research`) blocks via Inveda endpoints, returning
/// formatted `<watchman_tool_results>` + inline visual cards for a follow-up completion turn.
pub fn extract_and_run_watchman_tools(
    reply_markdown: &str,
    prefs: &ResearchPrefs,
) -> Option<WatchmanToolExecution> {
    let (calls, cleaned_reply) = parse_watchman_research_tool_blocks(reply_markdown);
    if calls.is_empty() {
        return None;
    }

    let window = if prefs.window.trim().is_empty() {
        "24h"
    } else {
        prefs.window.trim()
    };
    let days = window_to_days(window);
    let news_cat = (!prefs.news_category.trim().is_empty()
        && !prefs.news_category.eq_ignore_ascii_case("auto"))
    .then_some(prefs.news_category.as_str());

    let mut sections: Vec<String> = Vec::new();
    let mut raw_values: Vec<Value> = Vec::new();
    let mut extra_cards: Vec<ActivityCardRecord> = Vec::new();
    let mut executed: Vec<String> = Vec::new();

    for call in calls.into_iter().take(4) {
        match call.tool.as_str() {
            "market_quote" => {
                let cat = call.category.as_deref().unwrap_or("auto");
                match run_research_context_full(
                    &call.query,
                    Some(cat),
                    call.symbol.as_deref(),
                    window,
                    None,
                    None,
                    Some(6),
                    Some(8_000),
                ) {
                    Ok(v) => {
                        let md = format_research_context_markdown(&v);
                        sections.push(format!("### market_quote ({})\n{md}", call.query));
                        raw_values.push(v);
                        executed.push(format!("market_quote:{}", call.query));
                    }
                    Err(e) => {
                        sections.push(format!("### market_quote ({})\nError: {e}", call.query));
                    }
                }
            }
            "search_news" => {
                match run_research_source("news", &call.query, 8, Some(days), Some(window), news_cat)
                {
                    Ok(v) => {
                        let md = format_research_context_markdown(&v);
                        sections.push(format!("### search_news ({})\n{md}", call.query));
                        raw_values.push(v);
                        executed.push(format!("search_news:{}", call.query));
                    }
                    Err(e) => {
                        sections.push(format!("### search_news ({})\nError: {e}", call.query));
                    }
                }
            }
            "web_search" => {
                match run_research_source("web", &call.query, 8, Some(days), Some(window), None) {
                    Ok(v) => {
                        let md = format_research_context_markdown(&v);
                        sections.push(format!("### web_search ({})\n{md}", call.query));
                        raw_values.push(v);
                        executed.push(format!("web_search:{}", call.query));
                    }
                    Err(e) => {
                        sections.push(format!("### web_search ({})\nError: {e}", call.query));
                    }
                }
            }
            "deep_research" => {
                let mut deep_prefs = prefs.clone();
                deep_prefs.depth = "deep".into();
                let res = run_chat_research_pipeline(&call.query, &deep_prefs, |_| {});
                if !res.prompt_block.is_empty() {
                    sections.push(format!(
                        "### deep_research ({})\n{}",
                        call.query, res.prompt_block
                    ));
                }
                executed.push(format!("deep_research:{}", call.query));
                extra_cards.extend(res.visual_cards);
            }
            "email_cleanup" => {
                match crate::run_personal_email_cleanup(call.args.clone()) {
                    Ok(v) => {
                        sections.push(format!("### email_cleanup\n{v}"));
                        executed.push("email_cleanup".into());
                    }
                    Err(e) => sections.push(format!("### email_cleanup\nError: {e}")),
                }
            }
            "sync_inbox" => {
                match crate::trigger_personal_watch_collect() {
                    Ok(msg) => {
                        sections.push(format!("### sync_inbox\n{msg}"));
                        executed.push("sync_inbox".into());
                    }
                    Err(e) => sections.push(format!("### sync_inbox\nError: {e}")),
                }
            }
            "draft_reply" => {
                let platform = call
                    .args
                    .get("platform")
                    .and_then(Value::as_str)
                    .unwrap_or("email");
                let prompt = call
                    .args
                    .get("owner_prompt")
                    .or_else(|| call.args.get("draft_text"))
                    .and_then(Value::as_str)
                    .unwrap_or(&call.query);
                match crate::draft_personal_social_post(platform, prompt) {
                    Ok(draft) => {
                        sections.push(format!("### draft_reply ({platform})\n{draft}"));
                        executed.push(format!("draft_reply:{platform}"));
                    }
                    Err(e) => sections.push(format!("### draft_reply ({platform})\nError: {e}")),
                }
            }
            "create_calendar_event" | "calendar_book" => {
                match crate::book_personal_calendar_event(call.args.clone()) {
                    Ok(v) => {
                        sections.push(format!("### calendar_book\n{v}"));
                        executed.push("calendar_book".into());
                    }
                    Err(e) => sections.push(format!("### calendar_book\nError: {e}")),
                }
            }
            "calendar_free_busy" => {
                match crate::query_personal_calendar_free_busy(call.args.clone()) {
                    Ok(v) => {
                        sections.push(format!("### calendar_free_busy\n{v}"));
                        executed.push("calendar_free_busy".into());
                    }
                    Err(e) => sections.push(format!("### calendar_free_busy\nError: {e}")),
                }
            }
            "track_interest" => {
                let name = str_of(&call.args, &["name", "topic", "query"]);
                let id_raw = str_of(&call.args, &["id"]);
                let id = if id_raw.is_empty() {
                    format!(
                        "interest:{}",
                        name.to_ascii_lowercase()
                            .chars()
                            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                            .collect::<String>()
                            .trim_matches('-')
                    )
                } else {
                    id_raw
                };
                if !name.is_empty() {
                    let body = json!({
                        "id": id,
                        "kind": call.args.get("kind").and_then(Value::as_str).unwrap_or("topic"),
                        "symbol": call.args.get("symbol").and_then(Value::as_str).unwrap_or(""),
                        "name": name,
                        "status": call.args.get("status").and_then(Value::as_str).unwrap_or("watching"),
                        "source": "assistant_chat",
                    });
                    let client = crate::client_with_timeout(6_000);
                    let tok = crate::read_owner_token();
                    match crate::put_json(
                        &client,
                        &crate::engine_api::dna::entry("dna_interests_holdings", &id, false),
                        body,
                        tok.as_deref(),
                    ) {
                        Ok(_) => {
                            sections.push(format!("### track_interest\nTracked '{name}' ({id})."));
                            executed.push(format!("track_interest:{name}"));
                        }
                        Err(e) => sections.push(format!("### track_interest\nError: {e}")),
                    }
                }
            }
            "remove_interest" => {
                let raw = str_of(&call.args, &["id", "name"]);
                if !raw.is_empty() {
                    let id = if raw.starts_with("interest:") {
                        raw
                    } else {
                        format!(
                            "interest:{}",
                            raw.to_ascii_lowercase()
                                .chars()
                                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                                .collect::<String>()
                                .trim_matches('-')
                        )
                    };
                    let client = crate::client_with_timeout(6_000);
                    let tok = crate::read_owner_token();
                    match crate::delete_json(
                        &client,
                        &crate::engine_api::dna::entry("dna_interests_holdings", &id, false),
                        tok.as_deref(),
                    ) {
                        Ok(_) => {
                            sections.push(format!("### remove_interest\nRemoved interest '{id}'."));
                            executed.push(format!("remove_interest:{id}"));
                        }
                        Err(e) => sections.push(format!("### remove_interest\nError: {e}")),
                    }
                }
            }
            // Execute extended Uma / Watchman Operator tools (`watchman_operator`, `outreach_*`,
            // `inbrowse_*`, `coding_*`, `notes_*`, `worktrees_*`, `folders_*`, `computer_use`).
            other if super::uma_tools::is_uma_extra_tool(other) => {
                match super::uma_tools::execute_uma_extra_tool(other, &call.query, &call.args) {
                    Ok(md) => {
                        sections.push(md);
                        executed.push(format!("{other}:{}", call.query));
                    }
                    Err(e) => sections.push(format!("### {other}\nError: {e}")),
                }
            }
            _ => {}
        }
    }

    let first_q = executed
        .first()
        .and_then(|s| s.split_once(':').map(|(_, q)| q))
        .unwrap_or("Live research");
    let mut visual_cards = build_visual_cards_from_research(first_q, &raw_values);
    visual_cards.extend(extra_cards);
    let tool_results_block = format!(
        "<watchman_tool_results>\n{}\n</watchman_tool_results>",
        sections.join("\n\n")
    );

    Some(WatchmanToolExecution {
        tool_results_block,
        visual_cards,
        cleaned_reply,
        executed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::orchestrator::ProvenResearchResult;
    use crate::agents::personal_chat::{
        ResearchTemplateEntry, extract_docs_from_card, extract_news_from_card,
        extract_radar_charts_from_card,
    };

    #[test]
    fn detects_live_research_intent_accurately() {
        assert!(matches_live_research_intent("What is the latest BTC price today?"));
        assert!(matches_live_research_intent("Check RELIANCE.NS stock quote"));
        assert!(matches_live_research_intent("Any new NVDA 10-Q SEC filings?"));
        assert!(matches_live_research_intent("What are the official docs for tokio?"));
        assert!(matches_live_research_intent("Latest news on FOMC interest rates"));
        assert!(!matches_live_research_intent("Refactor this Rust enum to add Display"));
        assert!(!matches_live_research_intent("Hello, how are you doing?"));
    }

    #[test]
    fn formats_structured_research_context_markdown_without_raw_json() {
        let sample = json!({
            "summary": "NVDA rose 2.4% on strong data center guidance.",
            "sections": [
                {
                    "title": "Markets",
                    "rows": [
                        {
                            "source": "markets",
                            "title": "NVIDIA Corp (NVDA)",
                            "url": "https://finance.yahoo.com/quote/NVDA",
                            "date": "2026-12-22",
                            "summary": "$148.20 (+2.4%)"
                        }
                    ]
                }
            ],
            "sources_used": ["markets", "news"],
            "warnings": ["x: connector not configured"],
            "note": "Window limited to 24h."
        });
        let md = format_research_context_markdown(&sample);
        assert!(md.contains("NVDA rose 2.4%"));
        assert!(md.contains("### Markets"));
        assert!(md.contains("[NVIDIA Corp (NVDA)](https://finance.yahoo.com/quote/NVDA)"));
        assert!(md.contains("**Sources used:** markets, news"));
        assert!(md.contains("x: connector not configured"));
        assert!(!md.contains("\"sources_used\""));
    }

    #[test]
    fn extracts_chat_research_signals_and_template_context() {
        let sigs = extract_chat_research_signals(
            "Check r/rust and r/LocalLLaMA plus https://blog.rust-lang.org/2026/release.html!",
        );
        assert_eq!(
            sigs,
            vec![
                "r/rust",
                "r/LocalLLaMA",
                "https://blog.rust-lang.org/2026/release.html"
            ]
        );

        let tpl = ResearchTemplateInfo {
            interval_hours: 4,
            last_run_unix: Some(1_798_000_000),
            chat_signals: sigs,
            items: vec![ResearchTemplateEntry {
                id: "1".into(),
                topic: "Rust GPU UI".into(),
                kind: "topic".into(),
                query: "rust wgpu ui".into(),
                source: "hackernews".into(),
                last_finding: Some("Rune hit 120fps native rendering.".into()),
                last_finding_url: Some("https://news.ycombinator.com/item?id=1".into()),
                last_checked_unix: Some(1_798_000_000),
            }],
        };
        let blk = format_research_template_context(&tpl).expect("template context");
        assert!(blk.contains("<watchman_live_personal_data>"));
        assert!(blk.contains("Rust GPU UI"));
        assert!(blk.contains("Rune hit 120fps"));
    }

    #[test]
    fn parses_watchman_tool_and_deep_research_blocks_preserving_dna_lines() {
        let reply = r#"Let me fetch that for you.
```watchman_tool
{"tool":"market_quote","query":"Bitcoin","symbol":"BTC-USD","category":"crypto"}
{"tool":"search_news","query":"AI agents today"}
```
```watchman
{"tool":"save_dna_field","args":{"field_id":"profile.job","group":"profile","value":"Founder"}}
{"tool":"deep_research","args":{"query":"WebGPU adoption 2026"}}
```"#;
        let (calls, cleaned) = parse_watchman_research_tool_blocks(reply);
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[0].tool, "market_quote");
        assert_eq!(calls[0].symbol.as_deref(), Some("BTC-USD"));
        assert_eq!(calls[1].tool, "search_news");
        assert_eq!(calls[2].tool, "deep_research");
        assert_eq!(calls[2].query, "WebGPU adoption 2026");
        // DNA action inside ```watchman was preserved!
        assert!(cleaned.contains("save_dna_field"));
        assert!(!cleaned.contains("deep_research"));
        assert!(!cleaned.contains("market_quote"));
    }

    #[test]
    fn builds_visual_cards_and_verifies_proven_research_and_deep_sources() {
        let val = json!({
            "rows": [
                {
                    "source": "crypto",
                    "title": "Bitcoin",
                    "metrics": { "symbol": "BTC-USD", "price": 98500.0, "change_pct": 1.8 }
                },
                {
                    "source": "news",
                    "title": "Bitcoin ETF inflows rise",
                    "url": "https://example.com/btc",
                    "summary": "Institutional inflows accelerated.",
                    "date": "2026-12-22"
                },
                {
                    "source": "edgar",
                    "title": "NVDA 10-Q Filing",
                    "url": "https://www.sec.gov/nvda-10q",
                    "date": "2026-12-20"
                }
            ]
        });
        let cards = build_visual_cards_from_research("Bitcoin and NVDA", &[val]);
        assert_eq!(cards.len(), 1);
        assert_eq!(extract_radar_charts_from_card(&cards[0]).len(), 1);
        assert_eq!(extract_news_from_card(&cards[0]).len(), 1);
        assert_eq!(extract_docs_from_card(&cards[0]).len(), 1);

        let deep_prefs = ResearchPrefs {
            depth: "deep".into(),
            ..Default::default()
        };
        let srcs = active_research_sources(&deep_prefs);
        for core in CORE_INVEDA_DEEP_SOURCES {
            assert!(srcs.contains(&core.to_string()), "missing deep source {core}");
        }

        let unproven = ProvenResearchResult {
            markdown: "text".into(),
            findings_count: 1,
            sources_count: 0,
            filed: 0,
            via_proxy: true,
        };
        assert!(!unproven.has_proven_findings());

        let proven = ProvenResearchResult {
            sources_count: 2,
            ..unproven
        };
        assert!(proven.has_proven_findings());
        assert_eq!(window_to_days("4h"), 1);
        assert_eq!(window_to_days("14d"), 14);
        assert_eq!(window_to_days("90d"), 90);
    }
}
