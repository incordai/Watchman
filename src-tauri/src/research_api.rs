//! The public research APIs a coding agent reads through `watchman app
//! research` (`src/features/chat/model/research/agentResearch.ts`, the sources
//! in `research/sources/repos.ts`, `papers.ts` and `packages.ts`): GitHub
//! repository search, Hugging Face models and daily papers, Semantic Scholar,
//! OpenAlex, arXiv, crates.io, npm search and PyPI. The window builds each
//! address and reads each answer; this makes the request, so a key never
//! reaches the window.
//!
//! Each address is checked against its API's own host and path before it is
//! sent (https only, no user, no port, no key of the window's own), so a key
//! goes only to the service it belongs to. Keys are read here, at the call:
//! the owner's GitHub sign-in from the GitHub token connector Settings ›
//! Research picked, else the first one (`connectors.rs`), and the Semantic
//! Scholar and OpenAlex keys from the OS credential store, where Settings ›
//! Research saved them (`provider_keys.rs`, under `research-<source>`). Errors
//! are built from the HTTP status alone and transport errors from their kind:
//! ureq's own message can carry the URL, which for OpenAlex holds the key.
//!
//! How each is asked, checked live 2026-11-15: GitHub wants a User-Agent and
//! takes a token as Bearer; Semantic Scholar answers 429 to keyless requests,
//! so it is sent only with a key (`x-api-key`); OpenAlex takes `api_key` in
//! the query and without one shares a small daily budget; crates.io refuses a
//! request without a User-Agent. The pace of each is kept by the window
//! (`agentResearch.ts` PACE), which waits its turn before it asks this.

use std::io::Read;
use std::time::Duration;

use tauri::{AppHandle, Url};

/// One request may take this long.
const TIMEOUT: Duration = Duration::from_secs(20);
/// An answer is cut here: a page of search results is tens of KB; PyPI's
/// answer for a package with many releases is a few hundred.
const MAX_BYTES: u64 = 2 * 1024 * 1024;
/// How every request names itself: the program, never the owner.
const USER_AGENT: &str = concat!("Watchman/", env!("CARGO_PKG_VERSION"), " (research)");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Api {
    GithubRepos,
    HfModels,
    HfPapers,
    SemanticScholar,
    OpenAlex,
    Arxiv,
    Crates,
    Npm,
    Pypi,
}

pub(crate) const ALL: [Api; 9] = [
    Api::GithubRepos,
    Api::HfModels,
    Api::HfPapers,
    Api::SemanticScholar,
    Api::OpenAlex,
    Api::Arxiv,
    Api::Crates,
    Api::Npm,
    Api::Pypi,
];

impl Api {
    /// The window's source id (`agentResearch.ts` API_SOURCES).
    pub(crate) fn parse(id: &str) -> Result<Self, String> {
        ALL.into_iter()
            .find(|api| api.id() == id)
            .ok_or_else(|| "Not a research source Watchman reads this way.".to_string())
    }

    pub(crate) fn id(self) -> &'static str {
        match self {
            Self::GithubRepos => "github-repos",
            Self::HfModels => "hf-models",
            Self::HfPapers => "hf-papers",
            Self::SemanticScholar => "semantic-scholar",
            Self::OpenAlex => "openalex",
            Self::Arxiv => "arxiv",
            Self::Crates => "crates",
            Self::Npm => "npm",
            Self::Pypi => "pypi",
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::GithubRepos => "GitHub",
            Self::HfModels | Self::HfPapers => "Hugging Face",
            Self::SemanticScholar => "Semantic Scholar",
            Self::OpenAlex => "OpenAlex",
            Self::Arxiv => "arXiv",
            Self::Crates => "crates.io",
            Self::Npm => "npm",
            Self::Pypi => "PyPI",
        }
    }

    /// The host and the path an address of this API must have.
    fn endpoint(self) -> (&'static str, Path) {
        match self {
            Self::GithubRepos => ("api.github.com", Path::Exact("/search/repositories")),
            Self::HfModels => ("huggingface.co", Path::Exact("/api/models")),
            Self::HfPapers => ("huggingface.co", Path::Exact("/api/daily_papers")),
            Self::SemanticScholar => (
                "api.semanticscholar.org",
                Path::Exact("/graph/v1/paper/search"),
            ),
            Self::OpenAlex => ("api.openalex.org", Path::Exact("/works")),
            Self::Arxiv => ("export.arxiv.org", Path::Exact("/api/query")),
            Self::Crates => ("crates.io", Path::Exact("/api/v1/crates")),
            Self::Npm => ("registry.npmjs.org", Path::Exact("/-/v1/search")),
            Self::Pypi => ("pypi.org", Path::PypiProject),
        }
    }

    /// The key it may be asked with, as `provider_keys.rs` stores it under
    /// [`Api::store_id`]; None for the sources that take none there.
    pub(crate) fn key_name(self) -> Option<&'static str> {
        match self {
            Self::SemanticScholar => Some("SEMANTIC_SCHOLAR_API_KEY"),
            Self::OpenAlex => Some("OPENALEX_API_KEY"),
            _ => None,
        }
    }

    /// The `provider_keys.rs` provider its key is saved under.
    pub(crate) fn store_id(self) -> String {
        format!("research-{}", self.id())
    }

    fn accept(self) -> &'static str {
        match self {
            Self::GithubRepos => "application/vnd.github+json",
            Self::Arxiv => "application/atom+xml",
            _ => "application/json",
        }
    }
}

#[derive(Clone, Copy)]
enum Path {
    Exact(&'static str),
    /// `/pypi/<name>/json`, one project's JSON.
    PypiProject,
}

fn path_fits(path: &Path, url: &Url) -> bool {
    match path {
        Path::Exact(exact) => url.path() == *exact,
        Path::PypiProject => {
            let parts: Vec<&str> = url.path().split('/').collect();
            matches!(parts.as_slice(), ["", "pypi", name, "json"]
                if !name.is_empty() && name.len() <= 100
                    && name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)))
        }
    }
}

/// `raw` as an address of `api`, or why it is not one: https, the API's own
/// host and path, no user, password, port or fragment, and no key of its own.
pub(crate) fn checked_url(api: Api, raw: &str) -> Result<Url, String> {
    let refused = || format!("That is not an address of {}'s API.", api.name());
    let url = Url::parse(raw).map_err(|_| refused())?;
    let (host, path) = api.endpoint();
    let fits = url.scheme() == "https"
        && url.host_str() == Some(host)
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && path_fits(&path, &url);
    if !fits {
        return Err(refused());
    }
    if url
        .query_pairs()
        .any(|(name, _)| name.eq_ignore_ascii_case("api_key"))
    {
        return Err("A key is added from Settings › Research, never sent from the window.".into());
    }
    Ok(url)
}

/// One request, ready to send.
#[derive(Debug)]
pub(crate) struct Request {
    pub url: Url,
    pub headers: Vec<(&'static str, String)>,
}

/// The request for `url` (already checked), with `secret` where `api` takes it.
pub(crate) fn build(api: Api, mut url: Url, secret: Option<&str>) -> Result<Request, String> {
    let mut headers = vec![
        ("User-Agent", USER_AGENT.to_string()),
        ("Accept", api.accept().to_string()),
    ];
    match (api, secret) {
        (Api::GithubRepos, secret) => {
            headers.push(("X-GitHub-Api-Version", "2022-11-28".to_string()));
            if let Some(token) = secret {
                headers.push(("Authorization", format!("Bearer {token}")));
            }
        }
        (Api::SemanticScholar, Some(key)) => headers.push(("x-api-key", key.to_string())),
        (Api::SemanticScholar, None) => {
            return Err("Semantic Scholar needs its free API key: it refuses requests without one (429). Add the key in Settings › Research › Research keys.".into());
        }
        (Api::OpenAlex, Some(key)) => {
            url.query_pairs_mut().append_pair("api_key", key);
        }
        _ => {}
    }
    Ok(Request { url, headers })
}

/// What a refused request means, in words that name the API and never repeat
/// anything from the request.
pub(crate) fn status_notice(api: Api, status: u16, keyed: bool) -> String {
    let name = api.name();
    match status {
        401 | 403 if keyed => format!("{name} refused the saved key or sign-in. Check it in Settings › Research or Settings › Connectors."),
        403 if api == Api::GithubRepos => format!("{name} is limiting searches (403). Wait a minute, or add a GitHub connector in Settings › Connectors for a higher limit."),
        401 | 403 => format!("{name} refused the request ({status})."),
        404 if api == Api::Pypi => format!("{name} has no package by that name (404)."),
        404 => format!("{name} found nothing at that address (404)."),
        429 if api == Api::OpenAlex && !keyed => format!("{name} is limiting requests (429): without a key it shares a small daily budget. Add a free key in Settings › Research › Research keys."),
        429 => format!("{name} is limiting requests (429). Try again later."),
        500..=599 => format!("{name} had a server error ({status})."),
        _ => format!("{name} could not answer ({status})."),
    }
}

/// Sends `request`; the answer's body, or a notice naming the API.
fn send(api: Api, request: Request, keyed: bool) -> Result<String, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(TIMEOUT)
        .redirects(0)
        .build();
    let mut call = agent.get(request.url.as_str());
    for (name, value) in &request.headers {
        call = call.set(name, value);
    }
    let response = match call.call() {
        Ok(response) => response,
        Err(ureq::Error::Status(status, _)) => return Err(status_notice(api, status, keyed)),
        Err(ureq::Error::Transport(transport)) => {
            return Err(format!(
                "Couldn't reach {} ({}).",
                api.name(),
                transport.kind()
            ))
        }
    };
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(MAX_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|_| format!("{}'s answer could not be read.", api.name()))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// The GitHub token connector research signs in with: the one Settings ›
/// Research picked (`wanted`) when it still is one, else the first.
pub(crate) fn github_sign_in<'a>(
    connectors: &'a [crate::connectors::Record],
    wanted: Option<&str>,
) -> Option<&'a crate::connectors::Record> {
    let token = |c: &&crate::connectors::Record| c.kind == "github" && c.auth == "token";
    wanted
        .and_then(|id| connectors.iter().filter(token).find(|c| c.id == id))
        .or_else(|| connectors.iter().find(token))
}

/// The secret `api` is asked with now, if it has one saved.
fn secret_for(
    app: &AppHandle,
    api: Api,
    connector_id: Option<&str>,
) -> Result<Option<String>, String> {
    match api {
        Api::GithubRepos => {
            let connectors = crate::connectors::all(app)?;
            github_sign_in(&connectors, connector_id)
                .map(|record| crate::connectors::secret(&record.id, "GITHUB_TOKEN"))
                .transpose()
        }
        _ => match api.key_name() {
            Some(name) => crate::provider_keys::saved_key(&api.store_id(), name),
            None => Ok(None),
        },
    }
}

/// One GET of a research API for `watchman app research`: `url` checked as
/// `source`'s own, with the owner's key or sign-in added here. The answer's
/// body (results only, no key) for the window to read.
#[tauri::command]
pub async fn research_api_get(
    app: AppHandle,
    source: String,
    url: String,
    connector_id: Option<String>,
) -> Result<String, String> {
    let api = Api::parse(&source)?;
    let url = checked_url(api, &url)?;
    tauri::async_runtime::spawn_blocking(move || {
        let secret = secret_for(&app, api, connector_id.as_deref())?;
        let keyed = secret.is_some();
        send(api, build(api, url, secret.as_deref())?, keyed)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "test-KEY-0123456789";

    fn header<'a>(request: &'a Request, name: &str) -> Option<&'a str> {
        request
            .headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    /// One address each source's window side builds (`repos.ts`, `papers.ts`, `packages.ts`).
    fn sample(api: Api) -> &'static str {
        match api {
            Api::GithubRepos => "https://api.github.com/search/repositories?q=tauri&per_page=5",
            Api::HfModels => "https://huggingface.co/api/models?search=whisper&limit=5&sort=downloads&direction=-1",
            Api::HfPapers => "https://huggingface.co/api/daily_papers?limit=50",
            Api::SemanticScholar => "https://api.semanticscholar.org/graph/v1/paper/search?query=rag&limit=5&fields=title,url",
            Api::OpenAlex => "https://api.openalex.org/works?search=rag&per-page=5",
            Api::Arxiv => "https://export.arxiv.org/api/query?search_query=all%3Arag&max_results=5",
            Api::Crates => "https://crates.io/api/v1/crates?q=serde&per_page=5",
            Api::Npm => "https://registry.npmjs.org/-/v1/search?text=react&size=5",
            Api::Pypi => "https://pypi.org/pypi/requests/json",
        }
    }

    /// Fails if a source's id stops matching the window's, or two share one.
    #[test]
    fn every_source_parses_by_its_own_id() {
        for api in ALL {
            assert_eq!(Api::parse(api.id()), Ok(api));
        }
        assert!(Api::parse("web").is_err());
        assert!(Api::parse("").is_err());
    }

    /// Fails if an address can leave its API's host or path, so a key could
    /// be sent elsewhere: another host, a look-alike, http, a port, a user,
    /// another path, another API's address, or a key the window put in.
    #[test]
    fn an_address_is_sent_only_to_its_own_api() {
        for api in ALL {
            assert!(checked_url(api, sample(api)).is_ok(), "{api:?}");
            for other in ALL.into_iter().filter(|other| *other != api) {
                assert!(
                    checked_url(api, sample(other)).is_err(),
                    "{api:?} took {other:?}'s address"
                );
            }
        }
        for raw in [
            "http://api.github.com/search/repositories?q=x",
            "https://api.github.com.evil.example/search/repositories?q=x",
            "https://evil.example/search/repositories?q=x",
            "https://api.github.com:8443/search/repositories?q=x",
            "https://user:pw@api.github.com/search/repositories?q=x",
            "https://api.github.com/user",
            "https://api.github.com/search/repositories/../../user",
            "https://api.github.com/search/repositories?q=x#frag",
            "not an address",
        ] {
            assert!(checked_url(Api::GithubRepos, raw).is_err(), "{raw}");
        }
        assert!(checked_url(
            Api::OpenAlex,
            "https://api.openalex.org/works?search=x&api_key=planted"
        )
        .is_err());
        assert!(checked_url(
            Api::OpenAlex,
            "https://api.openalex.org/works?search=x&API_KEY=planted"
        )
        .is_err());
        for raw in [
            "https://pypi.org/pypi/requests/json",
            "https://pypi.org/pypi/python-dateutil/json",
            "https://pypi.org/pypi/zope.interface/json",
        ] {
            assert!(checked_url(Api::Pypi, raw).is_ok(), "{raw}");
        }
        for raw in [
            "https://pypi.org/pypi/requests/2.0/json",
            "https://pypi.org/pypi//json",
            "https://pypi.org/simple/requests/",
            "https://pypi.org/pypi/a%2Fb/json",
        ] {
            assert!(checked_url(Api::Pypi, raw).is_err(), "{raw}");
        }
    }

    /// Fails if a key goes anywhere but where its API takes it, a request goes
    /// without the User-Agent crates.io and GitHub require, or Semantic
    /// Scholar is asked without the key it refuses keyless requests for.
    #[test]
    fn keys_go_only_where_each_api_takes_them() {
        for api in ALL {
            let request = build(api, checked_url(api, sample(api)).unwrap(), None);
            if api == Api::SemanticScholar {
                let why = request.unwrap_err();
                assert!(why.contains("API key") && why.contains("Settings"), "{why}");
                continue;
            }
            let request = request.unwrap();
            assert!(
                header(&request, "User-Agent").is_some_and(|ua| ua.starts_with("Watchman/")),
                "{api:?}"
            );
            assert!(
                header(&request, "Authorization").is_none()
                    && header(&request, "x-api-key").is_none(),
                "{api:?}"
            );
            assert!(!request.url.as_str().contains("api_key"), "{api:?}");
        }
        let github = build(
            Api::GithubRepos,
            checked_url(Api::GithubRepos, sample(Api::GithubRepos)).unwrap(),
            Some(KEY),
        )
        .unwrap();
        assert_eq!(
            header(&github, "Authorization"),
            Some(format!("Bearer {KEY}").as_str())
        );
        assert_eq!(
            header(&github, "Accept"),
            Some("application/vnd.github+json")
        );
        assert!(!github.url.as_str().contains(KEY));
        let scholar = build(
            Api::SemanticScholar,
            checked_url(Api::SemanticScholar, sample(Api::SemanticScholar)).unwrap(),
            Some(KEY),
        )
        .unwrap();
        assert_eq!(header(&scholar, "x-api-key"), Some(KEY));
        assert!(!scholar.url.as_str().contains(KEY));
        let openalex = build(
            Api::OpenAlex,
            checked_url(Api::OpenAlex, sample(Api::OpenAlex)).unwrap(),
            Some(KEY),
        )
        .unwrap();
        assert_eq!(
            openalex
                .url
                .query_pairs()
                .find(|(n, _)| n == "api_key")
                .map(|(_, v)| v.into_owned()),
            Some(KEY.to_string())
        );
        assert!(header(&openalex, "Authorization").is_none());
        // The sources with no key ignore one handed in by mistake.
        let crates = build(
            Api::Crates,
            checked_url(Api::Crates, sample(Api::Crates)).unwrap(),
            Some(KEY),
        )
        .unwrap();
        assert!(!format!("{crates:?}").contains(KEY));
    }

    /// Fails if a refusal stops naming the API or what to do, or ever repeats
    /// the request (where a key could be).
    #[test]
    fn refusals_name_the_api_and_the_way_out() {
        for api in ALL {
            for status in [400, 401, 403, 404, 429, 500, 503] {
                for keyed in [false, true] {
                    let notice = status_notice(api, status, keyed);
                    assert!(notice.contains(api.name()), "{notice}");
                    assert!(!notice.contains("http"), "{notice}");
                }
            }
        }
        assert!(status_notice(Api::OpenAlex, 429, false).contains("daily budget"));
        assert!(status_notice(Api::GithubRepos, 403, false).contains("GitHub connector"));
        assert!(status_notice(Api::SemanticScholar, 403, true).contains("Settings"));
        assert!(status_notice(Api::Pypi, 404, false).contains("no package"));
    }

    fn record(id: &str, kind: &str, auth: &str) -> crate::connectors::Record {
        crate::connectors::Record {
            id: id.into(),
            kind: kind.into(),
            label: id.into(),
            auth: auth.into(),
            profile: String::new(),
            config: Default::default(),
            created_at: 0,
        }
    }

    /// Fails if the sign-in is taken from a connector that is not a GitHub
    /// token, or the one Settings picked is passed over for another.
    #[test]
    fn the_github_sign_in_is_the_picked_token_connector_else_the_first() {
        let list = vec![
            record("r1", "reddit", "api"),
            record("g1", "github", "token"),
            record("g2", "github", "token"),
        ];
        assert_eq!(
            github_sign_in(&list, Some("g2")).map(|c| c.id.as_str()),
            Some("g2")
        );
        assert_eq!(
            github_sign_in(&list, None).map(|c| c.id.as_str()),
            Some("g1")
        );
        assert_eq!(
            github_sign_in(&list, Some("gone")).map(|c| c.id.as_str()),
            Some("g1")
        );
        assert_eq!(
            github_sign_in(&list, Some("r1")).map(|c| c.id.as_str()),
            Some("g1")
        );
        assert!(github_sign_in(&list[..1], None).is_none());
    }

    /// Fails if the keys Settings saves stop being the ones read here.
    #[test]
    fn the_two_keys_are_stored_under_research_names() {
        assert_eq!(Api::SemanticScholar.store_id(), "research-semantic-scholar");
        assert_eq!(Api::OpenAlex.store_id(), "research-openalex");
        let keyed: Vec<Api> = ALL
            .into_iter()
            .filter(|api| api.key_name().is_some())
            .collect();
        assert_eq!(keyed, [Api::SemanticScholar, Api::OpenAlex]);
    }
}
