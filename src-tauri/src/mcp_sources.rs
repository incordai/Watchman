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
//! the `search_articles` tool (TrendKia's), asked once per interest in English;
//! its text is markdown, one `## <title>` per article with `- URL:` and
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

/// Fill `item`'s brief from a `get_article` JSON answer: its `summary` field,
/// and the sections of its `content` under the headings above. A part the
/// article lacks stays empty.
pub(crate) fn article_brief(item: &mut NewsItem, article: &Value) {
    item.summary = clip(article.get("summary").and_then(Value::as_str).unwrap_or(""));
    let content = article.get("content").and_then(Value::as_str).unwrap_or("");
    let lines: Vec<&str> = content.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let heading = |l: &str| [FOR_YOU, WHY, QUESTIONS].iter().any(|h| l.eq_ignore_ascii_case(h));
    let section = |name: &str| -> Vec<&str> {
        let Some(start) = lines.iter().position(|l| l.eq_ignore_ascii_case(name)) else { return Vec::new() };
        lines[start + 1..].iter().copied().take_while(|l| !heading(l)).collect()
    };
    item.for_you = clip(&section(FOR_YOU).join(" "));
    item.why = clip(&section(WHY).join(" "));
    let asked = section(QUESTIONS);
    let numbered = |l: &str| {
        let digits = l.chars().take_while(char::is_ascii_digit).count();
        digits > 0 && l[digits..].starts_with(". ")
    };
    if let Some(at) = asked.iter().position(|l| numbered(l)) {
        let q = asked[at];
        item.question = clip(&q[q.find(". ").map_or(0, |i| i + 2)..]);
        item.answer = clip(asked.get(at + 1).filter(|l| !numbered(l)).copied().unwrap_or(""));
    }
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
    let url = url::Url::parse(raw).map_err(|_| "The MCP source's address is not a web address.".to_string())?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    let allowed = url.scheme() == "https" || (url.scheme() == "http" && local);
    if !allowed || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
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
            current = Some(NewsItem { title: title.trim().into(), topic: topic.into(), ..NewsItem::default() });
        } else if let Some(item) = current.as_mut() {
            if let Some(url) = line.strip_prefix("- URL:") {
                item.url = url.trim().into();
            } else if let Some(category) = line.strip_prefix("- Category:") {
                item.category = category.trim().into();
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
    fn post(agent: &ureq::Agent, url: &str, id: Option<&str>, body: &Value) -> Result<(Option<String>, String), String> {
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
            Ok(response) if (300..400).contains(&response.status()) => {
                Err(format!("The MCP source redirected ({}); give its final address instead.", response.status()))
            }
            Ok(response) => {
                let session = response.header("mcp-session-id").map(str::to_string);
                Ok((session, response.into_string().map_err(|e| format!("The MCP source's answer could not be read: {e}"))?))
            }
            Err(ureq::Error::Status(code, _)) => Err(format!("The MCP source answered {code}.")),
            Err(e) => Err(format!("Couldn't reach the MCP source: {e}")),
        }
    }

    fn open(url: &str) -> Result<Session, String> {
        // `redirects(0)`: every hop must pass `source_url`, and only the first is checked.
        let agent = ureq::AgentBuilder::new().timeout(HTTP_TIMEOUT).redirects(0).build();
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
        Self::post(&agent, url, Some(&id), &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))?;
        Ok(Session { agent, url: url.to_string(), id })
    }

    fn request(&self, id: u64, method: &str, params: Value) -> Result<Value, String> {
        let (_, body) = Self::post(&self.agent, &self.url, Some(&self.id), &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;
        let answer = rpc_message(&body).ok_or("The MCP source's answer is not MCP.")?;
        if let Some(error) = answer.get("error") {
            let said = error.get("message").and_then(Value::as_str).unwrap_or("an error");
            return Err(format!("The MCP source refused: {said}"));
        }
        answer.get("result").cloned().ok_or_else(|| "The MCP source answered nothing.".into())
    }

    /// The text a tool call answered, or why it failed.
    fn call_text(&self, id: u64, tool: &str, arguments: Value) -> Result<String, String> {
        let result = self.request(id, "tools/call", json!({ "name": tool, "arguments": arguments }))?;
        let text = result
            .get("content")
            .and_then(Value::as_array)
            .and_then(|parts| parts.iter().find_map(|p| p.get("text").and_then(Value::as_str)))
            .unwrap_or("")
            .to_string();
        if result.get("isError").and_then(Value::as_bool) == Some(true) {
            return Err(format!("The MCP source's {tool} failed: {}", text.chars().take(200).collect::<String>()));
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
            .map(|tools| tools.iter().filter_map(|t| t.get("name").and_then(Value::as_str).map(str::to_string)).collect())
            .unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Headlines for each of `topics` (the owner's interests), `PER_TOPIC` each, no
/// article twice, one interest after another; the first `BRIEFED` read in
/// full (`get_article`, JSON) for their brief. A topic that fails is skipped;
/// only when every one fails is the last failure returned. An article that
/// cannot be read keeps its headline without a brief.
#[tauri::command]
pub async fn mcp_source_news(url: String, topics: Vec<String>) -> Result<Vec<NewsItem>, String> {
    let url = source_url(&url)?;
    let topics: Vec<String> = topics
        .iter()
        .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_TOPIC_CHARS).collect::<String>())
        .filter(|t| !t.is_empty())
        .take(MAX_TOPICS)
        .collect();
    if topics.is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let session = Session::open(&url)?;
        let mut seen = HashSet::new();
        let mut per_topic = Vec::new();
        let mut failed = None;
        let mut next_id = 2u64;
        for topic in &topics {
            let asked = json!({ "query": topic, "limit": PER_TOPIC, "lang": "en" });
            match session.call_text(next_id, "search_articles", asked) {
                Ok(text) => per_topic.push(parse_articles(&text, topic).into_iter().filter(|item| seen.insert(item.url.clone())).collect()),
                Err(why) => failed = Some(why),
            }
            next_id += 1;
        }
        let mut news = interleave(per_topic);
        if news.is_empty() {
            return match failed {
                Some(why) => Err(why),
                None => Ok(news),
            };
        }
        for item in news.iter_mut().take(BRIEFED) {
            let read = session.call_text(next_id, "get_article", json!({ "url": item.url, "fmt": "json" }));
            next_id += 1;
            if let Some(article) = read.ok().and_then(|text| serde_json::from_str::<Value>(&text).ok()) {
                article_brief(item, &article);
            }
        }
        Ok(news)
    })
    .await
    .map_err(|e| e.to_string())?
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
        assert_eq!(items[0].url, "https://trendkia.com/en/ott/ott-new-releases-52962");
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
        assert_eq!(item.summary, "Recursive released Flint, a coding model built by automated self-improvement.");
        assert_eq!(item.for_you, "Developers get a 40B coding model that runs on modest hardware.");
        assert_eq!(item.why, "The lab automated its own research pipeline.");
        assert_eq!(item.question, "What is the name of Recursive's new AI model?");
        assert_eq!(item.answer, "Recursive has released a new coding-focused AI model named Flint.");
        let all = serde_json::to_string(&item).unwrap();
        assert!(!all.contains("not wanted"), "the body is left out: {all}");
    }

    #[test]
    fn leaves_a_part_empty_when_the_article_has_none_and_clips_a_long_one() {
        let long = "word ".repeat(100);
        let mut item = NewsItem::default();
        article_brief(&mut item, &json!({ "summary": long, "content": "Just a body." }));
        assert!(item.summary.ends_with('…') && item.summary.chars().count() <= BRIEF_PART_CHARS);
        assert_eq!((item.why.as_str(), item.for_you.as_str(), item.question.as_str()), ("", "", ""));
    }

    #[test]
    fn takes_the_interests_in_turn() {
        let n = |t: &str, i: u8| NewsItem { title: format!("{t}{i}"), topic: t.into(), ..NewsItem::default() };
        let order: Vec<String> = interleave(vec![vec![n("a", 1), n("a", 2)], vec![n("b", 1)]]).into_iter().map(|i| i.title).collect();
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
    fn calls_only_https_sources_or_this_machine() {
        assert!(source_url("https://mcp.trendkia.com/mcp").is_ok());
        assert!(source_url("http://127.0.0.1:8080/mcp").is_ok());
        assert!(source_url("http://example.com/mcp").is_err());
        assert!(source_url("file:///etc/passwd").is_err());
        assert!(source_url("https://user:secret@example.com/mcp").is_err());
        assert!(source_url("").is_err());
    }
}
