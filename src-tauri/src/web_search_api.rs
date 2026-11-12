//! Web search through a paid provider, with the user's own API key, for Chat
//! Research's web source when Settings › Research › Web search names one
//! (`src/features/chat/model/research/sources/webApi.ts`, `web_search_api`).
//! The built-in choice stays the local web reader (`web_reader.rs`
//! `web_search`), the sibling this replaces for the web source only.
//!
//! The key is read here from the OS credential store, where Settings saved it
//! through `provider_keys.rs` (`provider_key_set` with a `search-*` provider),
//! and goes only into the request: never back to the frontend, never into a
//! log, an error or a finding. Errors are built from the HTTP status alone,
//! and transport errors from their kind (ureq's own message can carry the
//! URL, which for Google and SerpApi holds the key).
//!
//! Endpoints and auth, from each provider's API docs (checked 2026-11-02):
//! Perplexity `POST api.perplexity.ai/search` (Bearer; `search_after_date_filter`
//! MM/DD/YYYY), Exa `POST api.exa.ai/search` (`x-api-key`; `startPublishedDate`),
//! Google Programmable Search `GET customsearch.googleapis.com/customsearch/v1`
//! (`key`, `cx`, `dateRestrict=dN`; closed to new customers, ends 2027-01-01),
//! Brave `GET api.search.brave.com/res/v1/web/search` (`X-Subscription-Token`;
//! `freshness=FROMtoTO`), Tavily `POST api.tavily.com/search` (Bearer;
//! `start_date`), SerpApi `GET serpapi.com/search.json` (`api_key`;
//! `tbs=qdr:`), Jina `GET s.jina.ai/?q=` (Bearer; no date filter, so the
//! frontend filters by date after).

use std::io::Read;
use std::time::Duration;

use serde_json::json;
use tauri::Url;

/// One search may take this long.
const TIMEOUT: Duration = Duration::from_secs(20);
/// An answer is cut here; a search answer is a few KB to a few hundred.
const MAX_BYTES: u64 = 1024 * 1024;
const MAX_QUERY_CHARS: usize = 300;
const MAX_RESULTS: u32 = 20;
const MAX_DAYS: u32 = 366;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Provider {
    Perplexity,
    Exa,
    Google,
    Brave,
    Tavily,
    SerpApi,
    Jina,
}

impl Provider {
    pub(crate) fn parse(id: &str) -> Result<Self, String> {
        Ok(match id {
            "perplexity" => Self::Perplexity,
            "exa" => Self::Exa,
            "google" => Self::Google,
            "brave" => Self::Brave,
            "tavily" => Self::Tavily,
            "serpapi" => Self::SerpApi,
            "jina" => Self::Jina,
            _ => return Err("Not a web search provider Watchman knows.".into()),
        })
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Perplexity => "Perplexity",
            Self::Exa => "Exa",
            Self::Google => "Google Programmable Search",
            Self::Brave => "Brave Search",
            Self::Tavily => "Tavily",
            Self::SerpApi => "SerpApi",
            Self::Jina => "Jina",
        }
    }

    /// The `provider_keys.rs` provider its key is saved under.
    pub(crate) fn store_id(self) -> &'static str {
        match self {
            Self::Perplexity => "search-perplexity",
            Self::Exa => "search-exa",
            Self::Google => "search-google",
            Self::Brave => "search-brave",
            Self::Tavily => "search-tavily",
            Self::SerpApi => "search-serpapi",
            Self::Jina => "search-jina",
        }
    }

    pub(crate) fn key_name(self) -> &'static str {
        match self {
            Self::Perplexity => "PERPLEXITY_API_KEY",
            Self::Exa => "EXA_API_KEY",
            Self::Google => "GOOGLE_SEARCH_API_KEY",
            Self::Brave => "BRAVE_SEARCH_API_KEY",
            Self::Tavily => "TAVILY_API_KEY",
            Self::SerpApi => "SERPAPI_API_KEY",
            Self::Jina => "JINA_API_KEY",
        }
    }
}

/// Google's second value: which Programmable Search Engine to search.
pub(crate) const GOOGLE_ENGINE_ID: &str = "GOOGLE_SEARCH_ENGINE_ID";

/// One search request, ready to send.
#[derive(Debug)]
pub(crate) struct Request {
    pub post: bool,
    pub url: Url,
    pub headers: Vec<(&'static str, String)>,
    pub body: Option<String>,
}

/// What a search asks for: the words, how far back, how many.
pub(crate) struct Ask<'a> {
    pub query: &'a str,
    pub since_days: u32,
    pub limit: u32,
    /// The window's first day, as (year, month, day).
    pub since: (i32, u8, u8),
    pub today: (i32, u8, u8),
}

fn iso((y, m, d): (i32, u8, u8)) -> String {
    format!("{y:04}-{m:02}-{d:02}")
}

fn us((y, m, d): (i32, u8, u8)) -> String {
    format!("{m:02}/{d:02}/{y:04}")
}

/// SerpApi's (Google's) relative time filter that covers the window.
fn qdr(days: u32) -> &'static str {
    match days {
        0..=1 => "qdr:d",
        2..=7 => "qdr:w",
        8..=31 => "qdr:m",
        _ => "qdr:y",
    }
}

fn url_with(base: &str, params: &[(&str, &str)]) -> Result<Url, String> {
    Url::parse_with_params(base, params).map_err(|e| e.to_string())
}

/// The request for `provider`, with `key` (and Google's engine id) where it goes.
pub(crate) fn build(
    provider: Provider,
    key: &str,
    engine_id: Option<&str>,
    ask: &Ask,
) -> Result<Request, String> {
    let limit = ask.limit.clamp(1, MAX_RESULTS);
    let bearer = || ("Authorization", format!("Bearer {key}"));
    let json_type = ("Content-Type", "application/json".to_string());
    let accept = ("Accept", "application/json".to_string());
    Ok(match provider {
        Provider::Perplexity => Request {
            post: true,
            url: Url::parse("https://api.perplexity.ai/search").map_err(|e| e.to_string())?,
            headers: vec![bearer(), json_type, accept],
            body: Some(
                json!({
                    "query": ask.query,
                    "max_results": limit,
                    "search_after_date_filter": us(ask.since),
                })
                .to_string(),
            ),
        },
        Provider::Exa => Request {
            post: true,
            url: Url::parse("https://api.exa.ai/search").map_err(|e| e.to_string())?,
            headers: vec![("x-api-key", key.to_string()), json_type, accept],
            body: Some(
                json!({
                    "query": ask.query,
                    "numResults": limit,
                    "type": "auto",
                    "startPublishedDate": format!("{}T00:00:00.000Z", iso(ask.since)),
                    "contents": { "highlights": { "maxCharacters": 500 } },
                })
                .to_string(),
            ),
        },
        Provider::Google => {
            let cx = engine_id.filter(|id| !id.trim().is_empty()).ok_or(
                "Google Programmable Search needs its search engine ID as well as the key.",
            )?;
            Request {
                post: false,
                url: url_with(
                    "https://customsearch.googleapis.com/customsearch/v1",
                    &[
                        ("key", key),
                        ("cx", cx.trim()),
                        ("q", ask.query),
                        ("num", &limit.min(10).to_string()),
                        ("dateRestrict", &format!("d{}", ask.since_days)),
                    ],
                )?,
                headers: vec![accept],
                body: None,
            }
        }
        Provider::Brave => Request {
            post: false,
            url: url_with(
                "https://api.search.brave.com/res/v1/web/search",
                &[
                    ("q", ask.query),
                    ("count", &limit.to_string()),
                    (
                        "freshness",
                        &format!("{}to{}", iso(ask.since), iso(ask.today)),
                    ),
                ],
            )?,
            headers: vec![("X-Subscription-Token", key.to_string()), accept],
            body: None,
        },
        Provider::Tavily => Request {
            post: true,
            url: Url::parse("https://api.tavily.com/search").map_err(|e| e.to_string())?,
            headers: vec![bearer(), json_type, accept],
            body: Some(
                json!({
                    "query": ask.query,
                    "max_results": limit,
                    "search_depth": "basic",
                    "topic": "general",
                    "start_date": iso(ask.since),
                    "include_published_date": true,
                })
                .to_string(),
            ),
        },
        Provider::SerpApi => Request {
            post: false,
            url: url_with(
                "https://serpapi.com/search.json",
                &[
                    ("engine", "google"),
                    ("q", ask.query),
                    ("api_key", key),
                    ("tbs", qdr(ask.since_days)),
                ],
            )?,
            headers: vec![accept],
            body: None,
        },
        Provider::Jina => Request {
            post: false,
            url: url_with("https://s.jina.ai/", &[("q", ask.query)])?,
            headers: vec![bearer(), accept, ("X-Retain-Images", "none".to_string())],
            body: None,
        },
    })
}

/// What a refused request means, in words that name the provider and never
/// repeat anything from the request.
pub(crate) fn status_notice(provider: Provider, status: u16) -> String {
    let name = provider.name();
    match (provider, status) {
        // Google answers a key it doesn't accept with 400 ("API key not valid").
        (Provider::Google, 400) => {
            format!("{name} refused the request: the API key or search engine ID is not valid.")
        }
        (_, 401 | 403) => format!("{name} refused the API key. Check it in Settings › Research."),
        (_, 402 | 432 | 433) => {
            format!("{name}: the account is out of credits or over its plan's limit.")
        }
        (_, 429) => format!(
            "{name} is limiting requests, or the plan's searches are used up. Try again later."
        ),
        (_, 500..=599) => format!("{name} had a server error ({status})."),
        _ => format!("{name} could not run the search ({status})."),
    }
}

/// Sends `request`; the answer's body, or a notice naming the provider.
pub(crate) fn send(provider: Provider, request: Request) -> Result<String, String> {
    if request.url.scheme() != "https" {
        return Err("Only https search endpoints are called.".into());
    }
    let agent = ureq::AgentBuilder::new()
        .timeout(TIMEOUT)
        .redirects(0)
        .build();
    let mut call = if request.post {
        agent.post(request.url.as_str())
    } else {
        agent.get(request.url.as_str())
    };
    for (name, value) in &request.headers {
        call = call.set(name, value);
    }
    let result = match &request.body {
        Some(body) => call.send_string(body),
        None => call.call(),
    };
    let response = match result {
        Ok(response) => response,
        Err(ureq::Error::Status(status, _)) => return Err(status_notice(provider, status)),
        Err(ureq::Error::Transport(transport)) => {
            return Err(format!(
                "Couldn't reach {} ({}).",
                provider.name(),
                transport.kind()
            ))
        }
    };
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(MAX_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|_| format!("{}'s answer could not be read.", provider.name()))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn ymd(date: time::Date) -> (i32, u8, u8) {
    (date.year(), u8::from(date.month()), date.day())
}

/// The search's words, window and size, checked.
fn ask_for(query: &str, since_days: u32, limit: u32) -> Result<(String, u32, u32), String> {
    let query: String = query
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_QUERY_CHARS)
        .collect();
    if query.is_empty() {
        return Err("Nothing to search for.".into());
    }
    Ok((
        query,
        since_days.clamp(1, MAX_DAYS),
        limit.clamp(1, MAX_RESULTS),
    ))
}

/// Searches `query` with `key`, over the last `since_days` days.
pub(crate) fn search_with_key(
    provider: Provider,
    key: &str,
    engine_id: Option<&str>,
    query: &str,
    since_days: u32,
    limit: u32,
) -> Result<String, String> {
    let (query, since_days, limit) = ask_for(query, since_days, limit)?;
    let today = time::OffsetDateTime::now_utc().date();
    let since = today - time::Duration::days(i64::from(since_days));
    let ask = Ask {
        query: &query,
        since_days,
        limit,
        since: ymd(since),
        today: ymd(today),
    };
    send(provider, build(provider, key, engine_id, &ask)?)
}

/// One web search with the provider Settings › Research names, using the key
/// saved for it. The answer's body (results only, no key) for webApi.ts to read.
#[tauri::command]
pub async fn web_search_api(
    provider: String,
    query: String,
    since_days: u32,
    limit: u32,
) -> Result<String, String> {
    let provider = Provider::parse(&provider)?;
    tauri::async_runtime::spawn_blocking(move || {
        let key = crate::provider_keys::saved_key(provider.store_id(), provider.key_name())?
            .ok_or_else(|| {
                format!(
                    "No API key is saved for {}. Add one in Settings › Research.",
                    provider.name()
                )
            })?;
        let engine_id = if provider == Provider::Google {
            crate::provider_keys::saved_key(provider.store_id(), GOOGLE_ENGINE_ID)?
        } else {
            None
        };
        search_with_key(
            provider,
            &key,
            engine_id.as_deref(),
            &query,
            since_days,
            limit,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "test-KEY-0123456789";
    const ALL: [Provider; 7] = [
        Provider::Perplexity,
        Provider::Exa,
        Provider::Google,
        Provider::Brave,
        Provider::Tavily,
        Provider::SerpApi,
        Provider::Jina,
    ];

    fn ask() -> Ask<'static> {
        Ask {
            query: "tauri 2 review",
            since_days: 30,
            limit: 10,
            since: (2026, 10, 3),
            today: (2026, 11, 2),
        }
    }

    fn header<'a>(request: &'a Request, name: &str) -> Option<&'a str> {
        request
            .headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn param(request: &Request, name: &str) -> Option<String> {
        request
            .url
            .query_pairs()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.into_owned())
    }

    fn body(request: &Request) -> serde_json::Value {
        serde_json::from_str(request.body.as_deref().unwrap()).unwrap()
    }

    #[test]
    fn every_request_goes_over_https_to_the_providers_own_host() {
        for provider in ALL {
            let request = build(provider, KEY, Some("engine-1"), &ask()).unwrap();
            assert_eq!(request.url.scheme(), "https", "{provider:?}");
            let host = request.url.host_str().unwrap();
            let expected = match provider {
                Provider::Perplexity => "api.perplexity.ai",
                Provider::Exa => "api.exa.ai",
                Provider::Google => "customsearch.googleapis.com",
                Provider::Brave => "api.search.brave.com",
                Provider::Tavily => "api.tavily.com",
                Provider::SerpApi => "serpapi.com",
                Provider::Jina => "s.jina.ai",
            };
            assert_eq!(host, expected);
        }
    }

    #[test]
    fn puts_the_key_where_each_provider_reads_it() {
        let bearer = format!("Bearer {KEY}");
        let p = build(Provider::Perplexity, KEY, None, &ask()).unwrap();
        assert_eq!(header(&p, "Authorization"), Some(bearer.as_str()));
        let e = build(Provider::Exa, KEY, None, &ask()).unwrap();
        assert_eq!(header(&e, "x-api-key"), Some(KEY));
        let g = build(Provider::Google, KEY, Some("engine-1"), &ask()).unwrap();
        assert_eq!(param(&g, "key").as_deref(), Some(KEY));
        assert_eq!(param(&g, "cx").as_deref(), Some("engine-1"));
        let b = build(Provider::Brave, KEY, None, &ask()).unwrap();
        assert_eq!(header(&b, "X-Subscription-Token"), Some(KEY));
        let t = build(Provider::Tavily, KEY, None, &ask()).unwrap();
        assert_eq!(header(&t, "Authorization"), Some(bearer.as_str()));
        let s = build(Provider::SerpApi, KEY, None, &ask()).unwrap();
        assert_eq!(param(&s, "api_key").as_deref(), Some(KEY));
        let j = build(Provider::Jina, KEY, None, &ask()).unwrap();
        assert_eq!(header(&j, "Authorization"), Some(bearer.as_str()));
        // The key is never in a request body.
        for provider in ALL {
            let request = build(provider, KEY, Some("engine-1"), &ask()).unwrap();
            assert!(
                !request.body.unwrap_or_default().contains(KEY),
                "{provider:?}"
            );
        }
    }

    #[test]
    fn asks_each_provider_for_the_window_where_it_can_filter() {
        assert_eq!(
            body(&build(Provider::Perplexity, KEY, None, &ask()).unwrap())
                ["search_after_date_filter"],
            "10/03/2026"
        );
        assert_eq!(
            body(&build(Provider::Exa, KEY, None, &ask()).unwrap())["startPublishedDate"],
            "2026-10-03T00:00:00.000Z"
        );
        let g = build(Provider::Google, KEY, Some("e"), &ask()).unwrap();
        assert_eq!(param(&g, "dateRestrict").as_deref(), Some("d30"));
        assert_eq!(param(&g, "num").as_deref(), Some("10"));
        let b = build(Provider::Brave, KEY, None, &ask()).unwrap();
        assert_eq!(
            param(&b, "freshness").as_deref(),
            Some("2026-10-03to2026-11-02")
        );
        assert_eq!(
            body(&build(Provider::Tavily, KEY, None, &ask()).unwrap())["start_date"],
            "2026-10-03"
        );
        let week = Ask {
            since_days: 7,
            ..ask()
        };
        let s = build(Provider::SerpApi, KEY, None, &week).unwrap();
        assert_eq!(param(&s, "tbs").as_deref(), Some("qdr:w"));
        // Jina has no date filter: the frontend filters after.
        let j = build(Provider::Jina, KEY, None, &ask()).unwrap();
        assert_eq!(param(&j, "q").as_deref(), Some("tauri 2 review"));
    }

    #[test]
    fn google_needs_its_engine_id() {
        assert!(build(Provider::Google, KEY, None, &ask()).is_err());
        assert!(build(Provider::Google, KEY, Some("  "), &ask()).is_err());
    }

    #[test]
    fn a_refusal_names_the_provider_and_never_the_key() {
        for provider in ALL {
            for status in [400, 401, 402, 403, 429, 432, 433, 500, 418] {
                let notice = status_notice(provider, status);
                assert!(notice.contains(provider.name()), "{notice}");
                assert!(!notice.contains(KEY));
            }
        }
        assert!(status_notice(Provider::Exa, 401).contains("refused the API key"));
        assert!(status_notice(Provider::Exa, 402).contains("out of credits"));
        assert!(status_notice(Provider::Tavily, 432).contains("plan's limit"));
        assert!(status_notice(Provider::SerpApi, 429).contains("used up"));
        assert!(status_notice(Provider::Google, 400).contains("not valid"));
    }

    #[test]
    fn checks_the_search_before_anything_is_sent() {
        assert!(ask_for("   ", 30, 10).is_err());
        let (query, days, limit) = ask_for(&"word ".repeat(200), 9999, 0).unwrap();
        assert!(query.chars().count() <= MAX_QUERY_CHARS);
        assert_eq!((days, limit), (MAX_DAYS, 1));
        assert!(Provider::parse("google").is_ok());
        assert!(Provider::parse("file").is_err());
    }

    /// One live search per provider whose key is in the environment
    /// (`EXA_API_KEY`, …; Google also `GOOGLE_SEARCH_ENGINE_ID`). Run by hand:
    /// `cargo test -p watchman --lib -- --ignored live_search`.
    #[test]
    #[ignore = "live: searches with each provider whose key is in the environment"]
    fn live_search_each_provider_with_a_key_in_the_env() {
        for provider in ALL {
            let Ok(key) = std::env::var(provider.key_name()) else {
                println!("{}: no key in the environment, skipped", provider.name());
                continue;
            };
            let engine = std::env::var(GOOGLE_ENGINE_ID).ok();
            match search_with_key(provider, &key, engine.as_deref(), "tauri", 30, 5) {
                Ok(body) => println!("{}: {} bytes", provider.name(), body.len()),
                Err(notice) => println!("{}: {notice}", provider.name()),
            }
        }
    }
}
