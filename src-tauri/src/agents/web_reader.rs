// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Web reading for Chat's Research, without a model: a headless browser run on
//! this machine searches the web and reads pages, so no search or page read is
//! paid for in model tokens. Reached from `src/features/chat/model/webReader.ts`
//! (`web_reader_status`, `web_search`, `web_page_text`), which
//! `src/features/chat/model/research.ts` uses in place of its web-tool worker
//! models when a reader is installed, and from
//! `src/features/chat/model/research/fetcher.ts` (`web_fetch_raw`: a body as
//! sent, for Research's last-30-days sources).
//!
//! Siblings doing web work by other routes: `link_preview.rs` (a link's title
//! and image, over plain HTTP) and `browser.rs` (the visible Watchman Browser
//! window). Neither runs page scripts headless, which search pages and modern
//! sites need.
//!
//! The reader is any headless browser whose command line takes
//! `fetch <url> --timeout <secs> --eval <script>` and prints the script's
//! result. Its path comes from `WATCHMAN_WEB_READER`, else the one shipped
//! beside Watchman (the Windows installer bundles `web-reader.exe`:
//! `tauri.engine.windows.conf.json`, staged by `scripts/stage-web-reader.mjs`,
//! found as `memory_engine::bundled_engine` finds the engine), else the app's
//! local data folder (`tools/web-reader/web-reader[.exe]`, for a build that
//! ships none); nothing is looked up by name on PATH. The browser refuses
//! private and loopback addresses itself;
//! this module also only ever hands it http(s) URLs, and only its own scripts:
//! no script crosses IPC.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Manager, Url};

const ENV_PATH: &str = "WATCHMAN_WEB_READER";
const TOOL_DIR: &str = "tools/web-reader";
#[cfg(windows)]
const TOOL_FILE: &str = "web-reader.exe";
#[cfg(not(windows))]
const TOOL_FILE: &str = "web-reader";

/// One search or page: the page's own load limit, then a margin before the
/// process is killed.
const PAGE_TIMEOUT_SECS: u64 = 25;
const KILL_MARGIN: Duration = Duration::from_secs(10);
/// A page's text is cut here; research keeps only a few KB of it anyway.
const MAX_PAGE_BYTES: usize = 300 * 1024;
/// A raw body (`web_fetch_raw`) is cut here: Reddit's server-rendered comment
/// fragment runs near 1 MB, its best comments first, so a cut keeps them.
const MAX_RAW_BYTES: usize = 1024 * 1024;
/// The reader's raw-body mode: the response as sent, past the browser layer,
/// so a JSON API's body is never parsed as HTML (a `<p>` inside a JSON string
/// would be, and the JSON broken).
const RAW_MODE: [&str; 2] = ["--dump", "original"];
/// Results kept from one search.
const MAX_RESULTS: usize = 6;
const MAX_QUERY_CHARS: usize = 300;

const SEARCH_URL: &str = "https://html.duckduckgo.com/html/";
const FALLBACK_SEARCH_URL: &str = "https://www.bing.com/search";

/// The result list of the primary search page, as JSON `[{t, u, s}]`.
const SEARCH_SCRIPT: &str = "JSON.stringify([...document.querySelectorAll('.result')].map(r=>({t:(r.querySelector('.result__a')||{}).innerText||'',u:(r.querySelector('.result__a')||{}).href||'',s:(r.querySelector('.result__snippet')||{}).innerText||''})))";
/// The same from the fallback search page.
const FALLBACK_SEARCH_SCRIPT: &str = "JSON.stringify([...document.querySelectorAll('li.b_algo')].map(r=>({t:(r.querySelector('h2')||{}).innerText||'',u:(r.querySelector('h2 a')||{}).href||'',s:(r.querySelector('.b_caption p, p')||{}).innerText||''})))";
/// A page's main text: its main or article element when it has one.
const PAGE_SCRIPT: &str =
    "(document.querySelector('main, article, [role=main]') || document.body).innerText";

#[derive(Serialize)]
pub struct WebReaderStatus {
    available: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SearchResult {
    title: String,
    url: String,
    snippet: String,
}

/// The web reader to run, if this machine has one.
pub(crate) fn reader_path(app: &AppHandle) -> Option<PathBuf> {
    let install_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let tools_dir = app
        .path()
        .app_local_data_dir()
        .ok()
        .map(|dir| dir.join(TOOL_DIR));
    pick_reader(
        std::env::var_os(ENV_PATH).map(PathBuf::from),
        install_dir.as_deref(),
        tools_dir.as_deref(),
    )
}

/// Which reader runs: the one `WATCHMAN_WEB_READER` names (only that one, when
/// it is set), else the one shipped beside Watchman, else one put in the app's
/// data folder by hand. The shipped one comes first so an update's reader is
/// the one used, not an older copy left in the data folder.
fn pick_reader(
    named: Option<PathBuf>,
    install_dir: Option<&Path>,
    tools_dir: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(path) = named {
        return path.is_file().then_some(path);
    }
    [install_dir, tools_dir]
        .into_iter()
        .flatten()
        .map(|dir| dir.join(TOOL_FILE))
        .find(|path| path.is_file())
}

/// Inbrowse's variable naming the memory engine its OCR calls
/// (`image_ocr`, `media_extract` with `ocr`, `POST /v1/ocr`).
const OCR_URL_ENV: &str = "INBROWSE_OCR_URL";
/// Inbrowse's variable holding the key it sends that engine, when it wants one.
const OCR_KEY_ENV: &str = "INBROWSE_OCR_KEY";

/// Points a reader Watchman starts at Watchman's own memory engine for its OCR:
/// the engine's origin (`runtime::engine::default_origin`, from
/// `memory-engine.json`), and its key only when it wants one (a cloud box's
/// engine; a desktop's wants none). The key goes only into the child's
/// environment, never an argument, a log or the frontend; with no key, one
/// inherited from Watchman's own environment is removed rather than passed on.
/// Used by `run_reader_as` and `attachment_read.rs`.
pub(crate) fn point_at_engine(cmd: &mut Command) {
    set_engine_env(
        cmd,
        &crate::runtime::engine::default_origin(),
        crate::runtime::engine::engine_key(),
    );
}

fn set_engine_env(cmd: &mut Command, origin: &str, key: Option<&str>) {
    cmd.env(OCR_URL_ENV, origin);
    match key {
        Some(key) => cmd.env(OCR_KEY_ENV, key),
        None => cmd.env_remove(OCR_KEY_ENV),
    };
}

/// Runs the reader on one URL with one of this module's scripts; its stdout.
fn run_reader(reader: &PathBuf, url: &Url, script: &str) -> Result<String, String> {
    run_reader_as(reader, url, &["--eval", script], MAX_PAGE_BYTES)
}

/// Runs the reader on one URL in `mode` (a script to evaluate, or
/// `--dump original` for the response body as sent); its stdout, cut at
/// `max_bytes`. Shared by `run_reader` (search and page text) and
/// `web_fetch_raw`.
fn run_reader_as(
    reader: &PathBuf,
    url: &Url,
    mode: &[&str],
    max_bytes: usize,
) -> Result<String, String> {
    let mut cmd = Command::new(reader);
    cmd.arg("fetch")
        .arg(url.as_str())
        .args(["--timeout", &PAGE_TIMEOUT_SECS.to_string()])
        .args(mode)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    crate::hide_window_console(&mut cmd);
    point_at_engine(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("couldn't start the web reader: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("the web reader gave no output")?;
    // Read on its own thread: a full pipe would otherwise stall the child.
    let reading = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout
            .by_ref()
            .take(max_bytes as u64 * 2)
            .read_to_end(&mut out);
        out
    });
    let deadline = Instant::now() + Duration::from_secs(PAGE_TIMEOUT_SECS) + KILL_MARGIN;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "{} took too long to load",
                    url.host_str().unwrap_or("the page")
                ));
            }
            Err(e) => return Err(format!("the web reader failed: {e}")),
        }
    };
    let out = reading
        .join()
        .map_err(|_| "the web reader's output was lost")?;
    if !status.success() {
        return Err(format!(
            "couldn't load {}",
            url.host_str().unwrap_or("the page")
        ));
    }
    let mut text = String::from_utf8_lossy(&out).into_owned();
    if text.len() > max_bytes {
        let mut end = max_bytes;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }
    Ok(text)
}

/// The address a search result really points at: both search pages send
/// clicks through their own redirect, with the target in a query parameter.
pub fn result_target(href: &str) -> Option<Url> {
    // The headless reader hands DuckDuckGo's links back as the page wrote
    // them, `//duckduckgo.com/l/?uddg=...`; both search pages are https.
    let href = match href.strip_prefix("//") {
        Some(rest) => format!("https://{rest}"),
        None => href.to_string(),
    };
    let href = href.as_str();
    let url = Url::parse(href).ok()?;
    let param = |name: &str| {
        url.query_pairs()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.into_owned())
    };
    let target = if let Some(target) = param("uddg") {
        target
    } else if url.host_str().is_some_and(|h| h.ends_with("bing.com"))
        && url.path().starts_with("/ck/")
    {
        // `u=a1<base64url of the address>`
        let encoded = param("u")?;
        let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(encoded.strip_prefix("a1")?.trim_end_matches('='))
            .ok()?;
        String::from_utf8(bytes).ok()?
    } else {
        href.to_string()
    };
    let target = Url::parse(&target).ok()?;
    matches!(target.scheme(), "http" | "https").then_some(target)
}

/// Search results from the script's JSON: real http(s) targets, each once.
pub fn parse_results(json: &str) -> Vec<SearchResult> {
    #[derive(serde::Deserialize)]
    struct Raw {
        t: String,
        u: String,
        s: String,
    }
    let raw: Vec<Raw> = serde_json::from_str(json.trim()).unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    let mut results = Vec::new();
    for r in raw {
        let Some(url) = result_target(&r.u) else {
            continue;
        };
        let title = r.t.split_whitespace().collect::<Vec<_>>().join(" ");
        if title.is_empty() || !seen.insert(url.as_str().to_string()) {
            continue;
        }
        let snippet = r.s.split_whitespace().collect::<Vec<_>>().join(" ");
        results.push(SearchResult {
            title,
            url: url.into(),
            snippet,
        });
        if results.len() == MAX_RESULTS {
            break;
        }
    }
    results
}

fn search_page(base: &str, query: &str) -> Result<Url, String> {
    Url::parse_with_params(base, &[("q", query)]).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn web_reader_status(app: AppHandle) -> WebReaderStatus {
    WebReaderStatus {
        available: reader_path(&app).is_some(),
    }
}

/// What one search found, and how: which engine answered, and why the primary
/// one did not when the fallback had to. Read by webReader.ts `readTask`,
/// which writes it into the finding, so a bad answer names its own cause.
#[derive(Serialize, Debug)]
pub struct SearchOutcome {
    engine: &'static str,
    /// Why the primary engine gave nothing, when the fallback answered.
    note: Option<String>,
    results: Vec<SearchResult>,
}

const SEARCH_ENGINE: &str = "DuckDuckGo";
const FALLBACK_ENGINE: &str = "Bing";
/// The primary engine is asked twice, this far apart, before the fallback:
/// it refuses a burst now and then, and the fallback's page often parses to
/// nothing in the headless reader.
const RETRY_PAUSE: Duration = Duration::from_millis(1500);
/// Words too common to show that a result is about the search.
const COMMON_WORDS: [&str; 24] = [
    "the", "and", "for", "with", "that", "this", "from", "what", "how", "why", "when", "where",
    "which", "who", "are", "was", "does", "can", "you", "your", "its", "into", "about", "current",
];

/// The search's own words that show a result is about it.
fn query_terms(query: &str) -> Vec<String> {
    words(query)
        .filter(|w| w.chars().count() >= 3 && !COMMON_WORDS.contains(&w.as_str()))
        .collect()
}

/// `text`'s words, lowercased: split wherever a letter or digit is not.
fn words(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
}

/// The results that share at least one of the search's words, as a whole word:
/// "new" inside "News" or "Newgrounds" is no match. A search page
/// can answer a headless browser with results for something else entirely
/// (the fallback engine has answered a Node.js question with ChatGPT's pages):
/// those must count as nothing found, never reach the answer as sources.
pub fn about_the_search(results: Vec<SearchResult>, query: &str) -> Vec<SearchResult> {
    let terms = query_terms(query);
    if terms.is_empty() {
        return results;
    }
    results
        .into_iter()
        .filter(|r| {
            let text = format!("{} {} {}", r.title, r.snippet, r.url);
            let said: std::collections::HashSet<String> = words(&text).collect();
            terms.iter().any(|term| said.contains(term))
        })
        .collect()
}

/// Results from one engine's page, or why there were none.
fn search_with(
    reader: &PathBuf,
    base: &str,
    script: &str,
    query: &str,
) -> Result<Vec<SearchResult>, String> {
    let json = run_reader(reader, &search_page(base, query)?, script)?;
    let found = parse_results(&json);
    if found.is_empty() {
        return Err("its page held no results".into());
    }
    let results = about_the_search(found, query);
    if results.is_empty() {
        return Err("its results were about something else".into());
    }
    Ok(results)
}

/// The web's top results for `query`: the primary search page (asked twice),
/// and the fallback one when it gives nothing (blocked, changed, or down).
#[tauri::command]
pub async fn web_search(app: AppHandle, query: String) -> Result<SearchOutcome, String> {
    let reader = reader_path(&app).ok_or("No web reader is installed.")?;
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
    tauri::async_runtime::spawn_blocking(move || {
        let primary = search_with(&reader, SEARCH_URL, SEARCH_SCRIPT, &query).or_else(|_| {
            std::thread::sleep(RETRY_PAUSE);
            search_with(&reader, SEARCH_URL, SEARCH_SCRIPT, &query)
        });
        let why = match primary {
            Ok(results) => {
                return Ok(SearchOutcome {
                    engine: SEARCH_ENGINE,
                    note: None,
                    results,
                });
            }
            Err(why) => why,
        };
        match search_with(&reader, FALLBACK_SEARCH_URL, FALLBACK_SEARCH_SCRIPT, &query) {
            Ok(results) => Ok(SearchOutcome {
                engine: FALLBACK_ENGINE,
                note: Some(format!("{SEARCH_ENGINE} gave nothing twice ({why})")),
                results,
            }),
            Err(fallback) => Err(format!(
                "Web search failed: {SEARCH_ENGINE}: {why}; {FALLBACK_ENGINE}: {fallback}"
            )),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The readable text of one public page.
#[tauri::command]
pub async fn web_page_text(app: AppHandle, url: String) -> Result<String, String> {
    let reader = reader_path(&app).ok_or("No web reader is installed.")?;
    let url = Url::parse(url.trim()).map_err(|_| "Not a web address.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Only http(s) pages can be read.".into());
    }
    tauri::async_runtime::spawn_blocking(move || run_reader(&reader, &url, PAGE_SCRIPT))
        .await
        .map_err(|e| e.to_string())?
}

/// The address `web_fetch_raw` may hand the reader: http(s) only, and only a
/// public host (`link_preview.rs` `validate_public_target`), checked here as
/// well as by the reader, whose raw mode skips the browser layer.
fn raw_fetch_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "Not a web address.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Only http(s) addresses can be read.".into());
    }
    crate::link_preview::validate_public_target(&url)
        .map_err(|_| "Only public web addresses can be read.".to_string())?;
    Ok(url)
}

/// The body of one public http(s) address exactly as sent (a JSON API's
/// answer, or a server-rendered fragment), up to MAX_RAW_BYTES. Chat Research's
/// last-30-days sources (`src/features/chat/model/research/fetcher.ts`) read
/// Hacker News, Reddit, Polymarket, GitHub and YouTube through it.
#[tauri::command]
pub async fn web_fetch_raw(app: AppHandle, url: String) -> Result<String, String> {
    let reader = reader_path(&app).ok_or("No web reader is installed.")?;
    // The public-address check resolves the host: blocking, so off the async runtime too.
    tauri::async_runtime::spawn_blocking(move || {
        let url = raw_fetch_url(&url)?;
        run_reader_as(&reader, &url, &RAW_MODE, MAX_RAW_BYTES)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env_of(cmd: &Command, name: &str) -> Option<Option<String>> {
        cmd.get_envs()
            .find(|(k, _)| *k == std::ffi::OsStr::new(name))
            .map(|(_, v)| v.map(|v| v.to_string_lossy().into_owned()))
    }

    // The owner, 2026-11-02: a reader Watchman starts reads images through
    // Watchman's own engine (Inbrowse OCR), with its key only when it has one.
    #[test]
    fn a_started_reader_is_pointed_at_the_engine_with_its_key_only_when_it_has_one() {
        let mut keyed = Command::new("reader");
        set_engine_env(&mut keyed, "http://127.0.0.1:9180", Some("k-123"));
        assert_eq!(
            env_of(&keyed, OCR_URL_ENV),
            Some(Some("http://127.0.0.1:9180".into()))
        );
        assert_eq!(env_of(&keyed, OCR_KEY_ENV), Some(Some("k-123".into())));
        assert!(
            keyed.get_args().all(|a| a != "k-123"),
            "the key is never an argument"
        );

        // No key: none is passed, and one inherited from Watchman's own
        // environment is removed (`Some(None)` is an env_remove).
        let mut keyless = Command::new("reader");
        set_engine_env(&mut keyless, "http://127.0.0.1:9333", None);
        assert_eq!(
            env_of(&keyless, OCR_URL_ENV),
            Some(Some("http://127.0.0.1:9333".into()))
        );
        assert_eq!(env_of(&keyless, OCR_KEY_ENV), Some(None));
    }

    #[test]
    fn runs_the_reader_shipped_beside_watchman_before_a_copy_in_the_data_folder() {
        let root = std::env::temp_dir().join(format!("wm-reader-{}", std::process::id()));
        let install = root.join("Watchman");
        let tools = root.join("data").join(TOOL_DIR);
        std::fs::create_dir_all(&install).unwrap();
        std::fs::create_dir_all(&tools).unwrap();
        std::fs::write(tools.join(TOOL_FILE), b"old copy").unwrap();
        // Only the data folder's copy: a build that ships none still finds it.
        assert_eq!(
            pick_reader(None, Some(&install), Some(&tools)),
            Some(tools.join(TOOL_FILE))
        );
        // The installer shipped one: it is the one run.
        std::fs::write(install.join(TOOL_FILE), b"shipped").unwrap();
        assert_eq!(
            pick_reader(None, Some(&install), Some(&tools)),
            Some(install.join(TOOL_FILE))
        );
        // WATCHMAN_WEB_READER names the only reader to run, even a missing one.
        let named = root.join("elsewhere.exe");
        assert_eq!(
            pick_reader(Some(named.clone()), Some(&install), Some(&tools)),
            None
        );
        std::fs::write(&named, b"named").unwrap();
        assert_eq!(
            pick_reader(Some(named.clone()), Some(&install), Some(&tools)),
            Some(named)
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn hands_the_raw_reader_only_public_http_addresses() {
        assert!(raw_fetch_url("https://203.0.114.7/api").is_ok());
        assert!(raw_fetch_url("http://8.8.8.8/").is_ok());
        for refused in [
            "file:///C:/Windows/win.ini",
            "ftp://8.8.8.8/x",
            "http://127.0.0.1:1420/",
            "http://localhost/",
            "http://192.168.1.1/",
            "http://10.0.0.5/",
            "http://[::1]/",
            "https://user:pw@8.8.8.8/",
            "not a url",
        ] {
            assert!(raw_fetch_url(refused).is_err(), "{refused} must be refused");
        }
    }

    #[test]
    fn follows_the_search_pages_own_redirects_to_the_real_address() {
        let ddg = "https://duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.python.org%2F3%2Flibrary%2Fvenv.html&rut=abc";
        assert_eq!(
            result_target(ddg).unwrap().as_str(),
            "https://docs.python.org/3/library/venv.html"
        );
        let bing = "https://www.bing.com/ck/a?!&&p=x&u=a1aHR0cHM6Ly93d3cucHl0aG9uLm9yZy8&ntb=1";
        assert_eq!(
            result_target(bing).unwrap().as_str(),
            "https://www.python.org/"
        );
        assert_eq!(
            result_target("https://example.com/a").unwrap().as_str(),
            "https://example.com/a"
        );
    }

    #[test]
    fn reads_the_search_pages_links_without_a_scheme() {
        // What the headless reader hands back for DuckDuckGo's result links
        // (2026-10-16): the page's own `//host/...` form, not an absolute address.
        let href = "//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.movieinsider.com%2Fmovies%2Foctober%2F2026%2F16&rut=f3c9";
        assert_eq!(
            result_target(href).unwrap().as_str(),
            "https://www.movieinsider.com/movies/october/2026/16"
        );
        let json = format!(
            r#"[{{"t":"Movies Coming Out October 16, 2026 - Movie Insider","u":"{href}","s":""}}]"#
        );
        assert_eq!(parse_results(&json).len(), 1);
    }

    #[test]
    fn a_search_word_inside_another_word_is_not_a_match() {
        let result = |title: &str, url: &str| SearchResult {
            title: title.into(),
            url: url.into(),
            snippet: String::new(),
        };
        // What the fallback engine answered "new movies released in theaters
        // October 16 2026" with (2026-10-16): "new" is inside "News" and "Newgrounds".
        let found = vec![
            result("Google News", "https://news.google.com/"),
            result(
                "Newgrounds.com — Everything, By Everyone",
                "https://www.newgrounds.com/",
            ),
            result(
                "Movies Coming Out October 16, 2026 - Movie Insider",
                "https://www.movieinsider.com/movies/october/2026/16",
            ),
        ];
        let kept = about_the_search(found, "new movies released in theaters October 16 2026");
        assert_eq!(
            kept.iter().map(|r| r.url.as_str()).collect::<Vec<_>>(),
            ["https://www.movieinsider.com/movies/october/2026/16"]
        );
    }

    #[test]
    fn never_hands_back_a_non_web_address() {
        assert!(result_target("javascript:alert(1)").is_none());
        assert!(
            result_target("https://duckduckgo.com/l/?uddg=file%3A%2F%2F%2Fetc%2Fpasswd").is_none()
        );
        assert!(result_target("not a url").is_none());
    }

    #[test]
    fn keeps_each_real_result_once_and_tidies_it() {
        let json = r#"[
            {"t":"  Venv \n docs ","u":"https://duckduckgo.com/l/?uddg=https%3A%2F%2Fa.org%2F","s":"one  two"},
            {"t":"Same again","u":"https://a.org/","s":""},
            {"t":"","u":"https://b.org/","s":"no title"},
            {"t":"Ad","u":"javascript:void(0)","s":""}
        ]"#;
        assert_eq!(
            parse_results(json),
            vec![SearchResult {
                title: "Venv docs".into(),
                url: "https://a.org/".into(),
                snippet: "one two".into()
            }]
        );
        assert!(parse_results("Page loaded but no JSON").is_empty());
    }

    #[test]
    fn drops_results_about_something_else_entirely() {
        let result = |title: &str, url: &str| SearchResult {
            title: title.into(),
            url: url.into(),
            snippet: String::new(),
        };
        let query =
            "What is the current LTS version of Node.js and when does it reach end of life?";
        // What the fallback engine handed the headless reader for this search.
        let unrelated = vec![
            result(
                "ChatGPT: Chat, Work, Create & Code with AI",
                "https://chatgpt.com/",
            ),
            result(
                "ChatGPT - Wikipedia",
                "https://en.wikipedia.org/wiki/ChatGPT",
            ),
        ];
        assert!(about_the_search(unrelated, query).is_empty());
        let mixed = vec![
            result(
                "ChatGPT - Wikipedia",
                "https://en.wikipedia.org/wiki/ChatGPT",
            ),
            result(
                "Node.js — Node.js Releases",
                "https://nodejs.org/en/about/previous-releases",
            ),
        ];
        assert_eq!(
            about_the_search(mixed, query),
            vec![result(
                "Node.js — Node.js Releases",
                "https://nodejs.org/en/about/previous-releases"
            )]
        );
    }
}
