// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! MCP sources (Settings › Plugins › MCP sources): news servers Watchman asks
//! for headlines about the owner's interests, for Incord Mini's chat (the
//! owner, 2026-10-29: "add a news MCP, mcp.trendkia.com, so it gets news about
//! my interests, not every chat but every hour"). Incord Mini has no tools, so
//! Watchman asks on its behalf and hands it the top headlines
//! (`src/features/chat/model/chatPrompt.ts` plainChatTurns).
//!
//! The source list itself lives in the window (`src/features/plugins/model/
//! mcpSources.ts`), which calls `mcp_source_tools` (the page's Test) and
//! `mcp_source_news` (its hourly refresh). Calls go from here, not from the
//! window, because a source need not allow a browser to call it (trendkia
//! sends no CORS headers).
//!
//! The protocol is MCP's streamable HTTP: `initialize` returns a session in the
//! `mcp-session-id` header, then `notifications/initialized`, then the tool
//! calls with that header. An answer is JSON or one server-sent event. News is
//! TrendKia's tools: `list_recent_articles` for its latest English articles
//! (their categories, read from each address, are what the interests are
//! matched to) and `search_articles`, asked once per interest in English; both
//! answer markdown, one `## <title>` per article with `- URL:` and
//! `- Category:` lines, which `parse_articles` reads.

use std::collections::HashSet;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

const HTTP_TIMEOUT: Duration = Duration::from_secs(20);
/// The most interests asked about in one refresh, and how many headlines each.
const MAX_TOPICS: usize = 6;
const PER_TOPIC: u32 = 2;
const MAX_TOPIC_CHARS: usize = 80;
const MAX_URL_CHARS: usize = 300;
const PROTOCOL_VERSION: &str = "2025-03-26";

/// How many headlines are read in full for their brief (`article_brief`), the
/// ones Incord Mini is handed (`chatPrompt.ts` LOCAL_NEWS_LINES).
const BRIEFED: usize = 3;
/// Each part of a brief at most this long, so three fit a 4,096-token request.
const BRIEF_PART_CHARS: usize = 200;

/// One headline about an interest (`mcpSources.ts` NewsItem), with its brief
/// when it was read: the parts the owner asked for, never the whole article
/// (2026-10-29: "only the summary, the why and the for-you, with a Q and A").
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewsItem {
    pub title: String,
    pub url: String,
    pub category: String,
    /// The interest it was found for.
    pub topic: String,
    pub summary: String,
    /// The article's "Why this happened".
    pub why: String,
    /// The article's "What this means for you".
    pub for_you: String,
    /// The first of its "Questions & Answers".
    pub question: String,
    pub answer: String,
    /// Optional article cover/thumbnail image URL when provided by the news source.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub image_url: String,
}

/// The section headings a TrendKia article's `content` carries, as plain lines.
const FOR_YOU: &str = "What this means for you";
const WHY: &str = "Why this happened";
const QUESTIONS: &str = "Questions & Answers";

fn clip(text: &str) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= BRIEF_PART_CHARS {
        return text;
    }
    let cut: String = text.chars().take(BRIEF_PART_CHARS - 1).collect();
    format!("{}…", cut.trim_end())
}

/// Resolve an article image URL (absolute `https://`, protocol-relative `//`, or site-relative `/...`)
/// against `article_url`'s origin, rejecting SVGs and tracking pixels.
pub(crate) fn resolve_image_url(raw: &str, article_url: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .replace("&amp;", "&")
        .replace("&#x2F;", "/")
        .replace("&#x2f;", "/");
    if trimmed.is_empty() {
        return None;
    }
    let resolved = if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        trimmed
    } else if trimmed.starts_with("//") {
        format!("https:{trimmed}")
    } else if trimmed.starts_with('/') {
        let base = url::Url::parse(article_url).ok()?;
        let host = base.host_str()?;
        let port = base.port().map(|p| format!(":{p}")).unwrap_or_default();
        format!("{}://{}{}{}", base.scheme(), host, port, trimmed)
    } else {
        return None;
    };
    let low = resolved.to_ascii_lowercase();
    if low.ends_with(".svg")
        || low.contains(".svg?")
        || low.contains("1x1")
        || low.contains("pixel.")
        || low.contains("spacer.")
        || low.ends_with("/india.webp")
    {
        return None;
    }
    let parsed = url::Url::parse(&resolved).ok()?;
    if !matches!(parsed.scheme(), "https" | "http") || parsed.host_str().is_none() {
        return None;
    }
    Some(resolved)
}

/// Extract an article's cover image (`og:image`, `twitter:image`, `image_src`) from its HTML `<head>`.
pub(crate) fn extract_meta_image(html: &str, article_url: &str) -> Option<String> {
    let slice: String = html.chars().take(64_000).collect();
    let lower = slice.to_ascii_lowercase();
    for marker in [
        "property=\"og:image:secure_url\"",
        "property='og:image:secure_url'",
        "property=\"og:image\"",
        "property='og:image'",
        "name=\"twitter:image:src\"",
        "name='twitter:image:src'",
        "name=\"twitter:image\"",
        "name='twitter:image'",
    ] {
        if let Some(pos) = lower.find(marker) {
            let tag_start = slice[..pos].rfind('<').unwrap_or(pos);
            let tag_end = slice[pos..]
                .find('>')
                .map(|o| pos + o + 1)
                .unwrap_or(slice.len());
            let tag = &slice[tag_start..tag_end];
            let tag_low = tag.to_ascii_lowercase();
            if let Some(cpos) = tag_low.find("content=") {
                let after = &tag[cpos + 8..];
                if let Some(quote) = after.chars().next().filter(|&q| q == '"' || q == '\'') {
                    let rest = &after[1..];
                    if let Some(end) = rest.find(quote) {
                        if let Some(clean) = resolve_image_url(&rest[..end], article_url) {
                            return Some(clean);
                        }
                    }
                }
            }
        }
    }
    None
}

/// Best-effort fetch of an article's `og:image` / `twitter:image` when the MCP source's
/// `get_article` JSON does not carry an `image` field yet (bounded to 3s & 96 KB).
fn fetch_article_image(article_url: &str) -> Option<String> {
    if !article_url.starts_with("https://") {
        return None;
    }
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(3))
        .redirects(3)
        .build();
    let resp = agent
        .get(article_url)
        .set(
            "user-agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .set("accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8")
        .call()
        .ok()?;
    if resp.status() < 200 || resp.status() >= 300 {
        return None;
    }
    use std::io::Read;
    let mut buf = Vec::with_capacity(32_768);
    let _ = resp.into_reader().take(96_000).read_to_end(&mut buf);
    let html = String::from_utf8_lossy(&buf);
    extract_meta_image(&html, article_url)
}

/// Fill `item`'s brief from a `get_article` JSON answer: its `summary` field,
/// its cover image if provided, and the sections of its `content` (or structured
/// `whatItMeansForYou` / `whyItHappened` / `questionsAndAnswers` fields).
pub(crate) fn article_brief(item: &mut NewsItem, article: &Value) {
    item.summary = clip(article.get("summary").and_then(Value::as_str).unwrap_or(""));
    if item.image_url.is_empty() {
        for key in [
            "imageUrl",
            "image_url",
            "featuredImage",
            "featured_image",
            "image",
            "thumbnail",
        ] {
            if let Some(raw) = article.get(key).and_then(Value::as_str) {
                if let Some(resolved) = resolve_image_url(raw, &item.url) {
                    item.image_url = resolved;
                    break;
                }
            }
        }
    }
    let content = article.get("content").and_then(Value::as_str).unwrap_or("");
    let lines: Vec<&str> = content
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let heading = |l: &str| {
        [FOR_YOU, WHY, QUESTIONS]
            .iter()
            .any(|h| l.eq_ignore_ascii_case(h))
    };
    let section = |name: &str| -> Vec<&str> {
        let Some(start) = lines.iter().position(|l| l.eq_ignore_ascii_case(name)) else {
            return Vec::new();
        };
        lines[start + 1..]
            .iter()
            .copied()
            .take_while(|l| !heading(l))
            .collect()
    };
    item.for_you = article
        .get("whatItMeansForYou")
        .and_then(Value::as_str)
        .map(clip)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| clip(&section(FOR_YOU).join(" ")));
    item.why = article
        .get("whyItHappened")
        .and_then(Value::as_str)
        .map(clip)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| clip(&section(WHY).join(" ")));
    if let Some(first_qa) = article
        .get("questionsAndAnswers")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
    {
        let q = first_qa
            .get("question")
            .and_then(Value::as_str)
            .map(clip)
            .unwrap_or_default();
        let a = first_qa
            .get("answer")
            .and_then(Value::as_str)
            .map(clip)
            .unwrap_or_default();
        if !q.is_empty() {
            item.question = q;
            item.answer = a;
            return;
        }
    }
    let asked = section(QUESTIONS);
    let numbered = |l: &str| {
        let digits = l.chars().take_while(char::is_ascii_digit).count();
        digits > 0 && l[digits..].starts_with(". ")
    };
    if let Some(at) = asked.iter().position(|l| numbered(l)) {
        let q = asked[at];
        item.question = clip(&q[q.find(". ").map_or(0, |i| i + 2)..]);
        item.answer = clip(
            asked
                .get(at + 1)
                .filter(|l| !numbered(l))
                .copied()
                .unwrap_or(""),
        );
    }
}

/// The article's own title from a `get_article` JSON answer, in place of the
/// feed's: `list_recent_articles` titles even English articles in Hindi.
pub(crate) fn english_title(item: &mut NewsItem, article: &Value) {
    if let Some(title) = article
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
    {
        item.title = title.to_string();
    }
}

/// The site's category of an English article, from its address
/// (`https://trendkia.com/en/<category>/<slug>`): "" for any other address.
pub(crate) fn category_of(url: &str) -> String {
    let path = url
        .split("://")
        .nth(1)
        .and_then(|rest| rest.split_once('/'))
        .map_or("", |(_, path)| path);
    match path.split('/').collect::<Vec<_>>().as_slice() {
        ["en", category, _, ..] if !category.is_empty() => category.to_ascii_lowercase(),
        _ => String::new(),
    }
}

/// The categories the latest articles are filed under, each once, in the
/// order they first appear.
pub(crate) fn categories_of(recent: &[NewsItem]) -> Vec<String> {
    let mut categories: Vec<String> = Vec::new();
    for item in recent {
        let category = category_of(&item.url);
        if !category.is_empty() && !categories.contains(&category) {
            categories.push(category);
        }
    }
    categories
}

/// The headlines for the owner from what the source answered: the latest
/// articles in each of `categories` (`PER_TOPIC` each), then each interest's
/// search results (`searched`), no article twice, one list after another
/// (`interleave`). When none of them holds anything — an interest spelled so
/// no article matches it (the owner's "Codig", 2026-10-29) and no category
/// matched — the source's latest `BRIEFED` articles stand in.
pub(crate) fn gather_news(
    recent: &[NewsItem],
    categories: &[String],
    searched: Vec<Vec<NewsItem>>,
) -> Vec<NewsItem> {
    let mut seen = HashSet::new();
    let mut lists: Vec<Vec<NewsItem>> = Vec::new();
    for category in categories {
        let in_it = recent
            .iter()
            .filter(|item| &item.category == category)
            .take(PER_TOPIC as usize);
        lists.push(
            in_it
                .cloned()
                .map(|mut item| {
                    item.topic = category.clone();
                    item
                })
                .filter(|item| seen.insert(item.url.clone()))
                .collect(),
        );
    }
    for found in searched {
        lists.push(
            found
                .into_iter()
                .filter(|item| seen.insert(item.url.clone()))
                .collect(),
        );
    }
    let news = interleave(lists);
    if news.is_empty() {
        return recent.iter().take(BRIEFED).cloned().collect();
    }
    news
}

/// The headlines one interest after another (each interest's best first), so
/// the few that are read cover different interests.
pub(crate) fn interleave(per_topic: Vec<Vec<NewsItem>>) -> Vec<NewsItem> {
    let rows = per_topic.iter().map(Vec::len).max().unwrap_or(0);
    let mut out = Vec::new();
    for i in 0..rows {
        for items in &per_topic {
            if let Some(item) = items.get(i) {
                out.push(item.clone());
            }
        }
    }
    out
}

/// The source's address when it is one Watchman may call: https, or http to
/// this machine only; no credentials in it.
fn source_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_URL_CHARS {
        return Err("The MCP source's address is missing or too long.".into());
    }
    let url = url::Url::parse(raw)
        .map_err(|_| "The MCP source's address is not a web address.".to_string())?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    let allowed = url.scheme() == "https" || (url.scheme() == "http" && local);
    if !allowed
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("An MCP source must be an https address (or http on this machine).".into());
    }
    Ok(url.to_string())
}

/// The JSON-RPC message of an answer sent as plain JSON or as server-sent events.
pub(crate) fn rpc_message(body: &str) -> Option<Value> {
    if let Ok(value) = serde_json::from_str::<Value>(body.trim()) {
        return Some(value);
    }
    let data: Vec<&str> = body
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .map(|line| line.strip_prefix(' ').unwrap_or(line))
        .collect();
    serde_json::from_str(&data.join("\n")).ok()
}

/// The articles in a `search_articles` answer, those on the source's own site only.
pub(crate) fn parse_articles(markdown: &str, topic: &str) -> Vec<NewsItem> {
    let mut out = Vec::new();
    let mut current: Option<NewsItem> = None;
    let finish = |item: Option<NewsItem>, out: &mut Vec<NewsItem>| {
        if let Some(item) = item.filter(|i| !i.title.is_empty() && i.url.starts_with("https://")) {
            out.push(item);
        }
    };
    for line in markdown.lines() {
        if let Some(title) = line.strip_prefix("## ") {
            finish(current.take(), &mut out);
            current = Some(NewsItem {
                title: title.trim().into(),
                topic: topic.into(),
                ..NewsItem::default()
            });
        } else if let Some(item) = current.as_mut() {
            if let Some(url) = line.strip_prefix("- URL:") {
                item.url = url.trim().into();
            } else if let Some(category) = line.strip_prefix("- Category:") {
                item.category = category.trim().into();
            } else if let Some(img) = line.strip_prefix("- Image:") {
                if let Some(resolved) = resolve_image_url(img, &item.url) {
                    item.image_url = resolved;
                }
            }
        }
    }
    finish(current, &mut out);
    out
}

struct Session {
    agent: ureq::Agent,
    url: String,
    id: String,
}

impl Session {
    fn post(
        agent: &ureq::Agent,
        url: &str,
        id: Option<&str>,
        body: &Value,
    ) -> Result<(Option<String>, String), String> {
        let mut request = agent
            .post(url)
            .set("content-type", "application/json")
            .set("accept", "application/json, text/event-stream");
        if let Some(id) = id {
            request = request.set("mcp-session-id", id);
        }
        match request.send_string(&body.to_string()) {
            // No redirect is followed (`open`), so a source cannot send Watchman
            // past `source_url` to an address it would not allow.
            Ok(response) if (300..400).contains(&response.status()) => Err(format!(
                "The MCP source redirected ({}); give its final address instead.",
                response.status()
            )),
            Ok(response) => {
                let session = response.header("mcp-session-id").map(str::to_string);
                Ok((
                    session,
                    response
                        .into_string()
                        .map_err(|e| format!("The MCP source's answer could not be read: {e}"))?,
                ))
            }
            Err(ureq::Error::Status(code, _)) => Err(format!("The MCP source answered {code}.")),
            Err(e) => Err(format!("Couldn't reach the MCP source: {e}")),
        }
    }

    fn open(url: &str) -> Result<Session, String> {
        // `redirects(0)`: every hop must pass `source_url`, and only the first is checked.
        let agent = ureq::AgentBuilder::new()
            .timeout(HTTP_TIMEOUT)
            .redirects(0)
            .build();
        let hello = json!({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": { "protocolVersion": PROTOCOL_VERSION, "capabilities": {}, "clientInfo": { "name": "watchman", "version": env!("CARGO_PKG_VERSION") } }
        });
        let (id, body) = Self::post(&agent, url, None, &hello)?;
        let answer = rpc_message(&body).ok_or("The MCP source's answer is not MCP.")?;
        if answer.get("result").is_none() {
            return Err("The MCP source would not start a session.".into());
        }
        let id = id.ok_or("The MCP source gave no session.")?;
        Self::post(
            &agent,
            url,
            Some(&id),
            &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        )?;
        Ok(Session {
            agent,
            url: url.to_string(),
            id,
        })
    }

    fn request(&self, id: u64, method: &str, params: Value) -> Result<Value, String> {
        let (_, body) = Self::post(
            &self.agent,
            &self.url,
            Some(&self.id),
            &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }),
        )?;
        let answer = rpc_message(&body).ok_or("The MCP source's answer is not MCP.")?;
        if let Some(error) = answer.get("error") {
            let said = error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("an error");
            return Err(format!("The MCP source refused: {said}"));
        }
        answer
            .get("result")
            .cloned()
            .ok_or_else(|| "The MCP source answered nothing.".into())
    }

    /// The text a tool call answered, or why it failed.
    fn call_text(&self, id: u64, tool: &str, arguments: Value) -> Result<String, String> {
        let result = self.request(
            id,
            "tools/call",
            json!({ "name": tool, "arguments": arguments }),
        )?;
        let text = result
            .get("content")
            .and_then(Value::as_array)
            .and_then(|parts| {
                parts
                    .iter()
                    .find_map(|p| p.get("text").and_then(Value::as_str))
            })
            .unwrap_or("")
            .to_string();
        if result.get("isError").and_then(Value::as_bool) == Some(true) {
            return Err(format!(
                "The MCP source's {tool} failed: {}",
                text.chars().take(200).collect::<String>()
            ));
        }
        Ok(text)
    }
}

/// The tools a source offers, by name: the page's Test.
#[tauri::command]
pub async fn mcp_source_tools(url: String) -> Result<Vec<String>, String> {
    let url = source_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || {
        let session = Session::open(&url)?;
        let listed = session.request(2, "tools/list", json!({}))?;
        Ok(listed
            .get("tools")
            .and_then(Value::as_array)
            .map(|tools| {
                tools
                    .iter()
                    .filter_map(|t| t.get("name").and_then(Value::as_str).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// How many of the source's latest articles are read for its categories and
/// for the latest news in them (TrendKia's feed holds about the last 30).
const RECENT: u32 = 30;

/// The source's latest English articles (`list_recent_articles`), each with
/// its category taken from its address.
fn recent_articles(session: &Session, id: u64) -> Result<Vec<NewsItem>, String> {
    let text = session.call_text(
        id,
        "list_recent_articles",
        json!({ "limit": RECENT, "lang": "en" }),
    )?;
    Ok(parse_articles(&text, "latest")
        .into_iter()
        .map(|mut item| {
            let category = category_of(&item.url);
            if !category.is_empty() {
                item.category = category;
            }
            item
        })
        .collect())
}

/// The categories a source files its latest English articles under, each
/// once (the owner, 2026-10-29: "first check the categories in trendkia, then
/// match the interests to the same"): what the window asks Incord Mini to
/// match the owner's interests against (`mcpSources.ts` interestCategories).
#[tauri::command]
pub async fn mcp_source_categories(url: String) -> Result<Vec<String>, String> {
    let url = source_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || source_categories(&url))
        .await
        .map_err(|e| e.to_string())?
}

fn source_categories(url: &str) -> Result<Vec<String>, String> {
    let session = Session::open(url)?;
    Ok(categories_of(&recent_articles(&session, 2)?))
}

/// Headlines for the owner (`gather_news`): the latest articles in
/// `categories` (the site's own categories their interests were matched to),
/// then a search for each of `topics` (the interests as written), with the
/// source's latest articles when neither finds anything. The first `BRIEFED`
/// are read in full (`get_article`, JSON) for their brief and their English
/// title: the feed titles even English articles in Hindi. A call that fails is
/// skipped; only when nothing came back and something failed is the failure
/// returned. An article that cannot be read keeps its headline without a brief.
#[tauri::command]
pub async fn mcp_source_news(
    url: String,
    topics: Vec<String>,
    categories: Option<Vec<String>>,
) -> Result<Vec<NewsItem>, String> {
    let url = source_url(&url)?;
    let clean = |list: Vec<String>| -> Vec<String> {
        list.iter()
            .map(|t| {
                t.split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(MAX_TOPIC_CHARS)
                    .collect::<String>()
            })
            .filter(|t| !t.is_empty())
            .take(MAX_TOPICS)
            .collect()
    };
    let topics = clean(topics);
    let categories: Vec<String> = clean(categories.unwrap_or_default())
        .into_iter()
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if topics.is_empty() && categories.is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || source_news(&url, &topics, &categories))
        .await
        .map_err(|e| e.to_string())?
}

/// The most articles one chat ask for news returns, however many are wanted.
const LATEST_MOST: usize = 10;
/// How many of them are read for a brief and an English title (the feed titles
/// even English articles in Hindi): the five a chat reply tells by default.
const CHAT_BRIEFED: usize = 5;

/// What a chat reply is handed when the owner asks for news (`produceReply`,
/// `src/features/chat/model/chatNews.ts`), whichever model answers: the
/// source's articles on `topic` when it names one and the source has any, else
/// its latest, `limit` of them (at most `LATEST_MOST`), with no article twice.
pub(crate) fn pick_latest(
    searched: Vec<NewsItem>,
    recent: &[NewsItem],
    limit: usize,
) -> Vec<NewsItem> {
    let limit = limit.clamp(1, LATEST_MOST);
    let mut seen = HashSet::new();
    let pool: Vec<NewsItem> = if searched.is_empty() {
        recent.to_vec()
    } else {
        searched
    };
    pool.into_iter()
        .filter(|item| seen.insert(item.url.clone()))
        .take(limit)
        .collect()
}

/// The source's news for one chat message: a search for `topic` when given
/// (then the latest if it found none), the first `CHAT_BRIEFED` read for their
/// brief and English title as in `source_news`. Unlike the hourly refresh a
/// failure is never swallowed into an empty list: with nothing to hand back,
/// the reason is returned, so the reply can say plainly why there is no news.
fn source_latest(url: &str, topic: Option<&str>, limit: usize) -> Result<Vec<NewsItem>, String> {
    let session = Session::open(url)?;
    let mut next_id = 2u64;
    let mut failed = None;
    let mut searched = Vec::new();
    if let Some(topic) = topic {
        let asked = json!({ "query": topic, "limit": limit.clamp(1, LATEST_MOST), "lang": "en" });
        match session.call_text(next_id, "search_articles", asked) {
            Ok(text) => searched = parse_articles(&text, topic),
            Err(why) => failed = Some(why),
        }
        next_id += 1;
    }
    let recent = if searched.is_empty() {
        recent_articles(&session, next_id).unwrap_or_else(|why| {
            failed = Some(why);
            Vec::new()
        })
    } else {
        Vec::new()
    };
    next_id += 1;
    let mut news = pick_latest(searched, &recent, limit);
    if news.is_empty() {
        return match failed {
            Some(why) => Err(why),
            None => Ok(news),
        };
    }
    for item in news.iter_mut().take(CHAT_BRIEFED) {
        let read = session.call_text(
            next_id,
            "get_article",
            json!({ "url": item.url, "fmt": "json" }),
        );
        next_id += 1;
        if let Some(article) = read
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        {
            english_title(item, &article);
            article_brief(item, &article);
        }
        if item.image_url.is_empty() {
            if let Some(img) = fetch_article_image(&item.url) {
                item.image_url = img;
            }
        }
    }
    Ok(news)
}

/// The news for one chat message (`source_latest`): the page's own ask, from
/// whichever model the owner chats with.
#[tauri::command]
pub async fn mcp_source_latest(
    url: String,
    topic: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<NewsItem>, String> {
    let url = source_url(&url)?;
    let topic = topic
        .map(|t| {
            t.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(MAX_TOPIC_CHARS)
                .collect::<String>()
        })
        .filter(|t| !t.is_empty());
    let limit = limit.unwrap_or(5) as usize;
    tauri::async_runtime::spawn_blocking(move || source_latest(&url, topic.as_deref(), limit))
        .await
        .map_err(|e| e.to_string())?
}

fn source_news(
    url: &str,
    topics: &[String],
    categories: &[String],
) -> Result<Vec<NewsItem>, String> {
    let session = Session::open(url)?;
    let mut failed = None;
    let mut next_id = 2u64;
    let recent = recent_articles(&session, next_id).unwrap_or_else(|why| {
        failed = Some(why);
        Vec::new()
    });
    next_id += 1;
    let mut searched = Vec::new();
    for topic in topics {
        let asked = json!({ "query": topic, "limit": PER_TOPIC, "lang": "en" });
        match session.call_text(next_id, "search_articles", asked) {
            Ok(text) => searched.push(parse_articles(&text, topic)),
            Err(why) => failed = Some(why),
        }
        next_id += 1;
    }
    let mut news = gather_news(&recent, categories, searched);
    if news.is_empty() {
        return match failed {
            Some(why) => Err(why),
            None => Ok(news),
        };
    }
    for item in news.iter_mut().take(BRIEFED) {
        let read = session.call_text(
            next_id,
            "get_article",
            json!({ "url": item.url, "fmt": "json" }),
        );
        next_id += 1;
        if let Some(article) = read
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        {
            english_title(item, &article);
            article_brief(item, &article);
        }
        if item.image_url.is_empty() {
            if let Some(img) = fetch_article_image(&item.url) {
                item.image_url = img;
            }
        }
    }
    Ok(news)
}

#[cfg(test)]
mod tests {
    use super::*;

    // The shape a real `search_articles` answered (mcp.trendkia.com, 2026-10-29).
    const ANSWER: &str = "# Search results for 'movies' (2, lang=en)\n\n\
        ## OTT New Releases This Week\n- URL: https://trendkia.com/en/ott/ott-new-releases-52962\n- Title (hi): अक्टूबर\n- Category: OTT\n- Language: en\n\n\
        ## No link here\n- Category: News\n\n\
        ## Shakti Kapoor's Poster\n- URL: https://trendkia.com/en/entertainment/shakti-53044\n- Category: Entertainment\n";

    #[test]
    fn reads_each_article_with_a_link_and_skips_one_without() {
        let items = parse_articles(ANSWER, "movies");
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "OTT New Releases This Week");
        assert_eq!(
            items[0].url,
            "https://trendkia.com/en/ott/ott-new-releases-52962"
        );
        assert_eq!(items[0].category, "OTT");
        assert_eq!(items[1].topic, "movies");
    }

    // The sections a real `get_article` JSON `content` carried (Recursive's Flint, 2026-10-29).
    #[test]
    fn briefs_an_article_from_its_summary_and_its_sections_never_the_whole_text() {
        let article = json!({
            "summary": "Recursive released Flint, a coding model built by automated self-improvement.",
            "content": "Recursive has unveiled Flint.\nA long paragraph of the body that is not wanted.\n\
                What this means for you\nDevelopers get a 40B coding model that runs on modest hardware.\n\
                Why this happened\nThe lab automated its own research pipeline.\n\
                Questions & Answers\n1. What is the name of Recursive's new AI model?\nRecursive has released a new coding-focused AI model named Flint.\n\
                2. How was Flint developed?\nThrough automated self-improvement."
        });
        let mut item = NewsItem::default();
        article_brief(&mut item, &article);
        assert_eq!(
            item.summary,
            "Recursive released Flint, a coding model built by automated self-improvement."
        );
        assert_eq!(
            item.for_you,
            "Developers get a 40B coding model that runs on modest hardware."
        );
        assert_eq!(item.why, "The lab automated its own research pipeline.");
        assert_eq!(
            item.question,
            "What is the name of Recursive's new AI model?"
        );
        assert_eq!(
            item.answer,
            "Recursive has released a new coding-focused AI model named Flint."
        );
        let all = serde_json::to_string(&item).unwrap();
        assert!(!all.contains("not wanted"), "the body is left out: {all}");
    }

    #[test]
    fn leaves_a_part_empty_when_the_article_has_none_and_clips_a_long_one() {
        let long = "word ".repeat(100);
        let mut item = NewsItem::default();
        article_brief(
            &mut item,
            &json!({ "summary": long, "content": "Just a body." }),
        );
        assert!(item.summary.ends_with('…') && item.summary.chars().count() <= BRIEF_PART_CHARS);
        assert_eq!(
            (
                item.why.as_str(),
                item.for_you.as_str(),
                item.question.as_str()
            ),
            ("", "", "")
        );
    }

    #[test]
    fn reads_an_english_articles_category_from_its_address_only() {
        assert_eq!(
            category_of("https://trendkia.com/en/science/ai-breakthrough-53320"),
            "science"
        );
        assert_eq!(
            category_of("https://trendkia.com/en/Hollywood/the-devils-review-53315"),
            "hollywood"
        );
        // The Hindi edition, a bare category page and a non-article address carry none.
        assert_eq!(
            category_of("https://trendkia.com/science/ai-breakthrough-53320"),
            ""
        );
        assert_eq!(category_of("https://trendkia.com/en/science"), "");
        assert_eq!(category_of("not a url"), "");
    }

    fn latest(url: &str) -> NewsItem {
        NewsItem {
            title: url.rsplit('/').next().unwrap().into(),
            url: url.into(),
            category: category_of(url),
            topic: "latest".into(),
            ..NewsItem::default()
        }
    }

    #[test]
    fn lists_each_category_once_in_the_order_it_first_appears() {
        let recent = [
            latest("https://trendkia.com/en/technology/a-1"),
            latest("https://trendkia.com/en/bollywood/b-2"),
            latest("https://trendkia.com/en/technology/c-3"),
            latest("https://trendkia.com/hi/news/d-4"),
        ];
        assert_eq!(categories_of(&recent), ["technology", "bollywood"]);
    }

    #[test]
    fn takes_the_matched_categories_then_the_searches_without_repeats() {
        let recent = [
            latest("https://trendkia.com/en/technology/a-1"),
            latest("https://trendkia.com/en/bollywood/b-2"),
            latest("https://trendkia.com/en/technology/c-3"),
            latest("https://trendkia.com/en/technology/e-5"),
        ];
        let searched = vec![vec![
            latest("https://trendkia.com/en/technology/a-1"),
            latest("https://trendkia.com/en/ott/f-6"),
        ]];
        let news = gather_news(&recent, &["technology".into()], searched);
        let urls: Vec<&str> = news
            .iter()
            .map(|i| i.url.rsplit('/').next().unwrap())
            .collect();
        // Two per category, then the search's, the article already taken left out.
        assert_eq!(urls, ["a-1", "f-6", "c-3"]);
        assert_eq!(news[0].topic, "technology");
    }

    #[test]
    fn falls_back_to_the_latest_when_nothing_matches_an_interest() {
        // The owner's "Codig" and "wachig movies": no category picked, no search result.
        let recent: Vec<NewsItem> = (1..=5)
            .map(|i| latest(&format!("https://trendkia.com/en/world/x-{i}")))
            .collect();
        let news = gather_news(&recent, &[], vec![Vec::new(), Vec::new()]);
        assert_eq!(news.len(), BRIEFED);
        assert_eq!(news[0].url, recent[0].url);
        // Nothing at all from the source: nothing to stand in.
        assert!(gather_news(&[], &["technology".into()], vec![Vec::new()]).is_empty());
    }

    #[test]
    fn takes_the_articles_own_title_over_the_feeds() {
        let mut item = NewsItem {
            title: "हिंदी शीर्षक".into(),
            ..NewsItem::default()
        };
        english_title(&mut item, &json!({ "title": "  " }));
        assert_eq!(item.title, "हिंदी शीर्षक");
        english_title(&mut item, &json!({ "title": "An English title" }));
        assert_eq!(item.title, "An English title");
    }

    // The owner, 2026-11-05: asking a chat model "any news" must hand it real articles.
    #[test]
    fn a_chat_ask_gets_the_topics_articles_else_the_latest_with_no_repeats() {
        let recent: Vec<NewsItem> = (1..=12)
            .map(|i| latest(&format!("https://trendkia.com/en/world/x-{i}")))
            .collect();
        let found = vec![
            latest("https://trendkia.com/en/technology/ai-1"),
            latest("https://trendkia.com/en/technology/ai-1"),
            latest("https://trendkia.com/en/technology/ai-2"),
        ];
        let names = |news: &[NewsItem]| {
            news.iter()
                .map(|i| i.url.rsplit('/').next().unwrap().to_string())
                .collect::<Vec<_>>()
        };
        // A topic that found articles: those, once each, not the latest.
        assert_eq!(names(&pick_latest(found, &recent, 5)), ["ai-1", "ai-2"]);
        // A topic that found none, or none named: the latest, as many as asked.
        assert_eq!(
            names(&pick_latest(Vec::new(), &recent, 3)),
            ["x-1", "x-2", "x-3"]
        );
        // Never more than the most, never none asked for, nothing from an empty source.
        assert_eq!(pick_latest(Vec::new(), &recent, 99).len(), LATEST_MOST);
        assert_eq!(pick_latest(Vec::new(), &recent, 0).len(), 1);
        assert!(pick_latest(Vec::new(), &[], 5).is_empty());
    }

    fn mostly_english(title: &str) -> bool {
        title.chars().filter(char::is_ascii_alphabetic).count() * 2
            > title.chars().filter(|c| !c.is_whitespace()).count()
    }

    /// Against the real source (network), through the commands' own code: its
    /// categories; the owner's interests with no category matched (the latest
    /// stand in, English titles); and with the categories in
    /// `WATCHMAN_NEWS_CATEGORIES` (comma-separated, as Incord Mini picked them),
    /// printed as JSON between `NEWS-JSON` lines. Source: `WATCHMAN_NEWS_URL`.
    /// Run by hand: `cargo test --lib mcp_sources::tests::live -- --ignored --nocapture`.
    #[test]
    #[ignore = "live: needs a news source: set WATCHMAN_NEWS_URL"]
    fn live_source_categories_fallback_and_matched_news() {
        let url = std::env::var("WATCHMAN_NEWS_URL").expect("WATCHMAN_NEWS_URL");
        let categories = source_categories(&url).expect("categories");
        println!("categories: {categories:?}");
        assert!(!categories.is_empty());
        // Sample interests with no match among the categories, so the fallback
        // is what answers.
        let topics: Vec<String> = vec!["gardening".into(), "chess".into()];
        let fallback = source_news(&url, &topics, &[]).expect("fallback news");
        for item in &fallback {
            println!("fallback [{}] {} | {}", item.category, item.title, item.url);
        }
        assert_eq!(fallback.len(), BRIEFED);
        assert!(
            fallback.iter().all(|item| mostly_english(&item.title)),
            "English titles"
        );
        let picked: Vec<String> = std::env::var("WATCHMAN_NEWS_CATEGORIES")
            .unwrap_or_default()
            .split(',')
            .map(|c| c.trim().to_ascii_lowercase())
            .filter(|c| !c.is_empty())
            .collect();
        let matched = source_news(&url, &topics, &picked).expect("matched news");
        println!(
            "NEWS-JSON\n{}\nNEWS-JSON",
            serde_json::to_string(&matched).unwrap()
        );
        // A chat ask for news (`source_latest`): the latest with no topic, a search with one.
        let asked = source_latest(&url, None, 5).expect("latest news for a chat");
        for item in &asked {
            println!(
                "chat-latest [{}] {} | {}",
                item.category, item.title, item.url
            );
        }
        assert_eq!(asked.len(), 5);
        assert!(
            asked.iter().all(|item| item.url.starts_with("https://")),
            "every article carries its link"
        );
        assert!(
            asked.iter().all(|item| mostly_english(&item.title)),
            "English titles"
        );
        println!(
            "CHAT-JSON\n{}\nCHAT-JSON",
            serde_json::to_string(&asked).unwrap()
        );
        let on_topic =
            source_latest(&url, Some("technology"), 4).expect("news on a topic for a chat");
        for item in &on_topic {
            println!(
                "chat-topic [{}] {} | {}",
                item.category, item.title, item.url
            );
        }
        assert!(!on_topic.is_empty());
    }

    #[test]
    fn takes_the_interests_in_turn() {
        let n = |t: &str, i: u8| NewsItem {
            title: format!("{t}{i}"),
            topic: t.into(),
            ..NewsItem::default()
        };
        let order: Vec<String> = interleave(vec![vec![n("a", 1), n("a", 2)], vec![n("b", 1)]])
            .into_iter()
            .map(|i| i.title)
            .collect();
        assert_eq!(order, ["a1", "b1", "a2"]);
    }

    #[test]
    fn reads_an_answer_sent_as_json_or_as_an_event() {
        let json = r#"{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}"#;
        assert!(rpc_message(json).unwrap().get("result").is_some());
        let event = format!("event: message\ndata: {json}\n\n");
        assert!(rpc_message(&event).unwrap().get("result").is_some());
        assert!(rpc_message("Not Found").is_none());
    }

    #[test]
    fn resolves_relative_trendkia_image_and_extracts_og_image_from_html() {
        let article_url = "https://trendkia.com/en/crypto/quantum-btc-66215";
        let mut item = NewsItem {
            url: article_url.into(),
            ..NewsItem::default()
        };
        article_brief(
            &mut item,
            &json!({
                "summary": "Post-quantum Bitcoin custody upgrades.",
                "image": "/uploads/quantum-btc-66215.webp",
                "whatItMeansForYou": "Exchanges are rotating cold wallets early.",
                "whyItHappened": "NIST post-quantum standards finalized.",
                "questionsAndAnswers": [{"question": "Is BTC broken today?", "answer": "No."}]
            }),
        );
        assert_eq!(
            item.image_url,
            "https://trendkia.com/uploads/quantum-btc-66215.webp"
        );
        assert_eq!(item.for_you, "Exchanges are rotating cold wallets early.");
        assert_eq!(item.why, "NIST post-quantum standards finalized.");
        assert_eq!(item.question, "Is BTC broken today?");
        assert_eq!(item.answer, "No.");

        let html = r#"<html><head><meta property="og:image" content="/uploads/cover-123.webp"/></head></html>"#;
        assert_eq!(
            extract_meta_image(html, article_url).as_deref(),
            Some("https://trendkia.com/uploads/cover-123.webp")
        );
    }

    #[test]
    fn calls_only_https_sources_or_this_machine() {
        assert!(source_url("https://mcp.trendkia.com/mcp").is_ok());
        assert!(source_url("http://127.0.0.1:8080/mcp").is_ok());
        assert!(source_url("http://example.com/mcp").is_err());
        assert!(source_url("file:///etc/passwd").is_err());
        assert!(source_url("https://user:secret@example.com/mcp").is_err());
        assert!(source_url("").is_err());
    }
}
