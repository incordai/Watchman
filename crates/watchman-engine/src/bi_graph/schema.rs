//! Canonical Business Intelligence prospect graph schema, domain deduplication,
//! strict separation between Investors (`bi_investors`) and Users/Customers (`bi_organizations`),
//! 3-axis scoring (Sales / Fundraising / Partnerships), and ACID `redb` storage.
//!
//! Topic: prospect intelligence graph

#![deny(unsafe_code)]

// Import weak-reference handle cache primitives so concurrent in-process threads share one `redb::Database`.
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};

use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition};
use serde::{Deserialize, Serialize};
use serde::de::DeserializeOwned;

/// `redb` table storing Users / Customer Companies (`org:*`), strictly separate from Investors.
/// Topic: prospect intelligence graph
const T_ORGANIZATIONS: TableDefinition<&str, &[u8]> = TableDefinition::new("bi_organizations");
/// `redb` table storing Investors / VCs (`inv:*`), strictly separate from Users / Customer Companies.
/// Topic: prospect intelligence graph
const T_INVESTORS: TableDefinition<&str, &[u8]> = TableDefinition::new("bi_investors");
/// `redb` table storing live hiring, funding, and AI-adoption opportunity signals (`opp:*`).
/// Topic: prospect intelligence graph
const T_OPPORTUNITIES: TableDefinition<&str, &[u8]> = TableDefinition::new("bi_opportunities");
/// `redb` table storing publicly listed VC partners and company representatives (`rep:*`).
/// Topic: prospect intelligence graph
const T_REPRESENTATIVES: TableDefinition<&str, &[u8]> = TableDefinition::new("bi_representatives");
/// `redb` table storing typed prospect-graph relationships (`REPRESENTS`, `INVESTS_IN`).
/// Topic: prospect intelligence graph
const T_EDGES: TableDefinition<&str, &[u8]> = TableDefinition::new("bi_edges");
/// `redb` table storing incremental per-source delta sync cursors and last sync timestamps.
/// Topic: prospect intelligence graph
const T_CURSORS: TableDefinition<&str, &[u8]> = TableDefinition::new("bi_cursors");
/// `redb` table storing owner opt-out suppression domains excluded from prospect queries.
/// Topic: prospect intelligence graph
const T_SUPPRESSIONS: TableDefinition<&str, &[u8]> = TableDefinition::new("bi_suppressions");

/// Scoring & outreach segmentation axis (strictly separating Users/Sales, Investors/Funding, Partnerships).
/// Topic: prospect intelligence graph
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BiSegment {
    Sales,
    Funding,
    Partnerships,
}

impl BiSegment {
    /// Parses a user/CLI segment name into [`BiSegment`].
    /// Topic: prospect intelligence graph
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "funding" | "fundraising" | "vc" | "investors" | "investor" => Self::Funding,
            "partnerships" | "partner" | "partners" | "strategic" => Self::Partnerships,
            _ => Self::Sales,
        }
    }
}

/// Canonical Organization / User-Company record stored strictly in `bi_organizations` (NEVER mixed with investors).
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiOrganization {
    pub id: String,
    pub domain: String,
    pub name: String,
    pub segment: String,
    pub geography: String,
    pub industry: String,
    pub description: String,
    pub website: String,
    pub status: String,
    pub team_size: Option<u32>,
    pub is_hiring: bool,
    pub ai_adopted: bool,
    pub ats_provider: Option<String>,
    pub ats_slug: Option<String>,
    pub tags: Vec<String>,
    pub source_ids: BTreeMap<String, String>,
    pub sales_score: u32,
    pub partnership_score: u32,
    pub first_observed_unix: i64,
    pub last_observed_unix: i64,
    pub verified_unix: Option<i64>,
    pub inmem_node_id: Option<String>,
}

/// Canonical Investor / VC / Fund record stored strictly in `bi_investors` (NEVER mixed with users/customers).
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiInvestor {
    pub id: String,
    pub domain: String,
    pub name: String,
    pub firm_type: String,
    pub geography: String,
    pub stages: Vec<String>,
    pub sectors: Vec<String>,
    pub check_min_usd: Option<u64>,
    pub check_max_usd: Option<u64>,
    pub check_bands: Vec<String>,
    pub thesis: String,
    pub website: String,
    pub pitch_url: Option<String>,
    pub pitch_method: Option<String>,
    pub linkedin_url: Option<String>,
    pub x_url: Option<String>,
    pub partners: Vec<String>,
    pub portfolio: Vec<String>,
    pub source_ids: BTreeMap<String, String>,
    pub funding_score: u32,
    pub first_observed_unix: i64,
    pub last_observed_unix: i64,
    pub inmem_node_id: Option<String>,
}

/// Live opportunity or adoption signal (`hiring`, `funding_round`, `ai_adoption`, `launch`).
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiOpportunity {
    pub id: String,
    pub org_id: String,
    pub org_name: String,
    pub event_type: String,
    pub classification: String,
    pub title: String,
    pub evidence_excerpt: String,
    pub source_name: String,
    pub source_url: String,
    pub observed_unix: i64,
    pub fit_score: u32,
    pub inmem_node_id: Option<String>,
}

/// Publicly attributed organization/fund representative (e.g., partner from CC-BY directory or team page).
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiRepresentative {
    pub id: String,
    pub name: String,
    pub role: String,
    pub parent_id: String,
    pub parent_name: String,
    pub public_url: Option<String>,
    pub source_name: String,
    pub review_status: String,
    pub observed_unix: i64,
}

/// Directed relationship edge inside `prospect_graph.redb`.
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiGraphEdge {
    pub id: String,
    pub from_id: String,
    pub to_id: String,
    pub kind: String,
    pub source_name: String,
    pub weight: f32,
    pub observed_unix: i64,
}

/// Per-source sync cursor for incremental delta refresh without re-crawling unchanged directories.
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiSourceCursor {
    pub source: String,
    pub last_sync_unix: i64,
    pub last_record_count: usize,
    pub last_delta_count: usize,
    pub cursor_token: String,
    pub last_status: String,
    pub last_error: Option<String>,
}

/// Summary statistics of `prospect_graph.redb` with strict investor vs. user/company counts.
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiStats {
    pub db_path: String,
    pub db_bytes: u64,
    pub organizations: usize,
    pub investors: usize,
    pub opportunities: usize,
    pub representatives: usize,
    pub edges: usize,
    pub suppressions: usize,
    pub hiring_orgs: usize,
    pub ai_adopted_orgs: usize,
    pub synced_graph_nodes: usize,
    pub cursors: Vec<BiSourceCursor>,
}

/// Result summary from a full build or incremental delta refresh.
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiIngestReport {
    pub mode: String,
    pub db_path: String,
    pub sources_run: Vec<String>,
    pub sources_failed: Vec<String>,
    pub added_or_updated_orgs: usize,
    pub added_or_updated_investors: usize,
    pub added_or_updated_opps: usize,
    pub added_or_updated_reps: usize,
    pub added_or_updated_edges: usize,
    pub stats: BiStats,
}

/// Summary of syncing top high-fit BI records into Inmem's live Knowledge Graph.
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiSyncReport {
    pub scope: String,
    pub investors_synced: usize,
    pub organizations_synced: usize,
    pub opportunities_synced: usize,
    pub edges_linked: usize,
    pub skipped_existing: usize,
    pub errors: Vec<String>,
}

/// Normalizes a website URL or domain into a lowercase root host (e.g. `https://www.Anthropic.com/about` -> `anthropic.com`).
/// Topic: prospect intelligence graph
pub fn normalize_domain(raw: &str) -> String {
    let mut s = raw.trim().to_ascii_lowercase();
    for prefix in ["https://", "http://"] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.to_string();
        }
    }
    if let Some((host, _)) = s.split_once('/') {
        s = host.to_string();
    }
    if let Some((host, _)) = s.split_once('?') {
        s = host.to_string();
    }
    if let Some((host, _)) = s.split_once('#') {
        s = host.to_string();
    }
    if let Some((host, _)) = s.split_once(':') {
        s = host.to_string();
    }
    if let Some(rest) = s.strip_prefix("www.") {
        s = rest.to_string();
    }
    s = s.trim_matches('.').to_string();
    let ignored = [
        "linkedin.com",
        "twitter.com",
        "x.com",
        "github.com",
        "youtube.com",
        "medium.com",
        "substack.com",
        "crunchbase.com",
        "ycombinator.com",
        "vclist.org",
        "findfunding.vc",
        "dealroom.co",
        "news.ycombinator.com",
    ];
    if s.is_empty() || !s.contains('.') || ignored.iter().any(|bad| s == *bad) {
        String::new()
    } else {
        s
    }
}

/// Builds a stable lowercase ASCII slug from an entity name.
/// Topic: prospect intelligence graph
pub fn slugify(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    out.trim_matches('-').chars().take(64).collect()
}

/// Classifies an organization into Watchman target segments (`ai_infra`, `dev_tools`, `enterprise_ai`, `startup`).
/// Topic: prospect intelligence graph
pub fn classify_org_segment(name: &str, industry: &str, description: &str, tags: &[String]) -> String {
    let hay = format!(
        "{} {} {} {}",
        name.to_ascii_lowercase(),
        industry.to_ascii_lowercase(),
        description.to_ascii_lowercase(),
        tags.join(" ").to_ascii_lowercase()
    );
    if ["gpu", "inference", "vector", "llm", "model host", "ai infra", "orchestration", "agentic", "ai agent"]
        .iter()
        .any(|k| hay.contains(k))
    {
        "ai_infra".into()
    } else if ["developer", "devtools", "dev tools", "ci/cd", "ide", "coding", "code review", "open source", "sdk", "api", "rust", "engineering"]
        .iter()
        .any(|k| hay.contains(k))
    {
        "dev_tools".into()
    } else if ["enterprise", "copilot", "automation", "workflow", "b2b", "saas", "security", "compliance", "ai"]
        .iter()
        .any(|k| hay.contains(k))
    {
        "enterprise_ai".into()
    } else {
        "startup".into()
    }
}

/// Scores an organization (0–100) for **Sales / User** fit (Watchman / Incord AI engineering workspace).
/// Topic: prospect intelligence graph
pub fn score_organization_sales(org: &BiOrganization) -> u32 {
    let mut score: u32 = 20;
    match org.segment.as_str() {
        "ai_infra" => score += 30,
        "dev_tools" => score += 30,
        "enterprise_ai" => score += 20,
        _ => score += 5,
    }
    if org.is_hiring {
        score += 18;
    }
    if org.ai_adopted {
        score += 16;
    }
    if !org.domain.is_empty() {
        score += 6;
    }
    if let Some(sz) = org.team_size
        && (5..=2000).contains(&sz)
    {
        score += 8;
    }
    if org.source_ids.len() >= 2 {
        score += 6;
    }
    score.min(100)
}

/// Scores an organization (0–100) for **Strategic Partnerships** fit (GPU clouds, model hosts, devtools, agencies).
/// Topic: prospect intelligence graph
pub fn score_organization_partnerships(org: &BiOrganization) -> u32 {
    let hay = format!(
        "{} {} {}",
        org.name.to_ascii_lowercase(),
        org.description.to_ascii_lowercase(),
        org.tags.join(" ").to_ascii_lowercase()
    );
    let mut score: u32 = 15;
    if org.segment == "ai_infra" || org.segment == "dev_tools" {
        score += 28;
    }
    for kw in ["gpu", "cloud", "model", "open source", "sdk", "platform", "agency", "marketplace", "integration"] {
        if hay.contains(kw) {
            score += 9;
        }
    }
    if org.ai_adopted {
        score += 10;
    }
    if !org.domain.is_empty() {
        score += 5;
    }
    score.min(100)
}

/// Scores an investor/VC (0–100) for **Fundraising** fit (AI infra, developer tools, open source, Seed/Pre-Seed/Series A).
/// Topic: prospect intelligence graph
pub fn score_investor_funding(inv: &BiInvestor) -> u32 {
    let hay = format!(
        "{} {} {} {}",
        inv.sectors.join(" ").to_ascii_lowercase(),
        inv.stages.join(" ").to_ascii_lowercase(),
        inv.thesis.to_ascii_lowercase(),
        inv.name.to_ascii_lowercase()
    );
    let mut score: u32 = 20;
    for kw in ["ai", "artificial intelligence", "developer", "devtools", "infra", "infrastructure", "open source", "oss", "enterprise", "saas", "deep tech"] {
        if hay.contains(kw) {
            score += 8;
        }
    }
    for st in ["pre-seed", "preseed", "seed", "series a", "early"] {
        if hay.contains(st) {
            score += 10;
            break;
        }
    }
    if inv.pitch_url.as_deref().is_some_and(|u| !u.is_empty()) {
        score += 10;
    }
    if !inv.partners.is_empty() {
        score += 6;
    }
    if inv.source_ids.len() >= 2 {
        score += 8;
    }
    score.min(100)
}

/// Merges two string lists case-insensitively without duplicates.
/// Topic: prospect intelligence graph
fn merge_unique_strings(base: &mut Vec<String>, incoming: &[String]) {
    let mut seen: BTreeSet<String> = base.iter().map(|s| s.to_ascii_lowercase()).collect();
    for item in incoming {
        let clean = item.trim();
        if !clean.is_empty() && seen.insert(clean.to_ascii_lowercase()) {
            base.push(clean.to_string());
        }
    }
}

/// Merges an incoming organization into an existing deduplicated record while keeping provenance.
/// Topic: prospect intelligence graph
pub fn merge_organization(existing: &mut BiOrganization, incoming: BiOrganization) {
    if existing.name.is_empty() && !incoming.name.is_empty() {
        existing.name = incoming.name;
    }
    if existing.domain.is_empty() && !incoming.domain.is_empty() {
        existing.domain = incoming.domain;
    }
    if existing.website.is_empty() && !incoming.website.is_empty() {
        existing.website = incoming.website;
    }
    if existing.geography.is_empty() && !incoming.geography.is_empty() {
        existing.geography = incoming.geography;
    }
    if existing.industry.is_empty() && !incoming.industry.is_empty() {
        existing.industry = incoming.industry;
    }
    if incoming.description.len() > existing.description.len() {
        existing.description = incoming.description;
    }
    if existing.team_size.is_none() {
        existing.team_size = incoming.team_size;
    }
    existing.is_hiring |= incoming.is_hiring;
    existing.ai_adopted |= incoming.ai_adopted;
    if existing.ats_provider.is_none() {
        existing.ats_provider = incoming.ats_provider;
        existing.ats_slug = incoming.ats_slug;
    }
    merge_unique_strings(&mut existing.tags, &incoming.tags);
    for (k, v) in incoming.source_ids {
        existing.source_ids.insert(k, v);
    }
    existing.segment = classify_org_segment(
        &existing.name,
        &existing.industry,
        &existing.description,
        &existing.tags,
    );
    existing.sales_score = score_organization_sales(existing);
    existing.partnership_score = score_organization_partnerships(existing);
    if existing.first_observed_unix == 0
        || (incoming.first_observed_unix > 0 && incoming.first_observed_unix < existing.first_observed_unix)
    {
        existing.first_observed_unix = incoming.first_observed_unix;
    }
    existing.last_observed_unix = existing.last_observed_unix.max(incoming.last_observed_unix);
    if existing.inmem_node_id.is_none() {
        existing.inmem_node_id = incoming.inmem_node_id;
    }
}

/// Merges an incoming investor into an existing deduplicated record while keeping field provenance.
/// Topic: prospect intelligence graph
pub fn merge_investor(existing: &mut BiInvestor, incoming: BiInvestor) {
    if existing.name.is_empty() && !incoming.name.is_empty() {
        existing.name = incoming.name;
    }
    if existing.domain.is_empty() && !incoming.domain.is_empty() {
        existing.domain = incoming.domain;
    }
    if existing.firm_type.is_empty() && !incoming.firm_type.is_empty() {
        existing.firm_type = incoming.firm_type;
    }
    if existing.geography.is_empty() && !incoming.geography.is_empty() {
        existing.geography = incoming.geography;
    }
    if existing.website.is_empty() && !incoming.website.is_empty() {
        existing.website = incoming.website;
    }
    if incoming.thesis.len() > existing.thesis.len() {
        existing.thesis = incoming.thesis;
    }
    if existing.check_min_usd.is_none() {
        existing.check_min_usd = incoming.check_min_usd;
    }
    if existing.check_max_usd.is_none() {
        existing.check_max_usd = incoming.check_max_usd;
    }
    if existing.pitch_url.is_none() {
        existing.pitch_url = incoming.pitch_url;
    }
    if existing.pitch_method.is_none() {
        existing.pitch_method = incoming.pitch_method;
    }
    if existing.linkedin_url.is_none() {
        existing.linkedin_url = incoming.linkedin_url;
    }
    if existing.x_url.is_none() {
        existing.x_url = incoming.x_url;
    }
    merge_unique_strings(&mut existing.stages, &incoming.stages);
    merge_unique_strings(&mut existing.sectors, &incoming.sectors);
    merge_unique_strings(&mut existing.check_bands, &incoming.check_bands);
    merge_unique_strings(&mut existing.partners, &incoming.partners);
    merge_unique_strings(&mut existing.portfolio, &incoming.portfolio);
    for (k, v) in incoming.source_ids {
        existing.source_ids.insert(k, v);
    }
    existing.funding_score = score_investor_funding(existing);
    if existing.first_observed_unix == 0
        || (incoming.first_observed_unix > 0 && incoming.first_observed_unix < existing.first_observed_unix)
    {
        existing.first_observed_unix = incoming.first_observed_unix;
    }
    existing.last_observed_unix = existing.last_observed_unix.max(incoming.last_observed_unix);
    if existing.inmem_node_id.is_none() {
        existing.inmem_node_id = incoming.inmem_node_id;
    }
}

/// Process-wide weak cache of open `prospect_graph.redb` handles so concurrent threads
/// (UI refresh, Uma tools, background delta watch) share one `Arc<Database>` without lock
/// conflicts, while releasing the OS file lock immediately once all handles drop.
/// Topic: prospect intelligence graph
static OPEN_BI_DBS: OnceLock<Mutex<HashMap<PathBuf, Weak<Database>>>> = OnceLock::new();

/// Pure-Rust ACID `redb` handle for `prospect_graph.redb`.
/// Topic: prospect intelligence graph
pub struct BiGraphStore {
    db: Arc<Database>,
    path: PathBuf,
}

impl BiGraphStore {
    /// Opens or creates `prospect_graph.redb` at `path` (reusing an active in-process handle
    /// when present) and ensures all 7 typed tables exist.
    /// Topic: prospect intelligence graph
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent).map_err(|e| format!("create_dir_all: {e}"))?;
        }
        let cache = OPEN_BI_DBS.get_or_init(|| Mutex::new(HashMap::new()));
        let key = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let mut guard = cache.lock().map_err(|e| format!("bi db lock poisoned: {e}"))?;
        if let Some(existing) = guard.get(&key).and_then(Weak::upgrade) {
            return Ok(Self {
                db: existing,
                path: path.to_path_buf(),
            });
        }
        let db = Arc::new(
            Database::create(path).map_err(|e| format!("open {}: {e}", path.display()))?,
        );
        let w = db.begin_write().map_err(|e| e.to_string())?;
        {
            let _ = w.open_table(T_ORGANIZATIONS).map_err(|e| e.to_string())?;
            let _ = w.open_table(T_INVESTORS).map_err(|e| e.to_string())?;
            let _ = w.open_table(T_OPPORTUNITIES).map_err(|e| e.to_string())?;
            let _ = w.open_table(T_REPRESENTATIVES).map_err(|e| e.to_string())?;
            let _ = w.open_table(T_EDGES).map_err(|e| e.to_string())?;
            let _ = w.open_table(T_CURSORS).map_err(|e| e.to_string())?;
            let _ = w.open_table(T_SUPPRESSIONS).map_err(|e| e.to_string())?;
        }
        w.commit().map_err(|e| e.to_string())?;
        let canon = std::fs::canonicalize(path).unwrap_or(key);
        guard.insert(canon, Arc::downgrade(&db));
        Ok(Self {
            db,
            path: path.to_path_buf(),
        })
    }

    /// Returns the filesystem path of this `prospect_graph.redb`.
    /// Topic: prospect intelligence graph
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Batch-upserts organizations (`bi_organizations`, strictly separated from `bi_investors`).
    /// Topic: prospect intelligence graph
    pub fn upsert_organizations(&self, items: Vec<BiOrganization>) -> Result<usize, String> {
        if items.is_empty() {
            return Ok(0);
        }
        let w = self.db.begin_write().map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut tbl = w.open_table(T_ORGANIZATIONS).map_err(|e| e.to_string())?;
            for mut inc in items {
                if inc.id.trim().is_empty() {
                    continue;
                }
                inc.sales_score = score_organization_sales(&inc);
                inc.partnership_score = score_organization_partnerships(&inc);
                let merged = if let Some(raw) = tbl.get(inc.id.as_str()).map_err(|e| e.to_string())? {
                    let mut ex: BiOrganization =
                        serde_json::from_slice(raw.value()).unwrap_or_default();
                    drop(raw);
                    merge_organization(&mut ex, inc);
                    ex
                } else {
                    inc
                };
                let bytes = serde_json::to_vec(&merged).map_err(|e| e.to_string())?;
                tbl.insert(merged.id.as_str(), bytes.as_slice())
                    .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        w.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    /// Batch-upserts investors (`bi_investors`, strictly separated from `bi_organizations`).
    /// Topic: prospect intelligence graph
    pub fn upsert_investors(&self, items: Vec<BiInvestor>) -> Result<usize, String> {
        if items.is_empty() {
            return Ok(0);
        }
        let w = self.db.begin_write().map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut tbl = w.open_table(T_INVESTORS).map_err(|e| e.to_string())?;
            for mut inc in items {
                if inc.id.trim().is_empty() {
                    continue;
                }
                inc.funding_score = score_investor_funding(&inc);
                let merged = if let Some(raw) = tbl.get(inc.id.as_str()).map_err(|e| e.to_string())? {
                    let mut ex: BiInvestor =
                        serde_json::from_slice(raw.value()).unwrap_or_default();
                    drop(raw);
                    merge_investor(&mut ex, inc);
                    ex
                } else {
                    inc
                };
                let bytes = serde_json::to_vec(&merged).map_err(|e| e.to_string())?;
                tbl.insert(merged.id.as_str(), bytes.as_slice())
                    .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        w.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    /// Batch-upserts opportunity signals inside one write transaction.
    /// Topic: prospect intelligence graph
    pub fn upsert_opportunities(&self, items: Vec<BiOpportunity>) -> Result<usize, String> {
        if items.is_empty() {
            return Ok(0);
        }
        let w = self.db.begin_write().map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut tbl = w.open_table(T_OPPORTUNITIES).map_err(|e| e.to_string())?;
            for mut inc in items {
                if inc.id.trim().is_empty() {
                    continue;
                }
                if let Some(raw) = tbl.get(inc.id.as_str()).map_err(|e| e.to_string())? {
                    if let Ok(ex) = serde_json::from_slice::<BiOpportunity>(raw.value())
                        && inc.inmem_node_id.is_none()
                    {
                        inc.inmem_node_id = ex.inmem_node_id;
                    }
                    drop(raw);
                }
                let bytes = serde_json::to_vec(&inc).map_err(|e| e.to_string())?;
                tbl.insert(inc.id.as_str(), bytes.as_slice())
                    .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        w.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    /// Batch-upserts publicly attributed representatives inside one write transaction.
    /// Topic: prospect intelligence graph
    pub fn upsert_representatives(&self, items: Vec<BiRepresentative>) -> Result<usize, String> {
        if items.is_empty() {
            return Ok(0);
        }
        let w = self.db.begin_write().map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut tbl = w.open_table(T_REPRESENTATIVES).map_err(|e| e.to_string())?;
            for inc in items {
                if inc.id.trim().is_empty() {
                    continue;
                }
                let bytes = serde_json::to_vec(&inc).map_err(|e| e.to_string())?;
                tbl.insert(inc.id.as_str(), bytes.as_slice())
                    .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        w.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    /// Batch-upserts graph edges inside one write transaction.
    /// Topic: prospect intelligence graph
    pub fn upsert_edges(&self, items: Vec<BiGraphEdge>) -> Result<usize, String> {
        if items.is_empty() {
            return Ok(0);
        }
        let w = self.db.begin_write().map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut tbl = w.open_table(T_EDGES).map_err(|e| e.to_string())?;
            for inc in items {
                if inc.id.trim().is_empty() {
                    continue;
                }
                let bytes = serde_json::to_vec(&inc).map_err(|e| e.to_string())?;
                tbl.insert(inc.id.as_str(), bytes.as_slice())
                    .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        w.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    /// Saves a source sync cursor into `bi_cursors`.
    /// Topic: prospect intelligence graph
    pub fn save_cursor(&self, cursor: &BiSourceCursor) -> Result<(), String> {
        let w = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut tbl = w.open_table(T_CURSORS).map_err(|e| e.to_string())?;
            let bytes = serde_json::to_vec(cursor).map_err(|e| e.to_string())?;
            tbl.insert(cursor.source.as_str(), bytes.as_slice())
                .map_err(|e| e.to_string())?;
        }
        w.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Loads one source sync cursor by `source` name.
    /// Topic: prospect intelligence graph
    pub fn get_cursor(&self, source: &str) -> Option<BiSourceCursor> {
        let r = self.db.begin_read().ok()?;
        let tbl = r.open_table(T_CURSORS).ok()?;
        let raw = tbl.get(source).ok()??;
        serde_json::from_slice(raw.value()).ok()
    }

    /// Reads every JSON-serialized row from a table cleanly.
    /// Topic: prospect intelligence graph
    fn read_all<T: DeserializeOwned>(&self, def: TableDefinition<&str, &[u8]>) -> Result<Vec<T>, String> {
        let r = self.db.begin_read().map_err(|e| e.to_string())?;
        let tbl = r.open_table(def).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for entry in tbl.iter().map_err(|e| e.to_string())? {
            let (_, v) = entry.map_err(|e| e.to_string())?;
            if let Ok(parsed) = serde_json::from_slice::<T>(v.value()) {
                out.push(parsed);
            }
        }
        Ok(out)
    }

    /// Loads all user/customer organizations from `bi_organizations`.
    /// Topic: prospect intelligence graph
    pub fn list_organizations(&self) -> Result<Vec<BiOrganization>, String> {
        self.read_all(T_ORGANIZATIONS)
    }

    /// Loads all investors from `bi_investors`.
    /// Topic: prospect intelligence graph
    pub fn list_investors(&self) -> Result<Vec<BiInvestor>, String> {
        self.read_all(T_INVESTORS)
    }

    /// Loads all opportunity signals from `bi_opportunities`.
    /// Topic: prospect intelligence graph
    pub fn list_opportunities(&self) -> Result<Vec<BiOpportunity>, String> {
        self.read_all(T_OPPORTUNITIES)
    }

    /// Loads all representatives from `bi_representatives`.
    /// Topic: prospect intelligence graph
    pub fn list_representatives(&self) -> Result<Vec<BiRepresentative>, String> {
        self.read_all(T_REPRESENTATIVES)
    }

    /// Loads all graph edges from `bi_edges`.
    /// Topic: prospect intelligence graph
    pub fn list_edges(&self) -> Result<Vec<BiGraphEdge>, String> {
        self.read_all(T_EDGES)
    }

    /// Loads all source cursors from `bi_cursors`.
    /// Topic: prospect intelligence graph
    pub fn list_cursors(&self) -> Result<Vec<BiSourceCursor>, String> {
        self.read_all(T_CURSORS)
    }

    /// Records an opt-out / suppression key (domain or ID) strictly separate from intelligence tables.
    /// Topic: prospect intelligence graph
    pub fn add_suppression(&self, key: &str, reason: &str) -> Result<(), String> {
        let norm = key.trim().to_ascii_lowercase();
        if norm.is_empty() {
            return Ok(());
        }
        let w = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut tbl = w.open_table(T_SUPPRESSIONS).map_err(|e| e.to_string())?;
            tbl.insert(norm.as_str(), reason.as_bytes())
                .map_err(|e| e.to_string())?;
        }
        w.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Returns all suppressed domain/entity keys.
    /// Topic: prospect intelligence graph
    pub fn list_suppressions(&self) -> Result<BTreeSet<String>, String> {
        let r = self.db.begin_read().map_err(|e| e.to_string())?;
        let tbl = r.open_table(T_SUPPRESSIONS).map_err(|e| e.to_string())?;
        let mut out = BTreeSet::new();
        for entry in tbl.iter().map_err(|e| e.to_string())? {
            let (k, _) = entry.map_err(|e| e.to_string())?;
            out.insert(k.value().to_string());
        }
        Ok(out)
    }

    /// Computes live aggregate statistics across all 7 `prospect_graph.redb` tables.
    /// Topic: prospect intelligence graph
    pub fn stats(&self) -> Result<BiStats, String> {
        let orgs = self.list_organizations()?;
        let invs = self.list_investors()?;
        let opps = self.list_opportunities()?;
        let reps = self.list_representatives()?;
        let edges = self.list_edges()?;
        let cursors = self.list_cursors()?;
        let supps = self.list_suppressions()?;
        let db_bytes = std::fs::metadata(&self.path).map(|m| m.len()).unwrap_or(0);
        let hiring_orgs = orgs.iter().filter(|o| o.is_hiring).count();
        let ai_adopted_orgs = orgs.iter().filter(|o| o.ai_adopted).count();
        let synced_graph_nodes = orgs.iter().filter(|o| o.inmem_node_id.is_some()).count()
            + invs.iter().filter(|i| i.inmem_node_id.is_some()).count()
            + opps.iter().filter(|o| o.inmem_node_id.is_some()).count();
        Ok(BiStats {
            db_path: self.path.to_string_lossy().to_string(),
            db_bytes,
            organizations: orgs.len(),
            investors: invs.len(),
            opportunities: opps.len(),
            representatives: reps.len(),
            edges: edges.len(),
            suppressions: supps.len(),
            hiring_orgs,
            ai_adopted_orgs,
            synced_graph_nodes,
            cursors,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies schema normalization, segment classification, and separate 3-axis scoring
    /// for Users/Companies (`bi_organizations`) vs. Investors (`bi_investors`).
    /// Topic: tests
    #[test]
    fn schema_normalizes_domains_and_scores_investors_separately_from_orgs() {
        assert_eq!(normalize_domain("https://www.Anthropic.com/research"), "anthropic.com");
        assert_eq!(normalize_domain("https://x.com/incordai"), "");
        // Verify both `ai_infra` and `dev_tools` segment classification cleanly.
        assert_eq!(
            classify_org_segment("Acme AI", "Infrastructure", "GPU LLM inference orchestration", &[]),
            "ai_infra"
        );
        assert_eq!(
            classify_org_segment("Acme Dev", "DevTools", "Coding SDK and CI/CD platform", &[]),
            "dev_tools"
        );

        // Provide partnership-relevant description so sales and partnership axes are both exercised.
        let org = BiOrganization {
            id: "org:acme.ai".into(),
            domain: "acme.ai".into(),
            name: "Acme AI".into(),
            segment: "ai_infra".into(),
            description: "GPU cloud SDK platform for AI models".into(),
            is_hiring: true,
            ai_adopted: true,
            ..Default::default()
        };
        assert!(score_organization_sales(&org) >= 75);
        assert!(score_organization_partnerships(&org) >= 60);

        // Provide an AI infra/open-source thesis so thesis keyword scoring is exercised too.
        let inv = BiInvestor {
            id: "inv:vc.example".into(),
            domain: "vc.example".into(),
            name: "Example Seed VC".into(),
            stages: vec!["Seed".into()],
            sectors: vec!["AI".into(), "Developer Tools".into()],
            thesis: "Seed capital for AI infrastructure and open source engineering tools.".into(),
            pitch_url: Some("https://vc.example/pitch".into()),
            ..Default::default()
        };
        assert!(score_investor_funding(&inv) >= 60);
    }
}
