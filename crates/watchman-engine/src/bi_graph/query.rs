//! Sub-millisecond local `redb` query engine over `prospect_graph.redb` + idempotent
//! sync of top-scored Investors, Organizations, Opportunities, and edges into Inmem's
//! live Knowledge Graph (`POST /v1/memory/graph/nodes` on `:9180`).
//!
//! Topic: prospect intelligence graph

#![deny(unsafe_code)]

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

// Import `get_json` alongside `post_json` for reading saved Inagent outreach playbooks.
use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

use super::default_bi_db_path;
use super::schema::{
    BiGraphEdge, BiGraphStore, BiInvestor, BiOpportunity, BiOrganization, BiSegment, BiStats,
    BiSyncReport,
};

/// Filter parameters for querying `prospect_graph.redb`.
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiQueryFilter {
    pub query: String,
    pub segment: Option<BiSegment>,
    pub hiring_only: bool,
    pub ai_only: bool,
    pub min_score: u32,
    pub limit: usize,
}

/// Combined query result packet returned to `watchman-cli bi query` and Uma tools.
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiQueryHits {
    pub investors: Vec<BiInvestor>,
    pub organizations: Vec<BiOrganization>,
    pub opportunities: Vec<BiOpportunity>,
}

/// Opens `prospect_graph.redb` (custom path or default) and returns aggregate [`BiStats`].
/// Topic: prospect intelligence graph
pub fn bi_graph_stats(db_path: Option<&Path>) -> Result<BiStats, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    if !path.exists() {
        return Ok(BiStats {
            db_path: path.to_string_lossy().to_string(),
            ..Default::default()
        });
    }
    let store = BiGraphStore::open(&path)?;
    store.stats()
}

/// Case-insensitive multi-token substring match helper.
/// Topic: prospect intelligence graph
fn matches_query_tokens(haystack: &str, query: &str) -> bool {
    let tokens: Vec<String> = query
        .split_whitespace()
        .map(|t| t.trim().to_ascii_lowercase())
        .filter(|t| t.len() >= 2)
        .collect();
    if tokens.is_empty() {
        return true;
    }
    let hay = haystack.to_ascii_lowercase();
    tokens.iter().all(|t| hay.contains(t))
}

/// Searches `prospect_graph.redb` for investors ranked by `funding_score`, excluding suppressed keys.
/// Topic: prospect intelligence graph
pub fn search_bi_investors(
    db_path: Option<&Path>,
    filter: &BiQueryFilter,
) -> Result<Vec<BiInvestor>, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    if !path.exists() {
        return Ok(Vec::new());
    }
    let store = BiGraphStore::open(&path)?;
    let supps = store.list_suppressions()?;
    let limit = if filter.limit == 0 { 25 } else { filter.limit.clamp(1, 200) };

    let mut rows: Vec<BiInvestor> = store
        .list_investors()?
        .into_iter()
        .filter(|inv| {
            !supps.contains(&inv.id.to_ascii_lowercase())
                && (inv.domain.is_empty() || !supps.contains(&inv.domain.to_ascii_lowercase()))
        })
        .filter(|inv| inv.funding_score >= filter.min_score)
        .filter(|inv| {
            let hay = format!(
                "{} {} {} {} {} {} {}",
                inv.name,
                inv.domain,
                inv.geography,
                inv.stages.join(" "),
                inv.sectors.join(" "),
                inv.thesis,
                inv.partners.join(" ")
            );
            matches_query_tokens(&hay, &filter.query)
        })
        .collect();

    rows.sort_by(|a, b| {
        b.funding_score
            .cmp(&a.funding_score)
            .then_with(|| a.name.cmp(&b.name))
    });
    rows.truncate(limit);
    Ok(rows)
}

/// Searches `prospect_graph.redb` for organizations ranked by Sales or Partnerships fit score.
/// Topic: prospect intelligence graph
pub fn search_bi_organizations(
    db_path: Option<&Path>,
    filter: &BiQueryFilter,
) -> Result<Vec<BiOrganization>, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    if !path.exists() {
        return Ok(Vec::new());
    }
    let store = BiGraphStore::open(&path)?;
    let supps = store.list_suppressions()?;
    let limit = if filter.limit == 0 { 25 } else { filter.limit.clamp(1, 200) };
    let partner_mode = filter.segment == Some(BiSegment::Partnerships);

    let mut rows: Vec<BiOrganization> = store
        .list_organizations()?
        .into_iter()
        .filter(|o| {
            !supps.contains(&o.id.to_ascii_lowercase())
                && (o.domain.is_empty() || !supps.contains(&o.domain.to_ascii_lowercase()))
        })
        .filter(|o| !filter.hiring_only || o.is_hiring)
        .filter(|o| !filter.ai_only || o.ai_adopted)
        .filter(|o| {
            let sc = if partner_mode {
                o.partnership_score
            } else {
                o.sales_score
            };
            sc >= filter.min_score
        })
        .filter(|o| {
            let hay = format!(
                "{} {} {} {} {} {} {}",
                o.name,
                o.domain,
                o.segment,
                o.geography,
                o.industry,
                o.description,
                o.tags.join(" ")
            );
            matches_query_tokens(&hay, &filter.query)
        })
        .collect();

    rows.sort_by(|a, b| {
        let sa = if partner_mode { a.partnership_score } else { a.sales_score };
        let sb = if partner_mode { b.partnership_score } else { b.sales_score };
        sb.cmp(&sa).then_with(|| a.name.cmp(&b.name))
    });
    rows.truncate(limit);
    Ok(rows)
}

/// Searches `prospect_graph.redb` for live hiring, funding, and AI adoption opportunities.
/// Topic: prospect intelligence graph
pub fn search_bi_opportunities(
    db_path: Option<&Path>,
    filter: &BiQueryFilter,
) -> Result<Vec<BiOpportunity>, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    if !path.exists() {
        return Ok(Vec::new());
    }
    let store = BiGraphStore::open(&path)?;
    let limit = if filter.limit == 0 { 25 } else { filter.limit.clamp(1, 200) };

    let mut rows: Vec<BiOpportunity> = store
        .list_opportunities()?
        .into_iter()
        .filter(|o| o.fit_score >= filter.min_score)
        .filter(|o| {
            let hay = format!(
                "{} {} {} {} {}",
                o.org_name, o.event_type, o.title, o.evidence_excerpt, o.source_name
            );
            matches_query_tokens(&hay, &filter.query)
        })
        .collect();

    rows.sort_by(|a, b| {
        b.fit_score
            .cmp(&a.fit_score)
            .then_with(|| b.observed_unix.cmp(&a.observed_unix))
    });
    rows.truncate(limit);
    Ok(rows)
}

/// Returns all directed graph edges touching `entity_id`.
/// Topic: prospect intelligence graph
pub fn bi_edges_for(db_path: Option<&Path>, entity_id: &str) -> Result<Vec<BiGraphEdge>, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    if !path.exists() {
        return Ok(Vec::new());
    }
    let store = BiGraphStore::open(&path)?;
    let needle = entity_id.trim();
    Ok(store
        .list_edges()?
        .into_iter()
        .filter(|e| e.from_id == needle || e.to_id == needle)
        .collect())
}

/// Puts one `NodeKind::Tag` (`kind: "tag"`) entity node into Inmem's live Knowledge Graph on `:9180`.
/// Topic: prospect intelligence graph
fn put_inmem_graph_node(
    client: &ureq::Agent,
    tok: Option<&str>,
    scope: &str,
    title: &str,
    payload: Value,
    edges: Vec<Value>,
) -> Result<String, String> {
    // Use canonical `engine_api::memory::graph_nodes()` instead of non-existent `engine_api::inmem::BASE`.
    let url = engine_api::memory::graph_nodes();
    let mut body = serde_json::Map::new();
    body.insert("scope".into(), json!(scope));
    body.insert("kind".into(), json!("tag"));
    body.insert("title".into(), json!(title));
    body.insert("payload".into(), payload);
    if !edges.is_empty() {
        body.insert("edges".into(), Value::Array(edges));
    }
    let resp = post_json(client, &url, Value::Object(body), tok)?;
    resp.get("node_id")
        .and_then(Value::as_str)
        .map(String::from)
        .ok_or_else(|| format!("graph/nodes did not return node_id: {resp}"))
}

/// Idempotently syncs the highest-scoring Investors, Organizations, and Live Opportunities
/// (plus `EdgeKind::RelatedTo = 9` links) from `prospect_graph.redb` into Inmem's live Knowledge
/// Graph (`POST /v1/memory/graph/nodes`) so Uma and Memory › Graph can traverse them natively.
/// Topic: prospect intelligence graph
pub fn sync_bi_to_inmem_graph(
    db_path: Option<&Path>,
    scope: &str,
    max_investors: usize,
    max_orgs: usize,
    max_opps: usize,
) -> Result<BiSyncReport, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    let store = BiGraphStore::open(&path)?;
    let client = client_with_timeout(10_000);
    let tok = read_owner_token();
    let scope_clean = if scope.trim().is_empty() {
        "personal"
    } else {
        scope.trim()
    };

    let mut report = BiSyncReport {
        scope: scope_clean.to_string(),
        ..Default::default()
    };
    let mut bi_to_node: HashMap<String, String> = HashMap::new();

    // 1. Sync top-scored Investors into Inmem Knowledge Graph (using `sort_by_key` for strict clippy).
    let mut investors = store.list_investors()?;
    investors.sort_by_key(|a| std::cmp::Reverse(a.funding_score));
    let mut updated_invs = Vec::new();
    for mut inv in investors.into_iter().take(max_investors) {
        if let Some(ref existing_nid) = inv.inmem_node_id {
            bi_to_node.insert(inv.id.clone(), existing_nid.clone());
            report.skipped_existing += 1;
            continue;
        }
        let content = format!(
            "Investor {} ({}) | Stages: {} | Sectors: {} | Pitch: {} | Thesis: {}",
            inv.name,
            inv.geography,
            inv.stages.join(", "),
            inv.sectors.join(", "),
            inv.pitch_url.as_deref().unwrap_or(&inv.website),
            inv.thesis.chars().take(240).collect::<String>()
        );
        let payload = json!({
            "bi_id": inv.id,
            "pool": "investors",
            "entity_type": "investor",
            "domain": inv.domain,
            "funding_score": inv.funding_score,
            "stages": inv.stages,
            "sectors": inv.sectors,
            "pitch_url": inv.pitch_url,
            "website": inv.website,
            "content": content,
        });
        match put_inmem_graph_node(
            &client,
            tok.as_deref(),
            scope_clean,
            &format!("Investor: {}", inv.name),
            payload,
            vec![],
        ) {
            Ok(nid) => {
                bi_to_node.insert(inv.id.clone(), nid.clone());
                inv.inmem_node_id = Some(nid);
                updated_invs.push(inv);
                report.investors_synced += 1;
            }
            Err(e) => {
                report.errors.push(format!("{}: {e}", inv.id));
                if report.errors.len() >= 10 {
                    break;
                }
            }
        }
    }
    let _ = store.upsert_investors(updated_invs);

    // 2. Sync top-scored Organizations into Inmem Knowledge Graph (using `sort_by_key` for strict clippy).
    let mut orgs = store.list_organizations()?;
    orgs.sort_by_key(|a| std::cmp::Reverse(a.sales_score));
    let mut updated_orgs = Vec::new();
    for mut org in orgs.into_iter().take(max_orgs) {
        if let Some(ref existing_nid) = org.inmem_node_id {
            bi_to_node.insert(org.id.clone(), existing_nid.clone());
            report.skipped_existing += 1;
            continue;
        }
        let content = format!(
            "Company {} ({}) | Segment: {} | Hiring: {} | AI: {} | Website: {} | {}",
            org.name,
            org.geography,
            org.segment,
            org.is_hiring,
            org.ai_adopted,
            org.website,
            org.description.chars().take(240).collect::<String>()
        );
        let payload = json!({
            "bi_id": org.id,
            "pool": "users_customers",
            "entity_type": "organization",
            "domain": org.domain,
            "segment": org.segment,
            "sales_score": org.sales_score,
            "partnership_score": org.partnership_score,
            "is_hiring": org.is_hiring,
            "ai_adopted": org.ai_adopted,
            "website": org.website,
            "content": content,
        });
        match put_inmem_graph_node(
            &client,
            tok.as_deref(),
            scope_clean,
            &format!("User/Company: {}", org.name),
            payload,
            vec![],
        ) {
            Ok(nid) => {
                bi_to_node.insert(org.id.clone(), nid.clone());
                org.inmem_node_id = Some(nid);
                updated_orgs.push(org);
                report.organizations_synced += 1;
            }
            Err(e) => {
                report.errors.push(format!("{}: {e}", org.id));
                if report.errors.len() >= 10 {
                    break;
                }
            }
        }
    }
    let _ = store.upsert_organizations(updated_orgs);

    // 3. Sync top-scored Opportunities linked to their parent organization node via `EdgeKind::RelatedTo = 9`.
    let mut opps = store.list_opportunities()?;
    opps.sort_by_key(|a| std::cmp::Reverse(a.fit_score));
    let mut updated_opps = Vec::new();
    for mut opp in opps.into_iter().take(max_opps) {
        if opp.inmem_node_id.is_some() {
            report.skipped_existing += 1;
            continue;
        }
        let mut edges = Vec::new();
        if let Some(parent_nid) = bi_to_node.get(&opp.org_id) {
            edges.push(json!({ "to": parent_nid, "kind": 9, "weight": 1.0 }));
        }
        let content = format!(
            "Signal [{}] {} ({}) | Source: {} | {}",
            opp.event_type, opp.title, opp.org_name, opp.source_name, opp.evidence_excerpt
        );
        let payload = json!({
            "bi_id": opp.id,
            "entity_type": "opportunity",
            "event_type": opp.event_type,
            "org_id": opp.org_id,
            "fit_score": opp.fit_score,
            "source_url": opp.source_url,
            "content": content,
        });
        let had_edge = !edges.is_empty();
        match put_inmem_graph_node(
            &client,
            tok.as_deref(),
            scope_clean,
            &format!("Signal: {}", opp.title.chars().take(80).collect::<String>()),
            payload,
            edges,
        ) {
            Ok(nid) => {
                opp.inmem_node_id = Some(nid);
                updated_opps.push(opp);
                report.opportunities_synced += 1;
                if had_edge {
                    report.edges_linked += 1;
                }
            }
            Err(e) => {
                report.errors.push(format!("{}: {e}", opp.id));
                if report.errors.len() >= 10 {
                    break;
                }
            }
        }
    }
    let _ = store.upsert_opportunities(updated_opps);

    Ok(report)
}

/// Options for queueing a strictly pool-separated batch from `prospect_graph.redb` into `inagent`.
/// Topic: uma outreach architecture
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiCampaignQueueOptions {
    /// Strictly `"investors"` OR `"users_customers"` (aliases `"users"`/`"vc"` normalized cleanly).
    pub pool: String,
    pub project_name: String,
    pub project_cwd: Option<String>,
    pub playbook_id: Option<String>,
    pub query: String,
    pub limit: usize,
    pub min_score: u32,
    pub hiring_only: bool,
    pub ai_only: bool,
    pub auto_enrich: bool,
    pub auto_draft: bool,
}

/// Normalizes a campaign pool selector strictly into `"investors"` or `"users_customers"`.
/// Topic: uma outreach architecture
fn normalize_campaign_pool(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "investors" | "investor" | "vc" | "vcs" | "fund" | "funds" => Ok("investors"),
        "users_customers" | "users" | "user" | "customers" | "customer" | "companies" | "orgs" => {
            Ok("users_customers")
        }
        other => Err(format!(
            "Invalid pool `{other}`: use strictly `investors` or `users_customers`."
        )),
    }
}

/// Builds the strictly pool-separated JSON import batch from `prospect_graph.redb` for `inagent`'s
/// `outreach_import_bi` route, guaranteeing `inv:*` and `org:*` records never cross pools.
/// Topic: uma outreach architecture
pub fn build_bi_campaign_import_payload(
    db_path: Option<&Path>,
    opts: &BiCampaignQueueOptions,
) -> Result<Value, String> {
    let pool = normalize_campaign_pool(&opts.pool)?;
    let limit = opts.limit.clamp(1, 50);
    let filter = BiQueryFilter {
        query: opts.query.clone(),
        segment: None,
        hiring_only: opts.hiring_only,
        ai_only: opts.ai_only,
        min_score: opts.min_score,
        limit,
    };

    let items: Vec<Value> = if pool == "investors" {
        let invs = search_bi_investors(db_path, &filter)?;
        invs.into_iter()
            .map(|inv| {
                let first_partner = inv.partners.first().cloned();
                let x_handle = inv.x_url.as_deref().and_then(|u| {
                    u.trim_end_matches('/')
                        .rsplit('/')
                        .next()
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                });
                let hook = if !inv.portfolio.is_empty() {
                    Some(format!(
                        "Backing teams including {}",
                        inv.portfolio
                            .iter()
                            .take(3)
                            .cloned()
                            .collect::<Vec<_>>()
                            .join(", ")
                    ))
                } else {
                    None
                };
                json!({
                    "bi_id": inv.id,
                    "pool": "investors",
                    "name": first_partner.unwrap_or_else(|| inv.name.clone()),
                    "role": if inv.partners.is_empty() { Some(inv.firm_type.clone()) } else { Some("Partner".into()) },
                    "company": inv.name,
                    "domain": (!inv.domain.is_empty()).then_some(inv.domain),
                    "website": (!inv.website.is_empty()).then_some(inv.website),
                    "pitch_url": inv.pitch_url,
                    "linkedin_url": inv.linkedin_url,
                    "x_handle": x_handle,
                    "geography": (!inv.geography.is_empty()).then_some(inv.geography),
                    "thesis_or_product": (!inv.thesis.is_empty()).then_some(inv.thesis),
                    "portfolio_or_tags": inv.portfolio,
                    "hiring_or_signal_hook": hook,
                    "fit_score": inv.funding_score.min(100),
                })
            })
            .collect()
    } else {
        let orgs = search_bi_organizations(db_path, &filter)?;
        let opps = search_bi_opportunities(
            db_path,
            &BiQueryFilter {
                limit: 300,
                ..Default::default()
            },
        )
        .unwrap_or_default();
        let mut opp_by_org: HashMap<String, String> = HashMap::new();
        for op in opps {
            opp_by_org.entry(op.org_id).or_insert(op.title);
        }
        orgs.into_iter()
            .map(|org| {
                let hook = opp_by_org.get(&org.id).cloned().or_else(|| {
                    org.is_hiring.then(|| {
                        format!(
                            "Actively hiring engineering talent ({})",
                            if org.industry.is_empty() {
                                &org.segment
                            } else {
                                &org.industry
                            }
                        )
                    })
                });
                json!({
                    "bi_id": org.id,
                    "pool": "users_customers",
                    "name": org.name,
                    "role": "Engineering Leadership",
                    "company": org.name,
                    "domain": (!org.domain.is_empty()).then_some(org.domain),
                    "website": (!org.website.is_empty()).then_some(org.website),
                    "geography": (!org.geography.is_empty()).then_some(org.geography),
                    "thesis_or_product": (!org.description.is_empty()).then_some(org.description),
                    "portfolio_or_tags": org.tags,
                    "hiring_or_signal_hook": hook,
                    "fit_score": org.sales_score.min(100),
                })
            })
            .collect()
    };

    Ok(json!({
        "pool": pool,
        "campaign_project": (!opts.project_name.trim().is_empty()).then(|| opts.project_name.trim().to_string()),
        "project_cwd": opts.project_cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        "playbook_id": opts.playbook_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        "items": items,
        "auto_enrich": opts.auto_enrich,
        "auto_draft": opts.auto_draft,
    }))
}

/// Pushes a strictly pool-separated batch of top prospects from `prospect_graph.redb` directly
/// into `inagent`'s outreach pipeline (`engine_api::inagent::outreach_import_bi()`).
/// Topic: uma outreach architecture
pub fn queue_bi_campaign_to_inagent(
    db_path: Option<&Path>,
    opts: &BiCampaignQueueOptions,
) -> Result<Value, String> {
    let payload = build_bi_campaign_import_payload(db_path, opts)?;
    let client = client_with_timeout(if opts.auto_enrich || opts.auto_draft {
        45_000
    } else {
        12_000
    });
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::outreach_import_bi(),
        payload,
        tok.as_deref(),
    )
}

/// Lists all saved per-project Investor and User/Customer outreach playbooks from `inagent`.
/// Topic: uma outreach architecture
pub fn list_outreach_playbooks() -> Result<Value, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    get_json(
        &client,
        &engine_api::inagent::outreach_playbooks(),
        tok.as_deref(),
    )
}

/// Upserts one pool-validated per-project outreach playbook into `inagent`.
/// Topic: uma outreach architecture
pub fn upsert_outreach_playbook(playbook: Value) -> Result<Value, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::outreach_playbooks(),
        playbook,
        tok.as_deref(),
    )
}

/// Sends an inbound prospect reply (from email, X, LinkedIn, or WhatsApp) through `inagent`'s
/// 5-layer Reply-on-Reply state machine (`engine_api::inagent::outreach_reply()`).
/// Topic: uma outreach architecture
pub fn process_outreach_reply(payload: Value) -> Result<Value, String> {
    let client = client_with_timeout(15_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::outreach_reply(),
        payload,
        tok.as_deref(),
    )
}

/// Runs `inagent`'s bounded follow-up cadence sweep (`engine_api::inagent::outreach_followups_run()`),
/// automatically skipping anyone who replied, snoozed, booked, or opted out.
/// Topic: uma outreach architecture
pub fn run_outreach_followups(pool: Option<&str>, max_drafts: usize) -> Result<Value, String> {
    let client = client_with_timeout(20_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::outreach_followups_run(),
        json!({
            "pool": pool.map(str::trim).filter(|s| !s.is_empty()),
            "max_drafts": max_drafts.clamp(1, 20),
        }),
        tok.as_deref(),
    )
}

/// Records a real outreach conversion outcome (`positive_reply`, `meeting_booked`, `won`, `declined`,
/// `bounced`, `suppressed`) into `inagent`'s closed-loop per-pool telemetry & AI DNA learner.
/// Topic: uma outreach architecture
pub fn record_outreach_outcome(
    prospect_id: &str,
    outcome: &str,
    note: Option<&str>,
) -> Result<Value, String> {
    let client = client_with_timeout(10_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::outreach_outcome(),
        json!({
            "prospect_id": prospect_id.trim(),
            "outcome": outcome.trim(),
            "note": note.map(str::trim).filter(|s| !s.is_empty()),
        }),
        tok.as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies multi-token matching and missing-DB graceful zero stats / empty query behavior
    /// without mixing investors and user companies.
    /// Topic: tests
    #[test]
    fn query_handles_missing_db_and_token_filtering() {
        assert!(matches_query_tokens("Seed AI Developer Tools VC", "ai developer"));
        assert!(!matches_query_tokens("Seed Bio VC", "ai developer"));

        let missing = std::env::temp_dir().join("watchman-bi-does-not-exist-test.redb");
        let _ = std::fs::remove_file(&missing);
        let st = bi_graph_stats(Some(&missing)).expect("missing stats ok");
        assert_eq!(st.investors, 0);
        assert_eq!(st.organizations, 0);
        assert!(search_bi_investors(Some(&missing), &BiQueryFilter::default()).expect("inv").is_empty());
        assert!(search_bi_organizations(Some(&missing), &BiQueryFilter::default()).expect("org").is_empty());
    }
}
